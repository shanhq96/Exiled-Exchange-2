<template>
  <div
    v-if="state.rows.length"
    class="mb-2 rounded border border-gray-700 bg-gray-900/40 px-2 py-1.5 text-sm"
  >
    <div class="flex items-center gap-2">
      <span class="shrink-0 font-medium text-gray-200"
        ><i class="fas fa-wand-magic-sparkles mr-1 text-xs text-gray-400" />{{
          t(":title")
        }}</span
      >
      <!-- folded: the verdict in one line, its reasons on hover -->
      <span
        v-if="!open && verdict"
        class="truncate rounded px-1.5"
        :class="verdictClass"
        :title="verdictText"
        >{{ headline || verdictText }}</span
      >
      <span class="flex-1" />
      <span v-if="state.running" class="text-xs text-gray-500"
        ><i class="fas fa-circle-notch fa-spin mr-1" />{{
          state.waiting ? t(":waiting", [state.waiting]) : t(":trying")
        }}</span
      >
      <span v-else-if="state.spent && open" class="text-xs text-gray-500">{{
        t(":spent", [state.spent])
      }}</span>
      <button
        v-if="state.rows.length > 1"
        class="shrink-0 rounded px-1 text-xs text-gray-400 hover:bg-gray-700"
        @click="open = !open"
      >
        {{ t(open ? ":fold" : ":unfold", [state.rows.length]) }}
        <i
          class="fas ml-0.5"
          :class="open ? 'fa-chevron-up' : 'fa-chevron-down'"
        />
      </button>
    </div>

    <div
      v-if="verdict && (open || state.rows.length === 1)"
      class="mb-1 mt-1 rounded px-2 py-1 leading-snug"
      :class="verdictClass"
    >
      <div v-if="headline" class="text-base font-medium">{{ headline }}</div>
      <div class="text-xs opacity-80">{{ verdictText }}</div>
    </div>

    <table v-if="open && state.rows.length > 1" class="w-full">
      <thead>
        <tr class="text-xs text-gray-500">
          <th class="pl-1 text-left font-normal">{{ t(":col_search") }}</th>
          <th class="px-1 text-right font-normal">{{ t(":col_listed") }}</th>
          <th class="pr-1 text-right font-normal">{{ t(":col_cheapest") }}</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="(row, idx) in state.rows"
          :key="idx"
          class="cursor-pointer"
          :class="
            idx === state.active
              ? 'bg-gray-700'
              : row.skipped
                ? 'text-gray-500 hover:bg-gray-800'
                : 'hover:bg-gray-800'
          "
          :title="t(':apply_hint')"
          @click="$emit('apply', idx)"
        >
          <td class="py-0.5 pl-1 pr-2">
            <span>{{ rowLabel(row) }}</span>
            <span
              v-if="badge(idx)"
              class="ml-1 whitespace-nowrap rounded px-1 text-xs"
              :class="
                badge(idx) === 'market'
                  ? 'bg-green-800 text-green-100'
                  : 'bg-blue-800 text-blue-100'
              "
              >{{ t(`:badge_${badge(idx)}`) }}</span
            >
            <div
              v-if="
                row.dropped.length &&
                row.kind !== 'relaxed' &&
                row.kind !== 'tight_relaxed'
              "
              class="max-w-[16rem] truncate text-xs text-gray-500"
              :title="row.dropped.join('\n')"
            >
              {{ row.dropped.join(t(":list_sep")) }}
            </div>
          </td>
          <td class="w-12 whitespace-nowrap px-1 text-right tabular-nums">
            <i
              v-if="row.total === null"
              class="fas fa-circle-notch fa-spin text-xs text-gray-500"
            />
            <span
              v-else-if="row.skipped"
              class="text-xs"
              :title="t(`:skipped_${row.skipped}_hint`)"
              >{{ t(`:skipped_${row.skipped}`) }}</span
            >
            <span
              v-else-if="row.error"
              class="text-xs text-red-400"
              :title="row.error"
              >{{ t(":failed") }}</span
            >
            <span v-else>{{ row.total }}</span>
          </td>
          <td class="w-24 whitespace-nowrap pl-1 pr-1 text-right tabular-nums">
            <span v-if="row.cheapest">{{ price(row.cheapest) }}</span>
            <span v-else class="text-gray-600">—</span>
          </td>
        </tr>
      </tbody>
    </table>
    <div
      v-if="open && state.rows.length > 1"
      class="mt-0.5 px-1 text-xs text-gray-500"
    >
      <i class="fas fa-arrow-pointer mr-1" />{{ t(":apply_hint") }}
    </div>
  </div>
</template>

<script lang="ts">
import { computed, defineComponent, PropType, ref } from "vue";
import { useI18nNs } from "@/web/i18n";
import { usePoeninja } from "@/web/background/Prices";
import { getCurrencyDetailsId } from "../trends/getDetailsId";
import {
  RELAXED_SHARE,
  SmartPrice,
  SmartRow,
  SmartState,
  SmartVerdict,
} from "./smart-search";

const SHORT: Record<string, string> = {
  exalted: "ex",
  divine: "div",
  chaos: "c",
};

