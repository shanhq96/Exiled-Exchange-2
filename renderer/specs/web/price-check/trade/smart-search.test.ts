import { afterEach, describe, expect, it, vi } from "vitest";
import { RateLimiter } from "@/web/price-check/trade/RateLimiter";
import {
  budgetWait,
  dropOrder,
  judgeLadder,
  planLadder,
  planTighter,
  SmartRow,
  statLabel,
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

describe("runes and minor mods", () => {
  // the crossbow from a real check: 12 filters, nothing listed
  const crossbow = () => [
    stat("dps", 344, undefined, { tag: FilterTag.Property }),
    stat("ammo", 0, undefined, {
      tag: FilterTag.Implicit,
      text: "Cannot load or fire Ammunition",
      roll: undefined,
    }),
    stat("dex", 25, undefined, {
      tag: FilterTag.Pseudo,
      statRef: "+# total to Dexterity",
      text: "+# total to Dexterity",
    }),
    stat("ignite", 40, undefined, {
      tag: FilterTag.Augment,
      text: "#% increased Ignite Magnitude",
    }),
    stat("cdr", 21, 3, { text: "#% increased Cooldown Recovery Rate" }),
    stat("acc", 153, 2, {
      statRef: "# to Accuracy Rating",
      text: "+# to Accuracy Rating",
    }),
    stat("ele", 100, 2),
    stat("proj", 4, 2),
    stat("req", 30, 2, { statRef: "#% increased Attribute Requirements" }),
  ];

  it("first leaves out the runes and minor mods together", () => {
    const rows = planLadder(crossbow());
    expect(rows.map((r) => r.kind)).toEqual([
      "exact",
      "drop",
      "relaxed",
      "drop",
    ]);
    expect(rows[1].minor).toBe(true);
    expect(rows[1].kept).toBe(5);
    expect(rows[1].dropped).toEqual([
      "+25 total to Dexterity",
      "40% increased Ignite Magnitude",
      "+153 to Accuracy Rating",
      "req",
    ]);
    // later rows keep them out
    expect(rows[2].afterMinor).toBe(true);
    expect(rows[2].stats[3].disabled).toBe(true);
    expect(rows[3].stats[3].disabled).toBe(true);
  });

  it("never drops a mod without a roll or a property", () => {
    const rows = planLadder(crossbow());
    for (const row of rows) {
      expect(row.stats[0].disabled).toBe(false);
      expect(row.stats[1].disabled).toBe(false);
    }
    expect(dropOrder(crossbow())).not.toContain(1);
    expect(dropOrder(crossbow())).not.toContain(0);
  });

  it("then drops the weakest of the main mods", () => {
    const rows = planLadder(crossbow());
    expect(rows[3].dropped).toEqual(["21% increased Cooldown Recovery Rate"]);
    expect(rows[3].kept).toBe(4);
  });

  it("shows the item's own numbers", () => {
    expect(
      statLabel(stat("life", 120, 1, { text: "+# to maximum Life" })),
    ).toBe("+120 to maximum Life");
    expect(
      statLabel(stat("x", 7, 1, { text: "Adds # to # Fire Damage" })),
    ).toBe("Adds # to # Fire Damage");
  });

  it("a market without them is the price", () => {
    const minor = { ...row(14, 12), minor: true };
    expect(judgeLadder([row(0, undefined, "exact"), minor])).toMatchObject({
      kind: "minor",
      row: 1,
      floor: { amount: 12 },
    });
    // a few as good: the market without them floors it
    expect(judgeLadder([row(2, 45, "exact"), minor])).toMatchObject({
      kind: "few",
      floor: { amount: 12 },
      ceiling: { amount: 45 },
    });
  });
});

describe("a search that leaves out the item mods", () => {
  // the magic crossbow: DPS only, 10000 listed from 1 ex
  const crossbow = () => [
    stat("dps", 371, undefined, { tag: FilterTag.Property }),
    stat("cdr", 21, 1, { disabled: true }),
    stat("dex", 31, 1, {
      disabled: true,
      tag: FilterTag.Pseudo,
      statRef: "+# total to Dexterity",
    }),
    stat("fire", 178, 1, { disabled: true, hidden: "filters.hide_const_roll" }),
  ];

  it("adds the item's own mods back, not minor or hidden ones", () => {
    const rows = planTighter(crossbow());
    expect(rows.map((r) => r.kind)).toEqual([
      "exact",
      "tight",
      "tight_relaxed",
    ]);
    expect(rows[1].stats.map((s) => s.disabled)).toEqual([
      false,
      false,
      true,
      true,
    ]);
    expect(rows[1].kept).toBe(2);
    expect(rows[2].stats[1].roll!.min).toBe(17);
  });

  it("prices it from the search with its own mods", () => {
    const v = judgeLadder([
      row(10000, 1, "exact"),
      row(6, 800, "tight"),
      { ...row(undefined, undefined, "tight_relaxed"), skipped: "found" },
    ]);
    expect(v).toMatchObject({
      kind: "market",
      row: 1,
      loose: true,
      floor: { amount: 800 },
    });
  });

  it("a few with the mods: capped by them, floored by slightly worse", () => {
    const v = judgeLadder([
      row(10000, 1, "exact"),
      row(2, 900, "tight"),
      row(8, 500, "tight_relaxed"),
    ]);
    expect(v).toMatchObject({
      kind: "few",
      row: 1,
      loose: true,
      ceiling: { amount: 900 },
      floor: { amount: 500 },
    });
  });

  it("a search with all the item's mods is the market, however many are listed", () => {
    expect(judgeLadder([row(300, 5, "exact")])).toMatchObject({
      kind: "market",
      row: 0,
    });
    expect(judgeLadder([row(300, 5, "exact")])!.loose).toBeUndefined();
    expect(
      planTighter([stat("dps", 371, undefined, { tag: FilterTag.Property })]),
    ).toHaveLength(1);
  });

  it("nothing with the mods: the user's own search is only a floor", () => {
    const v = judgeLadder([
      row(30, 1, "exact"),
      row(0, undefined, "tight"),
      row(0, undefined, "tight_relaxed"),
    ]);
    expect(v).toMatchObject({
      kind: "market",
      row: 0,
      loose: true,
      floor: { amount: 1 },
    });
  });

  it("few listed at all: the user's search still gets the mods added", () => {
    const v = judgeLadder([row(12, 1, "exact"), row(5, 700, "tight")]);
    expect(v).toMatchObject({ kind: "market", row: 1, loose: true });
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

  it("nothing found, but the looser searches ran short: not tried, not 'none'", () => {
    const skipped = { ...row(0, undefined, "relaxed"), total: undefined };
    skipped.skipped = "budget";
    expect(judgeLadder([row(0, undefined, "exact"), skipped])).toMatchObject({
      kind: "untried",
    });
  });

  it("waits for the user's search", () => {
    expect(judgeLadder([row(undefined, undefined, "exact")])).toBeNull();
  });
});

describe("search budget", () => {
  // the trade site's limits: 5 per 12 s, 15 per 62 s, 30 per 302 s
  const limits = (used: number[]) =>
    [
      new RateLimiter(5, 12),
      new RateLimiter(15, 62),
      new RateLimiter(30, 302),
    ].map((rl, i) => {
      for (let n = 0; n < used[i]; n++) rl.wait().catch(() => undefined);
      return rl;
    });

  it("searches at once when there is room", () => {
    expect(budgetWait(limits([1, 1, 1]), [])).toBe(0);
  });

  it("waits rather than take the last search of a short window", () => {
    const wait = budgetWait(limits([4, 4, 4]), []);
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(12_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits for a long window when its oldest searches are about to age out", () => {
    vi.useFakeTimers();
    const used = limits([0, 0, 22]); // 8 of 30 left
    vi.advanceTimersByTime(290_000); // the 22 age out 12 s from now
    const wait = budgetWait(used, []);
    expect(wait).toBeGreaterThan(10_000);
    expect(wait).toBeLessThanOrEqual(12_000);
  });

  it("stops while a quarter of a long window is all that is left", () => {
    expect(budgetWait(limits([0, 0, 22]), [])).toBeNull(); // 8 of 30 left
    expect(budgetWait(limits([0, 0, 21]), [])).toBe(0); // 9 left
  });

  it("doesn't wait forever on the placeholder used before the site sends its limits", () => {
    expect(budgetWait(limits([1, 1, 1]), [new RateLimiter(1, 5)])).toBe(0);
  });
});
