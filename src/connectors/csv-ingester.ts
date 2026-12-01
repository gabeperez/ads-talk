import { createId, sha256Hex } from "../core/crypto.ts";
import type { ChannelId } from "../core/types.ts";
import type { WorkspaceDB } from "../core/workspace-db.ts";
import { type MetricInput, upsertMetrics } from "./store.ts";

// Decodes UTF-8 or Japanese Shift-JIS (common in Japan ticketing/POS/sales exports).
export function decodeCsvBytes(bytes: Uint8Array): { text: string; encoding: "utf-8" | "shift-jis" } {
  try {
    const utf8 = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { text: utf8.replace(/^\uFEFF/, ""), encoding: "utf-8" };
  } catch {
    try {
      const sjis = new TextDecoder("shift-jis").decode(bytes);
      return { text: sjis.replace(/^\uFEFF/, ""), encoding: "shift-jis" };
    } catch {
      const fallback = new TextDecoder("utf-8").decode(bytes);
      return { text: fallback.replace(/^\uFEFF/, ""), encoding: "utf-8" };
    }
  }
}

export function parseCsvText(csvText: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i]!;
    const next = csvText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        currentRow.push(field.trim());
        field = "";
      } else if (ch === "\r" && next === "\n") {
        currentRow.push(field.trim());
        rows.push(currentRow);
        currentRow = [];
        field = "";
        i++;
      } else if (ch === "\n" || ch === "\r") {
        currentRow.push(field.trim());
        rows.push(currentRow);
        currentRow = [];
        field = "";
      } else {
        field += ch;
      }
    }
  }

  if (field.length > 0 || currentRow.length > 0) {
    currentRow.push(field.trim());
    rows.push(currentRow);
  }

  const nonEmpty = rows.filter((r) => r.some((cell) => cell.length > 0));
  if (nonEmpty.length < 2) return [];

  const headers = nonEmpty[0]!.map((h) => h.trim());
  return nonEmpty.slice(1).map((vals) => {
    const obj: Record<string, string> = {};
    for (let i = 0; i < headers.length; i++) {
      obj[headers[i]!] = vals[i] ?? "";
    }
    return obj;
  });
}

function pickField(row: Record<string, string>, aliases: string[]): string {
  const keys = Object.keys(row);
  for (const alias of aliases) {
    const exact = keys.find((k) => k.toLowerCase() === alias.toLowerCase());
    if (exact && row[exact] !== undefined && row[exact] !== "") return row[exact]!;
  }
  for (const alias of aliases) {
    const partial = keys.find((k) => k.toLowerCase().includes(alias.toLowerCase()));
    if (partial && row[partial] !== undefined && row[partial] !== "") return row[partial]!;
  }
  return "";
}

