// Retrieval-only regression check: for each golden question, does the expected
// document/page show up in the top-K search results? Run after every build-index,
// before deploying, to catch chunking/embedding regressions.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "dotenv/config";

import { loadIndex, search } from "./search.js";
import type { GoldenQuestion } from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN_QA_PATH = path.resolve(__dirname, "..", "golden-qa.json");
const TOP_K = 8;
const PASS_RATE_THRESHOLD = 0.8;

function rangesOverlap(a: [number, number], bStart: number, bEnd: number): boolean {
  return a[0] <= bEnd && a[1] >= bStart;
}

async function main() {
  // Questions without a retrieval target are end-to-end only (npm run test-answer).
  const golden = (JSON.parse(await readFile(GOLDEN_QA_PATH, "utf-8")) as GoldenQuestion[]).filter(
    (q): q is GoldenQuestion & Required<Pick<GoldenQuestion, "expectedDocId" | "expectedPageRange">> =>
      q.expectedDocId !== undefined && q.expectedPageRange !== undefined
  );
  if (golden.length === 0) {
    console.log(`No questions in ${GOLDEN_QA_PATH} yet.`);
    return;
  }

  const index = await loadIndex();

  let passCount = 0;
  const rows: string[] = [];

  for (const q of golden) {
    const results = await search(index, q.question, TOP_K, q.seasons ?? [index.currentSeason]);
    const hitRank = results.findIndex(
      (r) =>
        r.chunk.docId === q.expectedDocId &&
        rangesOverlap(q.expectedPageRange, r.chunk.pageStart, r.chunk.pageEnd)
    );
    const passed = hitRank !== -1;
    if (passed) passCount++;

    const contentHit =
      hitRank !== -1 &&
      q.expectedAnswerContains.some((phrase) =>
        results[hitRank].chunk.text.toLowerCase().includes(phrase.toLowerCase())
      );

    const status = passed ? `PASS (rank ${hitRank + 1})` : "FAIL";
    const contentNote = passed ? (contentHit ? ", content confirmed" : ", content NOT found in chunk") : "";
    rows.push(`[${status}${contentNote}] ${q.id}: "${q.question}"`);
    if (!passed) {
      rows.push(
        `    expected ${q.expectedDocId} p.${q.expectedPageRange[0]}-${q.expectedPageRange[1]}; ` +
          `top result was ${results[0]?.chunk.docId} p.${results[0]?.chunk.pageStart}-${results[0]?.chunk.pageEnd} ` +
          `(score ${results[0]?.score.toFixed(3)})`
      );
    }
  }

  console.log(rows.join("\n"));
  const passRate = passCount / golden.length;
  console.log(
    `\n${passCount}/${golden.length} passed (${(passRate * 100).toFixed(0)}%), threshold ${(
      PASS_RATE_THRESHOLD * 100
    ).toFixed(0)}%`
  );

  if (passRate < PASS_RATE_THRESHOLD) {
    console.error("Retrieval eval below threshold.");
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
