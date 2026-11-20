import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

import { getPageImagePath, loadIndex } from "../retrieval/loadIndex.js";
import { search, type ScoredChunk } from "../retrieval/search.js";
import type { Chunk } from "../types.js";

const ANSWER_MODEL = "claude-haiku-4-5-20251001";
const TOP_K = 10;
// This corpus has noisy low-content chunks (Field Drawings part numbers/material labels)
// with an inflated baseline similarity to almost any query (empirically ~0.4-0.43 even for
// totally unrelated questions like "how do I file my taxes"), so a similarity threshold
// cannot reliably distinguish relevant from irrelevant on its own -- it only catches truly
// degenerate matches (near-empty embeddings, embedding API returning garbage, etc.) as a
// cheap short-circuit. The real "don't hallucinate" defense is the system prompt's
// foundInDocuments instruction below, which in testing correctly refused both
// out-of-scope and unrelated questions even when given only noisy excerpts.
const NOT_FOUND_SIMILARITY_THRESHOLD = 0.15;

const TOOL_NAME = "provide_answer";

const toolInputSchema = z.object({
  answer: z.string(),
  citations: z.array(
    z.object({
      marker: z.number().int(),
      excerptNumber: z.number().int(),
    })
  ),
  foundInDocuments: z.boolean(),
});

export interface Citation {
  marker: number;
  docId: string;
  docTitle: string;
  page: string;
  section: string | null;
  imagePath: string | null;
}

export interface AnswerResult {
  answer: string;
  citations: Citation[];
  foundInDocuments: boolean;
}

export interface ConversationTurn {
  role: "user" | "assistant";
  content: string;
}

function pageLabel(chunk: Chunk): string {
  return chunk.pageStart === chunk.pageEnd
    ? `${chunk.pageStart}`
    : `${chunk.pageStart}-${chunk.pageEnd}`;
}

function buildSystemPrompt(): string {
  return `You are a rules assistant for a FIRST Robotics Competition (FRC) team. Answer questions ONLY \
using the numbered excerpts provided in the user message, which come from the official FRC \
game manual and Team Updates.

Rules:
1. Every factual claim in your answer must be followed by a citation marker like [1] or [2], \
referring to the excerpt number(s) that support it.
2. If excerpts disagree on a rule, prefer the excerpt with the higher precedence rank; if \
precedence ranks tie, prefer the excerpt with the later effective date.
3. If the excerpts do not contain enough information to answer confidently, set \
foundInDocuments to false and say so plainly in your answer rather than guessing or using \
outside knowledge.
4. Keep answers concise and direct -- this will be read in Slack.
5. This may be a multi-turn conversation. Earlier turns are shown for context, but each \
turn's excerpts and citation markers are independent -- a marker like [1] always refers to \
an excerpt listed in that same turn, never to an excerpt from an earlier turn. Only cite \
excerpts provided in the current (final) user turn.

Always respond by calling the ${TOOL_NAME} tool.`;
}

function buildUserMessage(question: string, results: ScoredChunk[]): string {
  const excerpts = results
    .map((r, i) => {
      const c = r.chunk;
      return `[Excerpt ${i + 1}] Source: ${c.docTitle}, p.${pageLabel(c)} (precedence rank ${
        c.precedenceRank
      }, effective ${c.effectiveDate})\n${c.text}`;
    })
    .join("\n\n");

  return `${excerpts}\n\nQuestion: ${question}`;
}

function notFoundResult(): AnswerResult {
  return {
    answer: "I couldn't find anything about that in the guiding documents I have access to.",
    citations: [],
    foundInDocuments: false,
  };
}

let client: Anthropic | null = null;
function getClient(): Anthropic {
  if (!client) {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
    client = new Anthropic({ apiKey });
  }
  return client;
}

