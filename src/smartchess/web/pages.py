"""The pages of the public site that search engines and link previews can read: the app keeps its
routes after the `#`, which neither ever sees. One page per demo position asks what the visitor
would play and hides the answer; the pictures come from scripts/make_previews.mjs."""

from __future__ import annotations

import re
from datetime import date
from html import escape

import chess

NAME = "HumanChess"
HOME_TITLE = "HumanChess: free chess game review for human players"
HOME_ALT = "A chess position and the words: the best move isn’t always the one to play"
ROLES = {"best": "The best move", "simple": "The simplest move", "tricky": "The trickiest move"}


def position_file(demo_id: str) -> str:
    return f"position-{demo_id}.html"


def preview_tags(title: str, description: str, url: str, image: str, alt: str) -> str:
    """What WhatsApp, Reddit, X and the others read to draw a link."""
    tags = [("property", "og:type", "website"), ("property", "og:site_name", NAME), ("property", "og:title", title),
            ("property", "og:description", description), ("property", "og:url", url), ("property", "og:image", image),
            ("property", "og:image:width", "1200"), ("property", "og:image:height", "630"),
            ("property", "og:image:alt", alt), ("name", "twitter:card", "summary_large_image")]
    return "\n  ".join(f'<meta {kind}="{name}" content="{escape(value)}">' for kind, name, value in tags)


def home_page(index: str, demos: list[dict], site_url: str) -> str:
    """The home page with its preview and a link to the positions, which nothing else on it points to."""
    if demos:
        about = '<a href="#/about">About and privacy</a>'
        index = index.replace(about, f'{about} · <a href="{position_file(demos[0]["id"])}">Positions to solve</a>', 1)
    if not site_url:
        return index
    description = re.search(r'<meta name="description" content="([^"]+)">', index)[1]
    tags = preview_tags(HOME_TITLE, description, site_url, f"{site_url}static/previews/home.png", HOME_ALT)
    return index.replace("<title>HumanChess</title>", f"<title>{HOME_TITLE}</title>\n  {tags}", 1)


TRAP_FILE = "trap.html"
TRAP_TITLE = "Trap of the day: find the chess move most players fall for"
TRAP_DESCRIPTION = ("One chess position a day, the same for everybody. Three tries to find the good move that most "
                    "players would answer badly. Free, no account.")
TRAP_ALT = "A chess position and the words: can you find the trap?"


def trap_page(index: str, site_url: str) -> str:
    """The trap of the day has an address of its own, because link previews never see what follows a #.
    It is the same app (app.js opens the trap here) with its own title, description and picture."""
    index = re.sub(r'(<meta name="description" content=")[^"]+', lambda m: m[1] + escape(TRAP_DESCRIPTION), index, count=1)
    index = index.replace('<main id="app"></main>', f'<main id="app"><h1>Trap of the day</h1><p>{escape(TRAP_DESCRIPTION)}</p></main>', 1)
    head = f"<title>{TRAP_TITLE}</title>"
    if site_url:
        url = site_url + TRAP_FILE
        index = index.replace(f'<link rel="canonical" href="{site_url}">', f'<link rel="canonical" href="{url}">', 1)
        head += "\n  " + preview_tags(TRAP_TITLE, TRAP_DESCRIPTION, url, f"{site_url}static/previews/trap.png", TRAP_ALT)
    return index.replace("<title>HumanChess</title>", head, 1)


COFFEE_FILE = "coffee.html"
COFFEE_URL = "https://ko-fi.com/tommasobersani"


def with_coffee(index: str) -> str:
    """The footer of the app links to the coffee page, which only the exported site has."""
    about = '<a href="#/about">About and privacy</a>'
    return index.replace(about, f'{about} · <a href="{COFFEE_FILE}">Buy me a coffee</a>', 1)


