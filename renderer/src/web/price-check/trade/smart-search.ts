import { shallowRef, triggerRef } from "vue";
import { ItemRarity, ParsedItem } from "@/parser";
import { AppConfig } from "@/web/Config";
import { Host } from "@/web/background/IPC";
import { usePoeninja } from "@/web/background/Prices";
import { FilterTag, ItemFilters, StatFilter } from "../filters/interfaces";
import { getCurrencyDetailsId } from "../trends/getDetailsId";
import { RATE_LIMIT_RULES } from "./common";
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
export const MAX_EXTRA_SEARCHES = 3;
/** Roll share the "a bit worse" step asks for. */
export const RELAXED_SHARE = 0.85;
/** Searches left in every rate window before the ladder stops, so the next item can still be checked. */
const KEEP_FREE = 2;

export type SmartRowKind = "exact" | "relaxed" | "drop" | "core";

export interface SmartPrice {
  amount: number;
  currency: string;
  /** in divines, for comparing rows; undefined when the currency has no known rate */
  divs?: number;
}

export interface SmartRow {
  kind: SmartRowKind;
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
  skipped?: boolean;
}

export type SmartVerdictKind =
  | "market" // the user's own search has a market
  | "few" // a few as good as this item are listed
  | "better" // none as good: slightly worse ones set the floor
  | "fewer_mods" // none close: dropping mods found a market
  | "none"; // nothing comparable listed

export interface SmartVerdict {
  kind: SmartVerdictKind;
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
    if (stat.tag === FilterTag.Property) return 1000;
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
    .filter(({ stat }) => !stat.disabled && stat.tag !== FilterTag.Property)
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
 * The searches to try after the user's own one, loosest last: the same mods a bit worse, then without
 * the mods that matter least. Only while that leaves at least two mods to search for.
 */
export function planLadder(stats: StatFilter[]): SmartRow[] {
  const enabled = stats.filter((stat) => !stat.disabled).length;
  const rows: SmartRow[] = [
    { kind: "exact", dropped: [], kept: enabled, stats: clone(stats) },
  ];
  if (stats.some(rolled)) {
    const relaxed = clone(stats);
    for (const stat of relaxed) {
      if (rolled(stat)) stat.roll!.min = relaxedMin(stat);
    }
    rows.push({ kind: "relaxed", dropped: [], kept: enabled, stats: relaxed });
  }
  const order = dropOrder(stats);
  for (let n = 1; n <= 2 && enabled - n >= 2 && n <= order.length; n++) {
    const fewer = clone(stats);
    const dropped: string[] = [];
    for (const idx of order.slice(0, n)) {
      fewer[idx].disabled = true;
      dropped.push(fewer[idx].text);
    }
    rows.push({
      kind: n === 2 && enabled - n <= 3 ? "core" : "drop",
      dropped,
      kept: enabled - n,
      stats: fewer,
    });
  }
  return rows.slice(0, 1 + MAX_EXTRA_SEARCHES);
}

/** What the rows say about the price. */
export function judgeLadder(rows: SmartRow[]): SmartVerdict | null {
  const exact = rows[0];
  if (exact?.total == null) return null;
  if (exact.total >= MARKET_LISTINGS) {
    return { kind: "market", row: 0, floor: exact.cheapest };
  }
  const market = rows.findIndex(
    (row, idx) => idx > 0 && (row.total ?? 0) >= MARKET_LISTINGS,
  );
  const relaxed = rows.findIndex((row) => row.kind === "relaxed");
  if (exact.total > 0) {
    // A few as good are listed: they cap the price, the slightly worse ones floor it.
    const floorRow =
      relaxed > 0 && rows[relaxed].total ? rows[relaxed] : undefined;
    return {
      kind: "few",
      row: 0,
      floor: floorRow?.cheapest,
      ceiling: exact.cheapest,
    };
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
  return { kind: "none", row: 0 };
}

function hasBudget(): boolean {
  return [...RATE_LIMIT_RULES.SEARCH, ...RATE_LIMIT_RULES.FETCH].every(
    (limit) => limit.available > KEEP_FREE || limit.max <= KEEP_FREE + 1,
  );
}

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
    const rows = planLadder(stats);
    rows[0].total = total;
    rows[0].cheapest = cheapest(results);
    const extra = total >= MARKET_LISTINGS ? [] : rows.slice(1);
    for (const row of extra) row.total = null;
    publish({
      rows: total >= MARKET_LISTINGS ? [rows[0]] : rows,
      verdict: null,
      running: extra.length > 0,
      spent: 0,
      active: 0,
    });

    let spent = 0;
    for (let i = 0; i < extra.length; i++) {
      const row = extra[i];
      if (id !== runId) return;
      if (!hasBudget()) {
        for (const rest of extra.slice(i)) {
          rest.total = undefined;
          rest.skipped = true;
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
          rest.skipped = true;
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
