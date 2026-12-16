import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import path from "path";
import { init } from "@/assets/data";
import { parseAffixStrings } from "@/parser/Parser";
import { __testExports } from "@/web/price-check/trade/pathofexile-trade";
import {
  loadListingTranslation,
  translateMod,
} from "@/web/price-check/trade/translate-listing";
import { setupTests } from "@specs/vitest.setup";

vi.mock("@/web/price-check/trade/common", async (original) => ({
  ...(await original<object>()),
  getTradeEndpoint: () => "www.pathofexile.com",
}));

const responses = JSON.parse(
  fs.readFileSync(
    path.resolve(__dirname, "../../../docs/fetchResponses.json"),
    "utf8",
  ),
).result;

describe("listing translation (cmn-Hant)", () => {
  beforeEach(async () => {
    setupTests({ language: "cmn-Hant" });
    await init("cmn-Hant");
    await loadListingTranslation();
  });

  it.each([
    ["+29 to Strength", "explicit.stat_4080418644", "+29點力量"],
    [
      "Adds 2 to 150 Lightning Damage",
      "explicit.stat_3336890334",
      "附加2至150閃電傷害",
    ],
    [
      "11% increased Attack Speed",
      "explicit.stat_210067635",
      "增加11%攻擊速度",
    ],
    ["11% reduced Attack Speed", "explicit.stat_210067635", "減少11%攻擊速度"],
  ])("translates %s", (text, id, expected) => {
    expect(translateMod(text, [id])).toBe(expected);
  });

  it("keeps the English text when the id is unknown or doesn't fit", () => {
    const text = "+29 to Strength";
    expect(translateMod(text, ["explicit.stat_1"])).toBe(text);
    expect(translateMod(text, ["explicit.stat_3336890334"])).toBe(text);
    expect(translateMod(text, [undefined])).toBe(text);
  });

  it("translates whole listings and keeps every rolled number", () => {
    const digits = (s: string) => (s.match(/\d+(?:\.\d+)?/g) ?? []).sort();
    let total = 0;
    const left: string[] = [];
    for (const result of responses) {
      const shown = __testExports.parseFetchResult(result)!;
      const source: string[] = result.item.explicitMods ?? [];
      shown.explicitMods?.forEach((line, i) => {
        total += 1;
        expect(digits(line.text)).toEqual(
          digits(parseAffixStrings(source[i])),
        );
        if (!/[\u4e00-\u9fff]/.test(line.text)) left.push(line.text);
      });
    }
    expect(total).toBeGreaterThan(50);
    expect(left.length / total).toBeLessThan(0.1);
  });

  it("translates base, class and requirements", () => {
    const maul = responses.find(
      (r: { item: { name: string } }) => r.item.name === "Phoenix Brand",
    );
    const shown = __testExports.parseFetchResult(maul)!;
    expect(shown.title[1]).toMatch(/[\u4e00-\u9fff]/);
    expect(shown.nameBlock![0].text).toBe("item_category.weapon_twomace");
    expect(shown.itemProps![1]).toMatchObject({
      text: "需求 等級 ",
      value: "38, 68 力量",
    });
  });
});