def shell(title: str, description: str, head: str, body: str) -> str:
    """The frame of the pages that need no script."""
    return f'''<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'">
  <meta name="referrer" content="no-referrer">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{escape(title)}</title>
  <meta name="description" content="{escape(description)}">
  {head}
  <link rel="icon" href="static/icons/icon-192.png">
  <link rel="stylesheet" href="static/fonts/fonts.css">
  <link rel="stylesheet" href="static/style.css">
  <style>
    .position {{ max-width: 760px; font-size: 17px; }}
    .position h1 {{ font-size: clamp(28px, 6vw, 42px); line-height: 1.1; margin: 8px 0; }}
    .position h2 {{ font-size: 22px; margin: 32px 0 8px; }}
    .position h3 {{ margin: 18px 0 0; }}
    .position p {{ margin: 6px 0; }}
    .position img {{ display: block; width: 100%; height: auto; border-radius: var(--radius); margin: 18px 0; }}
    .position details {{ margin: 18px 0; }}
    .position summary {{ cursor: pointer; font-weight: 700; min-height: 44px; display: list-item; align-content: center; }}
    .position li {{ margin: 8px 0; }}
  </style>
</head>
<body>
  <header class="topbar"><a class="logo" href="./"><span class="logo-mark">♞</span>{NAME}</a></header>
  <main class="position">
    {body}
  </main>
  <footer class="site-footer"><a href="./#/about">About and privacy</a> · <a href="{COFFEE_FILE}">Buy me a coffee</a> · Not affiliated with Chess.com or Lichess</footer>
</body>
</html>
'''


def coffee_page(site_url: str = "") -> str:
    """A plain page that says what a tip is for and links to Ko-fi. Nothing of Ko-fi is loaded here."""
    title, description = f"Buy me a coffee | {NAME}", f"{NAME} is free. If it helped you, you can buy its author a coffee."
    head = ""
    if site_url:
        url = site_url + COFFEE_FILE
        head = f'<link rel="canonical" href="{url}">\n  ' + preview_tags(title, description, url, f"{site_url}static/previews/home.png", HOME_ALT)
    return shell(title, description, head, f'''<h1>Buy me a coffee</h1>
    <p>{NAME} is free: no ads, no account, nothing locked. One person makes it in their spare time.</p>
    <p>If it helped you find a better move, you can say thanks with a coffee. It is a tip: it unlocks nothing, and everything stays free if you do not.</p>
    <p style="margin: 18px 0"><a class="btn primary" href="{COFFEE_URL}" target="_blank" rel="noopener">Buy me a coffee on Ko-fi ↗</a></p>
    <p class="muted">The payment happens on Ko-fi, through PayPal. This site never sees your name or your card.</p>
    <p>No coffee today? Sending the <a href="{TRAP_FILE}">trap of the day</a> to a friend helps just as much.</p>''')


def position_page(demo: dict, demos: list[dict], site_url: str = "") -> str:
    side = "White" if demo["side"] == "white" else "Black"
    question = f"{side} to move. What would you play?"
    where = f'{demo["opening"]}, {demo["elo_label"].replace(" vs ", " against ")}'
    title = f'{demo["opening"]}: {side} to move, what would you play? | {NAME}'
    description = (f"A real club game position ({where}). Pick your move, then compare the best, "
                   "the simplest and the trickiest one.")
    alt = f"Chess position, {side} to move. FEN: {demo['fen']}"
    image = f"static/previews/{demo['id']}.png"
    head = ""
    if site_url:
        url = site_url + position_file(demo["id"])
        head = f'<link rel="canonical" href="{url}">\n  ' + preview_tags(title, description, url, site_url + image, alt)
    facts, told = demo["advice"]["facts"], demo["advice"]["narration"]
    answers = "".join(
        f"<h3>{label}: {escape(facts[role]['move'])}</h3><p>{escape(told[role])}</p>"
        for role, label in ROLES.items() if facts.get(role) and told.get(role))
    others = "".join(
        f'<li><a href="{position_file(d["id"])}">{escape(d["opening"])}, {"White" if d["side"] == "white" else "Black"} to move</a></li>'
        for d in demos if d["id"] != demo["id"])
    return shell(title, description, head, f'''<h1>{question}</h1>
    <p class="muted">{escape(where)}</p>
    <img src="{image}" width="1200" height="630" alt="{escape(alt)}">
    <details class="card"><summary>Show the three moves</summary>{answers}
      <p class="muted">Evaluations are in pawns, for {side}. Engine: Stockfish. Human replies: estimated with Maia-3.</p></details>
    <p><a class="btn primary" href="./#/demo/{demo["id"]}">Play it out on the board</a></p>
    <h2>More positions</h2>
    <ul>{others}</ul>
    <h2>Now your own games</h2>
    <p>{NAME} reviews your games the same way, free and in your browser: no account, and your games are not uploaded. <a href="./">Review a game</a></p>''')


