import Anthropic from "@anthropic-ai/sdk";

// Sonnet-tier: this only runs at ingestion time (rare, seasonal), not per query, so
// spending a bit more for description quality on diagrams/tables is worth it.
const VISION_MODEL = "claude-sonnet-5";

const PROMPT = `This is a page from a FIRST Robotics Competition (FRC) rules/reference document. \
Describe anything on this page that conveys information a team would need but that plain \
text extraction would miss or garble: diagrams, field drawings, dimensioned parts, tables, \
charts, scoring diagrams, or figures. Lead with the facts: every table's rows with their \
column values, and every dimension, quantity, point value, and label in the figures. Then add \
spatial relationships or colors only where they carry meaning (e.g. which ALLIANCE, where a \
zone sits on the field), not visual styling such as arrow or highlight colors. Don't repeat \
paragraphs of body text that are already readable as plain text. This description will be \
used to answer teams' rules questions, so accuracy and completeness of the values matter \
more than prose. If the page is purely \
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
    max_tokens: 4096,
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
