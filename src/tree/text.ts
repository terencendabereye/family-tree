let ctx: CanvasRenderingContext2D | null = null;
const cache = new Map<string, string>();

export const FONT_FAMILY = "'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif";

/** Shorten text with an ellipsis so it fits `max` pixels in the given font (SVG has no text-overflow). */
export function fit(text: string, font: string, max: number): string {
  const key = `${font}|${max}|${text}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  if (!ctx) {
    if (typeof document === 'undefined') return text;
    ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return text;
  }
  ctx.font = font;
  let out = text;
  if (ctx.measureText(text).width > max) {
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(text.slice(0, mid).trimEnd() + '…').width <= max) lo = mid;
      else hi = mid - 1;
    }
    out = text.slice(0, lo).trimEnd() + '…';
  }
  if (cache.size > 20000) cache.clear();
  cache.set(key, out);
  return out;
}

/** Soft colours for portrait placeholders, picked by surname so a family line shares a colour. */
const HUES = [
  ['#d8efe9', '#1f7a66'],
  ['#fbe7c6', '#9a6212'],
  ['#e6e3fb', '#4b3fa6'],
  ['#fadede', '#a33c3c'],
  ['#dff0fb', '#22638f'],
  ['#eef3d6', '#5d6d16'],
  ['#f6e1f1', '#8c3478'],
  ['#e5ece9', '#3e5a52'],
];

export function familyColour(surname: string | null): [string, string] {
  const s = (surname ?? '').trim().toLowerCase();
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  const [bg, fg] = HUES[s ? h % HUES.length : 7];
  return [bg, fg];
}
