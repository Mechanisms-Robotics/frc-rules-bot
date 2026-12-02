const VOYAGE_MODEL = "voyage-3.5";

export async function embedQuery(text: string): Promise<Float32Array> {
  const apiKey = process.env.VOYAGE_API_KEY;
  if (!apiKey) throw new Error("VOYAGE_API_KEY is not set");

  const res = await fetch("https://api.voyageai.com/v1/embeddings", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ input: [text], model: VOYAGE_MODEL, input_type: "query" }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Voyage embeddings request failed: ${res.status} ${res.statusText} ${body}`);
  }

  const json = (await res.json()) as { data: { embedding: number[] }[] };
  return new Float32Array(json.data[0].embedding);
}
