import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";

import { renderAllPagesRgb, type RgbImage } from "./renderPage.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STANDARD_FONT_DATA_URL =
  path.join(__dirname, "..", "node_modules", "pdfjs-dist", "standard_fonts") + path.sep;

export interface Line {
  text: string;
  fontSize: number;
  // True when the line sits on a blue-box background. FRC manuals put warnings, notes,
  // examples, and "best practices" in blue boxes, which don't carry the weight of the rule.
  inBlueBox?: boolean;
}

export interface PageLines {
  page: number; // 1-indexed
  lines: Line[];
}

// pdfjs text items with roughly the same baseline (transform[5]) belong to the same line.
const LINE_Y_TOLERANCE = 2;

// Blue boxes are only detected from the rendered page (the PDF's text and tags don't mark
// them reliably), so pages are rendered at a low resolution that's enough to see backgrounds.
const BLUE_BOX_DPI = 36;
// A line is in a blue box when at least this share of the pixels behind it are blue-box
// background (the rest are the glyphs themselves).
const BLUE_BOX_MIN_SHARE = 0.25;

// Blue-box background: light blue. The exact shade differs by season (#abd8e7 in 2025/2026,
// #c5e5f1 in 2024), so match the family rather than one color: bright, with clearly more
// green and blue than red. This excludes white, grays, and the dark blue of table headers.
function isBlueBoxBackground(r: number, g: number, b: number): boolean {
  return r >= 150 && b >= 200 && b - r >= 25 && g - r >= 15;
}

// `view` is the page's [xMin, yMin, xMax, yMax] in PDF units, with y increasing upward.
function blueShareBehind(
  img: RgbImage,
  view: number[],
  baseline: number,
  fontSize: number,
  x0: number,
  x1: number
): number {
  const sx = img.width / (view[2] - view[0]);
  const sy = img.height / (view[3] - view[1]);
  const top = Math.max(0, Math.floor((view[3] - baseline - fontSize * 0.8) * sy));
  const bottom = Math.min(img.height - 1, Math.ceil((view[3] - baseline) * sy));
  const left = Math.max(0, Math.floor((x0 - view[0]) * sx));
  const right = Math.min(img.width - 1, Math.ceil((x1 - view[0]) * sx));
  let blue = 0;
  let all = 0;
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      const o = (y * img.width + x) * 3;
      all++;
      if (isBlueBoxBackground(img.pixels[o], img.pixels[o + 1], img.pixels[o + 2])) blue++;
    }
  }
  return all > 0 ? blue / all : 0;
}

export async function extractPages(pdfPath: string): Promise<PageLines[]> {
  const data = await readFile(pdfPath);
  const doc = await pdfjsLib.getDocument({
    data: new Uint8Array(data),
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
  }).promise;
  const images = await renderAllPagesRgb(pdfPath, BLUE_BOX_DPI);
  if (images.length !== doc.numPages) {
    throw new Error(`Rendered ${images.length} pages of ${pdfPath}, expected ${doc.numPages}`);
  }

  const pages: PageLines[] = [];
  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    const page = await doc.getPage(pageNum);
    const content = await page.getTextContent();

    const rows: { y: number; fontSize: number; x0: number; x1: number; parts: string[] }[] = [];
    for (const item of content.items as any[]) {
      const str: string = item.str ?? "";
      if (str.trim() === "") continue;
      const y: number = item.transform[5];
      const x: number = item.transform[4];
      const fontSize: number = Math.abs(item.transform[3]) || 1;

      let row = rows.find((r) => Math.abs(r.y - y) <= LINE_Y_TOLERANCE);
      if (!row) {
        row = { y, fontSize, x0: x, x1: x + item.width, parts: [] };
        rows.push(row);
      }
      row.x0 = Math.min(row.x0, x);
      row.x1 = Math.max(row.x1, x + item.width);
      row.parts.push(str);
    }

    // pdfjs y-coordinates increase upward; sort top-to-bottom for reading order.
    rows.sort((a, b) => b.y - a.y);

    const img = images[pageNum - 1];
    const lines: Line[] = rows
      .map((r) => ({
        text: r.parts.join(" ").replace(/\s+/g, " ").trim(),
        fontSize: r.fontSize,
        inBlueBox:
          blueShareBehind(img, page.view, r.y, r.fontSize, r.x0, r.x1) >= BLUE_BOX_MIN_SHARE,
      }))
      .filter((l) => l.text.length > 0);

    pages.push({ page: pageNum, lines });
  }

  return pages;
}
