import type { MediaRow, PersonRow } from './model';

import { IS_WEB, webTree } from './platform';

// Desktop: the ftmedia protocol (reached as http://<scheme>.localhost/ in WebView2 on Windows).
// Web: the family's media URLs on the server (cookie-authenticated).
const base = () =>
  IS_WEB ? `/api/t/${webTree()}/media/` : navigator.userAgent.includes('Windows') ? 'http://ftmedia.localhost/' : 'ftmedia://localhost/';

export const thumbUrl = (hash: string, size: 256 | 1024 = 256) => `${base()}thumb/${hash}/${size}`;

export function fileUrl(m: Pick<MediaRow, 'hash' | 'file_name'>) {
  let ext = (m.file_name?.split('.').pop() ?? '').toLowerCase();
  if (ext === 'jpeg') ext = 'jpg';
  return `${base()}file/${m.hash}${ext ? '.' + ext : ''}`;
}

export const isImage = (m: Pick<MediaRow, 'mime'>) => !!m.mime?.startsWith('image/');
export const isPdf = (m: Pick<MediaRow, 'mime'>) => m.mime === 'application/pdf';

export interface Crop {
  /** left and top of the square, as fractions of the image width / height */
  x: number;
  y: number;
  /** side of the square as a fraction of the shorter image side */
  s: number;
}

export function parseCrop(json: string | null): Crop | null {
  if (!json) return null;
  try {
    const c = JSON.parse(json);
    if ([c.x, c.y, c.s].every((v) => typeof v === 'number')) return c;
  } catch {
    /* ignore */
  }
  return null;
}

/** The square (in image pixels) shown as the portrait: the saved crop, or a square near the top. */
export function portraitBox(w: number, h: number, crop: Crop | null) {
  const min = Math.min(w, h);
  if (crop) {
    const side = Math.max(8, crop.s * min);
    return { x: Math.min(Math.max(0, crop.x * w), w - side), y: Math.min(Math.max(0, crop.y * h), h - side), side };
  }
  return { x: (w - min) / 2, y: (h - min) * 0.2, side: min };
}

export interface PortraitInfo {
  url: string;
  w: number;
  h: number;
  box: { x: number; y: number; side: number };
}

export function portraitOf(p: Pick<PersonRow, 'portrait_hash' | 'portrait_w' | 'portrait_h' | 'portrait_crop'>, size: 256 | 1024 = 256): PortraitInfo | null {
  if (!p.portrait_hash || !p.portrait_w || !p.portrait_h) return null;
  return { url: thumbUrl(p.portrait_hash, size), w: p.portrait_w, h: p.portrait_h, box: portraitBox(p.portrait_w, p.portrait_h, parseCrop(p.portrait_crop)) };
}

export function formatSize(n: number | null) {
  if (!n) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const MEDIA_FILTERS = [
  { name: 'Photos and documents', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'pdf', 'txt', 'doc', 'docx', 'mp3', 'm4a', 'wav', 'mp4'] },
  { name: 'All files', extensions: ['*'] },
];
