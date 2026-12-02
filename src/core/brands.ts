import { BRAND_COLORS, type Brand, type BrandColor, type BrandSuggestion } from "./brand-types.ts";
import { createId } from "./crypto.ts";
import { NotFoundError, type WorkspaceDB } from "./workspace-db.ts";

// ---------------------------------------------------------------------------
// Suggestions (pure)
// ---------------------------------------------------------------------------

export interface SuggestInput {
  id: string;
  name: string;
  channel: string;
  parentName?: string | null;
}

// Words that describe the property or platform rather than the business.
const STOPWORDS = new Set([
  "ga4", "ua", "gtm", "tag", "shopify", "store", "app", "shop", "with", "create", "the", "my", "inc", "llc",
  "co", "com", "asia", "net", "io", "jp", "org", "www", "web", "site", "official", "page", "ads", "account",
  "portal", "and", "of", "for", "a", "an", "ltd", "pte", "kk", "s",
]);

// Parent names that say nothing about the brand.
const GENERIC_PARENTS = new Set([
  "default", "google analytics", "analytics", "my business", "all web site data", "default account",
  "demo account", "test", "test account",
]);
const BUSINESS_WORDS = new Set([
  "inc", "llc", "co", "studio", "studios", "group", "media", "labs", "lab", "store", "shop", "agency",
  "marketing", "company", "ltd", "holdings", "brand", "brands", "corp", "kk", "pte", "communications",
]);

function rawWords(name: string): string[] {
  return name.split(/[^A-Za-z0-9]+/).filter(Boolean);
}

// Random suffixes (firebase project ids, hashes) and machine ids carry no brand meaning.
function isHashLike(token: string): boolean {
  if (/\d/.test(token) && /[a-z]/.test(token)) return true;
  if (/^\d+$/.test(token)) return true;
  if (token.length >= 20) return true;
  return false;
}

