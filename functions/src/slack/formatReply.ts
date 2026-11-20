import type { AnswerResult } from "../generation/answerQuestion.js";

export function formatReply(result: AnswerResult): string {
  if (result.citations.length === 0) {
    return result.answer;
  }

  const sources = result.citations
    .map((c) => `[${c.marker}] ${c.docTitle}, p.${c.page}${c.section ? ` — ${c.section}` : ""}`)
    .join("\n");

  return `${result.answer}\n\n*Sources:*\n${sources}`;
}
