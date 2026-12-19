import { shallowRef, triggerRef } from "vue";
import { ItemRarity, ParsedItem } from "@/parser";
import { AppConfig } from "@/web/Config";
import { Host } from "@/web/background/IPC";
import { usePoeninja } from "@/web/background/Prices";
import { FilterTag, ItemFilters, StatFilter } from "../filters/interfaces";
import { getCurrencyDetailsId } from "../trends/getDetailsId";
import { RATE_LIMIT_RULES } from "./common";
import { RateLimiter } from "./RateLimiter";
import { makePriceCheckRecord } from "./price-check-record";
import {
  PricingResult,
  createTradeRequest,
  requestResults,
  requestTradeResultList,
} from "./pathofexile-trade";

/** Listings needed before a search is called a market price. */
export const MARKET_LISTINGS = 5;
/** Searches the ladder may add after the user's own one. */
export const MAX_EXTRA_SEARCHES = 2;
/** The ladder starts only once the user stays on the item this long: checking items in a row spends nothing. */
const SETTLE_MS = 1_000;
/** Roll share the "a bit worse" step asks for. */
export const RELAXED_SHARE = 0.85;
/** Searches left in every rate window before the ladder stops, so the next item can still be checked. */
const KEEP_FREE = 2;
/** Longest the ladder waits for searches to free up before it gives up on a row. Waiting is free:
 *  checking the next item cancels it before it spends anything. */
const MAX_WAIT_MS = 60_000;

/** Mods that move the price little: buyers ignore them or add them cheaply. */
const MINOR_REFS = new Set([
  "# to Strength",
  "# to Dexterity",
  "# to Intelligence",
  "+# total to Strength",
  "+# total to Dexterity",
  "+# total to Intelligence",
  "# to Accuracy Rating",
  "#% increased Attribute Requirements",
  "#% increased Light Radius",
  "# to Stun Threshold",
  "Gain # Life per enemy killed",
  "Gain # Mana per enemy killed",
]);

/** Runes can be swapped by the buyer, and minor mods add little: the first things to leave out. */
export function isMinor(stat: StatFilter): boolean {
  return (
    stat.tag === FilterTag.Augment ||
    stat.tag === FilterTag.AddedAugment ||
    MINOR_REFS.has(stat.statRef)
  );
}

/** Filters a looser search may leave out. Mods without a roll (a base's fixed implicit) narrow
 *  nothing, and properties stand for the whole item. */
function droppable(stat: StatFilter): boolean {
  return !stat.disabled && stat.tag !== FilterTag.Property && stat.roll != null;
}

/** The stat as the item shows it: "+26 to Dexterity", not "+# to Dexterity". */
export function statLabel(stat: StatFilter): string {
  let text = stat.text.replace(/\s+/g, " ").trim();
  const value = stat.roll?.value;
  if (value != null && text.split("#").length === 2) {
    text = text.replace("#", String(stat.roll!.dp ? value : Math.round(value)));
  }
  return text;
}

export type SmartRowKind =
  | "exact"
  | "relaxed"
  | "drop"
  | "core"
  // the user's search was too loose: the same plus the item's own mods, then those a bit worse
  | "tight"
  | "tight_relaxed";

export interface SmartPrice {
  amount: number;
  currency: string;
  /** in divines, for comparing rows; undefined when the currency has no known rate */
  divs?: number;
}

export interface SmartRow {
  kind: SmartRowKind;
  /** leaves out the runes and minor mods */
  minor?: boolean;
  /** an earlier row already left the runes and minor mods out of this one too */
  afterMinor?: boolean;
  /** stat texts this row leaves out */
  dropped: string[];
  /** stats it keeps */
  kept: number;
  /** the stats this row searches with (clones) */
  stats: StatFilter[];
  /** null while running, undefined when skipped */
  total?: number | null;
  cheapest?: SmartPrice;
  error?: string;
  /** not searched: "found" once a stricter row had a market, "budget" when searches ran short */
  skipped?: "found" | "budget";
}

