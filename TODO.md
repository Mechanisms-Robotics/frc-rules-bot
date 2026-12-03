# TODO

RulesBot is live (since 2026-12-02 UTC). Remaining: retire the old bot, then the follow-ups
below. Commands are in
[README.md](./README.md) (Deployment, Slack app).

## Deploy RulesBot (done 2026-12-02 UTC)
- [x] Create a new Firebase project on the Blaze plan: `frc-bot-bb1cc`
- [x] Add `.firebaserc` with the project ID, and set the request URL in `slack-app-manifest.json`
      (`https://us-central1-frc-bot-bb1cc.cloudfunctions.net/slackEvents`)
- [x] Set the four secrets with `firebase functions:secrets:set`. `ANTHROPIC_API_KEY` and
      `VOYAGE_API_KEY` are copies of best-bot's (spend for both bots shows up on the same
      keys); the Slack values come from the existing RulesBot app
- [x] `cd functions && npm run deploy`, and set the container image cleanup policy
      (`firebase functions:artifacts:setpolicy`)

## Cut over (done 2026-12-02 UTC)
- [x] Apply `slack-app-manifest.json` in the existing RulesBot app's **App Manifest** editor
      (new request URL; adds `channels:history`, `groups:history`, `files:write`)
- [x] Reinstall the app for the new scopes (the bot token didn't change)
- [x] Test in a channel: a question, a thread follow-up, and a 2024 question (not-indexed
      reply); all logged as `app_mention_handled` with `outcome: "answered"`

**Rollback, until the old bot is retired:** set the RulesBot app's Event Subscriptions request
URL back to `https://us-central1-frcllm-37cab.cloudfunctions.net/slackEvents`. The old bot
answers again; the new scopes don't affect it.

## Retire the old bot (after a few days without problems, around 2026-12-05 or later)
- [ ] `firebase functions:delete slackEvents --project frcllm-37cab`
- [ ] Delete the old bot's Gemini API key in Google AI Studio
- [ ] Delete the old bot's local credential files, `.env.old-gemini-bot` and
      `.env.old-gemini-bot.runtimeconfig.json` at the repo root. They were moved out of
      `functions/` because Firebase loads `functions/.env` at deploy time and tried to deploy
      them as plain environment variables. The Slack values in them stay valid, since the app
      is reused
- [ ] Delete the older source archive under `slackEvents/` in Cloud Storage bucket
      `gcf-v2-sources-949488116941-us-central1` (project `frc-bot-bb1cc`); the first, failed
      deploy probably uploaded the old credential files in it. Keep the newest archive
- [ ] Delete the old Vertex AI Search data store (`frc-llm_1767988823468`) and the
      `gs://frcllm-documents` bucket in GCP project `frcllm`; neither bot uses them, and the
      data store can keep billing while idle

## Documents
- [ ] 2027 kickoff (January 2027): index the 2027 Kickoff manual, then each Team Update as it
      comes out (see README, *During a season vs. after it*); add 2027 golden questions. 2026
      becomes a prior season automatically
- [x] Index 2025 REEFSCAPE and 2024 CRESCENDO (final V13 manual of each) with golden and
      cross-season questions. `SEASON_DECAY` / `MIN_PER_SEASON` needed no tuning: eval 35/35,
      and a 2026 question searched across all seasons still ranks 2026 first
- [x] Mark blue-box text (guidance, not rule text) in chunks and tell the answer model
- [ ] Deploy bundle is about 83 MB with three seasons (76 MB page images). Move
      `functions/src/data/**` to Git LFS if the repo gets heavy

## Joint follow-ups with best-bot
- [ ] Port seasons, the season planner, and the per-season precedence rule back to best-bot
- [ ] Port the vision description fix to best-bot (`max_tokens` 1024 → 4096 and the values-first
      prompt in `ingest/src/visionDescribe.ts`) and the stale page-image cleanup at the end of
      `ingest/src/buildIndex.ts`, then rebuild its index and re-run its eval
- [ ] Upgrade both repos together: `@anthropic-ai/sdk` 1.x (API `2026-10-21`), current Haiku /
      Sonnet models, remove `temperature` (not supported on the new models)
- [ ] Port blue-box detection to best-bot (`renderAllPagesRgb` in `ingest/src/renderPage.ts`,
      `ingest/src/extractText.ts`, the markers in `ingest/src/chunk.ts`, and rule 3 of the
      answer prompt) if BEST manuals use shaded guidance boxes too; check their colors first
- [ ] Rate-limit and timeout hardening for Anthropic/Voyage calls
