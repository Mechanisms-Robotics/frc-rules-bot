import { loadIndex } from "./loadIndex.js";
import { embedQuery } from "./embedQuery.js";
import type { Chunk } from "../types.js";

export interface ScoredChunk {
  chunk: Chunk;
  // Season-weighted score, used for ranking.
  score: number;
  // Plain cosine similarity, used for the not-found threshold.
  rawScore: number;
}

// When several seasons are searched (only when a question asks about a prior season),
// each year back multiplies an excerpt's score by this factor, so the current season
// ranks first unless an older excerpt is clearly more relevant.
const SEASON_DECAY = 0.85;
// Every searched season keeps at least this many excerpts, so a comparison question
// ("what changed since 2025?") always sees both sides despite the decay.
const MIN_PER_SEASON = 2;

function selectTopK(sorted: ScoredChunk[], topK: number, seasons: number[]): ScoredChunk[] {
  const picked = new Set<ScoredChunk>();
  if (seasons.length > 1) {
    for (const season of seasons) {
      sorted
        .filter((r) => r.chunk.season === season)
        .slice(0, MIN_PER_SEASON)
        .forEach((r) => picked.add(r));
    }
  }
  for (const r of sorted) {
    if (picked.size >= topK) break;
    picked.add(r);
  }
  return [...picked].sort((a, b) => b.score - a.score);
}

function cosineSim(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export async function search(question: string, topK: number, seasons: number[]): Promise<ScoredChunk[]> {
  const index = loadIndex();
  const candidates = index.chunks
    .map((chunk, i) => ({ chunk, i }))
    .filter(({ chunk }) => seasons.includes(chunk.season));
  if (candidates.length === 0) return [];

  const q = await embedQuery(question);

  const scored = candidates.map(({ chunk, i }) => {
    const rawScore = cosineSim(q, index.vectors[i]);
    const score = rawScore * SEASON_DECAY ** (index.currentSeason - chunk.season);
    return { chunk, score, rawScore };
  });
  scored.sort((a, b) => b.score - a.score);
  return selectTopK(scored, topK, seasons);
}