export type SmartVerdictKind =
  | "market" // the user's own search has a market
  | "few" // a few as good as this item are listed
  | "minor" // none as good, but listed once runes and minor mods are left out
  | "better" // none as good: slightly worse ones set the floor
  | "fewer_mods" // none close: dropping mods found a market
  | "untried" // nothing found, but the looser searches didn't run (searches ran short)
  | "none"; // nothing comparable listed

export interface SmartVerdict {
  kind: SmartVerdictKind;
  /** the user's search left out the item's own mods, so it priced the kind, not the item: the verdict
   *  rests on the search with them added back (or on the user's, when that one couldn't say) */
  loose?: boolean;
  /** row the verdict rests on */
  row: number;
  /** price the item sells for at least (fewer_mods / better) or around (market / few) */
  floor?: SmartPrice;
  /** cheapest listing as good as the item, an upper bound (few) */
  ceiling?: SmartPrice;
}

export interface SmartState {
  rows: SmartRow[];
  verdict: SmartVerdict | null;
  running: boolean;
  /** extra searches the ladder made */
  spent: number;
  /** row the listing below currently shows */
  active: number;
  /** seconds the ladder waits for the rate limit, while it does */
  waiting?: number;
}

const EMPTY: SmartState = {
  rows: [],
  verdict: null,
  running: false,
  spent: 0,
  active: 0,
};

/** The stat filters a ladder may change: enabled, numeric, ordinary mods. */
function rolled(stat: StatFilter): boolean {
  return (
    !stat.disabled &&
    stat.roll != null &&
    !stat.roll.isNegated &&
    !stat.not &&
    stat.tag !== FilterTag.Not &&
    stat.tag !== FilterTag.Property
  );
}

/** Lower = matters less to the price, so it goes first: worst tier, then worst roll. Properties
 *  (defences, DPS) and pseudo totals stand for several mods and are kept to the end. */
export function dropOrder(stats: StatFilter[]): number[] {
  const score = (stat: StatFilter) => {
    const tiers = stat.sources
      .map((src) => src.modifier.info.tier)
      .filter((tier): tier is number => tier != null);
    const tier = tiers.length ? Math.min(...tiers) : 4;
    const goodness = stat.roll?.goodness ?? 0.5;
    const pseudo = stat.tag === FilterTag.Pseudo ? 100 : 0;
    // tier 1 is best: a higher tier number scores lower
    return pseudo - tier * 10 + goodness;
  };
  return stats
    .map((stat, idx) => ({ idx, stat }))
    .filter(({ stat }) => droppable(stat))
    .sort((a, b) => score(a.stat) - score(b.stat))
    .map(({ idx }) => idx);
}

function clone(stats: StatFilter[]): StatFilter[] {
  return stats.map((stat) => ({
    ...stat,
    roll: stat.roll ? { ...stat.roll } : undefined,
    option: stat.option ? { ...stat.option } : undefined,
  }));
}

function relaxedMin(stat: StatFilter): number | "" | undefined {
  const roll = stat.roll!;
  if (roll.tradeInvert) return roll.min;
  const value = roll.value * RELAXED_SHARE;
  const min = roll.dp ? Math.floor(value * 10) / 10 : Math.floor(value);
  return roll.min === "" || roll.min === undefined
    ? roll.min
    : Math.min(Number(roll.min), min);
}

/**
 * The searches to try after the user's own one, loosest last: without the runes and minor mods,
 * the same mods a bit worse, then without the mods that matter least. Only while that leaves at
 * least two mods to search for.
 */
/** A mod of the item the user's search left out, which a tighter search adds back. */
function addable(stat: StatFilter): boolean {
  return (
    stat.disabled &&
    !stat.hidden &&
    stat.roll != null &&
    !stat.roll.isNegated &&
    !stat.not &&
    stat.tag !== FilterTag.Not &&
    stat.tag !== FilterTag.Property &&
    !isMinor(stat)
  );
}

/** The user's search left some of the item's own mods out: try it with them added back, then with
 *  those a bit worse. Just the user's row when it left nothing out. */
