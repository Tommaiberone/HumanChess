"""Find positions for the "trap of the day" (src/smartchess/web/static/traps.json).

Maia-3 plays games against itself at club level, so the positions look like club games and
nobody's real game is used. In each position the script looks for a trap: a sound move (within a
pawn of the best) after which many players of the same level go wrong, far more than after any
other sound move. How many go wrong is Maia's estimate, not a count.

It needs torch, the Maia-3 weights and Stockfish, so it runs on GitHub (.github/workflows/traps.yml).

Usage: uv run --no-sync python scripts/make_traps.py find OUT.json --seed 1 --minutes 40
       uv run --no-sync python scripts/make_traps.py merge OUT.json IN.json [IN.json ...]
"""

from __future__ import annotations

import argparse
import json
import random
import time
from pathlib import Path

import chess

from smartchess.engine import Stockfish
from smartchess.practical import Settings
from smartchess.winprob import margin_win

LEVEL = 1500  # the level the trap is chosen for
LEVELS = (900, 1200, 1500, 1800, 2100, 2400)  # shown after solving (Lichess blitz scale)
SOUND = margin_win(Settings.tricky_margin_cp)  # win% a move may give up and still be sound
ERROR = Settings.error_drop  # win% a reply must give away to count as falling for it
GAMES = 12  # played side by side, so Maia works in batches
PLIES = range(12, 64)


def self_play(maia, rng: random.Random) -> list[list[chess.Board]]:
    """Games of Maia against itself, each as the list of its positions."""
    elo = rng.choice((1200, 1400, 1600, 1800))
    boards = [chess.Board() for _ in range(GAMES)]
    games: list[list[chess.Board]] = [[] for _ in boards]
    for _ in range(PLIES.stop):
        live = [i for i, b in enumerate(boards) if not b.is_game_over(claim_draw=False)]
        if not live:
            break
        for i, policy in zip(live, maia.policy_batch([boards[i] for i in live], elo, elo)):
            move = rng.choices([h.move for h in policy], [h.prob for h in policy])[0]
            games[i].append(boards[i].copy())
            boards[i].push(move)
    return games


def after(board: chess.Board, move: chess.Move) -> chess.Board:
    child = board.copy()
    child.push(move)
    return child


def replies(sf: Stockfish, child: chess.Board, policy, min_prob: float) -> dict[chess.Move, float]:
    """The win% each plausible reply gives away, for the player who replies."""
    best = sf.best(child)
    moves = [h.move for h in policy if h.prob >= min_prob]
    if best.move not in moves:
        moves.append(best.move)
    evals = sf.evaluate_moves(child, moves)
    top = max(e.win for e in evals.values())
    return {m: top - e.win for m, e in evals.items()}


def fall(policy, given: dict[chess.Move, float]) -> float:
    return sum(h.prob for h in policy if given.get(h.move, 0) >= ERROR)


def score(policy, given: dict[chess.Move, float], win: float) -> float:
    """Expected win% of the trapper; replies that were not looked at count as the best one."""
    return win + sum(h.prob * given.get(h.move, 0) for h in policy)


def stands_out(rows: list[dict], gap: float) -> dict | None:
    """The one move that both catches most players and scores best, if there is one."""
    rows = sorted(rows, key=lambda r: r["fall"], reverse=True)
    if len(rows) < 3 or rows[0]["fall"] < 0.4 or rows[0]["fall"] - rows[1]["fall"] < gap:
        return None
    return rows[0] if rows[0]["score"] == max(r["score"] for r in rows) else None


def sound_rows(sf: Stockfish, maia, board: chess.Board, lines, min_prob: float) -> list[dict]:
    best = max(line.win for line in lines)
    lines = [line for line in lines if best - line.win <= SOUND]
    children = [after(board, line.move) for line in lines]
    rows = []
    for line, child, policy in zip(lines, children, maia.policy_batch(children, LEVEL, LEVEL)):
        if child.is_game_over():
            continue
        given = replies(sf, child, policy, min_prob)
        rows.append({"move": line.move, "win": line.win, "child": child, "policy": policy, "given": given,
                     "fall": fall(policy, given), "score": score(policy, given, line.win)})
    return rows


