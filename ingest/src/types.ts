export interface DocumentMeta {
  id: string;
  filename: string;
  title: string;
  category: string;
  effectiveDate: string; // ISO date
  precedenceRank: number;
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
  pageStart: number;
  pageEnd: number;
  heading: string | null;
  text: string;
  hasVisualContent: boolean;
}

export interface GoldenQuestion {
  id: string;
  question: string;
  expectedDocId: string;
  expectedPageRange: [number, number];
  expectedAnswerContains: string[];
}

export interface IndexMeta {
  model: string;
  dimensions: number;
  chunkCount: number;
  builtAt: string;
}
