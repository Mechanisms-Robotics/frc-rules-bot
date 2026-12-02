import crypto from "node:crypto";
import type { Request } from "express";

const MAX_TIMESTAMP_SKEW_SECONDS = 60 * 5;

/**
 * Verifies Slack's request signature per https://api.slack.com/authentication/verifying-requests-from-slack
 * Requires req.rawBody, which Firebase Functions preserves specifically for this kind of
 * webhook signature verification (the same pattern Stripe/GitHub webhook integrations use).
 */
export function isValidSlackRequest(req: Request, signingSecret: string): boolean {
  const timestamp = req.header("x-slack-request-timestamp");
  const signature = req.header("x-slack-signature");
  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!timestamp || !signature || !rawBody || !signingSecret) return false;

  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(age) || age > MAX_TIMESTAMP_SKEW_SECONDS) return false;

  const baseString = `v0:${timestamp}:${rawBody.toString("utf8")}`;
  const computed = `v0=${crypto.createHmac("sha256", signingSecret).update(baseString).digest("hex")}`;

  const a = Buffer.from(computed);
  const b = Buffer.from(signature);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
