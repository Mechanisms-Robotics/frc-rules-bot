import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const RENDER_DPI = 150;

// Requires poppler-utils (pdftoppm) on the machine running ingestion -- not deployed,
// so this is a one-time local dev dependency, not something the Cloud Function needs.
export async function renderPageToPng(pdfPath: string, page: number): Promise<Buffer> {
  const dir = await mkdtemp(path.join(tmpdir(), "frc-rules-bot-render-"));
  const outPrefix = path.join(dir, "page");
  try {
    await execFileAsync("pdftoppm", [
      "-f",
      String(page),
      "-l",
      String(page),
      "-r",
      String(RENDER_DPI),
      "-png",
      "-singlefile",
      pdfPath,
      outPrefix,
    ]);
    return await readFile(`${outPrefix}.png`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface RgbImage {
  width: number;
  height: number;
  pixels: Buffer; // RGB, 3 bytes per pixel, row-major
}

// Renders every page at low resolution as raw RGB, for checking background colors
// (blue-box detection in extractText.ts). PPM output needs no image-decoding library.
export async function renderAllPagesRgb(pdfPath: string, dpi: number): Promise<RgbImage[]> {
  const dir = await mkdtemp(path.join(tmpdir(), "frc-rules-bot-render-"));
  try {
    await execFileAsync("pdftoppm", ["-r", String(dpi), pdfPath, path.join(dir, "page")], {
      maxBuffer: 1024 * 1024 * 64,
    });
    // pdftoppm zero-pads page numbers to the width of the page count, so names sort in order.
    const files = (await readdir(dir)).filter((f) => f.endsWith(".ppm")).sort();
    return Promise.all(files.map(async (f) => parsePpm(await readFile(path.join(dir, f)))));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Binary PPM (P6): "P6", width, height, maxval (255), separated by whitespace, then pixels.
function parsePpm(data: Buffer): RgbImage {
  const fields: number[] = [];
  let i = 2; // skip "P6"
  while (fields.length < 3) {
    while (/\s/.test(String.fromCharCode(data[i]))) i++;
    const start = i;
    while (!/\s/.test(String.fromCharCode(data[i]))) i++;
    fields.push(Number(data.subarray(start, i).toString()));
  }
  return { width: fields[0], height: fields[1], pixels: data.subarray(i + 1) };
}
