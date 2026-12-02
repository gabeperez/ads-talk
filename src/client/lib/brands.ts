import type { BrandColor } from "../../core/brand-types.ts";

// Dot and chip colors for brands. Each passes 3:1 against both the light and dark
// surfaces, which is the contrast rule for non-text marks.
export const BRAND_HEX: Record<BrandColor, string> = {
  teal: "#14857a",
  orange: "#d4601f",
  violet: "#7b5cc4",
  blue: "#2f6fd0",
  rose: "#c94a6d",
  amber: "#b98307",
  green: "#3d8f3a",
  slate: "#6b7684",
};

export const BRAND_COLOR_LABEL: Record<BrandColor, string> = {
  teal: "Teal",
  orange: "Orange",
  violet: "Violet",
  blue: "Blue",
  rose: "Rose",
  amber: "Amber",
  green: "Green",
  slate: "Slate",
};

export function brandHex(color: string | null | undefined): string {
  return (color && BRAND_HEX[color as BrandColor]) || BRAND_HEX.slate;
}
