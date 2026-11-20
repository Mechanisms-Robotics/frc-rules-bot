import type { WebClient } from "@slack/web-api";

import type { ConversationTurn } from "../generation/answerQuestion.js";

const MAX_TURNS = 10;
const MAX_TOTAL_CHARS = 4000;

const LEADING_MENTION = /^<@[A-Z0-9]+>\s*/i;

function stripMention(text: string): string {
  return text.replace(LEADING_MENTION, "").trim();
}

/**
 * Fetches prior messages in a Slack thread and converts them into conversation turns for
 * answerQuestion(), most-recent-first budgeted down to MAX_TURNS / MAX_TOTAL_CHARS, then
 * returned in chronological order. Excludes the message that triggered the current request
 * (identified by currentEventTs) since that question is passed to answerQuestion separately.
 */
export async function getThreadHistory(
  client: WebClient,
  channel: string,
  threadTs: string,
  botUserId: string | undefined,
  currentEventTs: string
): Promise<ConversationTurn[]> {
  const replies = await client.conversations.replies({ channel, ts: threadTs, limit: 50 });
  const messages = replies.messages ?? [];

  const turns: ConversationTurn[] = [];
  for (const m of messages) {
    if (!m.text || m.ts === currentEventTs) continue;
    const role: ConversationTurn["role"] = m.user === botUserId || m.bot_id ? "assistant" : "user";
    const content = role === "user" ? stripMention(m.text) : m.text;
    if (content) turns.push({ role, content });
  }

  // Budget from the end (most recent) backward, then restore chronological order.
  const budgeted: ConversationTurn[] = [];
  let totalChars = 0;
  for (let i = turns.length - 1; i >= 0 && budgeted.length < MAX_TURNS; i--) {
    const turn = turns[i];
    if (totalChars + turn.content.length > MAX_TOTAL_CHARS && budgeted.length > 0) break;
    budgeted.unshift(turn);
    totalChars += turn.content.length;
  }

  return budgeted;
}
