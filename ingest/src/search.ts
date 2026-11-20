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

  return { meta, chunks, vectors };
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
  score: number;
}

export async function search(
  index: LoadedIndex,
  question: string,
  topK: number
): Promise<ScoredChunk[]> {
  const { embeddings } = await embedTexts([question], "query");
  const q = embeddings[0];

  const scored = index.chunks.map((chunk, i) => ({ chunk, score: cosineSim(q, index.vectors[i]) }));
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}
