import { describe, expect, it } from "vitest";
import { ItemRarity, ParsedItem } from "@/parser";
import type {
  ItemFilters,
  StatFilter,
} from "@/web/price-check/filters/interfaces";
import type { PricingResult } from "@/web/price-check/trade/pathofexile-trade";
import { makePriceCheckRecord } from "@/web/price-check/trade/price-check-record";

const item = (over: Partial<ParsedItem> = {}) =>
  ({
    rarity: ItemRarity.Rare,
    itemLevel: 80,
    isUnidentified: false,
    rawText: "text",
    ...over,
  }) as ParsedItem;
const filters = { trade: { league: "L" } } as ItemFilters;
const stats = [
  { disabled: false },
  { disabled: true },
  { disabled: false },
] as StatFilter[];
const listing = (over: Partial<PricingResult> = {}) =>
  ({
    priceAmount: 5,
    priceCurrency: "exalted",
    isMine: false,
    ...over,
  }) as PricingResult;
const make = (i: ParsedItem, results: PricingResult[]) =>
  makePriceCheckRecord(i, filters, stats, 42, results);

describe("makePriceCheckRecord", () => {
  it("records listings in order, skipping own, sold and unpriced ones", () => {
    const record = make(item(), [
      listing({ priceAmount: 1, isMine: true }),
      listing({ priceAmount: 2, gone: true }),
      listing({ priceAmount: 0, priceCurrency: "no price" }),
      listing({ priceAmount: 3 }),
      listing({ priceAmount: 1, priceCurrency: "divine" }),
    ]);
    expect(record).toMatchObject({
      league: "L",
      itemLevel: 80,
      rawText: "text",
      statFilters: 2,
      total: 42,
      prices: [
        { amount: 3, currency: "exalted" },
        { amount: 1, currency: "divine" },
      ],
    });
  });

  it("records how long listings sat unsold and how many sellers there are", () => {
    const ago = (h: number) =>
      new Date(Date.now() - h * 3_600_000).toISOString();
    const record = make(item(), [
      listing({ accountName: "a", indexed: ago(2) }),
      listing({ accountName: "b", indexed: ago(120) }),
      listing({ accountName: "a", indexed: "bad" }),
    ]);
    expect(record?.prices.map((p) => p.listedHours)).toEqual([
      2,
      120,
      undefined,
    ]);
    expect(record?.sellers).toBe(2);
    expect(JSON.stringify(record)).not.toContain("accountName");
  });

  it("records the item's own stats and each listing's mods for the radar", () => {
    const own = [
      {
        tradeId: ["explicit.stat_1"],
        tag: "explicit",
        disabled: false,
        roll: { value: 120, min: 102 },
        sources: [{ modifier: { info: { tier: 2 } } }],
      },
      {
        tradeId: ["explicit.stat_2"],
        tag: "explicit",
        disabled: true,
        roll: { value: 30, min: "" },
        sources: [],
      },
      {
        tradeId: ["item.armour"],
        tag: "property",
        disabled: false,
        sources: [],
      },
    ] as unknown as StatFilter[];
    const mods = [{ h: "explicit.stat_1", t: "P2", v: [118] }];
    const record = makePriceCheckRecord(
      item(),
      filters,
      own,
      3,
      [listing({ id: "x1", itemLevel: "81", mods })],
      "relaxed",
    );
    expect(record?.stats).toEqual([
      { id: "explicit.stat_1", on: true, v: 120, min: 102, t: 2 },
      { id: "explicit.stat_2", on: false, v: 30, min: undefined, t: undefined },
    ]);
    expect(record?.prices[0]).toMatchObject({ id: "x1", itemLevel: 81, mods });
    expect(record?.smart).toBe("relaxed");
  });

  it("ignores items the radar cannot learn from", () => {
    const ok = [listing()];
    expect(make(item({ rarity: ItemRarity.Unique }), ok)).toBeNull();
    expect(make(item({ isUnidentified: true }), ok)).toBeNull();
    expect(make(item({ itemLevel: undefined }), ok)).toBeNull();
    expect(make(item(), [])).toBeNull();
  });
});