export default defineComponent({
  emits: ["apply"],
  props: {
    state: {
      type: Object as PropType<SmartState>,
      required: true,
    },
  },
  setup(props) {
    const { t } = useI18nNs("smart_price");
    // folded by default so the listing below keeps its room; the choice stays for the next items
    const open = ref(false);

    const { findPriceByQuery } = usePoeninja();

    /** Divine from one up, Chaos below (Exalted are too cheap to count in); the listing's own
     *  currency when the rates aren't known. */
    function price(p: SmartPrice) {
      if (p.divs != null && p.divs > 0) {
        if (p.divs >= 1) return `${+p.divs.toFixed(2)} div`;
        const chaos = findPriceByQuery(
          getCurrencyDetailsId("chaos"),
        )?.primaryValue;
        if (chaos && chaos > 0) {
          const c = p.divs / chaos;
          if (c >= 0.005)
            return `${c >= 10 ? Math.round(c) : +c.toFixed(c >= 1 ? 1 : 2)} c`;
        }
      }
      return `${p.amount} ${SHORT[p.currency] ?? p.currency}`;
    }

    function shortText(text: string) {
      const clean = text.replace(/\s+/g, " ").trim();
      return clean.length > 18 ? `${clean.slice(0, 17)}…` : clean;
    }

    function list(texts: string[]) {
      const shown = texts.slice(0, 3).map(shortText).join(t(":list_sep"));
      return texts.length > 3 ? t(":list_more", [shown, texts.length]) : shown;
    }

    function rowLabel(row: SmartRow) {
      if (row.minor) return t(":row_minor", [row.dropped.length, row.kept]);
      switch (row.kind) {
        case "exact":
          return t(":row_exact", [row.kept]);
        case "tight":
          return t(":row_tight", [row.dropped.length, row.kept]);
        case "tight_relaxed":
          return t(":row_tight_relaxed", [Math.round(RELAXED_SHARE * 100)]);
        case "relaxed":
          return t(row.afterMinor ? ":row_relaxed_main" : ":row_relaxed", [
            row.kept,
            Math.round(RELAXED_SHARE * 100),
          ]);
        default:
          return t(row.afterMinor ? ":row_drop_more" : ":row_drop", [
            row.dropped.length,
            row.kept,
          ]);
      }
    }

    const verdict = computed(() => props.state.verdict);

    function badge(idx: number): "market" | "closest" | undefined {
      const v = verdict.value;
      if (!v || v.row !== idx || (v.loose && v.row === 0)) return;
      if (v.kind === "market" || v.kind === "minor" || v.kind === "fewer_mods")
        return "market";
      if (v.kind === "better") return "closest";
      return undefined;
    }

    const verdictClass = computed(() => {
      // the user's own search left the item's mods out: its price is only a floor
      if (verdict.value?.loose && verdict.value.row === 0)
        return "bg-blue-900/60 text-blue-100";
      switch (verdict.value?.kind) {
        case "market":
        case "few":
        case "minor":
          return "bg-green-900/60 text-green-100";
        case "better":
        case "fewer_mods":
          return "bg-blue-900/60 text-blue-100";
        default:
          return "bg-gray-800 text-gray-300";
      }
    });

    const headline = computed(() => {
      const v = verdict.value;
      if (!v) return "";
      switch (v.kind) {
        case "market":
          if (v.loose && v.row === 0)
            return v.floor ? t(":head_loose", [price(v.floor)]) : "";
          return v.floor ? t(":head_market", [price(v.floor)]) : "";
        case "few":
          return v.floor && v.ceiling
            ? t(":head_range", [price(v.floor), price(v.ceiling)])
            : v.ceiling
              ? t(":head_at_most", [price(v.ceiling)])
              : "";
        case "minor":
          return v.floor ? t(":head_minor", [price(v.floor)]) : "";
        case "better":
        case "fewer_mods":
          return v.floor ? t(":head_at_least", [price(v.floor)]) : "";
        case "none":
          return t(":head_none");
        case "untried":
          return t(":head_untried");
        default:
          return "";
      }
    });

    const verdictText = computed(() => {
      const v = verdict.value;
      if (!v) return "";
      const exact = props.state.rows[0];
      const tight = props.state.rows.find((row) => row.kind === "tight");
      const added = tight?.dropped.length ?? 0;
      if (v.loose && v.row === 0) {
        return t(tight?.skipped ? ":say_loose_budget" : ":say_loose_tried", [
          exact?.total ?? 0,
          added,
        ]);
      }
      const why = v.loose
        ? t(":say_loose_prefix", [
            exact?.total ?? 0,
            added,
            exact?.cheapest ? price(exact.cheapest) : "—",
          ])
        : "";
      return why + reason(v);
    });

    function reason(v: SmartVerdict) {
      const row = props.state.rows[v.row];
      switch (v.kind) {
        case "market":
          return t(":say_market", [row?.total ?? 0]);
        case "few":
          return t(":say_few", [row?.total ?? 0]);
        case "minor":
          return t(":say_minor", [row?.total ?? 0]);
        case "better":
          return t(":say_better", [row?.total ?? 0]);
        case "fewer_mods":
          return t(
            row?.afterMinor ? ":say_fewer_mods_more" : ":say_fewer_mods",
            [list(row?.dropped ?? []), row?.total ?? 0],
          );
        case "untried":
          return t(":say_untried");
        default:
          return t(":say_none");
      }
    }

    return {
      open,
      t,
      price,
      rowLabel,
      badge,
      verdict,
      verdictClass,
      headline,
      verdictText,
    };
  },
});
</script>
