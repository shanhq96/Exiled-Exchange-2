import type { PriceCheckRecord } from "@ipc/types";
import { ItemRarity, ParsedItem } from "@/parser";
import type { ItemFilters, StatFilter } from "../filters/interfaces";
import type { PricingResult } from "./pathofexile-trade";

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
): PriceCheckRecord | null {
  if (item.rarity !== ItemRarity.Magic && item.rarity !== ItemRarity.Rare) {
    return null;
  }
  if (item.isUnidentified || !item.itemLevel || item.stackSize) return null;

  const prices = results
    .filter((res) => !res.isMine && !res.gone && res.priceAmount > 0)
    .slice(0, MAX_PRICES)
    .map((res) => ({ amount: res.priceAmount, currency: res.priceCurrency }));
  if (!prices.length) return null;

  return {
    ts: Date.now(),
    league: filters.trade.league,
    itemLevel: item.itemLevel,
    rawText: item.rawText,
    statFilters: stats.filter((stat) => !stat.disabled).length,
    total,
    prices,
  };
}