ARCHIVE_FILE = "traps.html"
FIRST_TRAP_DAY = date(2026, 12, 26)  # trap number 1, as in trap.js
LEVEL = 1500  # as in trap.js
LEVELS = (900, 1200, 1500, 1800, 2100, 2400)
GLYPHS = dict(zip("KQRBNPkqrbnp", "♚♛♜♝♞♟♚♛♜♝♞♟"))


def trap_file(n: int) -> str:
    return f"trap-{n}.html"


def traps_out(traps: list[dict], today: date) -> list[tuple[int, dict]]:
    """The traps everybody has already seen, wherever they live: up to yesterday (UTC), so that nobody's
    trap of the day is spoiled by a page. The list starts over when it ends, as in the app."""
    last = (today - FIRST_TRAP_DAY).days
    return [(n, traps[n - 1]) for n in range(1, min(last, len(traps)) + 1)]


def side_to_move(trap: dict) -> str:
    return "White" if chess.Board(trap["fen"]).turn == chess.WHITE else "Black"


def board_svg(fen: str, label: str) -> str:
    """The position as a small inline picture, from the side to move. No script, no image file."""
    board = chess.Board(fen)
    flip = board.turn == chess.BLACK
    parts = []
    for sq in chess.SQUARES:
        file, rank = chess.square_file(sq), chess.square_rank(sq)
        x, y = (7 - file, rank) if flip else (file, 7 - rank)
        fill = "#b58863" if (file + rank) % 2 == 0 else "#f0d9b5"
        parts.append(f'<rect x="{x * 50}" y="{y * 50}" width="50" height="50" fill="{fill}"/>')
        piece = board.piece_at(sq)
        if piece:
            white = piece.color == chess.WHITE
            parts.append(f'<text x="{x * 50 + 25}" y="{y * 50 + 40}" text-anchor="middle" font-size="40" '
                         f'fill="{"#fff" if white else "#111"}" stroke="{"#111" if white else "#fff"}" '
                         f'stroke-width="{1 if white else 0.6}" paint-order="stroke">{GLYPHS[piece.symbol()]}</text>')
    return (f'<svg class="trap-board" viewBox="0 0 400 400" role="img" aria-label="{escape(label)}" '
            'style="width:100%;max-width:420px;height:auto;display:block;margin:18px 0;border-radius:6px" '
            f'font-family="Segoe UI Symbol, DejaVu Sans, Apple Symbols, sans-serif">{"".join(parts)}</svg>')


def san_after(fen: str, *ucis: str) -> list[str]:
    board = chess.Board(fen)
    out = []
    for uci in ucis:
        move = chess.Move.from_uci(uci)
        out.append(board.san(move))
        board.push(move)
    return out


