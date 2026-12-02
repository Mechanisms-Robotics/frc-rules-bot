export interface DocumentMeta {
  id: string;
  filename: string;
  title: string;
  category: string;
  effectiveDate: string; // ISO date
  precedenceRank: number;
  season: number;
  gameName: string;
  // Manual overrides for which pages get vision-assisted extraction, on top of the
  // automatic low-text-density heuristic.
  visionPageOverride?: {
    include?: number[];
    exclude?: number[];
  };
}

export interface PageText {
  page: number; // 1-indexed
  text: string;
  headingGuess: string | null;
}

export interface Chunk {
  id: string;
  docId: string;
  docTitle: string;
  category: string;
  precedenceRank: number;
  effectiveDate: string;
  season: number;
  gameName: string;
  pageStart: number;
  pageEnd: number;
  heading: string | null;
  text: string;
  hasVisualContent: boolean;
}

export interface GoldenQuestion {
  id: string;
  question: string;
  // Retrieval target; questions without one are end-to-end only (npm run test-answer).
  expectedDocId?: string;
  expectedPageRange?: [number, number];
  expectedAnswerContains: string[];
  // Seasons to search in the retrieval eval; defaults to the current season.
  seasons?: number[];
  // End-to-end (test-answer) checks.
  expectedSeasons?: number[];
  expectNotIndexed?: boolean;
  expectNotFound?: boolean;
  history?: { role: "user" | "assistant"; content: string }[];
}

export interface IndexMeta {
  model: string;
  dimensions: number;
  chunkCount: number;
  builtAt: string;
  // Indexed seasons, newest first; seasons[0] is the current season.
  seasons: SeasonInfo[];
}

export interface SeasonInfo {
  season: number;
  gameName: string;
}
