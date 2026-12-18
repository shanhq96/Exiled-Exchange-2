import type { PriceCheckRecord } from "@ipc/types";
import { ItemRarity, ParsedItem } from "@/parser";
import {
  FilterTag,
  type ItemFilters,
  type StatFilter,
} from "../filters/interfaces";
import type { PricingResult } from "./pathofexile-trade";
import type { SmartRowKind } from "./smart-search";

const MAX_PRICES = 10;

/**
 * Summary of a finished search on an identified magic/rare item, or null when
 * the check says nothing about the price of such an item.
 */
export function makePriceCheckRecord(
  item: ParsedItem,
  filters: ItemFilters,
  stats: StatFilter[],
  total: number,
  results: PricingResult[],
  smart?: SmartRowKind,
): PriceCheckRecord | null {
  if (item.rarity !== ItemRarity.Magic && item.rarity !== ItemRarity.Rare) {
    return null;
  }
  if (item.isUnidentified || !item.itemLevel || item.stackSize) return null;

  const now = Date.now();
  const listings = results
    .filter((res) => !res.isMine && !res.gone && res.priceAmount > 0)
    .slice(0, MAX_PRICES);
  if (!listings.length) return null;
  const prices = listings.map((res) => ({
    id: res.id,
    amount: res.priceAmount,
    currency: res.priceCurrency,
    listedHours: hoursSince(res.indexed, now),
    itemLevel: Number(res.itemLevel) || undefined,
    mods: res.mods,
  }));

  return {
    ts: now,
    league: filters.trade.league,
    itemLevel: item.itemLevel,
    rawText: item.rawText,
    statFilters: stats.filter((stat) => !stat.disabled).length,
    total,
    prices,
    sellers: new Set(listings.map((res) => res.accountName)).size,
    stats: stats
      .filter((stat) => stat.tradeId?.length && stat.tag !== FilterTag.Property)
      .map((stat) => ({
        id: stat.tradeId[0],
        on: !stat.disabled,
        v: stat.roll?.value,
        min: typeof stat.roll?.min === "number" ? stat.roll.min : undefined,
        t: (stat.sources ?? [])
          .map((src) => src.modifier.info.tier)
          .find((tier) => tier != null),
      })),
    smart,
  };
}

function hoursSince(iso: string | undefined, now: number): number | undefined {
  const then = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(then)) return undefined;
  return Math.max(0, Math.round((now - then) / 360_000) / 10);
}
