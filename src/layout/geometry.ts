/**
 * Isotonic regression (pool adjacent violators): the non-decreasing sequence closest to
 * `values` in weighted least squares. Used to place a row of items as close as possible to
 * where they want to be while keeping their order and minimum gaps.
 */
export function isotonic(values: number[], weights: number[]): number[] {
  const pools: { v: number; w: number; n: number }[] = [];
  for (let i = 0; i < values.length; i++) {
    let p = { v: values[i], w: weights[i], n: 1 };
    while (pools.length && pools[pools.length - 1].v > p.v) {
      const q = pools.pop()!;
      const w = q.w + p.w;
      p = { v: (q.v * q.w + p.v * p.w) / w, w, n: q.n + p.n };
    }
    pools.push(p);
  }
  const out: number[] = [];
  for (const p of pools) for (let k = 0; k < p.n; k++) out.push(p.v);
  return out;
}

/**
 * Left edges for a row of items in fixed order: item i wants its left edge at desired[i];
 * item i+1 must start at least widths[i] + gaps[i] after item i.
 */
export function placeRow(desired: number[], weights: number[], widths: number[], gaps: number[]): number[] {
  const offs: number[] = [0];
  for (let i = 1; i < desired.length; i++) offs.push(offs[i - 1] + widths[i - 1] + gaps[i - 1]);
  const z = isotonic(
    desired.map((d, i) => d - offs[i]),
    weights,
  );
  return z.map((v, i) => v + offs[i]);
}

/** SVG path through the points with rounded corners. */
export function roundedPath(pts: [number, number][], radius = 10): string {
  // drop repeated and collinear points
  const p: [number, number][] = [];
  for (const q of pts) {
    const last = p[p.length - 1];
    if (last && Math.abs(last[0] - q[0]) < 0.01 && Math.abs(last[1] - q[1]) < 0.01) continue;
    if (p.length >= 2) {
      const a = p[p.length - 2];
      const b = p[p.length - 1];
      const collinear = (Math.abs(a[0] - b[0]) < 0.01 && Math.abs(b[0] - q[0]) < 0.01) || (Math.abs(a[1] - b[1]) < 0.01 && Math.abs(b[1] - q[1]) < 0.01);
      if (collinear) {
        p[p.length - 1] = q;
        continue;
      }
    }
    p.push(q);
  }
  const f = (n: number) => Math.round(n * 10) / 10;
  if (p.length === 0) return '';
  let d = `M${f(p[0][0])} ${f(p[0][1])}`;
  for (let i = 1; i < p.length; i++) {
    const cur = p[i];
    if (i === p.length - 1) {
      d += ` L${f(cur[0])} ${f(cur[1])}`;
      break;
    }
    const prev = p[i - 1];
    const next = p[i + 1];
    const len1 = Math.hypot(cur[0] - prev[0], cur[1] - prev[1]);
    const len2 = Math.hypot(next[0] - cur[0], next[1] - cur[1]);
    const r = Math.min(radius, len1 / 2, len2 / 2);
    const a: [number, number] = [cur[0] - ((cur[0] - prev[0]) / len1) * r, cur[1] - ((cur[1] - prev[1]) / len1) * r];
    const b: [number, number] = [cur[0] + ((next[0] - cur[0]) / len2) * r, cur[1] + ((next[1] - cur[1]) / len2) * r];
    d += ` L${f(a[0])} ${f(a[1])} Q${f(cur[0])} ${f(cur[1])} ${f(b[0])} ${f(b[1])}`;
  }
  return d;
}
