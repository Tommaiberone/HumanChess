# HumanChess

@REGOLE-COMUNI.md

Free chess game review at https://humanchess.app/: for each critical position, the best, the simplest and the
trickiest move. The analysis runs in the visitor's browser. This repository is public (AGPL-3.0): no private links,
real usernames or personal data in any file.

## Package manager: pnpm, never npm

Always use `pnpm` for the JavaScript side (`pnpm install`, `pnpm run build`, `pnpm test`), never `npm` or `npx`. The
lockfile is `pnpm-lock.yaml`; build scripts are allowed in `pnpm-workspace.yaml` (`allowBuilds`).

## Commands

- Single check, before every commit and in the automatic publishing: `bash scripts/controlla.sh` (Python tests, the
  JavaScript port against the Python fixtures, build, export, home page and examples in a real browser).
- Also after a frontend change: `node web-tests/stats.mjs` (what the anonymous counters send) and `pnpm run fit` for
  anything that shows on a phone.

## After every change (session with the user)

As REGOLE-COMUNI says: commit on `main` and push. A push that touches `src/smartchess/**` publishes the site by itself
(`.github/workflows/deploy.yml`).

- Only `scripts/deploy.sh` can change the engines, the Maia model and anything in `infra/`. `git pull` first, then
  `bash scripts/deploy.sh plan`; if the plan touches only what the change justifies, `bash scripts/deploy.sh apply`,
  otherwise stop and ask.
- The explanation proxy and the counters Lambda live in `infra/app`: when `src/smartchess/web/*_lambda.py` or
  `infra/app/` changed, `bash scripts/deploy_app.sh plan` and `apply` the same way, then `scripts/deploy.sh` again so
  the site gets its URLs.

## Counters and privacy

- The counters have a closed list in `src/smartchess/web/stats_lambda.py`: a new `track('...')` in the frontend needs
  its name there (a test checks it), and the About page's privacy text must stay true.
- Read the numbers with `uv run --no-project --with boto3 python scripts/stats.py`.
- Two sister sites, Manovra and Job Radar, use the same function: their lists are `OTHER_SITES` in the same file, their
  origins `stats_sites` in `infra/app`, their numbers `scripts/stats.py --site manovra` or `--site jobradar`.

## Trap of the day

- `static/traps.json` is the list, in order: trap 1 is 2026-12-26, one a day by the visitor's calendar, then it starts
  over. Never reorder or remove what has already come out: append with `scripts/make_traps.py merge`.
- New candidates come from the `traps` workflow (Maia against itself, then Stockfish), which leaves them on a
  `found-traps/*` branch. Keep only the good ones and check them again with a deeper engine before adding them.
- The percentages are Maia's estimates: every text must say so.

## Where things are

- Weekly run log: docs/growth-log.md (in English).

## Weekly run areas

sharing, discovery (search engines, link previews), first minute (understand and try at once), reliability (failing
or slow reviews, phones), content (demo positions, explanations).

## Protected

Besides what REGOLE-COMUNI lists, only a person changes `infra/`, `LICENSE`, `package.json`, `pnpm-lock.yaml`,
`pnpm-workspace.yaml`, `pyproject.toml`, `uv.lock`, the build and deploy scripts and the `*_lambda.py` files.

## Exceptions to REGOLE-COMUNI

- Site texts and this repository's documents are in English, simple and honest: no promise the site does not keep.
- Respect the Stockfish and Maia attributions; never suggest a link with Chess.com or Lichess.
