# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Slack bot (Firebase Cloud Function) that answers questions about FIRST Robotics Competition (FRC) Game Manuals and Team Updates. It answers by sending the raw PDF rule documents as file context to the Gemini API on every query — there is no vector store or embeddings pipeline; "search" is just Gemini reading the uploaded PDFs directly.

All code lives under `functions/` (the Firebase Functions source root); the repo root only holds Firebase/Slack config.

## Commands

Run from `functions/`:

- `yarn build` — compile TypeScript (`src/` → `lib/`)
- `yarn build:watch` — compile on change
- `yarn serve` — build, then run the Firebase emulator for this function
- `yarn shell` — build, then open `firebase functions:shell` for interactive invocation
- `yarn deploy` — `firebase deploy --only functions`
- `yarn logs` — tail deployed function logs (`firebase functions:log`)
- `yarn sync-docs` — re-upload all PDFs in `functions/documents/` to the Gemini Files API and rewrite `knowledgeBase.json` (does not deploy)
- `yarn sync-and-deploy` — `sync-docs` then `deploy`; the standard way to publish new/changed rule PDFs
- `yarn files:list` / `yarn files:delete <name>` — inspect/remove files currently uploaded to the Gemini Files API (`src/tools/manageFiles.ts`)

There is no test suite or linter configured (`firebase-functions-test` is a listed dependency but unused).

Requires Node 22 (`functions/.nvmrc`) and a `functions/.env` with `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, `GEMINI_API_KEY` (see README for the full setup flow).

## Architecture

**Request flow** (`src/index.ts`): a single Cloud Function `slackEvents` wraps a Slack Bolt `App` behind an `ExpressReceiver` mounted at `/`. On `app_mention`, it strips the bot mention from the text, adds a `thinking_face` reaction, calls `askGeminiWithContext` with the query and the full list of knowledge-base file URIs, then replies in-thread with the answer and removes the reaction. Retried Slack events (`context.retryNum`) are ignored via middleware to avoid duplicate replies.

**Knowledge base** (`src/knowledgeBase.json`, generated): a flat JSON array of Gemini File API URIs (`files/xxx`), produced by `sync-docs` and loaded at function cold-start in `index.ts`. This file is committed to `src/` and copied to `lib/` at build time — both copies must stay in sync, which `syncDocs.ts` handles by writing to both `KNOWLEDGE_BASE_FILE_SRC` and `KNOWLEDGE_BASE_FILE_LIB`.

**Gemini integration** (`src/geminiService.ts`):
- `uploadManual` uploads one PDF to the Gemini Files API and polls until it leaves `PROCESSING` state.
- `askGeminiWithContext` is the main entry point: builds a `generateContent` call from the file URIs plus a hardcoded system instruction, then falls back through models on failure:
  - **Expired/missing files** (404/403): calls `refreshContext`, which re-uploads every PDF in `documentsDir` (bundled into the deployed function at `functions/documents/`, not re-read from `knowledgeBase.json`) and retries once with the new URIs. This is a *lazy* refresh — it only happens in response to a failed query, since Gemini File API uploads expire after 48 hours and there is no scheduled re-sync.
  - **Quota/overload** (429/503): cascades `gemini-2.5-flash` (or `GEMINI_MODEL` env override) → `gemini-2.5-flash-lite`.
- The system instruction encodes rule precedence: higher-numbered Team Updates override lower-numbered ones and the base Game Manual, and documents may be either individual Team Update PDFs or combined multi-update files — the model is expected to parse update numbers out of PDF content itself, there is no structured metadata for this.

**Config loading**: both Slack credentials and `GEMINI_API_KEY` are read from `process.env` first, falling back to `functions.config()` (the deprecated Firebase runtime config), to support both local `.env` development and (older) deployed config.

**Tools** (`src/tools/`, run via `ts-node`, not part of the deployed function): `syncDocs.ts` (full delete-then-reupload sync), `manageFiles.ts` (list/delete individual Gemini files), `testBot.ts`, `listModels.ts`.
