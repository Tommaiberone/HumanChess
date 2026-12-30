"""The public site: a static folder that needs no backend.

index.html carries <meta name="smartchess-mode" content="browser">, so the frontend
fetches games from Chess.com or Lichess itself and runs Stockfish and Maia in the
visitor's browser (static/dist, built by `pnpm run build`). Curated interactive demo
situations ship in static/demos.json, completely separate from the visitor's own games.
"""

from __future__ import annotations

import hashlib
import json
import shutil
from datetime import datetime, timezone
from pathlib import Path

from .pages import (ARCHIVE_FILE, COFFEE_FILE, TRAP_FILE, archive_page, coffee_page, home_page, position_file, position_page,
                    robots, sitemap, trap_entry_page, trap_file, trap_page, traps_out, with_archive, with_coffee)
from .service import STATIC_DIR

MODE_META = '<meta name="smartchess-mode" content="browser">'
# Scripts, workers, fonts and styles only from this site; the page may fetch games from
# Chess.com and Lichess and, if configured, ask the explanation proxy (llm_lambda.py) and
# report anonymous counters (stats_lambda.py).
# 'wasm-unsafe-eval' lets WebAssembly compile.


def head_meta(llm_url: str = "", build: str = "", stats_url: str = "", site_url: str = "") -> str:
    """The <head> tags of the public index: mode, CSP, referrer, the build, and the explanation proxy, counters and main address if any."""
    connect = "'self' https://api.chess.com https://lichess.org"
    extra = ""
    if llm_url:
        connect += " " + llm_url.rstrip("/")
        extra = f'\n  <meta name="smartchess-llm" content="{llm_url}">'
    if stats_url:
        connect += " " + stats_url.rstrip("/")
        extra += f'\n  <meta name="smartchess-stats" content="{stats_url}">'
    if build:
        extra += f'\n  <meta name="smartchess-build" content="{build}">'
    if site_url:  # the site answers on more than one address: search engines should list this one
        extra += f'\n  <link rel="canonical" href="{site_url}">'
    csp = (
        f"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; "
        f"img-src 'self' data:; font-src 'self'; connect-src {connect}; "
        "worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'"
    )
    return f'''{MODE_META}{extra}
  <meta http-equiv="Content-Security-Policy" content="{csp}">
  <meta name="referrer" content="no-referrer">'''


def demos(static_dir: Path = STATIC_DIR) -> list[dict]:
    path = static_dir / "demos.json"
    if not path.exists():
        return []
    return json.loads(path.read_text(encoding="utf-8"))


def export_site(out: Path, data: Path | None = None, llm_url: str = "", stats_url: str = "",
                site_url: str = "", today=None) -> list[str]:
    """Write the site to `out` and return the ids of its demo situations."""
    if not (STATIC_DIR / "dist" / "backend.js").exists():
        raise SystemExit("The browser bundles are missing: run `pnpm install && pnpm run build` first")
    if out.exists():
        shutil.rmtree(out)
    shutil.copytree(STATIC_DIR, out / "static", ignore=shutil.ignore_patterns("login.html", "login.js", "index.html"))
    shown = demos(STATIC_DIR)

    today = today or datetime.now(timezone.utc).date()
    traps = json.loads((STATIC_DIR / "traps.json").read_text(encoding="utf-8"))
    past = traps_out(traps, today)  # a page for each trap everybody has already seen
    index = with_coffee((STATIC_DIR / "index.html").read_text(encoding="utf-8"))
    if past:
        index = with_archive(index)
    meta = head_meta(llm_url, build_id(out / "static", index), stats_url, site_url)
    index = index.replace('<meta charset="utf-8">', f'<meta charset="utf-8">\n  {meta}', 1)
    (out / "index.html").write_text(home_page(index, shown, site_url), encoding="utf-8")
    (out / TRAP_FILE).write_text(trap_page(index, site_url), encoding="utf-8")
    (out / COFFEE_FILE).write_text(coffee_page(site_url), encoding="utf-8")
    for demo in shown:
        (out / position_file(demo["id"])).write_text(position_page(demo, shown, site_url), encoding="utf-8")
    for n, trap in past:
        (out / trap_file(n)).write_text(trap_entry_page(n, trap, past, site_url), encoding="utf-8")
    if past:
        (out / ARCHIVE_FILE).write_text(archive_page(past, site_url), encoding="utf-8")
    if site_url:
        (out / "robots.txt").write_text(robots(site_url), encoding="utf-8")
        (out / "sitemap.xml").write_text(sitemap(site_url, shown, [n for n, _ in past]), encoding="utf-8")
    (out / ".nojekyll").write_text("", encoding="utf-8")  # GitHub Pages: serve every file as it is
    return [d.get("id", "") for d in shown]


def build_id(static: Path, index: str) -> str:
    """A fingerprint of the page and its code: an open tab compares it with the live one
    to know the site was deployed since (app.js), and the footer shows it."""
    digest = hashlib.sha256(index.encode())
    for path in sorted(static.rglob("*")):
        if path.suffix in {".js", ".css", ".json", ".webmanifest"}:
            digest.update(path.relative_to(static).as_posix().encode())
            digest.update(path.read_bytes())
    return digest.hexdigest()[:8]
