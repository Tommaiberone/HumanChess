import json
import re
from pathlib import Path

import pytest

from smartchess.web.pages import coffee_page, home_page, position_file, position_page, robots, sitemap, trap_page, with_coffee

SITE = "https://site.example/"
STATIC = Path(__file__).parents[1] / "src/smartchess/web/static"
DEMOS = json.loads((STATIC / "demos.json").read_text(encoding="utf-8"))


def meta(html, name):
    return re.search(rf'<meta (?:property|name)="{name}" content="([^"]*)">', html)[1]


def picture_size(path):
    data = path.read_bytes()
    return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")


@pytest.mark.parametrize("demo", DEMOS, ids=lambda d: d["id"])
def test_every_position_has_a_page_with_its_own_picture(demo):
    html = position_page(demo, DEMOS, SITE)
    image = meta(html, "og:image")
    assert image == f"{SITE}static/previews/{demo['id']}.png"
    assert picture_size(STATIC / "previews" / f"{demo['id']}.png") == (1200, 630)
    assert f'<link rel="canonical" href="{SITE}{position_file(demo["id"])}">' in html
    assert f'href="./#/demo/{demo["id"]}"' in html
    for other in DEMOS:
        assert (f'href="{position_file(other["id"])}"' in html) == (other is not demo)


@pytest.mark.parametrize("demo", DEMOS, ids=lambda d: d["id"])
def test_the_question_does_not_give_the_answer_away(demo):
    html = position_page(demo, DEMOS, SITE)
    before, answers = html.split("<details", 1)
    moves = {demo["advice"]["facts"][role]["move"] for role in ("best", "simple", "tricky")}
    for move in moves:
        assert move not in before
        assert move in answers


def test_the_titles_are_all_different():
    pages = [position_page(d, DEMOS, SITE) for d in DEMOS]
    assert len({meta(p, "og:title") for p in pages}) == len(DEMOS)


def test_the_home_page_has_a_preview_only_with_an_address():
    index = (STATIC / "index.html").read_text(encoding="utf-8")
    public = home_page(index, DEMOS, SITE)
    assert picture_size(STATIC / "previews/home.png") == (1200, 630)
    assert meta(public, "og:image") == f"{SITE}static/previews/home.png"
    assert meta(public, "og:description") == meta(public, "description")
    assert f'href="{position_file(DEMOS[0]["id"])}"' in public
    assert "og:image" not in home_page(index, DEMOS, "")


def test_search_engines_find_every_page():
    listed = re.findall(r"<loc>([^<]+)</loc>", sitemap(SITE, DEMOS))
    assert listed == [SITE, f"{SITE}trap.html", f"{SITE}coffee.html", *(SITE + position_file(d["id"]) for d in DEMOS)]
    assert f"Sitemap: {SITE}sitemap.xml" in robots(SITE)


def test_the_trap_of_the_day_is_the_app_with_its_own_preview():
    index = (STATIC / "index.html").read_text(encoding="utf-8").replace(
        "<title>", f'<link rel="canonical" href="{SITE}">\n  <title>', 1)
    page = trap_page(index, SITE)
    assert picture_size(STATIC / "previews/trap.png") == (1200, 630)
    assert meta(page, "og:image") == f"{SITE}static/previews/trap.png"
    assert meta(page, "og:description") == meta(page, "description") != meta(home_page(index, DEMOS, SITE), "description")
    assert f'<link rel="canonical" href="{SITE}trap.html">' in page and f'href="{SITE}"' not in page
    assert '/static/app.js"></script>' in page
    assert "og:image" not in trap_page(index, "")


def test_the_coffee_page_links_to_ko_fi_and_loads_nothing_from_it():
    page = coffee_page(SITE)
    assert 'href="https://ko-fi.com/tommasobersani" target="_blank" rel="noopener"' in page
    assert "<script" not in page and 'src="http' not in page
    assert "unlocks nothing" in page
    assert f'<link rel="canonical" href="{SITE}coffee.html">' in page


def test_the_footer_of_the_app_links_to_the_coffee_page_once():
    index = (STATIC / "index.html").read_text(encoding="utf-8")
    assert "coffee.html" not in index  # only the exported site has the page
    assert home_page(with_coffee(index), DEMOS, SITE).count('href="coffee.html"') == 1
    assert trap_page(with_coffee(index), SITE).count('href="coffee.html"') == 1


TRAPS = json.loads((STATIC / "traps.json").read_text(encoding="utf-8"))


def test_a_trap_page_exists_only_for_traps_everybody_has_seen():
    from datetime import date
    from smartchess.web.pages import traps_out
    assert traps_out(TRAPS, date(2026, 12, 26)) == []  # today's trap is not spoiled
    assert [n for n, _ in traps_out(TRAPS, date(2026, 12, 30))] == [1, 2, 3, 4]
    assert len(traps_out(TRAPS, date(2030, 1, 1))) == len(TRAPS)  # the list starts over in the app, not here


def test_trap_pages_ask_first_and_are_all_different():
    from datetime import date
    from smartchess.web.pages import archive_page, trap_entry_page, trap_file, traps_out
    out = traps_out(TRAPS, date(2027, 3, 1))
    pages = {n: trap_entry_page(n, t, out, SITE) for n, t in out}
    assert len({meta(p, "og:title") for p in pages.values()}) == len(out)
    for n, t in out:
        html = pages[n]
        assert f'<link rel="canonical" href="{SITE}{trap_file(n)}">' in html
        assert f'href="./#/trap/{n}"' in html
        before, answer = html.split("<details", 1)
        assert "estimate" in answer and html.count("<svg") == 1
        assert "Maia estimates" in meta(html, "description")
        assert "<b>" not in before
    archive = archive_page(out, SITE)
    assert all(trap_file(n) in archive for n, _ in out)
    listed = re.findall(r"<loc>([^<]+)</loc>", sitemap(SITE, DEMOS, [n for n, _ in out]))
    assert all(f"{SITE}{trap_file(n)}" in listed for n, _ in out) and f"{SITE}traps.html" in listed
