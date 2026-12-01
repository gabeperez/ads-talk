import type { ChannelId } from "../../core/types.ts";
import { ga4Adapter } from "./ga4.ts";
import { metaAdsAdapter } from "./meta-ads.ts";
import { facebookOrganicAdapter, instagramOrganicAdapter } from "./meta-organic.ts";
import type { ChannelAdapter } from "./types.ts";
import { windsorAdapter } from "./windsor.ts";

// Every channel with a working API sync. A channel missing here is CSV/email only,
// and the UI must not present it as live-connected.
const ADAPTERS: ChannelAdapter[] = [
  metaAdsAdapter,
  instagramOrganicAdapter,
  facebookOrganicAdapter,
  ga4Adapter,
  windsorAdapter,
];

const BY_CHANNEL = new Map<ChannelId, ChannelAdapter>(ADAPTERS.map((a) => [a.channel, a]));

export function getAdapter(channel: ChannelId): ChannelAdapter | undefined {
  return BY_CHANNEL.get(channel);
}

export function hasLiveSync(channel: ChannelId): boolean {
  return BY_CHANNEL.has(channel);
}