export function planTighter(stats: StatFilter[]): SmartRow[] {
  const enabled = stats.filter((stat) => !stat.disabled).length;
  const rows: SmartRow[] = [
    { kind: "exact", dropped: [], kept: enabled, stats: clone(stats) },
  ];
  const added = stats
    .map((stat, idx) => ({ stat, idx }))
    .filter(({ stat }) => addable(stat));
  if (!added.length) return rows;
  const tight = clone(stats);
  for (const { idx } of added) tight[idx].disabled = false;
  const kept = enabled + added.length;
  const labels = added.map(({ stat }) => statLabel(stat));
  rows.push({ kind: "tight", dropped: labels, kept, stats: tight });
  const relaxed = clone(tight);
  for (const { idx } of added) {
    if (rolled(relaxed[idx])) relaxed[idx].roll!.min = relaxedMin(relaxed[idx]);
  }
  rows.push({ kind: "tight_relaxed", dropped: labels, kept, stats: relaxed });
  return rows;
}

export function planLadder(stats: StatFilter[]): SmartRow[] {
  const enabled = stats.filter((stat) => !stat.disabled).length;
  const rows: SmartRow[] = [
    { kind: "exact", dropped: [], kept: enabled, stats: clone(stats) },
  ];
  let base = stats;
  let kept = enabled;
  const minor = stats
    .map((stat, idx) => ({ stat, idx }))
    .filter(({ stat }) => droppable(stat) && isMinor(stat));
  if (minor.length && enabled - minor.length >= 2) {
    base = clone(stats);
    for (const { idx } of minor) base[idx].disabled = true;
    kept = enabled - minor.length;
    rows.push({
      kind: "drop",
      minor: true,
      dropped: minor.map(({ stat }) => statLabel(stat)),
      kept,
      stats: clone(base),
    });
  }
  const afterMinor = base !== stats;
  if (base.some(rolled)) {
    const relaxed = clone(base);
    for (const stat of relaxed) {
      if (rolled(stat)) stat.roll!.min = relaxedMin(stat);
    }
    rows.push({
      kind: "relaxed",
      afterMinor,
      dropped: [],
      kept,
      stats: relaxed,
    });
  }
  const order = dropOrder(base);
  for (let n = 1; n <= 2 && kept - n >= 2 && n <= order.length; n++) {
    const fewer = clone(base);
    const dropped: string[] = [];
    for (const idx of order.slice(0, n)) {
      fewer[idx].disabled = true;
      dropped.push(statLabel(fewer[idx]));
    }
    rows.push({
      kind: n === 2 && kept - n <= 3 ? "core" : "drop",
      afterMinor,
      dropped,
      kept: kept - n,
      stats: fewer,
    });
  }
  return rows.slice(0, 1 + MAX_EXTRA_SEARCHES);
}

