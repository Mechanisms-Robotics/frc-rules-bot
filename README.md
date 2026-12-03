# frc-rules-bot (RulesBot)

A Slack bot that answers FIRST Robotics Competition (FRC) rules questions by searching the
season's Game Manual and Team Updates and citing sources. It uses the same architecture
as best-bot (the team's BEST Robotics bot) and adds support for multiple seasons. See
[STUDENTS.md](./STUDENTS.md) for a plain-English explanation of what this is and how it
works, aimed at team members new to programming.

## Architecture

```
OFFLINE (run locally, once per season or when a Team Update comes out)
  documents/*.pdf ─┐
                    ├─▶ ingest/ CLI ─▶ chunks.json + embeddings.f32 + page images
  documents.json ──┘      │                (bundled into the deployed function)
  (per-doc metadata:       │
   season, game name,      └─▶ golden-qa.json eval ─▶ pass/fail before deploy
   category, effective
   date, precedence rank)

ONLINE (Firebase Cloud Function, one process per cold start)
  Slack app_mention ─▶ fetch thread history (conversations.replies, budgeted)
                     ─▶ season planner (Claude Haiku): which seasons is this about? +
                        standalone search query in the manual's own terms
                     ─▶ none of those seasons indexed? → "I don't have the 2024 FRC
                        documents indexed yet" (no answer call)
                     ─▶ embed search query (Voyage) ─▶ cosine search over in-memory index,
                        filtered to the planned seasons (older seasons down-weighted)
                     ─▶ similarity floor gate: nothing relevant? → "not found in the
                        documents" (no answer call, no hallucination risk)
                     ─▶ Claude (Haiku-tier) with labeled, season- and precedence-annotated
                        excerpts + conversation turns ─▶ structured
                        {answer, citations[], foundInDocuments}
                     ─▶ format Slack reply: answer (+ missing-season note) + "Sources:" list
                        (+ page image attachment when the citation is diagram/table-derived)
```

**Key design decisions**, for anyone wondering why this doesn't look like a typical RAG
app:
- **No vector database.** One season of FRC documents is about 400–550 chunks, and three seasons
  would still be under ~2,000. Brute-force cosine similarity over that is comfortably under 10ms
  in Node (see `functions/src/retrieval/search.ts`). A vector DB service would add cost, an
  account to manage, and a second thing that can drift out of sync with the deployed code, for
  no benefit at this scale. The embeddings are just a binary file committed to git and loaded
  into memory once per Cloud Function cold start.
- **No conversation database.** Thread follow-ups are handled by re-fetching Slack
  thread history (`conversations.replies`) on each request instead of persisting
  conversation state anywhere.
- **Every question costs one small planner call.** Unlike best-bot, where an irrelevant
  question costs no LLM call at all, the season planner (`functions/src/generation/planQuery.ts`)
  has to run *before* retrieval to know which seasons to search, so every question makes one
  Haiku call (a fraction of a cent, about 0.5–1s). The similarity gate still skips the larger
  answer call when nothing relevant is found. The planner also rewrites thread follow-ups into
  standalone queries and translates user wording into the manual's terms (it's given the
  indexed rule codes and titles), replacing best-bot's "prepend the previous question to short
  follow-ups" heuristic.
- **Seasons are data.** Each document has a `season` and `gameName`. The current season is the
  newest one in the index (`index-meta.json` → `seasons[0]`), so indexing 2027 documents makes
  2027 current with no code change. Questions are about the current season unless they name
  another year or game ("last year", "in REEFSCAPE"); comparisons search both seasons. Older
  seasons are down-weighted (`SEASON_DECAY = 0.85` per year) with a minimum of
  `MIN_PER_SEASON = 2` excerpts each when several seasons are searched. If a question asks
  about a season that isn't indexed, the bot says so instead of answering from the current
  season.
- **Precedence is data, not prompt prose, and only applies within a season.** Each document
  carries a `precedenceRank` and `effectiveDate` in `ingest/documents.json`; excerpts are
  labeled with season, rank, and date when handed to Claude, and the system prompt says higher
  rank (then later date) wins on conflict **between excerpts from the same season**. Excerpts
  from different seasons describe different games and never override each other (otherwise a
  2024 Team Update would "beat" the 2026 Game Manual). Convention: Game Manual rank `0`, Team
  Update N rank `100 + N` (e.g. Team Update 07 → `107`). Ordering by date alone would give the
  same result; the explicit number makes excerpt labels easier to read and still works if two
  updates ever share a date.
