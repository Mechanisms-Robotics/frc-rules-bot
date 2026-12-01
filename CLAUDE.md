# frc-rules-bot (RulesBot)

A Slack bot that answers FIRST Robotics Competition (FRC) rules questions from the
season's Game Manual and Team Updates, with cited sources. It is a port of best-bot
(`~/Projects/best-bot`) plus multi-season support. See [README.md](./README.md) for
architecture and operational details, or [STUDENTS.md](./STUDENTS.md) for a plain-English
explanation of the project.

## Conventions

- **Commits use [Conventional Commits](https://www.conventionalcommits.org/) (semantic commits)** —
  e.g. `feat:`, `fix:`, `chore:`, `docs:`, `refactor:`, `test:`. Apply this to every commit in
  this repo, not just feature work.
- **Before every commit, verify no secrets are being committed** — review the actual diff of
  everything staged (not just filenames) for API keys (Anthropic, Voyage, Slack), tokens, or
  `.env` contents, even in files that look innocuous. This matters especially here since
  `functions/` and `ingest/` both read secrets locally via `.env` / `.secret.local` (see their
  `.env.example` files), and `functions/.runtimeconfig.json` from the pre-migration bot may
  still hold live credentials — never let any of these or a copy-pasted key make it into a commit.
- **Before every commit that changes the architecture** (new/changed pipeline stages,
  data flow, storage/retrieval approach, model choice, season handling, or any other design
  decision documented in `STUDENTS.md`), update `STUDENTS.md` in the same commit. It's the
  plain-English explanation for team members new to programming, and it goes stale
  silently if it's not kept in lockstep with the actual system — a routine code change
  doesn't need it touched, but anything that would also warrant a README architecture
  update does.
- **Stay aligned with best-bot.** Differences from best-bot should trace to FRC wording or the
  season work. Model IDs, SDK version, and the Node version are bumped in both repos together.
  The duplicated `search.ts` / `types.ts` in `ingest/` and `functions/` are intentional (as in
  best-bot); change both copies together.

## Architecture in brief

- **`ingest/`** (offline CLI, not deployed): PDFs in `ingest/documents/` (gitignored) plus
  metadata in `ingest/documents.json` → text extraction, vision descriptions of low-text pages,
  chunking, Voyage embeddings → `functions/src/data/` (committed: `chunks.json`,
  `embeddings.f32`, `index-meta.json`, `pages/*.png`).
- **`functions/`** (Firebase Cloud Function `slackEvents`): verifies Slack signatures, fetches
  thread history, runs the **season planner** (`generation/planQuery.ts`, Haiku) to pick
  seasons and rewrite the question into a standalone query in the manual's terms, searches the
  in-memory index filtered to those seasons (`retrieval/search.ts`), and answers with Claude
  (`generation/answerQuestion.ts`) using validated citations.
- **Seasons:** every document and chunk carries `season` / `gameName`. The current season is the
  newest indexed one (`index-meta.json` → `seasons[0]`), not a config value. Precedence
  (`precedenceRank`, then `effectiveDate`) applies only within a season: Game Manual rank `0`,
  Team Update N rank `100 + N`.

## Commands

`ingest/` (needs `ANTHROPIC_API_KEY` and `VOYAGE_API_KEY` in `ingest/.env`, and poppler's
`pdftoppm`):
- `npm run build-index` — rebuild `functions/src/data/` (billed: Voyage + Sonnet vision)
- `npm run query -- [--season 2026] "question"` — show top retrieval results
- `npm run eval` — golden-set retrieval regression check (must stay ≥ 80%)
- `npm run typecheck`

`functions/` (secrets in `functions/.secret.local`):
- `npm run test-answer` / `npm run test-answer -- "question"` — end-to-end answers incl. planner checks (billed)
- `npm run typecheck`, `npm run build`, `npm run deploy`, `npm run logs`

There is no unit test framework (matching best-bot); `eval` and `test-answer` are the checks.
Node 22 (`functions/.nvmrc`, `engines.node`).
