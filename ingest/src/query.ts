// Scratch CLI to sanity-check retrieval quality after building the index.
// Usage: npm run query -- "does a robot need bumpers?"
import "dotenv/config";

import { loadIndex, search } from "./search.js";

const TOP_K = 5;

async function main() {
  const question = process.argv.slice(2).join(" ").trim();
  if (!question) {
    console.error('Usage: npm run query -- "your question here"');
    process.exit(1);
  }

  const index = await loadIndex();
  const results = await search(index, question, TOP_K);

  console.log(`\nTop ${TOP_K} results for: "${question}"\n`);
  for (const { chunk, score } of results) {
    console.log(
      `[${score.toFixed(3)}] ${chunk.docTitle} p.${chunk.pageStart}-${chunk.pageEnd}` +
        (chunk.heading ? ` — ${chunk.heading}` : "")
    );
    console.log(`  ${chunk.text.slice(0, 220).replace(/\n/g, " ")}...\n`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