def trap_at(board: chess.Board, maia, quick: Stockfish, deep: Stockfish) -> dict | None:
    if board.legal_moves.count() < 12 or board.is_check():
        return None
    lines = quick.analyse(board, multipv=6)
    if not 35 <= lines[0].win <= 78:
        return None
    if not stands_out(sound_rows(quick, maia, board, lines, 0.03), 0.1):
        return None

    # Worth a careful look: every move for the feedback, and deeper for the sound ones.
    every = deep.analyse(board, multipv=board.legal_moves.count(), depth=14, max_time=12)
    lines = deep.analyse(board, multipv=8, max_time=10)
    rows = sound_rows(deep, maia, board, lines, 0.005)
    found = stands_out(rows, 0.12)
    if not found or found["win"] < 38:
        return None
    move, child = found["move"], found["child"]
    natural = next((h.prob for h in maia.policy(board, LEVEL, LEVEL) if h.move == move), 0.0)
    if natural > 0.4:
        return None
    given = found["given"]
    wrong = [h for h in found["policy"] if given.get(h.move, 0) >= ERROR]
    bait = wrong[0]
    if bait.prob < 0.25 or given[bait.move] < 14:
        return None

    baited = after(child, bait.move)
    if baited.is_game_over():
        return None
    punish = deep.analyse(baited, max_time=6)[0]
    right = min(given, key=given.get)
    line, b = [], baited.copy()
    for m in punish.pv[:3]:
        line.append(b.san(m))
        b.push(m)
    best = max(x.win for x in lines)
    sound = {r["move"].uci(): r for r in rows}
    seen = max(x.win for x in every)
    moves = {}
    for x in every:
        uci = x.move.uci()
        if uci in sound:
            moves[uci] = {"fall": round(sound[uci]["fall"] * 100)}
        else:
            # A move the deeper search left out of the sound ones is never shown as one.
            moves[uci] = {"loss": round(max(seen - x.win, SOUND + 1))}
    return {
        "fen": board.fen(),
        "trap": move.uci(),
        "best": max(lines, key=lambda x: x.win).move.uci(),
        "cost": round(best - found["win"], 1),
        "natural": round(natural * 100),
        "falls": [round(100 * fall(maia.policy(child, e, e), given)) for e in LEVELS],
        "bait": bait.move.uci(),
        "bait_share": round(bait.prob * 100),
        "drop": round(given[bait.move]),
        "punish": line,
        "right": right.uci(),
        "right_share": round(100 * next((h.prob for h in found["policy"] if h.move == right), 0.0)),
        "moves": moves,
    }


def find(out: Path, seed: int, minutes: float) -> None:
    from smartchess.maia import Maia3

    rng = random.Random(seed)
    maia = Maia3("maia3-23m", threads=1)
    found, looked, end = [], 0, time.time() + minutes * 60
    with Stockfish(threads=1, hash_mb=128, depth=11, max_time=1.0) as quick, \
            Stockfish(threads=1, hash_mb=256, depth=18, max_time=4.0) as deep:
        while time.time() < end:
            for game in self_play(maia, rng):
                last = -99
                for ply in range(PLIES.start + rng.randrange(3), len(game), 3):
                    if time.time() > end:
                        break
                    looked += 1
                    trap = trap_at(game[ply], maia, quick, deep) if ply - last > 12 else None
                    if trap:
                        last = ply
                        found.append(trap)
                        out.write_text(json.dumps(found), encoding="utf-8")
                        print(f"{len(found)} traps in {looked} positions: {trap['fen']} {trap['trap']} {trap['falls']}", flush=True)
            for cache in (maia._cache, maia._value_cache, quick._best, quick._best_depth, quick._moves):
                cache.clear()
    out.write_text(json.dumps(found), encoding="utf-8")
    print(f"done: {len(found)} traps in {looked} positions")


def merge(out: Path, files: list[Path]) -> None:
    traps = json.loads(out.read_text(encoding="utf-8")) if out.exists() else []
    seen = {t["fen"].split(" ")[0] for t in traps}  # numbers already published never move
    new = []
    for file in files:
        for trap in json.loads(file.read_text(encoding="utf-8")):
            key = trap["fen"].split(" ")[0]
            if key not in seen:
                seen.add(key)
                new.append(trap)
    out.write_text("[\n" + ",\n".join(json.dumps(t, separators=(",", ":")) for t in traps + new) + "\n]\n", encoding="utf-8")
    print(f"{len(traps)} traps before, {len(new)} new")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    f = sub.add_parser("find")
    f.add_argument("out", type=Path)
    f.add_argument("--seed", type=int, required=True)
    f.add_argument("--minutes", type=float, default=40)
    m = sub.add_parser("merge")
    m.add_argument("out", type=Path)
    m.add_argument("files", type=Path, nargs="+")
    args = parser.parse_args()
    find(args.out, args.seed, args.minutes) if args.command == "find" else merge(args.out, args.files)
