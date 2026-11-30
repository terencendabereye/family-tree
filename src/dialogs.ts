import { open, save, type OpenDialogOptions, type SaveDialogOptions } from '@tauri-apps/plugin-dialog';

/**
 * Native file dialogs. In development the end-to-end test can answer them instead
 * (window.__testDialogs), because a test can't click inside a Windows dialog.
 */
type TestDialogs = { save?: (o: SaveDialogOptions) => string | null; open?: (o: OpenDialogOptions) => string | string[] | null };
const test = (): TestDialogs | undefined => (import.meta.env.DEV ? (window as unknown as { __testDialogs?: TestDialogs }).__testDialogs : undefined);

export async function pickSave(o: SaveDialogOptions): Promise<string | null> {
  const t = test();
  if (t?.save) return t.save(o);
  return save(o);
}

export async function pickOpen(o: OpenDialogOptions): Promise<string | string[] | null> {
  const t = test();
  if (t?.open) return t.open(o);
  return open(o);
}
