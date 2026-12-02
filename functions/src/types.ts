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
