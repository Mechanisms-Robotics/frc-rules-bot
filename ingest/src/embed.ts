const VOYAGE_MODEL = "voyage-3.5";
const BATCH_SIZE = 100;

export interface EmbedResult {
  embeddings: Float32Array[];
  model: string;
  dimensions: number;
}

async function embedBatch(
  texts: string[],
  inputType: "document" | "query",
  apiKey: string
): Promise<number[][]> {
  const res = await fetch("https://api.voyageai.com/v1/embeddings", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ input: texts, model: VOYAGE_MODEL, input_type: inputType }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Voyage embeddings request failed: ${res.status} ${res.statusText} ${body}`);
  }

  const json = (await res.json()) as { data: { embedding: number[]; index: number }[] };
  return json.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
}

export async function embedTexts(
  texts: string[],
  inputType: "document" | "query"
): Promise<EmbedResult> {
  const apiKey = process.env.VOYAGE_API_KEY;
  if (!apiKey) throw new Error("VOYAGE_API_KEY is not set");

  const all: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const batch = texts.slice(i, i + BATCH_SIZE);
    const embeddings = await embedBatch(batch, inputType, apiKey);
    all.push(...embeddings);
  }

  const dimensions = all[0]?.length ?? 0;
  return {
    embeddings: all.map((e) => new Float32Array(e)),
    model: VOYAGE_MODEL,
    dimensions,
  };
}