- **Blue boxes are marked as guidance, not rules.** FRC manuals put warnings, notes, examples,
  the reasoning behind a rule, and suggested "best practices" in light-blue boxes, and say
  they "do not carry the weight of the actual rule" (the rule wins on conflict). Plain text
  extraction loses the boxes, so ingestion renders each page at low resolution and flags
  text lines that sit on a light-blue background (`ingest/src/extractText.ts`). Each chunk
  wraps that text in `[Blue box: guidance, not rule text]` … `[End blue box]`, and the answer
  prompt tells Claude to base requirements on rule text only and to label anything from a
  blue box as guidance. The PDF's accessibility tags were tried first and rejected: they
  mislabeled "Violation:" lines, rule sub-items, and table cells, and missed boxes that don't
  follow a rule.
- **Haiku-tier model.** Answering is grounded synthesis over ~10 short excerpts, well
  within a small model's competence, at low cost/latency for a low-volume bot (see
  `ANSWER_MODEL` in `functions/src/generation/answerQuestion.ts`). Bump to a Sonnet-tier
  model there if `npm run eval`/`npm run test-answer` show accuracy gaps. Model IDs and the
  `@anthropic-ai/sdk` version deliberately match best-bot; both repos get upgraded together.
- **Cost:** Firebase's free tier covers hosting (the project must be on the Blaze plan for
  Secret Manager); Claude + Voyage usage at this query volume runs roughly $1–5/month total.

## Layout

