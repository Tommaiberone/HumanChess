# Growth log

One row per weekly run. Rules and outcomes are in REGOLE-COMUNI.md («Registro delle passate» and «Contro le
ripetizioni»).

Starting numbers (anonymous totals, 60 days to 2026-12-18): 20 visitors, 4 uploaded a game, 4 started a review, 2
finished it; 7 reviews failed on the network, all on December 16, before the fix of the 17th; demo positions opened 14
times; 38% on a phone. Samples this small say where to look, not what works.

| Date | Area | Work | Attempt | Outcome | Notes |
|---|---|---|---|---|---|
| 2026-12-18 | discovery | page description for search results, first run of the automatic publishing | 1 | done | local session: does not count as the area of a weekly run; the preview image is still missing |
| 2026-12-22 | discovery | a picture when the link is shared, one page per demo position, robots.txt and sitemap | 1 | done | asked for by the user, a day early. Hypothesis: a link with a position and a question gets opened; a bare link does not. No new counter (its list needs a person): judge by `open.demo` and by what Google lists. The Python tests ran here without PyTorch (not reachable); the publishing runs them all |
| 2026-12-23 | sharing | a challenge link for your own key moment: friend sees the position, picks a move, then sees best, simplest, trickiest | 1 | done | Hypothesis: a friend who gets a position and a question opens it; a bare site link is ignored. No new counter (its list needs a person): judge by arrivals attributed to the `challenge` origin if it shows in the existing origin counter, and by `open.demo`/`pgn.ok` after. New numbers are not reachable from here. Checked here: JS tests, Python tests, export, quick browser check and a phone-size drag on the challenge page; the share button inside a real review was not run (no Maia model here). The `challenge` origin name needs a person (`infra/app` stats_campaigns) |
| 2026-12-26 | content | trap of the day, next to the reviews: one position for everybody, three tries to find the good move most 1500s answer badly, a result to share without spoilers | 1 | done | session with the user, who gave Claude the direction. Hypothesis: a review asks for a game, 26 MB and a minute; a position with a score to compare asks for nothing, so it is finished and sent. Judge after the first 200 visitors: finish 1 in 3, share 1 in 10 (chosen by us), or change the game before looking for more people. Counters `trap.*` and the `trap` and `challenge` link names count only after `scripts/deploy_app.sh`. 93 traps, to 2027-03-28 |
| 2026-12-26 | content | coffee page (`coffee.html`), linked from the footer | 1 | done | session with the user, who asked for it on all his sites. Links to Ko-fi and loads nothing from it; opening it from the app is counted as `coffee` once the counters function is deployed |
| 2026-12-30 | discovery | one page per trap of the day already out (`trap-N.html`, board drawn in the page, answer hidden), an archive page, in the sitemap | 1 | started | Hypothesis: search and link previews only see real files; each trap page is a different position with a question, so it can be found and shared. Judge by what Google lists after a few weeks and by `trap.*` counters; no new counter. No fresh numbers reachable from here |
