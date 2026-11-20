import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import type { Chunk, IndexMeta } from "../types.js";

// Compiled output lives in lib/retrieval/; the data files are static assets that stay
// under src/data/ (not .ts, so tsc never touches them) and are deployed alongside lib/.
const DATA_DIR = path.resolve(__dirname, "..", "..", "src", "data");
const PAGES_DIR = path.join(DATA_DIR, "pages");

/**
 * Returns the absolute path to a vision-flagged page's rendered PNG, if one was written
 * during ingestion for any page in [pageStart, pageEnd] -- chunks record only whether
 * *some* page in their range has visual content (see hasVisualContent), not which one.
 */
export function getPageImagePath(docId: string, pageStart: number, pageEnd: number): string | null {
  for (let page = pageStart; page <= pageEnd; page++) {
    const candidate = path.join(PAGES_DIR, `${docId}-p${page}.png`);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export interface LoadedIndex {
  meta: IndexMeta;
  chunks: Chunk[];
  vectors: Float32Array[];
  // The newest indexed season; questions default to it.
  currentSeason: number;
}

let cached: LoadedIndex | null = null;

export function loadIndex(): LoadedIndex {
  if (cached) return cached;

  const meta: IndexMeta = JSON.parse(readFileSync(path.join(DATA_DIR, "index-meta.json"), "utf-8"));
  const chunks: Chunk[] = JSON.parse(readFileSync(path.join(DATA_DIR, "chunks.json"), "utf-8"));
  const raw = readFileSync(path.join(DATA_DIR, "embeddings.f32"));
  const flat = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);

  const vectors: Float32Array[] = [];
  for (let i = 0; i < meta.chunkCount; i++) {
    vectors.push(flat.subarray(i * meta.dimensions, (i + 1) * meta.dimensions));
  }

  cached = { meta, chunks, vectors, currentSeason: meta.seasons[0].season };
  return cached;
}
