import Anthropic from "@anthropic-ai/sdk";

// Sonnet-tier: this only runs at ingestion time (rare, seasonal), not per query, so
// spending a bit more for description quality on diagrams/tables is worth it.
const VISION_MODEL = "claude-sonnet-5";

const PROMPT = `This is a page from a FIRST Robotics Competition (FRC) rules/reference document. \
Describe anything on this page that conveys information a team would need but that plain \
text extraction would miss or garble: diagrams, field drawings, dimensioned parts, tables, \
charts, scoring diagrams, or figures. Be specific and factual (dimensions, part names, \
colors, quantities, spatial relationships) -- this description will be used to answer \
teams' rules questions, so accuracy matters more than prose quality. If the page is purely \
decorative or a title/copyright block with no substantive content, respond with exactly: \
NO_SUBSTANTIVE_CONTENT`;

let client: Anthropic | null = null;
function getClient(): Anthropic {
  if (!client) {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
    client = new Anthropic({ apiKey });
  }
  return client;
}

export async function describePage(pngBuffer: Buffer): Promise<string | null> {
  const message = await getClient().messages.create({
    model: VISION_MODEL,
    max_tokens: 1024,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "image",
            source: {
              type: "base64",
              media_type: "image/png",
              data: pngBuffer.toString("base64"),
            },
          },
          { type: "text", text: PROMPT },
        ],
      },
    ],
  });

  const text = message.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();

  if (text === "" || text === "NO_SUBSTANTIVE_CONTENT") return null;
  return text;
}
