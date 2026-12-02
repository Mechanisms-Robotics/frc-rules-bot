import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "dotenv/config";

import { extractPages } from "./extractText.js";
import { chunkDocument } from "./chunk.js";
import { embedTexts } from "./embed.js";
import { renderPageToPng } from "./renderPage.js";
import { describePage } from "./visionDescribe.js";
import type { Chunk, DocumentMeta, IndexMeta, SeasonInfo } from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INGEST_ROOT = path.resolve(__dirname, "..");
const DOCUMENTS_DIR = path.join(INGEST_ROOT, "documents");
const DOCUMENTS_MANIFEST = path.join(INGEST_ROOT, "documents.json");
const DATA_DIR = path.resolve(INGEST_ROOT, "..", "functions", "src", "data");
const PAGES_DIR = path.join(DATA_DIR, "pages");

// A page below this many extracted chars is assumed to be diagram/table-heavy and
// worth describing with vision, unless overridden per-document.
const LOW_TEXT_DENSITY_THRESHOLD = 400;
const VISION_CONCURRENCY = 4;

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

function pagesNeedingVision(doc: DocumentMeta, charCountsByPage: number[]): number[] {
  const include = new Set(doc.visionPageOverride?.include ?? []);
  const exclude = new Set(doc.visionPageOverride?.exclude ?? []);
  const pages = new Set<number>();
  charCountsByPage.forEach((chars, i) => {
    const page = i + 1;
    if (chars < LOW_TEXT_DENSITY_THRESHOLD) pages.add(page);
  });
  for (const p of include) pages.add(p);
  for (const p of exclude) pages.delete(p);
  return [...pages].sort((a, b) => a - b);
}

async function main() {
  const manifestRaw = await readFile(DOCUMENTS_MANIFEST, "utf-8");
  const documents: DocumentMeta[] = JSON.parse(manifestRaw);

  if (documents.length === 0) {
    console.log(
      `No documents in ${DOCUMENTS_MANIFEST}. Add PDFs to ${DOCUMENTS_DIR} and an entry per ` +
        `document to documents.json, then re-run.`
    );
    return;
  }

  const missingSeason = documents.filter((d) => !Number.isInteger(d.season) || !d.gameName);
  if (missingSeason.length > 0) {
    throw new Error(
      `documents.json entries missing season/gameName: ${missingSeason.map((d) => d.id).join(", ")}`
    );
  }
  const seasonsByYear = new Map<number, string>();
  for (const d of documents) {
    const existing = seasonsByYear.get(d.season);
    if (existing && existing !== d.gameName) {
      throw new Error(`Season ${d.season} has conflicting gameName values: ${existing}, ${d.gameName}`);
    }
    seasonsByYear.set(d.season, d.gameName);
  }
  const seasons: SeasonInfo[] = [...seasonsByYear]
    .map(([season, gameName]) => ({ season, gameName }))
    .sort((a, b) => b.season - a.season);

  await mkdir(PAGES_DIR, { recursive: true });
  // Page images written by this build; anything else in PAGES_DIR is removed at the end.
  const writtenPageImages = new Set<string>();

  const allChunks: Chunk[] = [];
  for (const doc of documents) {
    const pdfPath = path.join(DOCUMENTS_DIR, doc.filename);
    console.log(`Extracting ${doc.filename}...`);
    const pages = await extractPages(pdfPath);
    const charCountsByPage = pages.map((p) => p.lines.reduce((n, l) => n + l.text.length, 0));

    const visionPages = pagesNeedingVision(doc, charCountsByPage);
    const visualPageSet = new Set<number>();
    if (visionPages.length > 0) {
      console.log(`  -> describing ${visionPages.length} low-text-density page(s) with vision...`);
      let done = 0;
      await mapWithConcurrency(visionPages, VISION_CONCURRENCY, async (page) => {
        const png = await renderPageToPng(pdfPath, page);
        const description = await describePage(png);
        done++;
        if (done % 10 === 0 || done === visionPages.length) {
          console.log(`     vision progress: ${done}/${visionPages.length}`);
        }
        if (description) {
          const imageName = `${doc.id}-p${page}.png`;
          await writeFile(path.join(PAGES_DIR, imageName), png);
          writtenPageImages.add(imageName);
          pages[page - 1].lines.push({
            text: `[Visual content description] ${description}`,
            fontSize: 1, // neutral -- never trip the font-size heading heuristic
          });
          visualPageSet.add(page);
        }
      });
    }

    const chunks = chunkDocument(pages, doc);
    for (const chunk of chunks) {
      for (let p = chunk.pageStart; p <= chunk.pageEnd; p++) {
        if (visualPageSet.has(p)) {
          chunk.hasVisualContent = true;
          break;
        }
      }
    }
    console.log(
      `  -> ${pages.length} pages, ${chunks.length} chunks, ${
        chunks.filter((c) => c.hasVisualContent).length
      } with visual content`
    );
    allChunks.push(...chunks);
  }

  console.log(`Embedding ${allChunks.length} chunks via Voyage...`);
  const { embeddings, model, dimensions } = await embedTexts(
    allChunks.map((c) => c.text),
    "document"
  );

  const flat = new Float32Array(allChunks.length * dimensions);
  embeddings.forEach((vec, i) => flat.set(vec, i * dimensions));

  const meta: IndexMeta = {
    model,
    dimensions,
    chunkCount: allChunks.length,
    builtAt: new Date().toISOString(),
    seasons,
  };

  await writeFile(path.join(DATA_DIR, "chunks.json"), JSON.stringify(allChunks, null, 2));
  await writeFile(path.join(DATA_DIR, "embeddings.f32"), Buffer.from(flat.buffer));
  await writeFile(path.join(DATA_DIR, "index-meta.json"), JSON.stringify(meta, null, 2));

  console.log(
    `Wrote ${allChunks.length} chunks (${dimensions} dims, model ${model}) to ${DATA_DIR}`
  );

  // The bot attaches any {docId}-p{page}.png that exists, so an image left over from an
  // earlier build (e.g. before a manual revision renumbered its pages) would be attached to
  // the wrong citation. Every build regenerates every document, so anything not written
  // above is stale. Done only after the index is written, so a failed build keeps the old
  // images that match the old index.
  const stale = (await readdir(PAGES_DIR)).filter(
    (f) => f.endsWith(".png") && !writtenPageImages.has(f)
  );
  await Promise.all(stale.map((f) => rm(path.join(PAGES_DIR, f))));
  if (stale.length > 0) console.log(`Removed ${stale.length} stale page image(s)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
