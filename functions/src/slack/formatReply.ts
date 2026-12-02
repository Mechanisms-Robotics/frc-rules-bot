import { formatSeasonList, type AnswerResult } from "../generation/answerQuestion.js";

export function formatReply(result: AnswerResult): string {
  // Some requested seasons aren't indexed, but others were searched: say what's missing.
  const seasonNote =
    result.missingSeasons.length > 0 && result.searchedSeasons.length > 0
      ? `\n\n_I don't have the ${formatSeasonList(result.missingSeasons)} FRC documents indexed yet, ` +
        `so this answer covers ${formatSeasonList(result.searchedSeasons)} only._`
      : "";

  if (result.citations.length === 0) {
    return `${result.answer}${seasonNote}`;
  }

  const sources = result.citations
    .map((c) => `[${c.marker}] ${c.docTitle}, p.${c.page}${c.section ? ` — ${c.section}` : ""}`)
    .join("\n");

  return `${result.answer}${seasonNote}\n\n*Sources:*\n${sources}`;
}
