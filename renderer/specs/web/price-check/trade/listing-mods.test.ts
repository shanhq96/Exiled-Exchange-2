import { describe, expect, it } from "vitest";
import { __testExports } from "@/web/price-check/trade/pathofexile-trade";

const { listingMods } = __testExports;
type Result = Parameters<typeof listingMods>[0];

describe("listingMods", () => {
  it("reads the current format: hash and tier on each mod", () => {
    const result = {
      item: {
        explicitMods: [
          {
            description: "+120 to maximum Life",
            hash: "stat.explicit.stat_3299347043",
            mods: [{ tier: "P2", magnitudes: [] }],
          },
          {
            description: "Adds 11 to 17 Fire damage",
            hash: "stat.explicit.stat_709508406",
            mods: [
              { tier: "P5", magnitudes: [] },
              { tier: "S3", magnitudes: [] },
            ],
          },
        ],
      },
    } as unknown as Result;
    expect(listingMods(result)).toEqual([
      { h: "stat.explicit.stat_3299347043", t: "P2", v: [120] },
      { h: "stat.explicit.stat_709508406", t: "P5+S3", v: [11, 17] },
    ]);
  });

  it("reads the old format: strings with hashes and tiers on the side", () => {
    const result = {
      item: {
        explicitMods: ["+37% to Cold Resistance", "-5% to Chaos Resistance"],
        extended: {
          hashes: {
            explicit: [
              ["explicit.stat_4220027924", [0]],
              ["explicit.stat_2923486259", null],
            ],
          },
          mods: {
            explicit: [{ name: "x", tier: "S2", level: 1, magnitudes: [] }],
          },
        },
      },
    } as unknown as Result;
    expect(listingMods(result)).toEqual([
      { h: "explicit.stat_4220027924", t: "S2", v: [37] },
      { h: "explicit.stat_2923486259", t: undefined, v: [-5] },
    ]);
  });

  it("is empty for an item without mods", () => {
    expect(listingMods({ item: {} } as unknown as Result)).toBeUndefined();
  });
});
