import { describe, expect, it } from "vitest";
import { salvageDeckJSON } from "../jsonSalvage";

describe("salvageDeckJSON", () => {
  it("recovers mainboard and sideboard entries from truncated JSON", () => {
    const salvaged = salvageDeckJSON(
      `{"summary":"Green beatdown","main":[{"name":"Test Beast","qty":4,"reason":"efficient threat"}],"side":[{"name":"Naturalize","qty":2,"reason":"artifact answer"}`,
    );

    expect(salvaged.summary).toBe("Green beatdown");
    expect(salvaged.main).toEqual([{ name: "Test Beast", qty: 4, reason: "efficient threat" }]);
    expect(salvaged.side).toEqual([{ name: "Naturalize", qty: 2, reason: "artifact answer" }]);
  });

  it("handles escaped quotes and bracket characters while scanning entries", () => {
    const salvaged = salvageDeckJSON(
      String.raw`{"main":[{"name":"Threat ] \"One\"","qty":1},{"name":"Second","qty":2}]}`,
    );

    expect(salvaged.main.map(({ name, qty }) => ({ name, qty }))).toEqual([
      { name: 'Threat ] "One"', qty: 1 },
      { name: "Second", qty: 2 },
    ]);
  });
});