export async function answerQuestion(
  question: string,
  history: ConversationTurn[] = []
): Promise<AnswerResult> {
  // Short follow-ups ("what about weight?") often lack enough signal on their own for
  // embedding search -- lightly widen the retrieval query with the prior question.
  const lastUserTurn = [...history].reverse().find((t) => t.role === "user");
  const searchQuery =
    question.trim().split(/\s+/).length < 8 && lastUserTurn
      ? `${lastUserTurn.content} ${question}`
      : question;

  // Current season only for now; the season planner chooses seasons in a later change.
  const results = await search(searchQuery, TOP_K, [loadIndex().currentSeason]);
  const maxScore = results[0]?.rawScore ?? 0;
  if (maxScore < NOT_FOUND_SIMILARITY_THRESHOLD) {
    return notFoundResult();
  }

  const message = await getClient().messages.create({
    model: ANSWER_MODEL,
    max_tokens: 1024,
    // Lower than the API default (1.0) -- this is factual retrieval Q&A, not creative
    // writing, and lower temperature noticeably reduced occasional short/degenerate
    // answers observed in testing.
    temperature: 0.3,
    system: buildSystemPrompt(),
    messages: [
      ...history.map((turn) => ({ role: turn.role, content: turn.content })),
      { role: "user" as const, content: buildUserMessage(question, results) },
    ],
    tools: [
      {
        name: TOOL_NAME,
        description: "Provide the answer to the user's question, grounded in the numbered excerpts.",
        input_schema: {
          type: "object",
          properties: {
            answer: {
              type: "string",
              description:
                "The answer text, citing excerpts inline as [1], [2], etc. matching the citations array.",
            },
            citations: {
              type: "array",
              description:
                "One entry per UNIQUE [n] marker used in the answer -- even if a marker like [1] " +
                "appears multiple times in the answer text, list it here only once.",
              items: {
                type: "object",
                properties: {
                  marker: {
                    type: "integer",
                    description: "The [n] marker number used in the answer text for this citation.",
                  },
                  excerptNumber: {
                    type: "integer",
                    description: "Which numbered excerpt (1-based, as given in the prompt) this cites.",
                  },
                },
                required: ["marker", "excerptNumber"],
              },
            },
            foundInDocuments: {
              type: "boolean",
              description: "True if the excerpts contained enough information to answer confidently.",
            },
          },
          required: ["answer", "citations", "foundInDocuments"],
        },
      },
    ],
    tool_choice: { type: "tool", name: TOOL_NAME },
  });

  const toolUse = message.content.find(
    (block): block is Anthropic.ToolUseBlock => block.type === "tool_use"
  );
  if (!toolUse) {
    throw new Error("Model did not call the expected tool");
  }

  const parsed = toolInputSchema.parse(toolUse.input);

  // Only trust citations that point at excerpts we actually sent -- this is what
  // structurally guarantees no hallucinated sources, rather than hoping the model
  // mentions real documents in prose. Also dedupe by marker: the prompt asks for one
  // entry per unique [n], but nothing stops the model from emitting the same marker
  // more than once (e.g. if [1] is referenced several times in the answer text), which
  // would otherwise show up as repeated lines in the rendered Sources list.
  const citations: Citation[] = [];
  const seenMarkers = new Set<number>();
  for (const c of parsed.citations) {
    if (seenMarkers.has(c.marker)) continue;
    const result = results[c.excerptNumber - 1];
    if (!result) continue;
    seenMarkers.add(c.marker);
    citations.push({
      marker: c.marker,
      docId: result.chunk.docId,
      docTitle: result.chunk.docTitle,
      page: pageLabel(result.chunk),
      section: result.chunk.heading,
      imagePath: result.chunk.hasVisualContent
        ? getPageImagePath(result.chunk.docId, result.chunk.pageStart, result.chunk.pageEnd)
        : null,
    });
  }

  return {
    answer: parsed.answer,
    citations,
    foundInDocuments: parsed.foundInDocuments,
  };
}