function toNum(val: string): number {
  if (!val) return 0;
  const cleaned = val.replace(/[^0-9.-]/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function normalizeDate(raw: string): string {
  if (!raw) return new Date().toISOString().slice(0, 10);
  const isoMatch = raw.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]!.padStart(2, "0")}-${isoMatch[3]!.padStart(2, "0")}`;
  }
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return new Date().toISOString().slice(0, 10);
}

export async function ingestCsvPayload(params: {
  wdb: WorkspaceDB;
  storage: R2Bucket;
  filename: string;
  bytes: Uint8Array;
  channel: ChannelId;
  sourceType: "paid" | "organic" | "web" | "revenue";
  currency?: string;
}): Promise<{
  rowsIngested: number;
  creativesUpserted: number;
  encoding: "utf-8" | "shift-jis";
  r2Key: string;
}> {
  params.wdb.requireRole("editor");
  const { text, encoding } = decodeCsvBytes(params.bytes);
  const parsedRows = parseCsvText(text);

  const uploadId = createId("upl");
  const safeName = params.filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  const r2Key = params.wdb.buildR2Key("uploads", `${uploadId}_${safeName}`);
  await params.storage.put(r2Key, params.bytes, {
    customMetadata: {
      workspaceId: params.wdb.workspaceId,
      channel: params.channel,
      encoding,
    },
  });

  const ws = await params.wdb.getWorkspace();
  const currency = params.currency || ws.currency || "USD";
  let rowsIngested = 0;
  let creativesUpserted = 0;
  const metricInputs: MetricInput[] = [];

  for (const row of parsedRows) {
    const date = normalizeDate(
      pickField(row, ["date", "day", "reporting starts", "publish time", "日付", "売上日"]),
    );
    const campaignName = pickField(row, ["campaign name", "campaign", "キャンペーン名"]);
    const creativeTitle = pickField(row, [
      "ad name",
      "creative",
      "post title",
      "description",
      "caption",
      "title",
      "広告名",
    ]);

    let campaignId: string | null = null;
    if (campaignName) {
      const extCampaignId = `csv_${(await sha256Hex(`${params.channel}:${campaignName}`)).slice(0, 12)}`;
      const existing = await params.wdb.first<{ id: string }>(
        `SELECT id FROM campaigns WHERE workspace_id = ? AND channel = ? AND external_id = ?`,
        params.channel,
        extCampaignId,
      );
      if (existing) {
        campaignId = existing.id;
      } else {
        campaignId = createId("cmp");
        await params.wdb.insert("campaigns", {
          id: campaignId,
          channel: params.channel,
          external_id: extCampaignId,
          account_id: "csv_import",
          name: campaignName,
          status: "ACTIVE",
          currency,
        });
      }
    }

    let creativeId: string | null = null;
    if (creativeTitle && (params.sourceType === "paid" || params.sourceType === "organic")) {
      const extCreativeId = `csv_${(await sha256Hex(`${params.channel}:${params.sourceType}:${creativeTitle}`)).slice(0, 12)}`;
      const existing = await params.wdb.first<{ id: string }>(
        `SELECT id FROM creative_assets WHERE workspace_id = ? AND channel = ? AND source_type = ? AND external_id = ?`,
        params.channel,
        params.sourceType,
        extCreativeId,
      );
      if (existing) {
        creativeId = existing.id;
      } else {
        creativeId = createId("crt");
        const phash = (await sha256Hex(creativeTitle.toLowerCase().trim())).slice(0, 16);
        await params.wdb.insert("creative_assets", {
          id: creativeId,
          channel: params.channel,
          source_type: params.sourceType,
          external_id: extCreativeId,
          phash,
          media_type: "image",
          title: creativeTitle.slice(0, 120),
          caption: creativeTitle,
        });
        creativesUpserted++;
      }
    }

    const spend = toNum(pickField(row, ["spend", "amount spent", "cost", "消化金額", "広告費"]));
    const impressions = Math.round(toNum(pickField(row, ["impressions", "views", "インプレッション"])));
    const reach = Math.round(toNum(pickField(row, ["reach", "リーチ"])));
    const clicks = Math.round(toNum(pickField(row, ["clicks", "link clicks", "クリック"])));
    const video3s = Math.round(toNum(pickField(row, ["3-second video plays", "video_3s", "3s views"])));
    const thruplays = Math.round(toNum(pickField(row, ["thruplays", "video_thruplays", "15s views"])));
    const conversions = toNum(
      pickField(row, ["conversions", "purchases", "results", "orders", "tickets", "販売枚数", "件数"]),
    );
    const revenue = toNum(
      pickField(row, ["revenue", "purchase conversion value", "sales", "total sales", "売上", "金額"]),
    );
    const likes = Math.round(toNum(pickField(row, ["likes", "reactions", "いいね"])));
    const comments = Math.round(toNum(pickField(row, ["comments", "コメント"])));
    const shares = Math.round(toNum(pickField(row, ["shares", "reposts", "シェア"])));
    const saves = Math.round(toNum(pickField(row, ["saves", "bookmarks", "保存"])));
    const sessions = Math.round(toNum(pickField(row, ["sessions", "セッション"])));
    const frequency = toNum(pickField(row, ["frequency", "フリークエンシー"]));

    metricInputs.push({
      date,
      channel: params.channel,
      sourceType: params.sourceType,
      accountId: "csv_import",
      campaignId,
      creativeId,
      attributionWindow: "csv_reported",
      currency,
      spend,
      impressions,
      reach,
      clicks,
      video3sViews: video3s,
      videoThruplays: thruplays,
      conversions,
      revenue,
      organicLikes: likes,
      organicComments: comments,
      organicShares: shares,
      organicSaves: saves,
      sessions,
      frequency,
    });
    rowsIngested++;
  }

  // Re-uploading the same report updates rows in place instead of doubling them.
  await upsertMetrics(params.wdb, metricInputs);

  await params.wdb.logAudit({
    action: "csv.ingested",
    resourceType: "upload",
    resourceId: uploadId,
    summary: `Ingested ${rowsIngested} rows (${encoding}) for ${params.channel} from ${params.filename}`,
    payload: { r2Key, rowsIngested, creativesUpserted, channel: params.channel, sourceType: params.sourceType },
  });

  return { rowsIngested, creativesUpserted, encoding, r2Key };
}