/** What the rows say about the price. */
export function judgeLadder(rows: SmartRow[]): SmartVerdict | null {
  const exact = rows[0];
  if (exact?.total == null) return null;
  const tight = rows.findIndex((row) => row.kind === "tight");
  if (tight > 0) {
    // Judge the tighter searches as if the first were the user's own.
    if (tight > 0 && rows[tight].total != null) {
      const sub = rows.slice(tight).map((row) => ({
        ...row,
        kind: row.kind === "tight" ? "exact" : "relaxed",
      })) as SmartRow[];
      const v = judgeLadder(sub);
      // nothing listed with them: the user's own search still floors the price
      if (v && v.kind !== "none")
        return { ...v, row: v.row + tight, loose: true };
    }
    return { kind: "market", row: 0, floor: exact.cheapest, loose: true };
  }
  if (exact.total >= MARKET_LISTINGS) {
    return { kind: "market", row: 0, floor: exact.cheapest };
  }
  const market = rows.findIndex(
    (row, idx) => idx > 0 && (row.total ?? 0) >= MARKET_LISTINGS,
  );
  const relaxed = rows.findIndex((row) => row.kind === "relaxed");
  const minor = rows.findIndex((row) => row.minor);
  if (exact.total > 0) {
    // A few as good are listed: they cap the price, the slightly worse ones floor it.
    const floorRow = [minor, relaxed]
      .filter((idx) => idx > 0 && (rows[idx].total ?? 0) > 0)
      .map((idx) => rows[idx])[0];
    return {
      kind: "few",
      row: 0,
      floor: floorRow?.cheapest,
      ceiling: exact.cheapest,
    };
  }
  if (minor > 0 && (rows[minor].total ?? 0) > 0) {
    return { kind: "minor", row: minor, floor: rows[minor].cheapest };
  }
  if (relaxed > 0 && (rows[relaxed].total ?? 0) > 0) {
    return { kind: "better", row: relaxed, floor: rows[relaxed].cheapest };
  }
  if (market > 0) {
    return { kind: "fewer_mods", row: market, floor: rows[market].cheapest };
  }
  const any = rows.findIndex((row, idx) => idx > 0 && (row.total ?? 0) > 0);
  if (any > 0) {
    return { kind: "fewer_mods", row: any, floor: rows[any].cheapest };
  }
  const untried = rows.some(
    (row, idx) => idx > 0 && (row.skipped === "budget" || row.error),
  );
  return { kind: untried ? "untried" : "none", row: 0 };
}

/** Searches the ladder leaves free in a long rate window (minutes to hours) for the user's own
 *  checks: a quarter of it, at least KEEP_FREE. 30 per 5 min keeps 8; 600 per 6 h keeps 150. */
export function reserveOf(limit: { max: number }): number {
  return Math.max(KEEP_FREE, Math.ceil(limit.max * 0.25));
}

/**
 * How long to wait before the next search, or null to stop. Long windows keep a share free for the
 * user's next items. Short ones (seconds) refill quickly: wait until one stays free after this
 * search too, so the user's next check never has to wait behind the ladder.
 */
