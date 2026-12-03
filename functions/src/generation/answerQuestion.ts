import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

import { getPageImagePath, loadIndex } from "../retrieval/loadIndex.js";
import { search, type ScoredChunk } from "../retrieval/search.js";
import type { Chunk, SeasonInfo } from "../types.js";
import { planQuery, type QueryPlan } from "./planQuery.js";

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
  // Seasons whose documents were searched (empty when none of the requested seasons is indexed).
  searchedSeasons: number[];
  // Seasons the question asked about that aren't indexed.
  missingSeasons: number[];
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

function buildSystemPrompt(currentSeason: number): string {
  return `You are a rules assistant for a FIRST Robotics Competition (FRC) team. Answer questions ONLY \
using the numbered excerpts provided in the user message, which come from the official FRC \
game manual and Team Updates.

Rules:
1. Every factual claim in your answer must be followed by a citation marker like [1] or [2], \
referring to the excerpt number(s) that support it.
2. Precedence only applies between excerpts from the same season. If excerpts from the same \
season disagree on a rule, prefer the excerpt with the higher precedence rank; if precedence \
ranks tie, prefer the excerpt with the later effective date. Excerpts from different seasons \
describe different games and never override each other.
3. Text between "[Blue box: guidance, not rule text]" and "[End blue box]" comes from the \
manual's blue boxes: warnings, notes, examples, the reasoning behind a rule, and suggested \
"best practices" for meeting it. Blue boxes help interpret a rule but do not carry the weight \
of the rule itself, and if a blue box conflicts with a rule, the rule wins. Base what is \
required or prohibited on rule text only. Never present blue-box content as a requirement: \
every sentence that uses it must say so, e.g. "The manual's guidance suggests...", "As an \
example, the manual notes...", or "The manual recommends... (guidance, not a rule)". Don't \
copy the bracketed blue-box markers themselves into your answer.
4. Answer about the ${currentSeason} season unless the question asks about another season. When \
your answer uses excerpts from more than one season, say which season each cited rule comes from.
5. If the excerpts do not contain enough information to answer confidently, set \
foundInDocuments to false and say so plainly in your answer rather than guessing or using \
outside knowledge.
6. Keep answers concise and direct -- this will be read in Slack.
7. This may be a multi-turn conversation. Earlier turns are shown for context, but each \
turn's excerpts and citation markers are independent -- a marker like [1] always refers to \
an excerpt listed in that same turn, never to an excerpt from an earlier turn. Only cite \
excerpts provided in the current (final) user turn.

Always respond by calling the ${TOOL_NAME} tool.`;
}

function buildUserMessage(question: string, results: ScoredChunk[], plan: QueryPlan): string {
  const excerpts = results
    .map((r, i) => {
      const c = r.chunk;
      return `[Excerpt ${i + 1}] Source: ${c.docTitle}, p.${pageLabel(c)} (season ${c.season} ${
        c.gameName
      }, precedence rank ${c.precedenceRank}, effective ${c.effectiveDate})\n${c.text}`;
    })
    .join("\n\n");

  // Without this, a comparison with an unindexed season gets refused outright instead of
  // answered for the seasons we do have (the reply adds a missing-season note).
  const missingNote =
    plan.missingSeasons.length > 0
      ? `\n\nNote: no documents are available for ${formatSeasonList(plan.missingSeasons)}. Answer ` +
        `the part of the question you can for ${formatSeasonList(plan.searchSeasons)} from the ` +
        `excerpts, say briefly that ${formatSeasonList(plan.missingSeasons)} isn't available, and set ` +
        `foundInDocuments to true if the excerpts answer that part.`
      : "";

  return `${excerpts}\n\nQuestion: ${question}${missingNote}`;
}

function notFoundResult(searchedSeasons: number[], missingSeasons: number[]): AnswerResult {
  return {
    answer: "I couldn't find anything about that in the guiding documents I have access to.",
    citations: [],
    foundInDocuments: false,
    searchedSeasons,
    missingSeasons,
  };
}

export function formatSeasonList(seasons: number[]): string {
  if (seasons.length <= 1) return seasons.join("");
  return `${seasons.slice(0, -1).join(", ")} and ${seasons[seasons.length - 1]}`;
}

// No requested season is indexed: say so rather than answering from the current season.
function notIndexedResult(missingSeasons: number[], indexed: SeasonInfo[]): AnswerResult {
  const available = indexed.map((s) => `${s.season} (${s.gameName})`).join(", ");
  return {
    answer:
      `I don't have the ${formatSeasonList(missingSeasons)} FRC documents indexed yet, so I can't ` +
      `answer questions about that season. I currently have: ${available}.`,
    citations: [],
    foundInDocuments: false,
    searchedSeasons: [],
    missingSeasons,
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
  const index = loadIndex();
  // The planner picks the seasons to search and rewrites the question into a standalone
  // query in the manual's terms (this also covers short thread follow-ups).
  const plan = await planQuery(question, history, index);
  if (plan.searchSeasons.length === 0) {
    return notIndexedResult(plan.missingSeasons, index.meta.seasons);
  }

  const results = await search(plan.searchQuery, TOP_K, plan.searchSeasons);
  const maxScore = results[0]?.rawScore ?? 0;
  if (maxScore < NOT_FOUND_SIMILARITY_THRESHOLD) {
    return notFoundResult(plan.searchSeasons, plan.missingSeasons);
  }

  const message = await getClient().messages.create({
    model: ANSWER_MODEL,
    max_tokens: 1024,
    // Lower than the API default (1.0) -- this is factual retrieval Q&A, not creative
    // writing, and lower temperature noticeably reduced occasional short/degenerate
    // answers observed in testing.
    temperature: 0.3,
    system: buildSystemPrompt(index.currentSeason),
    messages: [
      ...history.map((turn) => ({ role: turn.role, content: turn.content })),
      { role: "user" as const, content: buildUserMessage(question, results, plan) },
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
    throw new Error(`Model did not call the expected tool (stop_reason: ${message.stop_reason})`);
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
    searchedSeasons: plan.searchSeasons,
    missingSeasons: plan.missingSeasons,
  };
}
