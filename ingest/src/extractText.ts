import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STANDARD_FONT_DATA_URL =
  path.join(__dirname, "..", "node_modules", "pdfjs-dist", "standard_fonts") + path.sep;

export interface Line {
  text: string;
  fontSize: number;
}

export interface PageLines {
  page: number; // 1-indexed
  lines: Line[];
}

// pdfjs text items with roughly the same baseline (transform[5]) belong to the same line.
const LINE_Y_TOLERANCE = 2;

export async function extractPages(pdfPath: string): Promise<PageLines[]> {
  const data = await readFile(pdfPath);
  const doc = await pdfjsLib.getDocument({
    data: new Uint8Array(data),
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
  }).promise;

  const pages: PageLines[] = [];
  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    const page = await doc.getPage(pageNum);
    const content = await page.getTextContent();

    const rows: { y: number; fontSize: number; parts: string[] }[] = [];
    for (const item of content.items as any[]) {
      const str: string = item.str ?? "";
      if (str.trim() === "") continue;
      const y: number = item.transform[5];
      const fontSize: number = Math.abs(item.transform[3]) || 1;

      let row = rows.find((r) => Math.abs(r.y - y) <= LINE_Y_TOLERANCE);
      if (!row) {
        row = { y, fontSize, parts: [] };
        rows.push(row);
      }
      row.parts.push(str);
    }

    // pdfjs y-coordinates increase upward; sort top-to-bottom for reading order.
    rows.sort((a, b) => b.y - a.y);

    const lines: Line[] = rows
      .map((r) => ({ text: r.parts.join(" ").replace(/\s+/g, " ").trim(), fontSize: r.fontSize }))
      .filter((l) => l.text.length > 0);

    pages.push({ page: pageNum, lines });
  }

  return pages;
}
