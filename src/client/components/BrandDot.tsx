import { brandHex } from "../lib/brands.ts";

export function BrandDot({ color, size = 8 }: { color: string | null | undefined; size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block shrink-0 rounded-full"
      style={{ width: size, height: size, backgroundColor: brandHex(color) }}
    />
  );
}
