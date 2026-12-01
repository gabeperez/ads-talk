import { ingestCsvPayload } from "../connectors/csv-ingester.ts";
import type { ChannelId, EnvBindings } from "../core/types.ts";
import { WorkspaceDB } from "../core/workspace-db.ts";

// Cloudflare Email Worker handler for spoof-proof inbound report drops:
// Route: ingest+<24-char-random-token>@ingest.gabe.social
export async function handleInboundEmail(
  message: ForwardableEmailMessage,
  env: EnvBindings,
): Promise<void> {
  const recipient = (message.to || "").toLowerCase();
  const tokenMatch = recipient.match(/ingest\+([a-zA-Z0-9_-]{12,64})@/);
  if (!tokenMatch) {
    message.setReject("Invalid workspace ingest address");
    return;
  }
  const ingestToken = tokenMatch[1]!;

  const ws = await env.DB.prepare(
    `SELECT id, allowed_ingest_senders_json, currency FROM workspaces WHERE ingest_email_token = ?`,
  )
    .bind(ingestToken)
    .first<{ id: string; allowed_ingest_senders_json: string; currency: string }>();

  if (!ws) {
    message.setReject("Unknown or rotated workspace ingest token");
    return;
  }

  // Enforce optional per-workspace sender allowlist to prevent spoofed report injection.
  const allowedSenders = JSON.parse(ws.allowed_ingest_senders_json || "[]") as string[];
  const sender = (message.from || "").toLowerCase();
  if (allowedSenders.length > 0) {
    const allowed = allowedSenders.some((entry) => {
      const clean = entry.toLowerCase().trim();
      return clean.startsWith("@") ? sender.endsWith(clean) : sender === clean;
    });
    if (!allowed) {
      message.setReject("Sender is not on this workspace's allowed report senders list");
      return;
    }
  }

  // Extract raw email body and look for CSV attachment or inline CSV payload.
  const rawBytes = new Uint8Array(await new Response(message.raw).arrayBuffer());
  const rawText = new TextDecoder("utf-8", { fatal: false }).decode(rawBytes);

  const wdb = WorkspaceDB.openSystem(env.DB, ws.id, `email_worker:${sender}`);
  const csvPart = extractCsvFromRawEmail(rawText);

  if (!csvPart) {
    await wdb.logAudit({
      action: "email.received_no_csv",
      resourceType: "email_ingest",
      resourceId: crypto.randomUUID(),
      summary: `Inbound email from ${sender} contained no CSV attachment`,
    });
    return;
  }

  const subject = (message.headers.get("subject") || "").toLowerCase();
  const channel: ChannelId = subject.includes("meta") || subject.includes("facebook")
    ? "meta_ads"
    : subject.includes("tiktok")
      ? "tiktok_ads"
      : subject.includes("x ") || subject.includes("twitter")
        ? "x_ads"
        : "csv_email";
  const sourceType = channel === "csv_email" ? "revenue" : "paid";

  await ingestCsvPayload({
    wdb,
    storage: env.STORAGE,
    filename: csvPart.filename,
    bytes: csvPart.bytes,
    channel,
    sourceType,
    currency: ws.currency,
  });
}

function extractCsvFromRawEmail(raw: string): { filename: string; bytes: Uint8Array } | null {
  const boundaryMatch = raw.match(/boundary="?([^"\r\n;]+)"?/i);
  if (!boundaryMatch) return null;
  const boundary = `--${boundaryMatch[1]!}`;
  const parts = raw.split(boundary);

  for (const part of parts) {
    if (!part.toLowerCase().includes(".csv") && !part.toLowerCase().includes("text/csv")) continue;
    const filenameMatch = part.match(/filename="?([^"\r\n;]+)"?/i);
    const filename = filenameMatch?.[1] || "email-report.csv";
    const splitIdx = part.indexOf("\r\n\r\n");
    const altIdx = part.indexOf("\n\n");
    const bodyStart = splitIdx !== -1 ? splitIdx + 4 : altIdx !== -1 ? altIdx + 2 : -1;
    if (bodyStart === -1) continue;
    const headers = part.slice(0, bodyStart).toLowerCase();
    const body = part.slice(bodyStart).trim();

    if (headers.includes("content-transfer-encoding: base64")) {
      const cleaned = body.replace(/\s+/g, "");
      const binary = atob(cleaned);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return { filename, bytes };
    }
    return { filename, bytes: new TextEncoder().encode(body) };
  }
  return null;
}
