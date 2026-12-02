import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