- `ingest/` — offline CLI that turns PDFs in `ingest/documents/` into a searchable
  index (`functions/src/data/`). Run this locally whenever documents change; it is
  not deployed. Source PDFs are gitignored (large binaries) — download them into
  `ingest/documents/` locally (see [Document sources](#document-sources)) and make sure each
  has an entry in `ingest/documents.json` before running `npm run build-index`.
- `functions/` — the deployed Firebase Cloud Function. Handles Slack's Events API
  directly (signature verification + event dispatch, no Slack framework), plans the query,
  retrieves relevant document excerpts, and answers questions with Claude, replying in-thread
  with citations.

See [PROJECT_STRUCTURE.md](./PROJECT_STRUCTURE.md) for the full file tree.

## Ingestion

Prerequisites: Node 22 and poppler (`pdftoppm`, used to render pages for blue-box detection
and low-text pages for vision descriptions).

```
cd ingest
npm install
cp .env.example .env                 # then fill in ANTHROPIC_API_KEY and VOYAGE_API_KEY (local only, gitignored)
npm run build-index                  # writes functions/src/data/{chunks.json,embeddings.f32,index-meta.json,pages/}
npm run query -- "your question"     # sanity-check retrieval (all indexed seasons)
npm run query -- --season 2026 "..." # restrict to one season (repeatable)
npm run eval                         # run the golden Q&A retrieval regression check
```

`build-index` calls Voyage for embeddings and Claude Sonnet for vision descriptions of
pages with under 400 characters of extractable text (or pages listed in a document's
`visionPageOverride.include`). Every build re-describes every document, so cost grows with
the number of manuals: about $1.10 per manual (measured December 2026, mostly the Sonnet
vision descriptions), so about $3.30 for the three indexed now.

Blue-box detection costs nothing extra but is worth a glance after each build when a new
manual is added: in the 2024–2026 manuals about a quarter of all text lines are in blue
boxes and no rule statement (`R103 *ROBOT weight limit…`) ever is. FIRST changed the shade
between seasons (`#c5e5f1` in 2024, `#abd8e7` in 2025–2026), so detection matches any light
blue rather than one color; if a future manual shows almost no blue-box lines, check its box
color against `isBlueBoxBackground` in `ingest/src/extractText.ts`.

`ingest/golden-qa.json` is the accuracy safety net: hand-written real questions,
each with the document/page they should retrieve from and (loosely) expected answer
content. `npm run eval` checks that the expected doc/page actually shows up in the
top-K results for each one (searching each question's `seasons`, default the current
season), and fails below 80%. This is what catches retrieval regressions when chunk size,
overlap, or the similarity threshold changes, or when new documents shift things around.
Run it after every `build-index`, before deploying. The set has 35 retrieval questions:
24 for 2026 (robot, game, and arena rules, vision-described tables, five rules that a Team
Update changed, and two whose answer exists only in a blue box), 5 each for 2025 and 2024,
and one 2026 question searched across all seasons to check that older seasons don't crowd
out the current one. It also has 4 end-to-end cases that only `test-answer` runs (planner
season checks, including an unindexed season, and an out-of-scope question).

### Adding documents: a new Team Update or a new season

1. Download the PDF(s) into `ingest/documents/` (gitignored — large binaries don't belong
   in git history). Name them `YYYYGameManual.pdf` / `YYYY-TeamUpdateNN.pdf`.
2. Add an entry to `ingest/documents.json` for each file:

   ```jsonc
   {
     "id": "2026-tu-07",
     "filename": "2026-TeamUpdate07.pdf",
     "title": "2026 REBUILT Team Update 07",   // include the year: it shows in Sources: lines
     "category": "team_update",                // game_manual | team_update
     "effectiveDate": "2026-02-03",            // from the update's footer
     "precedenceRank": 107,                    // Game Manual 0; Team Update N → 100 + N
     "season": 2026,
     "gameName": "REBUILT",
     "visionPageOverride": { "include": [], "exclude": [] }   // optional
   }
   ```

   `build-index` refuses documents missing `season` or `gameName`. For a new season, also
   add the game to `KNOWN_GAMES` in `functions/src/generation/planQuery.ts` if it isn't
   there (indexed seasons are merged in automatically, so this only matters for naming
   seasons that aren't indexed).
3. `npm run build-index` (regenerates `functions/src/data/*`). Skim the vision output for
   diagram-heavy pages: add them to `visionPageOverride.include` if the 400-character rule
   missed them, or to `exclude` for boilerplate pages. A good starting list is every page that
   *defines* a figure or table, i.e. has a caption like `Figure 8-1 ROBOT PERIMETER example`
   rather than a reference like "see Figure 8-1" (2026: 64 pages, 2025: 62, 2024: 56),
   minus the Section 1 portrait photos (Figures 1-1 and 1-2).
   Each described page gets a PNG in `functions/src/data/pages/`. Once the index is written,
   `build-index` deletes any PNG it didn't write in that run, since the bot attaches any
   `{docId}-p{page}.png` that exists and a leftover image would get attached to the wrong
   citation after pages are renumbered. Descriptions vary a little between runs (a borderline
   page may or may not be described), so re-run `eval` after every rebuild, even when no
   documents changed.
4. `npm run eval` — fix any regressions before moving on. For a new season, add golden
   questions for it (with `seasons`) and cross-season ones; retune `SEASON_DECAY` /
   `MIN_PER_SEASON` in **both** `search.ts` copies if needed.
5. Commit `ingest/documents.json` and the regenerated `functions/src/data/*` files (they're
   committed, not gitignored, so changes are diffable).
6. Deploy (see [Deployment](#deployment)).

**During a season vs. after it.** FIRST publishes the Kickoff manual (V0), then Team Updates
through the season, and periodically re-publishes the manual at the same URL with the updates
folded in (its page footers say e.g. `Version: TU22`).
- **While a season is running,** index the Kickoff manual (rank `0`) plus each Team Update as
  its own document (rank `100 + N`). New updates are then a metadata edit, and the
  precedence rule picks the latest version of each rule.
- **Once the season is over,** replace all of that with the final revised manual alone. It's
  the official end-of-season rulebook in one document that anyone can download. This is what
  the 2026 index does (`Version: TU22`, effective 2026-04-21).
- **Never mix** a revised manual with the Team Updates it already includes: the index would
  hold two versions of the same rule, and the Team Update's higher rank would make the older
  one win if a later update changed it again.

**Splitting a combined Team Update PDF.** FIRST also publishes all of a season's Team
Updates as one combined PDF, newest first. Each update should be indexed as its own
document (its own rank and date), so split it:

1. Map each page to its update. Every page has a footer
   `Team Update NN    <Month D, YYYY>    k of n`:
   ```
   for p in $(seq 1 N); do
     pdftotext -layout -f $p -l $p combined.pdf - \
       | grep -E 'Team Update [0-9]+ +[A-Z][a-z]+ [0-9]+, [0-9]{4} +[0-9]+ of [0-9]+'
   done
   ```
2. Split with **qpdf**, not poppler's `pdfseparate`/`pdfunite`. The 2026 combined file has
   a damaged xref table; poppler's output pulls in the broken references, while qpdf
   rebuilds clean files:
   ```
   qpdf combined.pdf --pages . A-B -- 2026-TeamUpdateNN.pdf   # exit code 3 = warnings only, OK
   ```
3. Check: the parts' page counts add up to the original's, and `pdftotext` of the parts,
   joined in order, matches `pdftotext` of the original (whitespace-normalized).

Do this in a scratch directory and copy only the split files into `ingest/documents/`,
so the combined file isn't indexed twice. FIRST keeps adding to the combined file all
season, so re-map its pages every time you download it.

### Document sources

The PDFs are not in git, so anyone rebuilding the index needs to download them:

| Documents | `ingest/documents/` files | Source |
|---|---|---|
| 2026 REBUILT Game Manual, final (`Version: TU22`, 166 pages) | `2026GameManual.pdf` | <https://firstfrc.blob.core.windows.net/frc2026/Manual/2026GameManual.pdf> |
| 2025 REEFSCAPE Game Manual, final (V13, 164 pages) | `2025GameManual.pdf` | <https://firstfrc.blob.core.windows.net/frc2025/Manual/2025GameManual.pdf> |
| 2024 CRESCENDO Game Manual, final (V13, 153 pages) | `2024GameManual.pdf` | <https://firstfrc.blob.core.windows.net/frc2024/Manual/2024GameManual.pdf> |

Checked 2026-12-01/03: the 2026 URL serves the TU22 revision (last modified 2026-05-07), and
the 2025 and 2024 URLs serve files byte-identical to the indexed V13 copies. The 2024 and
2025 footers show a version per section (the last revision that changed it), so a manual's
version is the highest one on any page. If the file you download is a different version, the golden page numbers and the vision
page list in `documents.json` may no longer line up. For reference, the 2026 Team Updates
are at `https://firstfrc.blob.core.windows.net/frc2026/Manual/TeamUpdates/` (the combined
file is `REBUILT_TeamUpdate-Combined.pdf`, single updates `REBUILT_TeamUpdateNN.pdf`); they
aren't indexed, since the final manual includes them. Future seasons follow the same
`frcYYYY` pattern; confirm the links on FIRST's site when a season starts.

## Answer generation (local testing)

```
cd functions
npm install
# ANTHROPIC_API_KEY / VOYAGE_API_KEY / SLACK_BOT_TOKEN / SLACK_SIGNING_SECRET go in
# functions/.secret.local (gitignored) -- matches Firebase's own local-secrets
# convention, since production values live in Firebase Secret Manager, not a
# deployed .env file. See functions/.env.example for the variable names.
npm run test-answer                              # runs the full golden-qa.json set
npm run test-answer -- "your question here"      # answer one ad hoc question
```

Each run makes two Haiku calls per question (planner + answer). For golden questions,
`test-answer` also checks the planner: `expectedSeasons` must match the seasons it chose
(searched plus missing), `expectNotIndexed` questions must get the "don't have those
documents" reply, and `history` lets a question run as a thread follow-up. It exits 1
on any such failure. Read the answers themselves too: citations present, Team Update
precedence respected, no short or degenerate answers.

## Slack app

`slack-app-manifest.json` (repo root) defines the app (**RulesBot**), its scopes, and event
subscriptions. The team's existing RulesBot app (which served the earlier Gemini-based bot)
is reused: apply this manifest in its **App Manifest** editor at
[api.slack.com/apps](https://api.slack.com/apps). For a fresh workspace, use **Create New
App** → **From an app manifest** instead. Its request URL must point at the deployed function
(`https://us-central1-frc-bot-bb1cc.cloudfunctions.net/slackEvents`), and Slack verifies it
when the manifest is saved, so deploy the function first. If you update the
manifest on an already-installed app (e.g. adding a scope), Slack requires reinstalling the
app to the workspace before the new scope takes effect — editing the manifest alone isn't
enough.

**Gotcha: re-applying the manifest can silently wipe Event Subscriptions.** Editing this
file via the Slack UI's *App Manifest* editor re-applies the *entire* app config, not a
diff — any setting that lives outside this file (like Event Subscriptions, when it isn't
declared in the manifest) can get reset. This happened once on best-bot: a display-name edit
made through the manifest editor cleared the Event Subscriptions request URL and
`app_mention` bot event, and the bot silently stopped responding (no errors anywhere —
Slack just stopped sending events). `settings.event_subscriptions` is declared in the
manifest itself specifically to prevent this; if the bot ever goes quiet after a manifest
edit, check **Event Subscriptions** in the Slack app config first, before digging into
secrets/deploys.

One thing is *not* covered by the manifest and must be set separately in the Slack UI
under **App Home**:
- **Default username** (controls the `@mention` handle) — independent of the manifest's
  `bot_user.display_name` (which controls the display name shown on its messages, not the
  mention handle). This field can get stuck on Slack's side and not actually apply
  even after editing + reinstalling the app — verify with `client.auth.test()` (see
  `getSlackClient()` in `functions/src/index.ts` for how the `WebClient` is constructed)
  rather than trusting the Slack UI, which caches aggressively.

Event Subscriptions' request URL can only be (re-)verified *after* the function is deployed
with real secrets — Slack verifies the URL with a signed challenge at that point, which will
fail against an undeployed or placeholder-secret function.

## Deployment

The function deploys to its own Firebase project (Blaze plan, region `us-central1`); the
project ID goes in `.firebaserc`. Secrets (`ANTHROPIC_API_KEY`, `VOYAGE_API_KEY`,
`SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`) are stored in Firebase Secret Manager, set via:

```
printf '%s' "$VALUE" | tr -d '\n' | firebase functions:secrets:set SECRET_NAME --data-file -
```

(Piping from `grep`/`cut` directly can leave a trailing newline in the stored secret,
which silently breaks HMAC-based verification; the `tr -d '\n'` strips it.)

Deploy with `cd functions && npm run deploy` (or `firebase deploy --only functions` from
the repo root). `firebase.json` runs `npm run build` first and ships `src/data/` with the
compiled code. The deploy bundle includes the committed index: about 83 MB with three
seasons, 76 MB of it page images. Keep an eye on it as seasons are added. Git LFS for `functions/src/data/**` is
the fix if the repo history gets heavy.

## Monitoring

`firebase functions:log --only slackEvents -n 50` is the quick check, but its default
text output is unreliable for anything beyond "is it obviously broken" — it has been
observed to silently return a stale/cached window, or fail outright, especially when
querying more than the last few dozen lines. Add `--json` for a real, current query
straight from Cloud Logging (structure per entry: `timestamp`, `severity`,
`textPayload`/`jsonPayload`, and for inbound requests, `httpRequest.status` /
`httpRequest.latency`) — that's the reliable way to check what's actually happening,
e.g.:

```
firebase functions:log --only slackEvents -n 100 --json > /tmp/logs.json
node -e '
const {result} = require("/tmp/logs.json");
for (const e of result) console.log(e.timestamp, e.severity, e.textPayload ?? JSON.stringify(e.jsonPayload));
'
```

Every handled mention logs one structured `app_mention_handled` line (`console.log`,
picked up by Cloud Logging as `jsonPayload`) with `outcome` (`"answered"` or `"error"`),
`durationMs`, `isThreadFollowUp`, `questionLength`, `foundInDocuments`, `seasons` (seasons
searched), `missingSeasons` (requested but not indexed), `citationCount`,
`attachedImageCount`, and on failure an `error` message — this is the basic usage/health
signal (query volume, latency, failure rate) without needing any metrics infrastructure.
`seasons` / `missingSeasons` are also how to spot planner mistakes, e.g. a 2026 question
that got a "don't have 2024" reply. Search Cloud Logging for
`jsonPayload.event="app_mention_handled"` to filter to just these.

## Status

Live in the team's Slack as RulesBot since 2026-12-02 (Firebase project `frc-bot-bb1cc`).
Indexed: the final 2026 REBUILT, 2025 REEFSCAPE, and 2024 CRESCENDO Game Manuals, with
blue-box guidance marked. Working: season-aware retrieval, the season planner,
cross-season comparisons, precedence-aware answers with validated citations, and thread
follow-ups. See [TODO.md](./TODO.md) for retiring the old bot and the follow-ups.

Not yet done, if picked up again: a closer audit of edge-case API failure modes (e.g.
Anthropic/Voyage rate limiting or timeouts under real load) beyond the current
catch-and-report-generic-error behavior (the SDK's default retries, then a generic error
reply).
