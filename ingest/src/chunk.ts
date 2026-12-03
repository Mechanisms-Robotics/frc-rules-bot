import type { PageLines } from "./extractText.js";
import type { Chunk, DocumentMeta } from "./types.js";

// Rough chars-per-token heuristic (~4 chars/token for English) — good enough for sizing,
// no need for a real tokenizer at this corpus size.
const TARGET_CHARS = 2800; // ~700 tokens
const MAX_CHARS = 3200; // ~800 tokens
const OVERLAP_CHARS = 350; // ~10-15% of target

const SECTION_CODE = /^[A-Z]{1,3}\d{2,4}\b/; // e.g. G101, R101, T1
const KEYWORD_HEADING = /^(SECTION|ARTICLE|CHAPTER|PART)\b/i;
const ALL_CAPS_HEADING = /^[A-Z0-9][A-Z0-9 ,'&:\-.]{3,69}$/;

interface FlatLine {
  page: number;
  text: string;
  fontSize: number;
  inBlueBox: boolean;
}

// Marks blue-box text (guidance, not rule text) for the answer model. Applied per chunk, so
// every chunk's markers are balanced even when a chunk starts or ends inside a box.
const BLUE_BOX_START = "[Blue box: guidance, not rule text]";
const BLUE_BOX_END = "[End blue box]";

function linesToText(lines: FlatLine[]): string {
  const out: string[] = [];
  let open = false;
  for (const line of lines) {
    if (line.inBlueBox && !open) out.push(BLUE_BOX_START);
    if (!line.inBlueBox && open) out.push(BLUE_BOX_END);
    open = line.inBlueBox;
    out.push(line.text);
  }
  if (open) out.push(BLUE_BOX_END);
  return out.join("\n");
}

function median(nums: number[]): number {
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function isHeading(line: FlatLine, medianFontSize: number): boolean {
  const t = line.text.trim();
  if (t.length < 3 || t.length > 90) return false;
  if (SECTION_CODE.test(t)) return true;
  if (KEYWORD_HEADING.test(t)) return true;
  if (line.fontSize > medianFontSize * 1.15 && t.length <= 70) return true;
  if (ALL_CAPS_HEADING.test(t) && t === t.toUpperCase()) return true;
  return false;
}

interface Section {
  heading: string | null;
  lines: FlatLine[];
}

function groupIntoSections(lines: FlatLine[], medianFontSize: number): Section[] {
  const sections: Section[] = [{ heading: null, lines: [] }];
  for (const line of lines) {
    if (isHeading(line, medianFontSize)) {
      sections.push({ heading: line.text.trim(), lines: [line] });
    } else {
      sections[sections.length - 1].lines.push(line);
    }
  }
  return sections.filter((s) => s.lines.length > 0);
}

function sectionToChunks(section: Section, doc: DocumentMeta, idPrefix: string): Chunk[] {
  const chunks: Chunk[] = [];
  let buffer: FlatLine[] = [];
  let bufferChars = 0;
  let chunkIndex = 0;

  const flush = () => {
    if (buffer.length === 0) return;
    const pageStart = buffer[0].page;
    const pageEnd = buffer[buffer.length - 1].page;
    const text = linesToText(buffer);
    chunks.push({
      id: `${idPrefix}-${chunkIndex++}`,
      docId: doc.id,
      docTitle: doc.title,
      category: doc.category,
      precedenceRank: doc.precedenceRank,
      effectiveDate: doc.effectiveDate,
      season: doc.season,
      gameName: doc.gameName,
      pageStart,
      pageEnd,
      heading: section.heading,
      text,
      hasVisualContent: false,
    });
  };

  for (const line of section.lines) {
    buffer.push(line);
    bufferChars += line.text.length + 1;

    if (bufferChars >= MAX_CHARS) {
      flush();
      // Seed the next chunk with overlap from the tail of this one.
      let overlap: FlatLine[] = [];
      let overlapChars = 0;
      for (let i = buffer.length - 1; i >= 0 && overlapChars < OVERLAP_CHARS; i--) {
        overlap.unshift(buffer[i]);
        overlapChars += buffer[i].text.length + 1;
      }
      buffer = overlap;
      bufferChars = overlapChars;
    }
  }
  if (bufferChars > 0) flush();

  return chunks;
}

export function chunkDocument(pages: PageLines[], doc: DocumentMeta): Chunk[] {
  const flat: FlatLine[] = pages.flatMap((p) =>
    p.lines.map((l) => ({
      page: p.page,
      text: l.text,
      fontSize: l.fontSize,
      inBlueBox: l.inBlueBox ?? false,
    }))
  );
  if (flat.length === 0) return [];

  const medianFontSize = median(flat.map((l) => l.fontSize));
  const sections = groupIntoSections(flat, medianFontSize);

  const chunks: Chunk[] = [];
  sections.forEach((section, i) => {
    const sectionChars = section.lines.reduce((n, l) => n + l.text.length + 1, 0);
    if (sectionChars <= TARGET_CHARS) {
      const pageStart = section.lines[0].page;
      const pageEnd = section.lines[section.lines.length - 1].page;
      chunks.push({
        id: `${doc.id}-s${i}`,
        docId: doc.id,
        docTitle: doc.title,
        category: doc.category,
        precedenceRank: doc.precedenceRank,
        effectiveDate: doc.effectiveDate,
        season: doc.season,
        gameName: doc.gameName,
        pageStart,
        pageEnd,
        heading: section.heading,
        text: linesToText(section.lines),
        hasVisualContent: false,
      });
    } else {
      chunks.push(...sectionToChunks(section, doc, `${doc.id}-s${i}`));
    }
  });

  return chunks;
}
