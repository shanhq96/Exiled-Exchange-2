import {
  CLIENT_STRINGS as _$,
  ITEM_BY_REF,
  STATS_ITERATOR,
  Stat,
  StatMatcher,
  StatOrGroup,
} from "@/assets/data";
import { AppConfig } from "@/web/Config";
import { CATEGORY_TO_TRADE_ID } from "./pathofexile-trade";
import { ItemCategory } from "@/parser/meta";
import { getTradeEndpoint } from "./common";

// The international trade site only answers in English. Every mod comes with its trade stat id,
// so its text can be looked up in the app language. Whatever can't be matched stays in English.

interface TranslatedStat {
  en: StatMatcher[];
  local: StatMatcher[];
}

let loadedLang: string | undefined;
let statsById = new Map<string, TranslatedStat>();

const REQUIREMENT_NAMES: Record<string, Record<string, string>> = {
  "cmn-Hant": {
    Level: "需求 等級",
    Str: "力量",
    Dex: "敏捷",
    Int: "智慧",
    Strength: "力量",
    Dexterity: "敏捷",
    Intelligence: "智慧",
  },
};
const LEVEL_WORD: Record<string, string> = { "cmn-Hant": "等級" };

const DIRECTION_WORDS: Record<string, { up: RegExp; down: RegExp }> = {
  "cmn-Hant": { up: /增加|更多/, down: /減少|更少/ },
};
function needsTranslation() {
  return (
    AppConfig().language !== "en" &&
    getTradeEndpoint() === "www.pathofexile.com"
  );
}

export async function loadListingTranslation(): Promise<void> {
  const lang = AppConfig().language;
  if (!needsTranslation() || loadedLang === lang) return;
  try {
    const ndjson = await (
      await fetch(`${import.meta.env.BASE_URL}data/en/stats.ndjson`)
    ).text();

    const enById = new Map<string, Stat>();
    for (const line of ndjson.split("\n")) {
      if (!line) continue;
      const row = JSON.parse(line) as StatOrGroup;
      for (const stat of "stats" in row ? row.stats : [row]) {
        for (const id of tradeIds(stat)) enById.set(id, stat);
      }
    }

    const byId = new Map<string, TranslatedStat>();
    for (const row of STATS_ITERATOR('"ref":') as Generator<StatOrGroup>) {
      for (const stat of "stats" in row ? row.stats : [row]) {
        for (const id of tradeIds(stat)) {
          const en = enById.get(id);
          if (en?.ref === stat.ref) {
            const entry = { en: en.matchers, local: stat.matchers };
            byId.set(id, entry);
            const number = id.split(".").pop()!;
            if (!byId.has(number)) byId.set(number, entry);
          }
        }
      }
    }
    statsById = byId;
    loadedLang = lang;
  } catch (e) {
    console.warn("Listing translation is unavailable", e);
  }
}

function isReady() {
  return loadedLang === AppConfig().language && needsTranslation();
}

function tradeIds(stat: Stat): string[] {
  return Object.values(stat.trade?.ids ?? {}).flat();
}

const countRolls = (str: string) => str.split("#").length - 1;

/** @param ids trade stat ids the text may belong to, most likely first */
export function translateMod(
  text: string,
  ids: Array<string | undefined>,
): string {
  if (!isReady()) return text;
  for (const id of ids) {
    const stat = id && findStat(id);
    const translated = stat && translateWith(stat, text);
    if (translated) return translated;
  }
  return text;
}

// "stat.explicit.stat_123" (as the site sends it now), "explicit.stat_123" (as it used to).
// The same stat number means the same mod whatever its source (explicit, fractured, ...).
function findStat(id: string): TranslatedStat | undefined {
  const [known] = id.replace(/^stat\./, "").split("|");
  return statsById.get(known) ?? statsById.get(known.split(".").pop()!);
}

function translateWith(stat: TranslatedStat, text: string): string | undefined {
  for (const [idx, en] of stat.en.entries()) {
    const rolls = matchRolls(en.string, text);
    if (!rolls) continue;
    const local = findSameMatcher(en, idx, stat);
    if (!local) continue;
    let i = 0;
    return local.string.replace(/#/g, () => rolls[i++]).trim();
  }
}

function matchRolls(template: string, text: string): string[] | undefined {
  const lines = (str: string) => str.trim().replace(/[ \t]+\n/g, "\n");
  const pattern = lines(template)
    .split("#")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("([+-]?\\d+(?:\\.\\d+)?)");
  return new RegExp(`^${pattern}$`).exec(lines(text))?.slice(1);
}

/** A few entries in the stats data have "increased" and "reduced" mixed up. */
function isOpposite(en: string, local: string): boolean {
  const words = DIRECTION_WORDS[AppConfig().language];
  if (!words) return false;
  const enUp = /\b(increased|more)\b/.test(en);
  const enDown = /\b(reduced|less)\b/.test(en);
  const up = words.up.test(local);
  const down = words.down.test(local);
  if (enUp === enDown || up === down) return false;
  return enUp !== up;
}

function findSameMatcher(en: StatMatcher, idx: number, stat: TranslatedStat) {
  const sameMeaning = (m: StatMatcher | undefined) =>
    m != null &&
    Boolean(m.negate) === Boolean(en.negate) &&
    countRolls(m.string) === countRolls(en.string) &&
    !isOpposite(en.string, m.string);

  const exact = (m: StatMatcher | undefined) =>
    sameMeaning(m) && m!.value === en.value;

  if (stat.en.length === stat.local.length && exact(stat.local[idx])) {
    return stat.local[idx];
  }
  const found = stat.local.find(exact);
  // Without a roll in the text, `value` is all that tells the variants apart.
  if (found || !countRolls(en.string)) return found;
  return stat.local.find((m) => sameMeaning(m) && m.value == null);
}

export function translateTitle(
  name: string,
  typeLine: string,
  baseType: string,
): string[] {
  const title = [name, typeLine];
  if (isReady()) {
    title[0] = ITEM_BY_REF("UNIQUE", name)?.[0].name ?? name;
    title[1] =
      ITEM_BY_REF("ITEM", baseType)?.[0].name ??
      ITEM_BY_REF("GEM", baseType)?.[0].name ??
      typeLine;
  }
  return title.filter(Boolean);
}

/** @returns i18n key of the item class ("One Hand Mace"), or the name as is */
export function translateItemClass(name: string): string {
  const category = name.trim() === "Tablet" ? ItemCategory.Tablet : name.trim();
  const tradeId =
    isReady() && CATEGORY_TO_TRADE_ID.get(category as ItemCategory);
  return tradeId ? `item_category.${tradeId.replace(".", "_")}` : name;
}

export function translateRequirement(name: string): string {
  if (!isReady()) return name;
  return REQUIREMENT_NAMES[AppConfig().language]?.[name] ?? name;
}

export function translateGrantedSkill(
  name: string,
  value: string,
): [name: string, value: string] {
  const levelWord = LEVEL_WORD[AppConfig().language];
  const skill = /^Level (\d+) (.+)$/.exec(value);
  if (!isReady() || !levelWord || !skill) return [name, value];
  const gem = ITEM_BY_REF("GEM", skill[2])?.[0].name;
  if (!gem) return [name, value];
  return [
    _$.GRANTS_SKILL.replace(/[:：]\s*$/, ""),
    `${levelWord} ${skill[1]} ${gem}`,
  ];
}
