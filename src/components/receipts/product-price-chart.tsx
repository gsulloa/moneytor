import { formatMoney } from "@/lib/money";
import { formatReceiptDate, type ProductHistory, type ProductPricePoint } from "@/lib/receipts";

const W = 300;
const H = 120;
const PAD = 8;

function dateMs(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

export function ProductPriceChart({ history }: { history: ProductHistory }) {
  const { points } = history;
  const latest = points[points.length - 1];
  const perKg = history.perKgCount * 2 > history.pointCount; // en empate, por unidad
  let drawn = points.filter((p) => p.currency === latest.currency && p.perKg === perKg);
  if (drawn.length === 0) {
    drawn = points.filter((p) => p.currency === latest.currency && p.perKg === latest.perKg);
  }
  const drawnPerKg = drawn[0].perKg;
  const first = drawn[0];
  const last = drawn[drawn.length - 1];

  // Mínimos y máximos solo como geometría del SVG: nunca se muestran como montos.
  const x0 = dateMs(first.purchasedOn);
  const x1 = dateMs(last.purchasedOn);
  const prices = drawn.map((p) => p.priceMinor);
  const yMin = Math.min(...prices);
  const yMax = Math.max(...prices);
  const xy = (p: ProductPricePoint): [number, number] => {
    const x = x1 === x0 ? W / 2 : PAD + ((dateMs(p.purchasedOn) - x0) / (x1 - x0)) * (W - 2 * PAD);
    const y = yMax === yMin ? H / 2 : H - PAD - ((p.priceMinor - yMin) / (yMax - yMin)) * (H - 2 * PAD);
    return [x, y];
  };
  const coords = drawn.map(xy);
  const unit = drawnPerKg ? "/kg" : "";
  const fmt = (p: ProductPricePoint) => `${formatMoney(p.priceMinor, p.currency)}${unit}`;

  return (
    <div className="flex flex-col gap-2">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        className="h-40 w-full"
      >
        <line x1={0} y1={H - 1} x2={W} y2={H - 1} stroke="var(--border)" />
        {coords.length >= 2 ? (
          <polyline
            fill="none"
            stroke="var(--primary)"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
            points={coords.map(([x, y]) => `${x},${y}`).join(" ")}
          />
        ) : null}
        {coords.map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r={2.5} fill="var(--primary)" />
        ))}
      </svg>
      <div className="flex flex-wrap justify-between gap-2 text-sm">
        <span>
          Primer precio: <span className="font-semibold tabular-nums">{fmt(first)}</span>{" "}
          <span className="text-xs text-muted-foreground">
            ({formatReceiptDate(first.purchasedOn)})
          </span>
        </span>
        <span>
          Último precio: <span className="font-semibold tabular-nums">{fmt(last)}</span>{" "}
          <span className="text-xs text-muted-foreground">
            ({formatReceiptDate(last.purchasedOn)})
          </span>
        </span>
      </div>
      {drawn.length < points.length ? (
        <p className="text-xs text-muted-foreground">
          {`Se muestran solo los precios ${drawnPerKg ? "por kg" : "por unidad"} (${drawn.length} de ${points.length}).`}
        </p>
      ) : null}
    </div>
  );
}