export function brandTokens(name: string): string[] {
  const out: string[] = [];
  for (const w of rawWords(name)) {
    const t = w.toLowerCase();
    if (t.length < 2 || STOPWORDS.has(t) || isHashLike(t)) continue;
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

function normalizedName(tokens: string[]): string {
  return tokens.join(" ");
}

export function isUsefulParent(parent: string | null | undefined): boolean {
  if (!parent) return false;
  const p = parent.trim().toLowerCase();
  if (!p || GENERIC_PARENTS.has(p)) return false;
  const words = rawWords(parent.trim());
  // "Juan Perez" style personal accounts often hold unrelated properties.
  const personLike =
    words.length >= 2 &&
    words.length <= 3 &&
    words.every((w) => /^[A-Z][a-z]+$/.test(w)) &&
    !words.some((w) => BUSINESS_WORDS.has(w.toLowerCase()));
  return !personLike;
}

class UnionFind {
  private parent: number[];
  constructor(n: number) {
    this.parent = Array.from({ length: n }, (_, i) => i);
  }
  find(i: number): number {
    while (this.parent[i] !== i) {
      this.parent[i] = this.parent[this.parent[i]!]!;
      i = this.parent[i]!;
    }
    return i;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent[rb] = ra;
  }
}

// Most common original spelling of a token across the names; title-cased if all lowercase.
function displayToken(token: string, names: string[]): string {
  const counts = new Map<string, number>();
  for (const n of names) {
    for (const w of rawWords(n)) {
      if (w.toLowerCase() === token) counts.set(w, (counts.get(w) ?? 0) + 1);
    }
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1] || (b[0] < a[0] ? -1 : 1))[0]?.[0] ?? token;
  return best === best.toLowerCase() ? best.charAt(0).toUpperCase() + best.slice(1) : best;
}

export function suggestBrands(inputs: SuggestInput[]): BrandSuggestion[] {
  const tokens = inputs.map((i) => brandTokens(i.name));
  const uf = new UnionFind(inputs.length);
  const nameLinked = new Set<number>(); // members joined by a name rule
  const parentLinked = new Set<number>();

  for (let a = 0; a < inputs.length; a++) {
    for (let b = a + 1; b < inputs.length; b++) {
      const ta = tokens[a]!;
      const tb = tokens[b]!;
      if (ta.length === 0 || tb.length === 0) continue;
      const shared = ta.filter((t) => tb.includes(t));
      const sameName = normalizedName(ta) === normalizedName(tb);
      const singleContained = (ta.length === 1 && tb.includes(ta[0]!)) || (tb.length === 1 && ta.includes(tb[0]!));
      if (sameName || singleContained || shared.length >= 2) {
        uf.union(a, b);
        nameLinked.add(a);
        nameLinked.add(b);
      }
    }
  }

  // Parent accounts link only small, clearly-named groups.
  const byParent = new Map<string, number[]>();
  inputs.forEach((inp, i) => {
    if (!isUsefulParent(inp.parentName)) return;
    const key = inp.parentName!.trim().toLowerCase();
    byParent.set(key, [...(byParent.get(key) ?? []), i]);
  });
  for (const members of byParent.values()) {
    if (members.length < 2 || members.length > 8) continue;
    for (const m of members.slice(1)) {
      if (uf.find(m) !== uf.find(members[0]!)) {
        parentLinked.add(m);
        parentLinked.add(members[0]!);
      }
      uf.union(members[0]!, m);
    }
  }

  const groups = new Map<number, number[]>();
  inputs.forEach((_, i) => {
    const r = uf.find(i);
    groups.set(r, [...(groups.get(r) ?? []), i]);
  });

  const out: BrandSuggestion[] = [];
  for (const members of groups.values()) {
    const names = members.map((i) => inputs[i]!.name);
    const ids = members.map((i) => inputs[i]!.id);
    if (members.length === 1) {
      const only = inputs[members[0]!]!;
      out.push({
        key: `single:${only.id}`,
        name: only.name.trim(),
        confidence: "single",
        reason: "No other account matched this name.",
        connectionIds: ids,
        existingBrandId: null,
      });
      continue;
    }

    const memberTokens = members.map((i) => tokens[i]!);
    const common = memberTokens[0]!.filter((t) => memberTokens.every((ts) => ts.includes(t)));
    const usesParent = members.some((i) => parentLinked.has(i));
    const parentNames = [...new Set(members.map((i) => inputs[i]!.parentName?.trim()).filter(Boolean))] as string[];

    let name: string;
    let reason: string;
    if (common.length > 0) {
      // Keep the order the words appear in the most common source name.
      name = common.map((t) => displayToken(t, names)).join(" ");
      reason =
        common.length === 1
          ? `All ${members.length} names contain "${name}".`
          : `All ${members.length} names share "${name}".`;
    } else {
      const freq = new Map<string, number>();
      for (const ts of memberTokens) for (const t of ts) freq.set(t, (freq.get(t) ?? 0) + 1);
      const top = [...freq.entries()].sort((a, b) => b[1] - a[1])[0];
      if (top && top[1] >= 2) {
        name = displayToken(top[0], names);
        reason = `${top[1]} of ${members.length} names contain "${name}"${usesParent ? " and they share a parent account" : ""}.`;
      } else {
        name = parentNames[0] ?? names[0]!;
        reason = `They belong to the same parent account "${name}".`;
      }
    }
    if (usesParent && common.length > 0 && parentNames.length === 1) {
      reason = `${reason.replace(/\.$/, "")}, and they share the parent account "${parentNames[0]}".`;
    }

    out.push({
      key: `group:${[...ids].sort().join(",")}`,
      name,
      confidence: confidenceFor(memberTokens, usesParent && !members.every((i) => nameLinked.has(i))),
      reason,
      connectionIds: ids,
      existingBrandId: null,
    });
  }

  const rank = { high: 0, medium: 1, single: 2 } as const;
  return out.sort(
    (a, b) => rank[a.confidence] - rank[b.confidence] || b.connectionIds.length - a.connectionIds.length || a.name.localeCompare(b.name),
  );
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

interface BrandRow {
  id: string;
  name: string;
  color: string;
}

function asColor(c: string | null | undefined): BrandColor {
  return (BRAND_COLORS as readonly string[]).includes(c ?? "") ? (c as BrandColor) : "teal";
}

export async function listBrands(wdb: WorkspaceDB): Promise<{ brands: Brand[]; unassignedConnectionIds: string[] }> {
  const [brands, conns] = await Promise.all([
    wdb.all<BrandRow>(`SELECT id, name, color FROM brands WHERE workspace_id = ? ORDER BY name COLLATE NOCASE`),
    wdb.all<{ id: string; account_id: string; channel: string; brand_id: string | null }>(
      `SELECT id, account_id, channel, brand_id FROM connections WHERE workspace_id = ? ORDER BY created_at`,
    ),
  ]);
  const known = new Set(brands.map((b) => b.id));
  const result: Brand[] = brands.map((b) => {
    const mine = conns.filter((c) => c.brand_id === b.id);
    return {
      id: b.id,
      name: b.name,
      color: asColor(b.color),
      connectionIds: mine.map((c) => c.id),
      accountIds: [...new Set(mine.map((c) => c.account_id))],
      channels: [...new Set(mine.map((c) => c.channel))],
    };
  });
  return {
    brands: result,
    unassignedConnectionIds: conns.filter((c) => !c.brand_id || !known.has(c.brand_id)).map((c) => c.id),
  };
}

export async function getBrand(wdb: WorkspaceDB, brandId: string): Promise<Brand> {
  const { brands } = await listBrands(wdb);
  const b = brands.find((x) => x.id === brandId);
  if (!b) throw new NotFoundError("Brand not found");
  return b;
}

export class BrandNameTakenError extends Error {
  constructor(name: string) {
    super(`A brand named "${name}" already exists in this workspace.`);
    this.name = "BrandNameTakenError";
  }
}

async function findBrandByName(wdb: WorkspaceDB, name: string): Promise<BrandRow | null> {
  return wdb.first<BrandRow>(
    `SELECT id, name, color FROM brands WHERE workspace_id = ? AND name = ? COLLATE NOCASE`,
    name.trim(),
  );
}

async function nextColor(wdb: WorkspaceDB): Promise<BrandColor> {
  const row = await wdb.first<{ n: number }>(`SELECT COUNT(*) AS n FROM brands WHERE workspace_id = ?`);
  return BRAND_COLORS[Number(row?.n ?? 0) % BRAND_COLORS.length]!;
}

export async function createBrand(wdb: WorkspaceDB, name: string, color?: BrandColor): Promise<Brand> {
  const clean = name.trim();
  if (await findBrandByName(wdb, clean)) throw new BrandNameTakenError(clean);
  const id = createId("brd");
  await wdb.insert("brands", { id, name: clean, color: color ?? (await nextColor(wdb)) });
  return getBrand(wdb, id);
}

export async function updateBrand(wdb: WorkspaceDB, brandId: string, patch: { name?: string; color?: BrandColor }): Promise<Brand> {
  await getBrand(wdb, brandId);
  const updates: Record<string, unknown> = {};
  if (patch.name !== undefined) {
    const clean = patch.name.trim();
    const clash = await findBrandByName(wdb, clean);
    if (clash && clash.id !== brandId) throw new BrandNameTakenError(clean);
    updates.name = clean;
  }
  if (patch.color !== undefined) updates.color = patch.color;
  if (Object.keys(updates).length > 0) await wdb.updateById("brands", brandId, updates);
  return getBrand(wdb, brandId);
}

export async function deleteBrand(wdb: WorkspaceDB, brandId: string): Promise<void> {
  await getBrand(wdb, brandId);
  await wdb.run(`UPDATE connections SET brand_id = NULL WHERE workspace_id = ? AND brand_id = ?`, brandId);
  await wdb.deleteById("brands", brandId);
}

export async function assignBrand(wdb: WorkspaceDB, connectionIds: string[], brandId: string | null): Promise<void> {
  if (connectionIds.length === 0) return;
  if (brandId) await getBrand(wdb, brandId);
  const owned = await wdb.all<{ id: string }>(
    `SELECT id FROM connections WHERE workspace_id = ? AND id IN (SELECT value FROM json_each(?))`,
    JSON.stringify(connectionIds),
  );
  if (owned.length !== new Set(connectionIds).size) throw new NotFoundError("Connection not found");
  // Numbered placeholders: wdb.run binds workspace_id first.
  await wdb.run(
    `UPDATE connections SET brand_id = ?2 WHERE workspace_id = ?1 AND id IN (SELECT value FROM json_each(?3))`,
    brandId,
    JSON.stringify(connectionIds),
  );
}

export async function brandSuggestionsFor(wdb: WorkspaceDB): Promise<BrandSuggestion[]> {
  const [conns, brands] = await Promise.all([
    wdb.all<{ id: string; account_name: string; channel: string; metadata_json: string | null; brand_id: string | null }>(
      `SELECT id, account_name, channel, metadata_json, brand_id FROM connections WHERE workspace_id = ?`,
    ),
    wdb.all<BrandRow>(`SELECT id, name, color FROM brands WHERE workspace_id = ?`),
  ]);
  const known = new Set(brands.map((b) => b.id));
  const unassigned = conns.filter((c) => !c.brand_id || !known.has(c.brand_id));
  const suggestions = suggestBrands(
    unassigned.map((c) => ({ id: c.id, name: c.account_name, channel: c.channel, parentName: parentNameOf(c.metadata_json) })),
  );
  // An existing brand matches by exact name, or when every account in the group carries all
  // of the brand name's words ("Flavas Shopify Store" belongs to an existing "Flavas").
  const byName = new Map(brands.map((b) => [b.name.trim().toLowerCase(), b.id]));
  const nameOf = new Map(unassigned.map((c) => [c.id, c.account_name]));
  const brandWords = brands.map((b) => ({ id: b.id, words: brandTokens(b.name) })).filter((b) => b.words.length > 0);
  return suggestions.map((s) => {
    const exact = byName.get(s.name.trim().toLowerCase());
    if (exact) return { ...s, existingBrandId: exact };
    const memberTokens = s.connectionIds.map((id) => brandTokens(nameOf.get(id) ?? ""));
    const hit = brandWords.find((b) => memberTokens.every((ts) => b.words.every((w) => ts.includes(w))));
    return { ...s, existingBrandId: hit?.id ?? null };
  });
}

export async function applyBrandSuggestions(
  wdb: WorkspaceDB,
  groups: Array<{ name: string; connectionIds: string[]; brandId?: string | null }>,
): Promise<Brand[]> {
  const touched = new Set<string>();
  for (const g of groups) {
    let brandId = g.brandId ?? null;
    if (!brandId) {
      const existing = await findBrandByName(wdb, g.name);
      brandId = existing ? existing.id : (await createBrand(wdb, g.name)).id;
    }
    await assignBrand(wdb, g.connectionIds, brandId);
    touched.add(brandId);
  }
  const { brands } = await listBrands(wdb);
  return brands.filter((b) => touched.has(b.id));
}

export function parentNameOf(metadataJson: string | null | undefined): string | null {
  try {
    const m = JSON.parse(metadataJson || "{}") as { parentName?: unknown };
    return typeof m.parentName === "string" && m.parentName.trim() ? m.parentName.trim() : null;
  } catch {
    return null;
  }
}

// Strong only when one name is nothing but the shared word ("Shop With Cura" -> cura) or
// every name reduces to the same words. Groups held together by a couple of shared words
// ("Juan Perez" / "Juan Gabriel Perez") or by a parent account need a person to confirm.
function confidenceFor(memberTokens: string[][], parentOnly: boolean): "high" | "medium" {
  if (parentOnly) return "medium";
  const common = memberTokens[0]!.filter((t) => memberTokens.every((ts) => ts.includes(t)));
  const key = (ts: string[]) => [...ts].sort().join(" ");
  const identical = memberTokens.every((ts) => key(ts) === key(memberTokens[0]!));
  const anchored = memberTokens.some((ts) => ts.length === 1 && common.includes(ts[0]!));
  return identical || anchored ? "high" : "medium";
}
