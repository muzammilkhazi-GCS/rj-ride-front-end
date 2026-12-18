// Distance ranges on a per-km rate card (backend: RateCard.km_slabs). The trip's distance picks
// ONE range and that range prices the whole trip. Each range starts where the previous one ends,
// so only the end is stored; the last one is open-ended.

export type KmSlabType = "PER_KM" | "FIXED";

export interface KmSlab {
  upto_km: number | null;
  type: KmSlabType;
  amount_minor: number;
}

// What the form holds: raw text, so "22." can be typed without snapping back to "22".
export interface KmSlabRow {
  upto: string; // ignored on the last row
  type: KmSlabType;
  amount: string;
}

export const emptyRows = (): KmSlabRow[] => [
  { upto: "10", type: "PER_KM", amount: "" },
  { upto: "", type: "PER_KM", amount: "" },
];

export const rowsFromSlabs = (slabs: KmSlab[]): KmSlabRow[] =>
  slabs.map((s) => ({
    upto: s.upto_km == null ? "" : String(s.upto_km),
    type: s.type,
    amount: String(s.amount_minor / 100),
  }));

/** Where row `index` starts: the end of the row above it, or 0. */
export const startOf = (rows: KmSlabRow[], index: number): string =>
  index === 0 ? "0" : rows[index - 1]?.upto || "…";

export function slabsFromRows(
  rows: KmSlabRow[],
  toMinorAmount: (value: number) => number,
): { slabs: KmSlab[] } | { error: string } {
  const slabs: KmSlab[] = [];
  let previous = 0;
  for (const [index, row] of rows.entries()) {
    const isLast = index === rows.length - 1;
    const upto = Number(row.upto.trim());
    if (!isLast && (!Number.isInteger(upto) || upto <= previous)) {
      return { error: `Range ${index + 1}: "To" must be a whole number of km above ${previous}.` };
    }
    const amount = Number(row.amount.trim());
    if (!row.amount.trim() || !Number.isFinite(amount) || amount < 0) {
      return { error: `Range ${index + 1}: enter a price.` };
    }
    slabs.push({ upto_km: isLast ? null : upto, type: row.type, amount_minor: toMinorAmount(amount) });
    if (!isLast) previous = upto;
  }
  return { slabs };
}

/** Range ends where going a little further makes the trip cheaper — allowed, but worth a look. */
export function cheaperBeyond(rows: KmSlabRow[]): number[] {
  const price = (row: KmSlabRow, km: number): number =>
    row.type === "FIXED" ? Number(row.amount) : Number(row.amount) * km;
  return rows.slice(0, -1).flatMap((row, index) => {
    const next = rows[index + 1];
    const km = Number(row.upto);
    if (!next || !km || !row.amount.trim() || !next.amount.trim()) return [];
    return price(next, km + 0.1) < price(row, km) ? [km] : [];
  });
}