def trap_entry_page(n: int, trap: dict, out: list[tuple[int, dict]], site_url: str = "") -> str:
    """One page per trap already out: the position and the question, the answer behind a click."""
    side = side_to_move(trap)
    other = "Black" if side == "White" else "White"
    fall = trap["falls"][LEVELS.index(LEVEL)]
    title = f"Chess trap #{n}: {side} to move, can you find it? | {NAME}"
    description = (f"A club-level position where one sound move catches about {fall}% of {LEVEL}-rated players, "
                   "Maia estimates. Can you find it? Free, no account.")
    alt = f"Chess position, {side} to move. FEN: {trap['fen']}"
    head = ""
    if site_url:
        url = site_url + trap_file(n)
        head = f'<link rel="canonical" href="{url}">\n  ' + preview_tags(title, description, url, f"{site_url}static/previews/trap.png", TRAP_ALT)
    mine, bait = san_after(trap["fen"], trap["trap"], trap["bait"])
    right = san_after(trap["fen"], trap["trap"], trap["right"])[1]
    answer = (f'<p>The move is <b>{escape(mine)}</b>. It looks fine, and it is: about {fall}% of '
              f'{LEVEL}-rated players would answer it badly, Maia estimates.</p>'
              f'<p>The tempting reply is <b>{escape(bait)}</b> (Maia estimates {trap["bait_share"]}% would play it). '
              f'It runs into <b>{escape(trap["punish"][0])}</b>, and {other} gives up about {trap["drop"]} points of winning chances. '
              f'The right answer was <b>{escape(right)}</b>.</p>'
              '<p class="muted">Percentages are Maia’s estimates, not counts of real games. Engine: Stockfish.</p>')
    have = {k for k, _ in out}
    near = "".join(f'<a href="{trap_file(m)}">{label}</a> · ' for m, label in ((n - 1, "← Previous trap"), (n + 1, "Next trap →")) if m in have)
    return shell(title, description, head, f'''<h1>Trap #{n}: {side} to move. What would you play?</h1>
    <p class="muted">One sound move here is answered badly by most {LEVEL}-rated players. Find it.</p>
    {board_svg(trap["fen"], alt)}
    <details class="card"><summary>Show the answer</summary>{answer}</details>
    <p><a class="btn primary" href="./#/trap/{n}">Try it on the board</a></p>
    <p>{near}<a href="{ARCHIVE_FILE}">All traps so far</a></p>
    <h2>Now your own games</h2>
    <p>{NAME} reviews your games the same way, free and in your browser: no account, and your games are not uploaded. <a href="./">Review a game</a></p>''')


def archive_page(out: list[tuple[int, dict]], site_url: str = "") -> str:
    title = f"Chess trap archive: positions most players get wrong | {NAME}"
    description = "Every past trap of the day: a club position, a question, and the answer behind a click."
    head = ""
    if site_url:
        url = site_url + ARCHIVE_FILE
        head = f'<link rel="canonical" href="{url}">\n  ' + preview_tags(title, description, url, f"{site_url}static/previews/trap.png", TRAP_ALT)
    items = "".join(f'<li><a href="{trap_file(n)}">Trap #{n}: {side_to_move(t)} to move</a></li>' for n, t in reversed(out))
    return shell(title, description, head, f'''<h1>Trap archive</h1>
    <p>One position a day, the same for everybody. Each page asks what you would play and keeps the answer behind a click.</p>
    <ul>{items}</ul>
    <p><a class="btn primary" href="{TRAP_FILE}">Today’s trap</a></p>''')


def with_archive(index: str) -> str:
    about = f'<a href="{COFFEE_FILE}">Buy me a coffee</a>'
    return index.replace(about, f'<a href="{ARCHIVE_FILE}">Past traps</a> · {about}', 1)


def robots(site_url: str) -> str:
    return f"User-agent: *\nAllow: /\n\nSitemap: {site_url}sitemap.xml\n"


def sitemap(site_url: str, demos: list[dict], trap_numbers: list[int] = ()) -> str:
    pages = ["", TRAP_FILE, COFFEE_FILE, *([ARCHIVE_FILE] if trap_numbers else []), *(trap_file(n) for n in trap_numbers),
             *(position_file(d["id"]) for d in demos)]
    urls = "".join(f"<url><loc>{site_url}{page}</loc></url>" for page in pages)
    return f'<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{urls}</urlset>\n'
