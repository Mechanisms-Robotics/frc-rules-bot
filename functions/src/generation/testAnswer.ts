// Local CLI for exercising answerQuestion() before any Slack wiring exists.
// Usage:
//   npm run test-answer                        # run the full golden-qa.json set
//   npm run test-answer -- "some question"      # answer one ad hoc question
import { readFile } from "node:fs/promises";
import path from "node:path";
import dotenv from "dotenv";

import { answerQuestion } from "./answerQuestion.js";

// Matches Firebase's own local-secrets convention (functions/.secret.local), since the
// real secret values live in Secret Manager, not a deployed .env file (see README's
// Deployment section).
dotenv.config({ path: path.resolve(__dirname, "..", "..", ".secret.local") });

const GOLDEN_QA_PATH = path.resolve(__dirname, "..", "..", "..", "ingest", "golden-qa.json");

interface GoldenQuestion {
  id: string;
  question: string;
  expectedAnswerContains: string[];
}

function printResult(question: string, result: Awaited<ReturnType<typeof answerQuestion>>) {
  console.log(`Q: ${question}`);
  console.log(`A: ${result.answer}`);
  console.log(`foundInDocuments: ${result.foundInDocuments}`);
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
  for (const q of golden) {
    const result = await answerQuestion(q.question);
    const contentOk = q.expectedAnswerContains.some((phrase) =>
      result.answer.toLowerCase().includes(phrase.toLowerCase())
    );
    if (contentOk) softPass++;
    console.log(`[${contentOk ? "OK" : "CHECK"}] ${q.id}`);
    printResult(q.question, result);
  }
  console.log(`${softPass}/${golden.length} answers contain an expected phrase (soft check -- read the answers above, this isn't a strict pass/fail).`);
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
