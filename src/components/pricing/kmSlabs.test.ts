import { describe, expect, it } from "vitest";
import { cheaperBeyond, rowsFromSlabs, slabsFromRows, startOf, type KmSlab, type KmSlabRow } from "./kmSlabs";

const toMinor = (v: number) => Math.round(v * 100);
const slabs: KmSlab[] = [
  { upto_km: 10, type: "FIXED", amount_minor: 25000 },
  { upto_km: null, type: "PER_KM", amount_minor: 1800 },
];

describe("km slabs", () => {
  it("round-trips saved ranges through the form", () => {
    expect(slabsFromRows(rowsFromSlabs(slabs), toMinor)).toEqual({ slabs });
    expect(startOf(rowsFromSlabs(slabs), 1)).toBe("10");
  });

  it("rejects a range that does not move forward or has no price", () => {
    const rows: KmSlabRow[] = [
      { upto: "10", type: "PER_KM", amount: "20" },
      { upto: "10", type: "PER_KM", amount: "18" },
      { upto: "", type: "PER_KM", amount: "15" },
    ];
    expect(slabsFromRows(rows, toMinor)).toHaveProperty("error");
    expect(slabsFromRows([{ upto: "", type: "FIXED", amount: "" }], toMinor)).toHaveProperty("error");
  });

  it("flags where a longer trip becomes cheaper", () => {
    const rows: KmSlabRow[] = [
      { upto: "20", type: "PER_KM", amount: "18" },
      { upto: "", type: "PER_KM", amount: "15" },
    ];
    expect(cheaperBeyond(rows)).toEqual([20]);
  });
});
