import { describe, expect, it } from "vitest";
import {
  dropOrder,
  judgeLadder,
  planLadder,
  SmartRow,
} from "@/web/price-check/trade/smart-search";
import { FilterTag, StatFilter } from "@/web/price-check/filters/interfaces";

function stat(
  text: string,
  value: number,
  tier?: number,
  extra: Partial<StatFilter> = {},
): StatFilter {
  return {
    tradeId: [`explicit.${text}`],
    statRef: text,
    text,
    tag: FilterTag.Explicit,
    sources: [
      {
        modifier: { info: { type: "explicit", tier, tags: [] }, stats: [] },
        stat: {} as never,
      },
    ] as unknown as StatFilter["sources"],
    roll: {
      value,
      min: value,
      max: "",
      default: { min: value, max: value },
      dp: false,
      isNegated: false,
    },
    disabled: false,
    ...extra,
  } as StatFilter;
}

const row = (
  total: number | undefined,
  amount?: number,
  kind: SmartRow["kind"] = "drop",
): SmartRow => ({
  kind,
  dropped: [],
  kept: 3,
  stats: [],
  total,
  cheapest:
    amount == null ? undefined : { amount, currency: "exalted", divs: amount },
});

describe("planLadder", () => {
  const stats = [
    stat("life", 120, 1),
    stat("str", 14, 6),
    stat("cold", 30, 3),
    stat("ms", 30, 1),
  ];

  it("tries the same mods a bit worse, then drops the weakest", () => {
    const rows = planLadder(stats);
    expect(rows.map((r) => r.kind)).toEqual([
      "exact",
      "relaxed",
      "drop",
      "core",
    ]);
    expect(rows[1].stats.map((s) => s.roll!.min)).toEqual([102, 11, 25, 25]);
    expect(rows[2].dropped).toEqual(["str"]);
    expect(rows[3].dropped).toEqual(["str", "cold"]);
    expect(rows[3].kept).toBe(2);
  });

  it("leaves the user's filters alone", () => {
    planLadder(stats);
    expect(stats.map((s) => [s.disabled, s.roll!.min])).toEqual([
      [false, 120],
      [false, 14],
      [false, 30],
      [false, 30],
    ]);
  });

  it("never searches for fewer than two mods", () => {
    const rows = planLadder([stat("life", 120, 1), stat("ms", 30, 1)]);
    expect(rows.map((r) => r.kind)).toEqual(["exact", "relaxed"]);
  });

  it("keeps defences and pseudo totals longest", () => {
    const order = dropOrder([
      stat("res", 80, undefined, { tag: FilterTag.Pseudo }),
      stat("str", 14, 5),
      stat("es", 300, undefined, { tag: FilterTag.Property }),
      stat("life", 120, 1),
    ]);
    expect(order).toEqual([1, 3, 0]);
  });

  it("keeps a minimum the user cleared", () => {
    const loose = stat("life", 120, 1);
    loose.roll!.min = "";
    const rows = planLadder([loose, stat("ms", 30, 1)]);
    expect(rows[1].stats[0].roll!.min).toBe("");
  });
});

describe("judgeLadder", () => {
  it("a market in the user's own search settles it", () => {
    expect(judgeLadder([row(12, 30, "exact")])).toMatchObject({
      kind: "market",
      row: 0,
      floor: { amount: 30 },
    });
  });

  it("a few as good: capped by them, floored by slightly worse ones", () => {
    const v = judgeLadder([row(2, 90, "exact"), row(9, 40, "relaxed")]);
    expect(v).toMatchObject({
      kind: "few",
      floor: { amount: 40 },
      ceiling: { amount: 90 },
    });
  });

  it("none as good: slightly worse ones set the floor", () => {
    const v = judgeLadder([row(0, undefined, "exact"), row(3, 58, "relaxed")]);
    expect(v).toMatchObject({ kind: "better", row: 1, floor: { amount: 58 } });
  });

  it("nothing close: the first market without the weakest mods", () => {
    const v = judgeLadder([
      row(0, undefined, "exact"),
      row(0, undefined, "relaxed"),
      row(21, 32),
    ]);
    expect(v).toMatchObject({
      kind: "fewer_mods",
      row: 2,
      floor: { amount: 32 },
    });
  });

  it("nothing at all", () => {
    expect(
      judgeLadder([row(0, undefined, "exact"), row(0, undefined, "relaxed")]),
    ).toMatchObject({ kind: "none" });
  });

  it("waits for the user's search", () => {
    expect(judgeLadder([row(undefined, undefined, "exact")])).toBeNull();
  });
});
