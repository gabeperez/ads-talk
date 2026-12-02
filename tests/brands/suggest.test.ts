import { describe, expect, it } from "vitest";
import { brandTokens, isUsefulParent, suggestBrands, type SuggestInput } from "../../src/core/brands.ts";

// Real account names from a workspace that mixes many brands.
const NAMES: Array<[string, string]> = [
  ["c1", "Create With Cura - GA4"],
  ["c2", "Create With Cura Shopify App"],
  ["c3", "Cura Longevity - GA4"],
  ["c4", "Shop With Cura"],
  ["f1", "Flavas Shopify Store"],
  ["f2", "Flavas UA Tag - GA4"],
  ["f3", "Flavas UA Tag - GA4"],
  ["m1", "Monolith Jobs"],
  ["m2", "Monolith Marketing"],
  ["m3", "monolith.asia"],
  ["d1", "Daily Tech Gems"],
  ["d2", "Daily Tech Gems"],
  ["dj", "daily-dad-jokes-888fe"],
  ["x1", "mycrm-253f4"],
  ["x2", "mycrm-82ba9"],
  ["s1", "SCM"],
  ["s2", "Rosa and Felix"],
  ["s3", "HardMute"],
  ["s4", "Kiwi Hot Sauce"],
  ["s5", "Poketto (mypoketto.com)"],
  ["s6", "Ads Talk (ads.gabe.social)"],
  ["s7", "Softr Portal"],
  ["s8", "suisports"],
  ["s9", "translatex-dc58d"],
  ["s10", "link-cloaking"],
  ["s11", "aengobnjlfaecoggoeaffoomgcjefpgo"],
  ["j1", "Juan Perez"],
  ["j2", "Juan Gabriel Perez"],
  ["s12", "White Owls Inc."],
  ["s13", "Fleeting Films Shopify Store"],
  ["s14", "Marce's Store - GA4"],
];
const inputs: SuggestInput[] = NAMES.map(([id, name]) => ({ id, name, channel: "ga4" }));

function groupOf(result: ReturnType<typeof suggestBrands>, id: string) {
  return result.find((s) => s.connectionIds.includes(id))!;
}

describe("brand tokens", () => {
  it("drops platform words, domains and hash-like suffixes", () => {
    expect(brandTokens("Create With Cura - GA4")).toEqual(["cura"]);
    expect(brandTokens("Flavas UA Tag - GA4")).toEqual(["flavas"]);
    expect(brandTokens("monolith.asia")).toEqual(["monolith"]);
    expect(brandTokens("daily-dad-jokes-888fe")).toEqual(["daily", "dad", "jokes"]);
    expect(brandTokens("mycrm-82ba9")).toEqual(["mycrm"]);
    expect(brandTokens("aengobnjlfaecoggoeaffoomgcjefpgo")).toEqual([]);
    expect(brandTokens("Marce's Store - GA4")).toEqual(["marce"]);
  });
});

describe("suggestBrands on real names", () => {
  const result = suggestBrands(inputs);

  it("marks groups held together only by shared words as possible matches", () => {
    const g = groupOf(result, "j1");
    expect(g.name).toBe("Juan Perez");
    expect([...g.connectionIds].sort()).toEqual(["j1", "j2"]);
    expect(g.confidence).toBe("medium");
  });

  it("groups Cura, Flavas, Monolith, Daily Tech Gems and Mycrm with high confidence", () => {
    const expectations: Array<[string, string[]]> = [
      ["Cura", ["c1", "c2", "c3", "c4"]],
      ["Flavas", ["f1", "f2", "f3"]],
      ["Monolith", ["m1", "m2", "m3"]],
      ["Daily Tech Gems", ["d1", "d2"]],
      ["Mycrm", ["x1", "x2"]],
    ];
    for (const [name, ids] of expectations) {
      const g = groupOf(result, ids[0]!);
      expect(g.name).toBe(name);
      expect([...g.connectionIds].sort()).toEqual([...ids].sort());
      expect(g.confidence).toBe("high");
      expect(g.reason.length).toBeGreaterThan(10);
    }
  });

  it("keeps daily-dad-jokes out of Daily Tech Gems", () => {
    expect(groupOf(result, "dj").confidence).toBe("single");
    expect(groupOf(result, "dj").connectionIds).toEqual(["dj"]);
  });

  it("leaves unrelated accounts as singles named after the account", () => {
    for (let i = 1; i <= 14; i++) {
      const g = groupOf(result, `s${i}`);
      expect(g.confidence).toBe("single");
      expect(g.connectionIds).toEqual([`s${i}`]);
    }
    expect(groupOf(result, "s1").name).toBe("SCM");
  });

  it("lists groups before singles, largest first", () => {
    expect(result[0]!.name).toBe("Cura");
    const firstSingle = result.findIndex((s) => s.confidence === "single");
    expect(result.slice(firstSingle).every((s) => s.confidence === "single")).toBe(true);
  });
});

describe("parent names", () => {
  it("ignores personal and generic parents", () => {
    expect(isUsefulParent("Juan Perez")).toBe(false);
    expect(isUsefulParent("Default Account")).toBe(false);
    expect(isUsefulParent("Monolith Communications")).toBe(true);
    expect(isUsefulParent("NSN Holdings")).toBe(true);
    expect(isUsefulParent(null)).toBe(false);
  });

  it("links a small parent group with medium confidence", () => {
    const r = suggestBrands([
      { id: "a", name: "A Bunch of Stuff", channel: "meta_ads", parentName: "Never Say Never Inc" },
      { id: "b", name: "jdabunchofstuff", channel: "instagram_organic", parentName: "Never Say Never Inc" },
      { id: "c", name: "Unrelated", channel: "ga4", parentName: "Juan Perez" },
      { id: "d", name: "Other thing", channel: "ga4", parentName: "Juan Perez" },
    ]);
    const g = groupOf(r, "a");
    expect([...g.connectionIds].sort()).toEqual(["a", "b"]);
    expect(g.confidence).toBe("medium");
    expect(g.reason).toContain("Never Say Never Inc");
    // A personal parent never links.
    expect(groupOf(r, "c").connectionIds).toEqual(["c"]);
  });

  it("does not link a parent that holds too many accounts", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ id: `p${i}`, name: `Site ${"abcdefghi"[i]}x`, channel: "ga4", parentName: "Big Agency Group" }));
    const r = suggestBrands(many);
    expect(r.every((s) => s.connectionIds.length === 1)).toBe(true);
  });
});
