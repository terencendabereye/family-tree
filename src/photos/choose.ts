import { pickOpen as open } from '../dialogs';
import { MEDIA_FILTERS } from '../media';

/** Desktop: native file dialog, returns paths. */
export async function chooseFiles(): Promise<string[]> {
  const picked = await open({ multiple: true, title: 'Add photos or documents', filters: MEDIA_FILTERS });
  if (!picked) return [];
  return Array.isArray(picked) ? picked : [picked];
}
