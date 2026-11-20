import { loadIndex } from "./loadIndex.js";
import { embedQuery } from "./embedQuery.js";
import type { Chunk } from "../types.js";

export interface ScoredChunk {
  chunk: Chunk;
  score: number;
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

export async function search(question: string, topK: number): Promise<ScoredChunk[]> {
  const index = loadIndex();
  const q = await embedQuery(question);

  const scored = index.chunks.map((chunk, i) => ({ chunk, score: cosineSim(q, index.vectors[i]) }));
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}
