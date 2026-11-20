import path from "node:path";

import { WebClient } from "@slack/web-api";
import type { Request, Response } from "express";
import { onRequest } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";

import { answerQuestion, type ConversationTurn, type Citation } from "./generation/answerQuestion.js";
import { formatReply } from "./slack/formatReply.js";
import { getThreadHistory } from "./slack/threadHistory.js";
import { isValidSlackRequest } from "./slack/verifySignature.js";

// Bound below via onRequest's `secrets` option, which makes each one available as
// process.env.<NAME> at request time (not at module load, when secrets aren't yet present).
const slackSigningSecret = defineSecret("SLACK_SIGNING_SECRET");
const slackBotToken = defineSecret("SLACK_BOT_TOKEN");
const anthropicApiKey = defineSecret("ANTHROPIC_API_KEY");
const voyageApiKey = defineSecret("VOYAGE_API_KEY");

let slackClient: WebClient | null = null;
function getSlackClient(): WebClient {
  if (!slackClient) slackClient = new WebClient(process.env.SLACK_BOT_TOKEN);
  return slackClient;
}

let cachedBotUserId: string | undefined;
async function getBotUserId(client: WebClient): Promise<string | undefined> {
  if (cachedBotUserId) return cachedBotUserId;
  const auth = await client.auth.test();
  cachedBotUserId = typeof auth.user_id === "string" ? auth.user_id : undefined;
  return cachedBotUserId;
}

interface SlackAppMentionEvent {
  type: "app_mention";
  user?: string;
  text: string;
  ts: string;
  channel: string;
  thread_ts?: string;
}

// Attaches the rendered page image for any citation backed by vision-described diagram/table
// content -- a trust/accuracy signal given how much of this corpus's rules content (field
// layout, size limits, scoring tables) is conveyed visually rather than in prose. Non-fatal:
// a failed upload shouldn't take down an otherwise-successful answer.
async function attachDiagramImages(
  client: WebClient,
  channel: string,
  threadTs: string,
  citations: Citation[]
): Promise<void> {
  const imagePaths = [...new Set(citations.map((c) => c.imagePath).filter((p): p is string => p !== null))];
  for (const imagePath of imagePaths) {
    try {
      await client.files.uploadV2({
        channel_id: channel,
        thread_ts: threadTs,
        file: imagePath,
        filename: path.basename(imagePath),
      });
    } catch (err) {
      console.warn(`Failed to attach diagram image ${imagePath}`, err);
    }
  }
}

// Single structured line per mention handled -- the cheapest form of usage tracking that's
// actually worth having at this volume: Cloud Logging indexes console.log as structured
// jsonPayload automatically, so this is queryable (e.g. by outcome or latency) without
// standing up any metrics infrastructure. See README's "Monitoring" section.
function logUsage(fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ event: "app_mention_handled", ...fields }));
}

async function handleAppMention(event: SlackAppMentionEvent): Promise<void> {
  const client = getSlackClient();
  const question = event.text.replace(/^<@[A-Z0-9]+>\s*/i, "").trim();
  const threadTs = event.thread_ts ?? event.ts;
  const startedAt = Date.now();

  try {
    await client.reactions.add({ channel: event.channel, timestamp: event.ts, name: "thinking_face" });
  } catch (err) {
    console.warn("Failed to add reaction (check reactions:write scope)", err);
  }

  try {
    let history: ConversationTurn[] = [];
    if (event.thread_ts) {
      const botUserId = await getBotUserId(client);
      history = await getThreadHistory(client, event.channel, event.thread_ts, botUserId, event.ts);
    }

    const result = await answerQuestion(question, history);
    await client.chat.postMessage({
      channel: event.channel,
      thread_ts: threadTs,
      text: formatReply(result),
    });
    await attachDiagramImages(client, event.channel, threadTs, result.citations);

    logUsage({
      outcome: "answered",
      durationMs: Date.now() - startedAt,
      isThreadFollowUp: Boolean(event.thread_ts),
      questionLength: question.length,
      foundInDocuments: result.foundInDocuments,
      seasons: result.searchedSeasons,
      missingSeasons: result.missingSeasons,
      citationCount: result.citations.length,
      attachedImageCount: new Set(result.citations.map((c) => c.imagePath).filter(Boolean)).size,
    });
  } catch (err) {
    console.error("Failed to answer question", err);
    logUsage({
      outcome: "error",
      durationMs: Date.now() - startedAt,
      isThreadFollowUp: Boolean(event.thread_ts),
      questionLength: question.length,
      error: err instanceof Error ? err.message : String(err),
    });
    try {
      await client.chat.postMessage({
        channel: event.channel,
        thread_ts: threadTs,
        text: "Sorry, I ran into an error trying to answer that. Please try again in a moment.",
      });
    } catch (postErr) {
      // If even the fallback reply fails (bad token, bot removed from channel, etc.) there's
      // nothing left to notify the user with -- log and give up rather than letting this
      // escape as an unhandled rejection.
      console.error("Failed to post fallback error message", postErr);
    }
  } finally {
    try {
      await client.reactions.remove({ channel: event.channel, timestamp: event.ts, name: "thinking_face" });
    } catch {
      // non-fatal -- the reaction is just a "thinking" indicator
    }
  }
}

export const slackEvents = onRequest(
  {
    invoker: "public",
    secrets: [slackSigningSecret, slackBotToken, anthropicApiKey, voyageApiKey],
  },
  async (req: Request, res: Response) => {
    if (!isValidSlackRequest(req, process.env.SLACK_SIGNING_SECRET ?? "")) {
      res.status(401).send("Invalid signature");
      return;
    }

    const body = req.body ?? {};

    if (body.type === "url_verification") {
      res.status(200).json({ challenge: body.challenge });
      return;
    }

    // Slack retries delivery if we don't ack within ~3s; since we deliberately wait for
    // the full answer before responding (see below), we reliably miss that window, so
    // this suppresses duplicate processing/replies on the retried deliveries.
    if (req.header("x-slack-retry-num")) {
      res.status(200).send();
      return;
    }

    // Deliberately awaited before responding, not fire-and-forgotten: Cloud Run does not
    // guarantee the instance keeps running background work after the HTTP response is
    // sent, so if we ack first and then process, we risk the container freezing mid-answer
    // before it ever calls chat.postMessage. handleAppMention already catches its own
    // errors (including a failed fallback reply) to report them to Slack/the log, but this
    // is a last-resort backstop -- without it, any error that still escaped would surface
    // as an unhandled rejection instead of the 200 Slack expects, triggering needless
    // retries of an event we already tried (and logged) our best on.
    if (body.type === "event_callback" && body.event?.type === "app_mention") {
      try {
        await handleAppMention(body.event as SlackAppMentionEvent);
      } catch (err) {
        console.error("Unexpected error handling app_mention", err);
      }
    }

    res.status(200).send();
  }
);
