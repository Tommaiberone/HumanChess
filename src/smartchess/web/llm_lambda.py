"""AWS Lambda: the proxy that lets the public site ask Groq for explanations.

The site runs entirely in the visitor's browser, so a Groq key cannot live there. This
function holds it instead. The browser sends the facts of one key moment (what the
analysis found: moves, evals, motifs; no names) and gets back the explanation.

The facts come from an untrusted client, so the function:
- enforces a strict schema allowlist and value formats on `facts`, rejecting unknown keys
  or free-text payloads that could be used for prompt injection;
- rebuilds the template drafts server-side from those validated facts (never forwarding
  client-supplied prose to the LLM);
- limits requests per visitor (salted hashed IP, per hour) and overall (per day), with
  counters in the DynamoDB table; past a limit the site keeps its template explanations;
- only answers requests from the site's own origin (the function URL's CORS does the
  same for browsers).

`smartchess.llm.explain` already rejects any answer that mentions a move absent from the
facts and falls back across models.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import time

from ..explain import pct
from ..llm import LLMError, explain

MAX_BODY = 40_000  # bytes of request
MAX_DRAFT = 1_500  # characters of an optional client draft (ignored when calling the LLM)
ROLES = ("best", "simple", "tricky")
REQUIRED = ("side", "user_elo", "best", "simple", "tricky", "same")
EVAL_NOTE = "Evaluations are from your point of view: + means better for you."

TOP_KEYS = frozenset({
    "fen", "moment", "side", "opponent_side", "move_number", "user_elo", "opponent_elo",
    "eval_note", "material_balance", "your_pieces", "opponent_pieces", "opponent_threats",
    "best", "simple", "tricky", "candidates", "same", "played",
})
CAND_KEYS = frozenset({
    "move", "san", "uci", "eval", "cp", "line", "at_your_level", "vs_human", "win",
    "naturalness", "opponent_error_prob", "motifs", "traps", "critical_moment",
})
MINI_CAND_KEYS = frozenset({"san", "uci", "eval", "at_your_level", "vs_human", "naturalness", "opponent_error_prob"})
TRAP_KEYS = frozenset({"reply", "reply_uci", "prob", "eval_after", "punishment", "punishment_uci", "find_prob", "motifs_punishment"})
CRIT_KEYS = frozenset({"after", "needed", "needed_uci", "find_prob", "loss_win_pct", "fen"})
PLAYED_KEYS = frozenset({"move", "san", "uci", "eval", "motifs", "line", "roles"})
SAME_KEYS = frozenset({"simple_is_best", "tricky_is_best", "tricky_is_simple", "only_one_candidate"})

EVAL_RE = re.compile(r"^(?:[+-]?\d{1,3}\.\d{1,2}|#-?\d{1,3})$")
SAN_RE = re.compile(r"^(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?|O-O(?:-O)?)[+#]?$")
NUM_SAN_RE = re.compile(r"^(?:\d{1,3}\.(?:\.\.)?\s?)?(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?|O-O(?:-O)?)[+#]?$")
UCI_RE = re.compile(r"^[a-h][1-8][a-h][1-8][qrbn]?$")
LINE_SAN_RE = re.compile(r"^[0-9A-Za-z.xO=+# -]{0,160}$")
PIECES_RE = re.compile(r"^[a-z0-9, ]{0,100}$")
MOTIF_RE = re.compile(r"^[A-Za-z0-9 ,():.'+=#-]{1,180}$")
FEN_RE = re.compile(r"^[rnbqkpRNBQKP1-8/]{1,80} [wb] (?:[KQkq]{1,4}|-) (?:[a-h][36]|-) \d{1,3} \d{1,4}$")


class Rejected(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def _check_keys(d: dict, allowed: frozenset[str], label: str) -> None:
    if not isinstance(d, dict):
        raise Rejected(400, f"Invalid {label}")
    unknown = set(d) - allowed
    if unknown:
        raise Rejected(400, f"Unexpected key in {label}")


def _check_str(val, rx: re.Pattern, label: str, *, allow_none: bool = False) -> str | None:
    if val is None and allow_none:
        return None
    if not isinstance(val, str) or not rx.match(val):
        raise Rejected(400, f"Invalid {label}")
    return val


def _check_num(val, lo: float, hi: float, label: str, *, integer: bool = False) -> int | float:
    if isinstance(val, bool) or not isinstance(val, int if integer else (int, float)):
        raise Rejected(400, f"Invalid {label}")
    if not (lo <= val <= hi):
        raise Rejected(400, f"Out-of-range {label}")
    return val


def _check_motifs(val, label: str) -> list[str]:
    if not isinstance(val, list) or len(val) > 12:
        raise Rejected(400, f"Invalid {label}")
    return [_check_str(m, MOTIF_RE, label) for m in val]


def _check_line(val, label: str, *, allow_none: bool = False) -> dict | None:
    if val is None and allow_none:
        return None
    _check_keys(val, frozenset({"san", "uci"}), label)
    san = _check_str(val.get("san", ""), LINE_SAN_RE, f"{label}.san")
    ucis = val.get("uci", [])
    if not isinstance(ucis, list) or len(ucis) > 16:
        raise Rejected(400, f"Invalid {label}.uci")
    return {"san": san, "uci": [_check_str(u, UCI_RE, f"{label}.uci") for u in ucis]}


def _check_trap(t: dict) -> dict:
    _check_keys(t, TRAP_KEYS, "trap")
    out = {}
    if "reply" in t:
        out["reply"] = _check_str(t["reply"], NUM_SAN_RE, "trap.reply")
    if "reply_uci" in t:
        out["reply_uci"] = _check_str(t["reply_uci"], UCI_RE, "trap.reply_uci")
    if "prob" in t:
        out["prob"] = _check_num(t["prob"], 0.0, 1.0, "trap.prob")
    if "eval_after" in t:
        out["eval_after"] = _check_str(t["eval_after"], EVAL_RE, "trap.eval_after")
    if "punishment" in t:
        out["punishment"] = _check_str(t["punishment"], NUM_SAN_RE, "trap.punishment", allow_none=True)
    if "punishment_uci" in t:
        out["punishment_uci"] = _check_str(t["punishment_uci"], UCI_RE, "trap.punishment_uci", allow_none=True)
    if "find_prob" in t:
        out["find_prob"] = _check_num(t["find_prob"], 0.0, 1.0, "trap.find_prob")
    if "motifs_punishment" in t:
        out["motifs_punishment"] = _check_motifs(t["motifs_punishment"], "trap.motifs_punishment")
    return out


def _check_critical(c: dict | None) -> dict | None:
    if c is None:
        return None
    _check_keys(c, CRIT_KEYS, "critical_moment")
    out = {}
    if "after" in c:
        out["after"] = _check_line(c["after"], "critical_moment.after")
    if "needed" in c:
        out["needed"] = _check_str(c["needed"], NUM_SAN_RE, "critical_moment.needed")
    if "needed_uci" in c:
        out["needed_uci"] = _check_str(c["needed_uci"], UCI_RE, "critical_moment.needed_uci")
    if "find_prob" in c:
        out["find_prob"] = _check_num(c["find_prob"], 0.0, 1.0, "critical_moment.find_prob")
    if "loss_win_pct" in c:
        out["loss_win_pct"] = _check_num(c["loss_win_pct"], 0.0, 100.0, "critical_moment.loss_win_pct")
    if "fen" in c:
        out["fen"] = _check_str(c["fen"], FEN_RE, "critical_moment.fen")
    return out


def _check_candidate(c: dict, label: str, *, mini: bool = False) -> dict:
    _check_keys(c, MINI_CAND_KEYS if mini else CAND_KEYS, label)
    out = {}
    if "move" in c:
        out["move"] = _check_str(c["move"], NUM_SAN_RE, f"{label}.move")
    if "san" in c:
        out["san"] = _check_str(c["san"], SAN_RE, f"{label}.san")
    if "uci" in c:
        out["uci"] = _check_str(c["uci"], UCI_RE, f"{label}.uci")
    if "eval" in c:
        out["eval"] = _check_str(c["eval"], EVAL_RE, f"{label}.eval")
    if "cp" in c:
        out["cp"] = _check_num(c["cp"], -100_000, 100_000, f"{label}.cp")
    if "line" in c:
        out["line"] = _check_line(c["line"], f"{label}.line")
    if "at_your_level" in c:
        out["at_your_level"] = _check_str(c["at_your_level"], EVAL_RE, f"{label}.at_your_level")
    if "vs_human" in c:
        out["vs_human"] = _check_str(c["vs_human"], EVAL_RE, f"{label}.vs_human")
    if "win" in c:
        _check_keys(c["win"], frozenset({"objective", "simple", "tricky"}), f"{label}.win")
        out["win"] = {k: _check_num(v, 0.0, 100.0, f"{label}.win.{k}") for k, v in c["win"].items()}
    if "naturalness" in c:
        out["naturalness"] = _check_num(c["naturalness"], 0.0, 1.0, f"{label}.naturalness")
    if "opponent_error_prob" in c:
        out["opponent_error_prob"] = _check_num(c["opponent_error_prob"], 0.0, 1.0, f"{label}.opponent_error_prob")
    if "motifs" in c:
        out["motifs"] = _check_motifs(c["motifs"], f"{label}.motifs")
    if "traps" in c:
        if not isinstance(c["traps"], list) or len(c["traps"]) > 5:
            raise Rejected(400, f"Invalid {label}.traps")
        out["traps"] = [_check_trap(t) for t in c["traps"]]
    if "critical_moment" in c:
        out["critical_moment"] = _check_critical(c["critical_moment"])
    return out


def _check_played(p: dict) -> dict:
    _check_keys(p, PLAYED_KEYS, "played")
    out = {}
    if "move" in p:
        out["move"] = _check_str(p["move"], NUM_SAN_RE, "played.move")
    if "san" in p:
        out["san"] = _check_str(p["san"], SAN_RE, "played.san")
    if "uci" in p:
        out["uci"] = _check_str(p["uci"], UCI_RE, "played.uci")
    if "eval" in p:
        out["eval"] = _check_str(p["eval"], EVAL_RE, "played.eval", allow_none=True)
    if "motifs" in p:
        out["motifs"] = _check_motifs(p["motifs"], "played.motifs")
    if "line" in p:
        out["line"] = _check_line(p["line"], "played.line", allow_none=True)
    if "roles" in p:
        if not isinstance(p["roles"], list) or len(p["roles"]) > 3 or any(r not in ROLES for r in p["roles"]):
            raise Rejected(400, "Invalid played.roles")
        out["roles"] = list(p["roles"])
    return out


def drafts_from_facts(facts: dict) -> dict[str, str]:
    """Build deterministic template drafts solely from validated facts (no untrusted prose)."""
    best, simple, tricky = facts["best"], facts["simple"], facts["tricky"]
    same = facts.get("same") or {}
    only_one = bool(same.get("only_one_candidate"))

    def hard_text(cand: dict) -> str | None:
        cm = cand.get("critical_moment")
        if not cm:
            return None
        fp = cm.get("find_prob", 1.0)
        loss = cm.get("loss_win_pct", 0.0)
        if fp >= 0.5 or loss < 3 or not cm.get("needed"):
            return None
        after_san = (cm.get("after") or {}).get("san") or ""
        prefix = f"after {after_san}, " if after_san else ""
        return f"{prefix}you need to find {cm['needed']}, which players at your level find {pct(fp)} of the time"

    def line_str(cand: dict) -> str:
        san = (cand.get("line") or {}).get("san") or cand.get("move") or cand.get("san") or ""
        return f"Line: {san}" if san else ""

    # Best
    b_parts = [p for p in [line_str(best)] if p]
    bh = hard_text(best)
    if bh:
        b_parts.append(f"Careful: {bh}.")
    elif best.get("naturalness", 0.0) >= 0.3:
        b_parts.append(f"It is also natural: {pct(best['naturalness'])} of players at your level would play it.")

    # Simplest
    if only_one:
        s_parts = ["No alternative within the margin: here you need the best move."]
    elif same.get("simple_is_best") or (simple.get("uci") and simple.get("uci") == best.get("uci")):
        s_parts = [
            "The alternatives within the margin are even harder to handle."
            if bh else "The best move is also the easiest to handle at your level."
        ]
    else:
        s_parts = []
        if simple.get("eval") and best.get("eval") and simple.get("at_your_level") and best.get("at_your_level"):
            s_parts.append(
                f"You give up little ({simple['eval']} against {best['eval']}), but playing at your level "
                f"you stay around {simple['at_your_level']} on average, against {best['at_your_level']} with the best move."
            )
        if ls := line_str(simple):
            s_parts.append(ls)
        if sh := hard_text(simple):
            s_parts.append(f"The one tricky moment: {sh}.")

    # Trickiest
    if only_one:
        t_parts = ["No alternative within the margin."]
    else:
        t_parts = []
        traps = tricky.get("traps") or []
        if traps:
            t0 = traps[0]
            if t0.get("reply") and "prob" in t0:
                line = f"{pct(t0['prob'])} of players at your opponent's level answer {t0['reply']}?"
                if t0.get("punishment") and t0.get("eval_after") and "find_prob" in t0:
                    line += (
                        f", and after {t0['punishment']}! you are at {t0['eval_after']} "
                        f"(players at your level find it {pct(t0['find_prob'])} of the time)"
                    )
                t_parts.append(line + ".")
            if len(traps) > 1 and "opponent_error_prob" in tricky:
                t_parts.append(f"In total, {pct(tricky['opponent_error_prob'])} of the likely replies are mistakes.")
        if same.get("tricky_is_best") or (tricky.get("uci") and tricky.get("uci") == best.get("uci")):
            t_parts.append("It is also the best move.")
        else:
            if same.get("tricky_is_simple") or (tricky.get("uci") and tricky.get("uci") == simple.get("uci")):
                t_parts.append("It is also the simplest.")
            if tricky.get("eval") and best.get("eval"):
                t_parts.append(
                    f"Limited risk: against the best reply you stay at {tricky['eval']} ({best['eval']} with the best move)."
                )
        if tricky.get("vs_human"):
            t_parts.append(f"Against a real opponent it scores {tricky['vs_human']} on average.")

    return {
        "best": " ".join(b_parts) or "Best move.",
        "simple": " ".join(s_parts) or "Simplest move.",
        "tricky": " ".join(t_parts) or "Trickiest move.",
    }


def validate(body: dict) -> tuple[dict, dict]:
    """(sanitized_facts, server_drafts) of a well-formed request, or Rejected."""
    facts = body.get("facts")
    drafts = body.get("drafts")
    if not isinstance(facts, dict):
        raise Rejected(400, "Expected {facts}")
    if any(k not in facts for k in REQUIRED):
        raise Rejected(400, "These do not look like analysis facts")
    _check_keys(facts, TOP_KEYS, "facts")

    if facts["side"] not in ("white", "black"):
        raise Rejected(400, "Bad side")
    user_elo = _check_num(facts["user_elo"], 100, 3500, "rating", integer=True)

    clean: dict = {
        "side": facts["side"],
        "opponent_side": "black" if facts["side"] == "white" else "white",
        "user_elo": user_elo,
        "eval_note": EVAL_NOTE,
    }
    if "opponent_side" in facts and facts["opponent_side"] not in ("white", "black"):
        raise Rejected(400, "Bad opponent_side")
    if "opponent_elo" in facts:
        clean["opponent_elo"] = _check_num(facts["opponent_elo"], 100, 3500, "opponent_elo", integer=True)
    if "move_number" in facts:
        clean["move_number"] = _check_num(facts["move_number"], 1, 500, "move_number", integer=True)
    if "moment" in facts:
        if facts["moment"] not in (None, "mistake", "practical choice"):
            raise Rejected(400, "Bad moment")
        clean["moment"] = facts["moment"]
    if "material_balance" in facts:
        clean["material_balance"] = _check_num(facts["material_balance"], -103, 103, "material_balance", integer=True)
    if "fen" in facts and facts["fen"] is not None:
        clean["fen"] = _check_str(facts["fen"], FEN_RE, "fen")
    if "your_pieces" in facts:
        clean["your_pieces"] = _check_str(facts["your_pieces"], PIECES_RE, "your_pieces")
    if "opponent_pieces" in facts:
        clean["opponent_pieces"] = _check_str(facts["opponent_pieces"], PIECES_RE, "opponent_pieces")
    if "opponent_threats" in facts:
        clean["opponent_threats"] = _check_motifs(facts["opponent_threats"], "opponent_threats")

    for role in ROLES:
        clean[role] = _check_candidate(facts[role], role)

    _check_keys(facts["same"], SAME_KEYS, "same")
    for k, v in facts["same"].items():
        if not isinstance(v, bool):
            raise Rejected(400, f"Invalid same.{k}")
    clean["same"] = dict(facts["same"])

    if "candidates" in facts:
        if not isinstance(facts["candidates"], list) or len(facts["candidates"]) > 10:
            raise Rejected(400, "Invalid candidates")
        clean["candidates"] = [_check_candidate(c, "candidate", mini=True) for c in facts["candidates"]]
    if "played" in facts and facts["played"] is not None:
        clean["played"] = _check_played(facts["played"])

    # Backwards-compatible validation of optional `drafts` shape; never passed to the LLM.
    if drafts is not None:
        if not isinstance(drafts, dict) or (set(drafts) - set(ROLES)):
            raise Rejected(400, "Bad drafts")
        if not all(isinstance(drafts.get(r), str) and len(drafts[r]) <= MAX_DRAFT for r in ROLES):
            raise Rejected(400, "Bad drafts")

    return clean, drafts_from_facts(clean)


# -- limits ---------------------------------------------------------------------

_db = None


def _count(key: str, ttl: int) -> int:
    """Add one to the counter `key` (expiring after `ttl` seconds) and return its value."""
    global _db
    if _db is None:
        import boto3

        _db = boto3.client("dynamodb")
    resp = _db.update_item(
        TableName=os.environ["SMARTCHESS_TABLE"],
        Key={"pk": {"S": "ratelimit"}, "sk": {"S": key}},
        UpdateExpression="ADD n :one SET expires = :exp",
        ExpressionAttributeValues={":one": {"N": "1"}, ":exp": {"N": str(int(time.time()) + ttl)}},
        ReturnValues="UPDATED_NEW",
    )
    return int(resp["Attributes"]["n"]["N"])


def check_limits(ip: str, now: float | None = None) -> None:
    now = now or time.time()
    day = time.strftime("%Y%m%d", time.gmtime(now))
    hour = time.strftime("%Y%m%d%H", time.gmtime(now))
    salt = os.environ.get("LLM_SALT", "")
    visitor = hashlib.sha256(f"{salt}|{ip}|{day}".encode()).hexdigest()[:16]
    if _count(f"ip-{visitor}-{hour}", 2 * 3600) > int(os.environ.get("LLM_PER_IP_HOUR", "40")):
        raise Rejected(429, "Too many explanation requests from your connection: try again in an hour")
    if _count(f"day-{day}", 2 * 86400) > int(os.environ.get("LLM_PER_DAY", "1500")):
        raise Rejected(429, "The daily limit of AI explanations has been reached: try again tomorrow")


# -- handler --------------------------------------------------------------------

def _reply(status: int, payload: dict) -> dict:
    return {"statusCode": status, "headers": {"content-type": "application/json"}, "body": json.dumps(payload)}


def handle(event: dict) -> dict:
    http = event.get("requestContext", {}).get("http", {})
    headers = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
    if http.get("method") != "POST":
        raise Rejected(405, "POST only")
    allowed = os.environ.get("ALLOWED_ORIGINS", "")  # comma-separated
    if allowed and headers.get("origin") not in allowed.split(","):
        raise Rejected(403, "Not allowed from this origin")
    raw = event.get("body") or ""
    if event.get("isBase64Encoded"):
        raw = base64.b64decode(raw).decode("utf-8", "replace")
    if len(raw) > MAX_BODY:
        raise Rejected(413, "Request too large")
    try:
        body = json.loads(raw)
    except json.JSONDecodeError:
        raise Rejected(400, "Invalid JSON") from None
    if not isinstance(body, dict):
        raise Rejected(400, "Expected a JSON object")
    facts, drafts = validate(body)
    check_limits(http.get("sourceIp", "unknown"))
    try:
        data, model = explain(facts, drafts, max_wait=8)
    except LLMError as exc:
        print(f"explain failed: {str(exc)[:300]}")  # for the logs; the visitor gets a short message
        raise Rejected(502, "The AI is busy right now: the data-based explanations stay, try again in a minute") from None
    return _reply(200, {**data, "source": model})


def handler(event, context):
    try:
        return handle(event)
    except Rejected as exc:
        return _reply(exc.status, {"error": str(exc)})
    except Exception as exc:  # noqa: BLE001 - never surface raw Lambda 500 traces
        print(f"llm handler error: {type(exc).__name__}: {str(exc)[:200]}")
        return _reply(502, {"error": "The AI is busy right now: the data-based explanations stay, try again in a minute"})
