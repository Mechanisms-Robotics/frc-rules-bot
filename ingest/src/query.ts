// Scratch CLI to sanity-check retrieval quality after building the index.
// Usage: npm run query -- "does a robot need bumpers?"
//        npm run query -- --season 2025 "..."   (repeatable; default: all indexed seasons)
import "dotenv/config";

import { loadIndex, search } from "./search.js";

const TOP_K = 5;

async function main() {
  const args = process.argv.slice(2);
  const seasons: number[] = [];
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--season") seasons.push(Number(args[++i]));
    else words.push(args[i]);
  }
  const question = words.join(" ").trim();
  if (!question || seasons.some((s) => !Number.isInteger(s))) {
    console.error('Usage: npm run query -- [--season YYYY]... "your question here"');
    process.exit(1);
  }

  const index = await loadIndex();
  const searchSeasons = seasons.length > 0 ? seasons : index.meta.seasons.map((s) => s.season);
  const results = await search(index, question, TOP_K, searchSeasons);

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
