import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

import type { LoadedIndex } from "../retrieval/loadIndex.js";
import type { SeasonInfo } from "../types.js";
import type { ConversationTurn } from "./answerQuestion.js";

// Same model as answer generation: this is a small classification + rewrite step.
const PLANNER_MODEL = "claude-haiku-4-5-20251001";
const TOOL_NAME = "plan_query";

// Known FRC games, so a question naming a game maps to its season even when that season
// isn't indexed (the bot then says it doesn't have those documents instead of answering
// from the current season). Indexed seasons are merged in, so new seasons need no edit here.
const KNOWN_GAMES: SeasonInfo[] = [
  { season: 2026, gameName: "REBUILT" },
  { season: 2025, gameName: "REEFSCAPE" },
  { season: 2024, gameName: "CRESCENDO" },
];

const FIRST_FRC_SEASON = 1992;

const toolInputSchema = z.object({
  requestedSeasons: z.array(z.number()),
  searchQuery: z.string(),
});

export interface QueryPlan {
  // Seasons to search: requested and indexed.
  searchSeasons: number[];
  // Seasons the question asked about that aren't indexed.
  missingSeasons: number[];
  // Standalone retrieval query, in the manual's terminology.
  searchQuery: string;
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

function knownSeasons(indexed: SeasonInfo[]): SeasonInfo[] {
  const bySeason = new Map<number, string>();
  for (const s of [...KNOWN_GAMES, ...indexed]) bySeason.set(s.season, s.gameName);
  return [...bySeason]
    .map(([season, gameName]) => ({ season, gameName }))
    .sort((a, b) => b.season - a.season);
}

function buildSystemPrompt(index: LoadedIndex): string {
  const { currentSeason } = index;
  const indexed = index.meta.seasons;
  const current = indexed.find((s) => s.season === currentSeason);
  const seasons = knownSeasons(indexed)
    .map((s) => `- ${s.season}: ${s.gameName}`)
    .join("\n");
  // Users rarely use the manual's wording ("shoot FUEL out" vs. G405's "eject SCORING
  // ELEMENTS from the FIELD"), and embedding search misses that gap. The rule titles let
  // the planner find the manual's wording for what the user is asking about.
  const ruleTitles = indexed
    .map((s) => {
      const titles = index.ruleTitles
        .filter((r) => r.season === s.season)
        .map((r) => `${r.code} ${r.title}`)
        .join("\n");
      return `${s.season} (${s.gameName}):\n${titles}`;
    })
    .join("\n\n");

  return `You prepare search queries for a FIRST Robotics Competition (FRC) rules bot. The \
current season is ${currentSeason}${current ? ` (${current.gameName})` : ""}.

Known FRC seasons and their games:
${seasons}

Decide which seasons the user's latest question is about:
1. By default, return an empty requestedSeasons list: the question is about the current season.
2. Include a prior season only when the user explicitly refers to it: by year ("in 2024"), by \
game name, or by a relative phrase ("last year" is ${currentSeason - 1}).
3. A comparison ("what changed since ...", "how is this different from ...") includes the \
earlier season(s) and the current season.
4. In a follow-up, keep the season(s) the conversation was already about unless the user \
changes them.

Then write searchQuery, a standalone search query for the latest question:
1. Resolve references to earlier turns so the query makes sense on its own.
2. Use the game manual's defined terms (written in capitals in the manual) instead of everyday \
wording. For example: "the ball" -> "FUEL", "game pieces" -> "SCORING ELEMENTS", "frame size" \
-> "ROBOT PERIMETER", "climbing" -> "TOWER RUNG LEVEL", "the people at the driver station" -> \
"DRIVE TEAM".
3. If any rules below look relevant to the question, add their codes and titles to searchQuery \
(for example "... G999 Example rule title"). Only add rules that plausibly answer the question; \
add none if nothing fits.
4. Do not put years or game names in searchQuery.
5. Keep it short: one sentence plus any rule codes and titles.

Rule titles from the indexed game manuals and Team Updates:
${ruleTitles}

Always respond by calling the ${TOOL_NAME} tool.`;
}

function buildUserMessage(question: string, history: ConversationTurn[]): string {
  if (history.length === 0) return `Latest question: ${question}`;
  const turns = history
    .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.content}`)
    .join("\n");
  return `Conversation so far:\n${turns}\n\nLatest question: ${question}`;
}

/**
 * Picks which seasons to search and rewrites the question into a standalone retrieval
 * query. Never throws: on any failure it falls back to the current season and the raw
 * question, so a planner problem degrades answers rather than breaking them.
 */
export async function planQuery(
  question: string,
  history: ConversationTurn[],
  index: LoadedIndex
): Promise<QueryPlan> {
  const { currentSeason } = index;
  const indexed = index.meta.seasons;
  const fallback: QueryPlan = { searchSeasons: [currentSeason], missingSeasons: [], searchQuery: question };

  try {
    const message = await getClient().messages.create({
      model: PLANNER_MODEL,
      max_tokens: 512,
      temperature: 0,
      system: buildSystemPrompt(index),
      messages: [{ role: "user", content: buildUserMessage(question, history) }],
      tools: [
        {
          name: TOOL_NAME,
          description: "Report which seasons to search and the standalone search query.",
          input_schema: {
            type: "object",
            properties: {
              requestedSeasons: {
                type: "array",
                items: { type: "integer" },
                description:
                  "Season years the question is about. Empty means the current season only.",
              },
              searchQuery: {
                type: "string",
                description: "Standalone search query using the game manual's defined terms.",
              },
            },
            required: ["requestedSeasons", "searchQuery"],
          },
        },
      ],
      tool_choice: { type: "tool", name: TOOL_NAME },
    });

    const toolUse = message.content.find(
      (block): block is Anthropic.ToolUseBlock => block.type === "tool_use"
    );
    if (!toolUse) {
      throw new Error(`Planner did not call the expected tool (stop_reason: ${message.stop_reason})`);
    }
    const parsed = toolInputSchema.parse(toolUse.input);

    const requested = [
      ...new Set(
        parsed.requestedSeasons.filter(
          (s) => Number.isInteger(s) && s >= FIRST_FRC_SEASON && s <= currentSeason + 1
        )
      ),
    ];
    const seasons = requested.length > 0 ? requested : [currentSeason];
    const indexedYears = new Set(indexed.map((s) => s.season));

    return {
      searchSeasons: seasons.filter((s) => indexedYears.has(s)).sort((a, b) => b - a),
      missingSeasons: seasons.filter((s) => !indexedYears.has(s)).sort((a, b) => b - a),
      searchQuery: parsed.searchQuery.trim() || question,
    };
  } catch (err) {
    console.warn("Query planner failed; using current season and the raw question", err);
    return fallback;
  }
}
