// Local CLI for exercising answerQuestion() before any Slack wiring exists.
// Usage:
//   npm run test-answer                        # run the full golden-qa.json set
//   npm run test-answer -- "some question"      # answer one ad hoc question
import { readFile } from "node:fs/promises";
import path from "node:path";
import dotenv from "dotenv";

import { answerQuestion, type ConversationTurn } from "./answerQuestion.js";

// Matches Firebase's own local-secrets convention (functions/.secret.local), since the
// real secret values live in Secret Manager, not a deployed .env file (see README's
// Deployment section).
dotenv.config({ path: path.resolve(__dirname, "..", "..", ".secret.local") });

const GOLDEN_QA_PATH = path.resolve(__dirname, "..", "..", "..", "ingest", "golden-qa.json");

// Subset of ingest/src/types.ts GoldenQuestion used here.
interface GoldenQuestion {
  id: string;
  question: string;
  expectedAnswerContains: string[];
  expectedSeasons?: number[];
  expectNotIndexed?: boolean;
  expectNotFound?: boolean;
  history?: ConversationTurn[];
}

function sameSet(a: number[], b: number[]): boolean {
  const sa = new Set(a);
  return sa.size === new Set(b).size && b.every((x) => sa.has(x));
}

function printResult(question: string, result: Awaited<ReturnType<typeof answerQuestion>>) {
  console.log(`Q: ${question}`);
  console.log(`A: ${result.answer}`);
  console.log(
    `foundInDocuments: ${result.foundInDocuments}; searched: [${result.searchedSeasons}]; missing: [${result.missingSeasons}]`
  );
  for (const c of result.citations) {
    console.log(
      `  [${c.marker}] ${c.docTitle}, p.${c.page}${c.section ? ` — ${c.section}` : ""}${
        c.imagePath ? " (image available)" : ""
      }`
    );
  }
  console.log();
}

async function runOne(question: string) {
  const result = await answerQuestion(question);
  printResult(question, result);
}

async function runGolden() {
  const golden: GoldenQuestion[] = JSON.parse(await readFile(GOLDEN_QA_PATH, "utf-8"));
  let softPass = 0;
  const strictFailures: string[] = [];
  for (const q of golden) {
    const result = await answerQuestion(q.question, q.history ?? []);
    const contentOk = q.expectedAnswerContains.some((phrase) =>
      result.answer.toLowerCase().includes(phrase.toLowerCase())
    );
    if (contentOk) softPass++;

    // Strict checks: season planning, not-indexed replies, and not-found refusals.
    const failures: string[] = [];
    const planned = [...result.searchedSeasons, ...result.missingSeasons];
    if (q.expectedSeasons && !sameSet(planned, q.expectedSeasons)) {
      failures.push(`seasons [${planned}] != expected [${q.expectedSeasons}]`);
    }
    if (q.expectNotIndexed && result.searchedSeasons.length > 0) {
      failures.push("expected a not-indexed reply, but documents were searched");
    }
    if (q.expectNotFound && result.foundInDocuments) {
      failures.push("expected foundInDocuments: false");
    }
    if (failures.length > 0) strictFailures.push(`${q.id}: ${failures.join("; ")}`);

    console.log(`[${failures.length > 0 ? "FAIL" : contentOk ? "OK" : "CHECK"}] ${q.id}`);
    printResult(q.question, result);
  }
  console.log(`${softPass}/${golden.length} answers contain an expected phrase (soft check -- read the answers above, this isn't a strict pass/fail).`);
  if (strictFailures.length > 0) {
    console.error(`Strict check failures:\n  ${strictFailures.join("\n  ")}`);
    process.exit(1);
  }
  console.log("All strict checks (seasons, not-indexed, not-found) passed.");
}

async function main() {
  const arg = process.argv.slice(2).join(" ").trim();
  if (arg) {
    await runOne(arg);
  } else {
    await runGolden();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