export function budgetWait(
  search: Iterable<RateLimiter> = RATE_LIMIT_RULES.SEARCH,
  fetch: Iterable<RateLimiter> = RATE_LIMIT_RULES.FETCH,
): number | null {
  const now = Date.now();
  // long windows: until enough of the oldest searches age out that the reserve stays free
  let long = 0;
  for (const limit of [...search, ...fetch]) {
    if (limit.window < 60 || limit.max <= KEEP_FREE + 1) continue;
    const need = reserveOf(limit) + 1 - limit.available;
    if (need <= 0) continue;
    const ends = limit.stack
      .map((entry) => entry.releasedAt)
      .sort((a, b) => a - b);
    if (need > ends.length) return null;
    long = Math.max(long, ends[need - 1] - now);
  }
  // Only the wait the current usage causes: before the site has sent its limits, a set is one
  // placeholder (1 per 5 s) that could never fit two, so it would always say "wait 5 s".
  const avoidable = (set: Iterable<RateLimiter>) =>
    RateLimiter.estimateTime(2, set) - RateLimiter.estimateTime(2, set, true);
  const wait = Math.max(long, avoidable(search), avoidable(fetch));
  return wait > MAX_WAIT_MS ? null : wait;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function useSmartSearch() {
  const state = shallowRef<SmartState>({ ...EMPTY });
  let runId = 0;
  /** the next search is one the user picked from the rows: keep them */
  let applying = false;

  function cheapest(results: PricingResult[]): SmartPrice | undefined {
    const { findPriceByQuery } = usePoeninja();
    let best: SmartPrice | undefined;
    for (const res of results) {
      if (res.isMine || res.gone || !(res.priceAmount > 0)) continue;
      const price = findPriceByQuery(getCurrencyDetailsId(res.priceCurrency));
      const divs =
        res.priceCurrency === "divine"
          ? res.priceAmount
          : price
            ? price.primaryValue * res.priceAmount
            : undefined;
      const entry = {
        amount: res.priceAmount,
        currency: res.priceCurrency,
        divs,
      };
      if (!best) best = entry;
      else if (divs != null && (best.divs == null || divs < best.divs))
        best = entry;
    }
    return best;
  }

  function reset() {
    runId += 1;
    applying = false;
    state.value = { ...EMPTY, rows: [] };
  }

  function publish(patch: Partial<SmartState>) {
    state.value = { ...state.value, ...patch };
    triggerRef(state);
  }

  /** After the user's own search: try looser ones while it found too few to be a market. */
  async function afterSearch(
    filters: ItemFilters,
    stats: StatFilter[],
    item: ParsedItem,
    total: number,
    results: PricingResult[],
  ) {
    if (
      (item.rarity !== ItemRarity.Rare && item.rarity !== ItemRarity.Magic) ||
      item.isUnidentified
    ) {
      reset();
      return;
    }
    if (applying) {
      applying = false;
      return;
    }
    const id = ++runId;
    // A market for a search without the item's own mods prices the kind, not the item: add them back.
    const tighter = total >= MARKET_LISTINGS ? planTighter(stats) : [];
    const loose = tighter.length > 1;
    const rows = loose ? tighter : planLadder(stats);
    rows[0].total = total;
    rows[0].cheapest = cheapest(results);
    // Any listing as good as the item already caps its price: look further only when none is.
    const extra = loose || total === 0 ? rows.slice(1) : [];
    for (const row of extra) row.total = null;
    publish({
      rows: extra.length || loose ? rows : [rows[0]],
      verdict: null,
      running: extra.length > 0,
      spent: 0,
      active: 0,
      waiting: undefined,
    });

    if (extra.length) {
      await sleep(SETTLE_MS);
      if (id !== runId) return;
    }
    let spent = 0;
    for (let i = 0; i < extra.length; i++) {
      const row = extra[i];
      if (id !== runId) return;
      let wait = budgetWait();
      while (wait != null && wait > 0) {
        publish({ waiting: Math.ceil(wait / 1000) });
        await sleep(Math.min(wait + 250, 1000));
        if (id !== runId) return;
        wait = budgetWait();
      }
      publish({ waiting: undefined });
      if (wait == null) {
        for (const rest of extra.slice(i)) {
          rest.total = undefined;
          rest.skipped = "budget";
        }
        break;
      }
      try {
        spent += 1;
        const request = createTradeRequest(filters, row.stats, item);
        const list = await requestTradeResultList(
          request,
          filters.trade.league,
        );
        if (id !== runId) return;
        row.total = list.total;
        if (list.result.length) {
          const fetched = await requestResults(
            list.id,
            list.result.slice(0, 10),
            { accountName: AppConfig().accountName },
          );
          if (id !== runId) return;
          row.cheapest = cheapest(fetched);
          const record = makePriceCheckRecord(
            item,
            filters,
            row.stats,
            list.total,
            fetched,
            row.kind,
          );
          if (record) {
            Host.sendEvent({
              name: "CLIENT->MAIN::write-data",
              payload: { action: "price-check", record },
            });
          }
        }
      } catch (err) {
        row.total = undefined;
        row.error = (err as Error).message;
      }
      publish({ spent });
      if ((row.total ?? 0) >= MARKET_LISTINGS) {
        // the strictest market is found; looser searches would only say less
        for (const rest of extra.slice(i + 1)) {
          rest.total = undefined;
          rest.skipped = "found";
        }
        break;
      }
    }
    if (id !== runId) return;
    const shown = state.value.rows;
    publish({ running: false, verdict: judgeLadder(shown), spent });
  }

  /** The user picked a row: its stats go into the filters, the listing below follows. */
  function apply(idx: number, target: StatFilter[]) {
    const row = state.value.rows[idx];
    if (!row) return;
    row.stats.forEach((src, i) => {
      const dst = target[i];
      if (!dst) return;
      dst.disabled = src.disabled;
      if (dst.roll && src.roll) {
        dst.roll.min = src.roll.min;
        dst.roll.max = src.roll.max;
      }
    });
    applying = true;
    publish({ active: idx });
  }

  return { state, reset, afterSearch, apply };
}

export type SmartSearch = ReturnType<typeof useSmartSearch>;
