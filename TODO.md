# TODO

Remaining steps to get RulesBot live and retire the old bot. Commands are in
[README.md](./README.md) (Deployment, Slack app).

## Deploy RulesBot
- [ ] Create a new Firebase project (Blaze plan, required for Secret Manager): `frc-bot-bb1cc`
      created; confirm it's on Blaze
- [x] Add `.firebaserc` with the project ID, and set the request URL in `slack-app-manifest.json`
      (`https://us-central1-frc-bot-bb1cc.cloudfunctions.net/slackEvents`)
- [ ] Set the four secrets with `firebase functions:secrets:set` (`ANTHROPIC_API_KEY`,
      `VOYAGE_API_KEY`, `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`), piping through `tr -d '\n'`.
      The Slack values come from the existing RulesBot app (Basic Information → Signing
      Secret; OAuth & Permissions → Bot User OAuth Token)
- [ ] `cd functions && npm run deploy` (users see no change yet: Slack still sends events to
      the old function)

## Cut over (existing RulesBot Slack app; old function in Firebase project `frcllm-37cab`)
- [ ] In the RulesBot app's **App Manifest** editor, apply `slack-app-manifest.json` and save.
      This switches the request URL to the new function (Slack verifies it on save) and
      changes scopes: adds `channels:history`, `groups:history`, `files:write`; drops
      `files:read`
- [ ] Reinstall the app to the workspace to approve the new scopes; if the Bot User OAuth Token
      changed, update the `SLACK_BOT_TOKEN` secret and redeploy
- [ ] Confirm Event Subscriptions shows the new request URL as **Verified** and the
      `app_mention` bot event is still listed
- [ ] In a channel: one question, one thread follow-up, and one 2024 question (expect the
      "don't have the 2024 documents" reply)
- [ ] Check `firebase functions:log --only slackEvents --json` for `app_mention_handled` with
      `outcome: "answered"` and `seasons`
- [ ] **Rollback, if needed:** set the request URL back to
      `https://us-central1-frcllm-37cab.cloudfunctions.net/slackEvents` (the old bot answers
      again; leave the new scopes, the old bot doesn't mind them)

## Retire the old bot (after a few days without problems)
- [ ] `firebase functions:delete slackEvents --project frcllm-37cab`
- [ ] Delete the old bot's Gemini API key in Google AI Studio
- [ ] Delete the local `functions/.env` and `functions/.runtimeconfig.json` (they hold the old
      bot's credentials; the Slack values in them stay valid, since the app is reused)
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
