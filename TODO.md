# TODO

Remaining steps to get RulesBot live and retire the old bot. Commands are in
[README.md](./README.md) (Deployment, Slack app).

## Deploy RulesBot
- [ ] Create a new Firebase project (Blaze plan, required for Secret Manager): `frc-bot-bb1cc`
      created; confirm it's on Blaze
- [x] Add `.firebaserc` with the project ID, and set the request URL in `slack-app-manifest.json`
      (`https://us-central1-frc-bot-bb1cc.cloudfunctions.net/slackEvents`)
- [ ] Create the Slack app from `slack-app-manifest.json`, install it to the workspace, and copy
      the bot token and signing secret
- [ ] Set the four secrets with `firebase functions:secrets:set` (`ANTHROPIC_API_KEY`,
      `VOYAGE_API_KEY`, `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`), piping through `tr -d '\n'`
- [ ] `cd functions && npm run deploy`
- [ ] Confirm the Event Subscriptions request URL shows **Verified** in the Slack app config
- [ ] In a test channel: one question, one thread follow-up, and one 2024 question (expect the
      "don't have the 2024 documents" reply)
- [ ] Check `firebase functions:log --only slackEvents --json` for `app_mention_handled` with
      `outcome: "answered"` and `seasons`

## Cut over from the old bot (KnowledgeBot, Firebase project `frcllm-37cab`)
- [ ] Invite `@rulesbot` to the real channels; remove `@KnowledgeBot` from them
- [ ] `firebase functions:delete slackEvents --project frcllm-37cab`
- [ ] Uninstall and delete the KnowledgeBot Slack app (revokes its token)
- [ ] Delete the old bot's Gemini API key in Google AI Studio
- [ ] Delete the local `functions/.env` and `functions/.runtimeconfig.json` (they hold the old
      bot's credentials)
- [ ] Delete the old Vertex AI Search data store (`frc-llm_1767988823468`) and the
      `gs://frcllm-documents` bucket in GCP project `frcllm`; neither bot uses them, and the
      data store can keep billing while idle

## Documents
- [ ] 2027 kickoff (January 2027): index the 2027 Kickoff manual, then each Team Update as it
      comes out (see README, *During a season vs. after it*); add 2027 golden questions. 2026
      becomes a prior season automatically
- [ ] Index 2025 REEFSCAPE and 2024 CRESCENDO (final revised manual of each), add cross-season
      golden questions, and tune `SEASON_DECAY` / `MIN_PER_SEASON`
- [ ] Check the deploy bundle size once all three seasons are indexed; move
      `functions/src/data/**` to Git LFS if the repo gets heavy

## Joint follow-ups with best-bot
- [ ] Port seasons, the season planner, and the per-season precedence rule back to best-bot
- [ ] Port the vision description fix to best-bot (`max_tokens` 1024 → 4096 and the values-first
      prompt in `ingest/src/visionDescribe.ts`) and the stale page-image cleanup at the end of
      `ingest/src/buildIndex.ts`, then rebuild its index and re-run its eval
- [ ] Upgrade both repos together: `@anthropic-ai/sdk` 1.x (API `2026-10-21`), current Haiku /
      Sonnet models, remove `temperature` (not supported on the new models)
- [ ] Rate-limit and timeout hardening for Anthropic/Voyage calls
