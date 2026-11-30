import { invoke, IS_WEB, pickFiles, upload, webTree } from './platform';
import type { LinkKind } from './layout/types';
import type { MediaRow, PersonDetail, TreeData } from './model';

export interface TreeInfo {
  path: string;
  name: string;
}
export interface Recent {
  path: string;
  name: string;
  opened: number;
}
export interface History {
  undo: string | null;
  redo: string | null;
}
export type Row = Record<string, unknown>;
export interface ImportReport {
  version: string;
  encoding: string;
  source: string;
  people: number;
  families: number;
  sources: number;
  media: number;
  media_missing: string[];
  warnings: string[];
  kept: number;
}
export type Relation = 'parent' | 'partner' | 'child' | 'sibling';

export const api = {
  defaultDir: () => invoke<string>('default_dir'),
  recentTrees: () => invoke<Recent[]>('recent_trees'),
  forgetRecent: (path: string) => invoke<void>('forget_recent', { path }),
  createTree: (parent: string, name: string) => invoke<TreeInfo>('create_tree', { parent, name }),
  createSample: (parent: string) => invoke<TreeInfo>('create_sample', { parent }),
  openTree: (path: string) => invoke<TreeInfo>('open_tree', { path }),
  closeTree: () => invoke<void>('close_tree'),
  renameTree: (name: string) => invoke<void>('rename_tree', { name }),
  treeData: () => invoke<TreeData>('tree_data'),
  personDetail: (id: number) => invoke<PersonDetail>('person_detail', { id }),
  addPerson: (row: Row) => invoke<number>('add_person', { row }),
  updatePerson: (id: number, row: Row) => invoke<void>('update_person', { id, row }),
  deletePerson: (id: number) => invoke<void>('delete_person', { id }),
  addRelative: (req: {
    anchor: number;
    relation: Relation;
    person?: Row;
    existing?: number;
    childOf?: number;
    kind?: LinkKind;
    partnerKind?: string;
  }) => invoke<number>('add_relative', { req }),
  addPartnership: (a: number | null, b: number | null, row?: Row) => invoke<number>('add_partnership', { a, b, row }),
  updatePartnership: (id: number, row: Row) => invoke<void>('update_partnership', { id, row }),
  deletePartnership: (id: number) => invoke<void>('delete_partnership', { id }),
  addParentLink: (parent: number, child: number, kind: LinkKind, partnership: number | null) =>
    invoke<number>('add_parent_link', { parent, child, kind, partnership }),
  updateParentLink: (id: number, row: Row) => invoke<void>('update_parent_link', { id, row }),
  deleteParentLink: (id: number) => invoke<void>('delete_parent_link', { id }),
  addRow: (table: string, row: Row, label?: string) => invoke<number>('add_row', { table, row, label }),
  updateRow: (table: string, id: number, row: Row, label?: string) => invoke<void>('update_row', { table, id, row, label }),
  deleteRow: (table: string, id: number, label?: string) => invoke<void>('delete_row', { table, id, label }),
  setCustomValue: (field: number, person: number, value: string | null) => invoke<void>('set_custom_value', { field, person, value }),
  places: () => invoke<string[]>('places'),
  customFields: () => invoke<Row[]>('custom_fields'),
  importMedia: (paths: string[], person: number | null) => invoke<{ added: number[]; skipped: string[] }>('import_media', { paths, person }),
  mediaList: () => invoke<MediaRow[]>('media_list'),
  openMedia: (id: number, reveal = false) => invoke<void>('open_media', { id, reveal }),
  treeFolder: () => invoke<string>('tree_folder'),
  importGedcom: (parent: string, file: string) => invoke<{ tree: TreeInfo; report: ImportReport }>('import_gedcom', { parent, file }),
  exportGedcom: (out: string, version: '5.5.1' | '7.0', privacy: 'none' | 'details' | 'names') =>
    invoke<{ people: number; families: number; media: number; private: number; path: string }>('export_gedcom', { out, version, privacy }),
  exportPoster: (svg: string, out: string, options: { format: 'svg' | 'png' | 'pdf'; paper: 'single' | 'a4' | 'a3'; landscape: boolean; scale: number; printScale: number }) =>
    invoke<{ path: string; pages: number; width: number; height: number }>('export_poster', { svg, out, options }),
  backupTree: (out: string) => invoke<number>('backup_tree', { out }),
  restoreBackup: (file: string, parent: string) => invoke<TreeInfo>('restore_backup', { file, parent }),
  revealPath: (path: string) => invoke<void>('reveal_path', { path }),
  treeVersion: () => invoke<string>('tree_version'),
  /** Pick files and add them (to a person, or unlinked). Desktop: native dialog; web: upload. */
  addMedia: async (person: number | null): Promise<{ added: number[]; skipped: string[] } | null> => {
    if (IS_WEB) {
      const files = await pickFiles('image/*,.pdf,.txt,.doc,.docx,.mp3,.m4a,.wav,.mp4', true);
      return files.length ? api.uploadMedia(files, person) : null;
    }
    const { chooseFiles } = await import('./photos/choose');
    const paths = await chooseFiles();
    return paths.length ? api.importMedia(paths, person) : null;
  },
  uploadMedia: (files: File[], person: number | null) =>
    upload<{ added: number[]; skipped: string[] }>(`/api/t/${webTree()}/media`, files, person != null ? { person: String(person) } : {}),
  undo: () => invoke<string | null>('undo'),
  redo: () => invoke<string | null>('redo'),
  history: () => invoke<History>('history'),
  search: (q: string) => invoke<number[]>('search', { q }),
  checkData: () => invoke<{ person: number; message: string }[]>('check_data'),
};

export const errorText = (e: unknown) => (typeof e === 'string' ? e : e instanceof Error ? e.message : JSON.stringify(e));
