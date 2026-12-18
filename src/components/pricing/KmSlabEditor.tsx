import React from "react";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { cheaperBeyond, startOf, type KmSlabRow, type KmSlabType } from "./kmSlabs";

const TYPE_OPTIONS = [
  { value: "PER_KM", label: "Per km" },
  { value: "FIXED", label: "Fixed price" },
];

interface KmSlabEditorProps {
  rows: KmSlabRow[];
  onChange: (rows: KmSlabRow[]) => void;
  symbol: string;
}

export const KmSlabEditor: React.FC<KmSlabEditorProps> = ({ rows, onChange, symbol }) => {
  const patch = (index: number, change: Partial<KmSlabRow>) =>
    onChange(rows.map((row, i) => (i === index ? { ...row, ...change } : row)));
  const setAll = (type: KmSlabType) => onChange(rows.map((row) => ({ ...row, type })));
  const addRange = () => {
    // The new range goes before the open-ended one, which always stays last.
    const previousEnd = Number(rows[rows.length - 2]?.upto ?? 0) || 0;
    onChange([
      ...rows.slice(0, -1),
      { upto: String(previousEnd + 10), type: rows[rows.length - 1]?.type ?? "PER_KM", amount: "" },
      ...rows.slice(-1),
    ]);
  };
  const warnings = cheaperBeyond(rows);

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-xs text-text-secondary">
        Set all ranges:
        <Button size="sm" variant="ghost" onClick={() => setAll("PER_KM")}>Per km</Button>
        <Button size="sm" variant="ghost" onClick={() => setAll("FIXED")}>Fixed price</Button>
      </div>

      {rows.map((row, index) => {
        const isLast = index === rows.length - 1;
        const unit = row.type === "FIXED" ? symbol : `${symbol}/km`;
        return (
          <div key={index} className="flex items-center gap-2">
            <span className="w-24 shrink-0 text-sm text-text-secondary">
              {isLast ? `Above ${startOf(rows, index)} km` : `${startOf(rows, index)} km to`}
            </span>
            <div className="w-24 shrink-0">
              {!isLast && (
                <Input
                  type="number"
                  min="1"
                  step="1"
                  aria-label={`Range ${index + 1} end km`}
                  value={row.upto}
                  onChange={(e) => patch(index, { upto: e.target.value })}
                />
              )}
            </div>
            <div className="w-36 shrink-0">
              <Select
                aria-label={`Range ${index + 1} pricing type`}
                value={row.type}
                onChange={(e) => patch(index, { type: e.target.value as KmSlabType })}
                options={TYPE_OPTIONS}
              />
            </div>
            <Input
              type="number"
              min="0"
              step="0.01"
              aria-label={`Range ${index + 1} price`}
              placeholder={unit}
              value={row.amount}
              onChange={(e) => patch(index, { amount: e.target.value })}
            />
            <span className="w-14 shrink-0 text-xs text-text-muted">{unit}</span>
            <Button
              size="sm"
              variant="ghost"
              disabled={isLast || rows.length <= 1}
              onClick={() => onChange(rows.filter((_, i) => i !== index))}
              aria-label={`Remove range ${index + 1}`}
            >
              ✕
            </Button>
          </div>
        );
      })}

      <Button size="sm" variant="secondary" onClick={addRange}>+ Add range</Button>

      <p className="text-xs text-text-muted">
        The trip&apos;s distance picks one range, and that range prices the whole trip. A range includes its end km.
      </p>
      {warnings.length > 0 && (
        <div className="rounded-lg border border-accent-gold/40 bg-gold-soft px-3 py-2 text-xs text-text-primary">
          A trip just over {warnings.join(" km, ")} km will cost less than one of exactly that distance. You can still save.
        </div>
      )}
    </div>
  );
};
