import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { embedTexts } from "./embed.js";
import type { Chunk, IndexMeta } from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.resolve(__dirname, "..", "..", "functions", "src", "data");

export interface LoadedIndex {
  meta: IndexMeta;
  chunks: Chunk[];
  vectors: Float32Array[];
  currentSeason: number;
}

export async function loadIndex(): Promise<LoadedIndex> {
  const meta: IndexMeta = JSON.parse(
    await readFile(path.join(DATA_DIR, "index-meta.json"), "utf-8")
  );
  const chunks: Chunk[] = JSON.parse(await readFile(path.join(DATA_DIR, "chunks.json"), "utf-8"));
  const raw = await readFile(path.join(DATA_DIR, "embeddings.f32"));
  const flat = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);

  const vectors: Float32Array[] = [];
  for (let i = 0; i < meta.chunkCount; i++) {
    vectors.push(flat.subarray(i * meta.dimensions, (i + 1) * meta.dimensions));
  }

  return { meta, chunks, vectors, currentSeason: meta.seasons[0].season };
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

export async function search(
  index: LoadedIndex,
  question: string,
  topK: number,
  seasons: number[]
): Promise<ScoredChunk[]> {
  const candidates = index.chunks
    .map((chunk, i) => ({ chunk, i }))
    .filter(({ chunk }) => seasons.includes(chunk.season));
  if (candidates.length === 0) return [];

  const { embeddings } = await embedTexts([question], "query");
  const q = embeddings[0];

  const scored = candidates.map(({ chunk, i }) => {
    const rawScore = cosineSim(q, index.vectors[i]);
    const score = rawScore * SEASON_DECAY ** (index.currentSeason - chunk.season);
    return { chunk, score, rawScore };
  });
  scored.sort((a, b) => b.score - a.score);
  return selectTopK(scored, topK, seasons);
}
