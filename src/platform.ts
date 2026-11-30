/**
 * The two places this UI runs: the desktop app (Tauri commands, native file dialogs, local
 * paths) and the web version (HTTP API, uploads and downloads). Build the web version with
 * `npm run build:web` (VITE_TARGET=web).
 */
import { invoke as tauriInvoke } from '@tauri-apps/api/core';

export const IS_WEB = import.meta.env.VITE_TARGET === 'web';

let tree = 0;
/** The family the web UI is showing; tree commands go to /api/t/<id>/. */
export const setWebTree = (id: number) => {
  tree = id;
};
export const webTree = () => tree;

/** JSON request to the web server. Errors are thrown as plain message strings, like Tauri's. */
export async function http<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'x-ft': '1' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      msg = (await r.json()).error ?? msg;
    } catch {
      /* not JSON */
    }
    if (r.status === 401) window.dispatchEvent(new Event('ft-signed-out'));
    throw msg;
  }
  const text = await r.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** A tree command: a Tauri command on the desktop, POST /api/t/<tree>/call/<cmd> on the web. */
export function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return IS_WEB ? http<T>('POST', `/api/t/${tree}/call/${cmd}`, args ?? {}) : tauriInvoke<T>(cmd, args);
}

export async function upload<T>(path: string, files: File[], fields: Record<string, string> = {}): Promise<T> {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  for (const f of files) fd.append('files', f, f.name);
  const r = await fetch(path, { method: 'POST', body: fd, headers: { 'x-ft': '1' }, credentials: 'same-origin' });
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      msg = (await r.json()).error ?? msg;
    } catch {
      /* not JSON */
    }
    throw msg;
  }
  return r.json();
}

/** Fetch a file from the server and hand it to the browser as a download. */
export async function download(method: string, path: string, body?: unknown): Promise<{ name: string; headers: Headers }> {
  const headers: Record<string, string> = { 'x-ft': '1' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      msg = (await r.json()).error ?? msg;
    } catch {
      /* not JSON */
    }
    throw msg;
  }
  const cd = r.headers.get('content-disposition') ?? '';
  const star = cd.match(/filename\*=UTF-8''([^;]+)/);
  const plain = cd.match(/filename="([^"]+)"/);
  const name = star ? decodeURIComponent(star[1]) : plain ? plain[1] : 'download';
  const blob = await r.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return { name, headers: r.headers };
}

/** Let the user pick files in the browser. The e2e test can answer via window.__testFiles. */
export function pickFiles(accept: string, multiple: boolean): Promise<File[]> {
  const t = (window as unknown as { __testFiles?: () => File[] | null }).__testFiles;
  if (import.meta.env.DEV && t) return Promise.resolve(t() ?? []);
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    input.onchange = () => {
      resolve([...(input.files ?? [])]);
      input.remove();
    };
    input.addEventListener('cancel', () => {
      resolve([]);
      input.remove();
    });
    document.body.appendChild(input);
    input.click();
  });
}
