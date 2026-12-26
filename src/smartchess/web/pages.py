"""The pages of the public site that search engines and link previews can read: the app keeps its
routes after the `#`, which neither ever sees. One page per demo position asks what the visitor
would play and hides the answer; the pictures come from scripts/make_previews.mjs."""

from __future__ import annotations

import re
from html import escape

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


def robots(site_url: str) -> str:
    return f"User-agent: *\nAllow: /\n\nSitemap: {site_url}sitemap.xml\n"


def sitemap(site_url: str, demos: list[dict]) -> str:
    urls = "".join(f"<url><loc>{site_url}{page}</loc></url>" for page in ["", TRAP_FILE, COFFEE_FILE, *(position_file(d["id"]) for d in demos)])
    return f'<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{urls}</urlset>\n'
