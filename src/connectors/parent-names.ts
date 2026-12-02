import type { AdapterContext } from "./adapters/types.ts";

// Brand suggestions use the platform parent (GA4 account, Meta business). Connections made
// before it was recorded learn it on their next sync. Best effort: never fails a sync.
export function needsParentName(ctx: AdapterContext): boolean {
  const p = ctx.connection.metadata.parentName;
  return !(typeof p === "string" && p.trim().length > 0) && ctx.connection.metadata.parentNameChecked !== true;
}

export async function saveParentName(ctx: AdapterContext, parentName: string | null | undefined): Promise<void> {
  try {
    const clean = typeof parentName === "string" ? parentName.trim() : "";
    // Remember that we looked, so accounts without a parent are not re-queried every sync.
    ctx.connection.metadata = clean
      ? { ...ctx.connection.metadata, parentName: clean }
      : { ...ctx.connection.metadata, parentNameChecked: true };
    await ctx.wdb.updateById("connections", ctx.connection.id, { metadata_json: JSON.stringify(ctx.connection.metadata) });
  } catch {
    // Metadata is a convenience; the sync result matters more.
  }
}
