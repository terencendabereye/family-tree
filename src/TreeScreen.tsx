import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Combobox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Menu,
  MenuItem,
  MenuList,
  MenuDivider,
  MenuPopover,
  MenuTrigger,
  Option,
  SpinButton,
  Tab,
  TabList,
  Toolbar,
  ToolbarDivider,
  Tooltip,
  MessageBar,
  MessageBarBody,
  type PositioningImperativeRef,
} from '@fluentui/react-components';
import {
  ArrowRedoRegular,
  ArrowUndoRegular,
  FullScreenMaximizeRegular,
  ZoomInRegular,
  ZoomOutRegular,
  DismissRegular,
  FolderOpenRegular,
  PersonAddRegular,
  MoreHorizontalRegular,
  ArrowExportRegular,
  SaveRegular,
  FolderRegular,
  ArrowLeftRegular,
  SearchRegular,
} from '@fluentui/react-icons';
import { pickSave as save } from './dialogs';
import { ExportDialog } from './ExportDialog';
import { useNarrow } from './useNarrow';
import { api, errorText, type History, type Relation, type TreeInfo } from './api';
import { layoutTree } from './layout/layout';
import { selectView, type ViewMode } from './layout/view';
import { displayName, lifeYears, lineage, toLayoutInput, type TreeData } from './model';
import { TreeCanvas, type CanvasHandle } from './tree/TreeCanvas';
import { ProfilePanel } from './ProfilePanel';
import { PeopleView } from './PeopleView';
import { AddRelativeDialog, type AddRequest } from './edit/AddRelativeDialog';
import { ParentsDialog, PartnershipDialog } from './edit/ConnectionDialogs';
import type { Act } from './edit/common';
import { MediaViewer, PhotosPage } from './photos/Photos';
import type { MediaRow } from './model';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { download, IS_WEB, webTree } from './platform';
import { PeopleTeamRegular } from '@fluentui/react-icons';

const VIEW_LABEL: Record<ViewMode, string> = {
  all: 'Everyone',
  family: 'Family of…',
  ancestors: 'Ancestors of…',
  descendants: 'Descendants of…',
};

export function TreeScreen({
  info,
  onClose,
  role = 'owner',
  onMembers,
}: {
  info: TreeInfo;
  onClose: () => void;
  /** web: this user's role in the family (viewers can't edit) */
  role?: 'owner' | 'editor' | 'viewer';
  onMembers?: () => void;
}) {
  const canEdit = role !== 'viewer';
  const narrow = useNarrow();
  const [searching, setSearching] = useState(false);
  const [data, setData] = useState<TreeData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [page, setPage] = useState<'tree' | 'people' | 'photos'>('tree');
  const [media, setMedia] = useState<MediaRow[]>([]);
  const [viewer, setViewer] = useState<{ id: number; ids: number[] | null } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);

  const backupNow = async () => {
    if (IS_WEB) {
      try {
        const r = await download('GET', `/api/t/${webTree()}/export/backup`);
        setNotice(`Downloaded ${r.name}. Open it in the desktop app with "Restore a backup…".`);
      } catch (e) {
        setError(errorText(e));
      }
      return;
    }
    const day = new Date().toISOString().slice(0, 10);
    const name = (data?.name ?? 'Family tree').replace(/[<>:"/\\|?*]/g, '-');
    const out = await save({ title: 'Back up', defaultPath: `${name} backup ${day}.zip`, filters: [{ name: 'Backup', extensions: ['zip'] }] });
    if (!out) return;
    setNotice('Backing up…');
    try {
      const files = await api.backupTree(out);
      setNotice(`Backed up the tree and ${files} photo${files === 1 ? '' : 's'} or document${files === 1 ? '' : 's'}.`);
    } catch (e) {
      setNotice(null);
      setError(errorText(e));
    }
  };
  const [selected, setSelected] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [mode, setMode] = useState<ViewMode>('all');
  const [focus, setFocus] = useState<number | null>(null);
  const [up, setUp] = useState(3);
  const [down, setDown] = useState(3);
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const [history, setHistory] = useState<History>({ undo: null, redo: null });
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<number[]>([]);
  const [places, setPlaces] = useState<string[]>([]);
  const [addReq, setAddReq] = useState<AddRequest | null>(null);
  const [editPartnership, setEditPartnership] = useState<number | null>(null);
  const [editParents, setEditParents] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ id: number; x: number; y: number } | null>(null);
  const menuPos = useRef<PositioningImperativeRef>(null);
  const canvas = useRef<CanvasHandle>(null);

  const reload = useCallback(async () => {
    try {
      const [d, h, pl, m] = await Promise.all([api.treeData(), api.history(), api.places(), api.mediaList()]);
      setMedia(m);
      setData(d);
      setHistory(h);
      setPlaces(pl);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);
  // the window title shows the open tree
  useEffect(() => {
    if (!data) return;
    if (IS_WEB) {
      document.title = `${data.name} - Family Tree`;
      return () => {
        document.title = 'Family Tree';
      };
    }
    getCurrentWindow().setTitle(`${data.name} - Family Tree`).catch(() => {});
    return () => {
      getCurrentWindow().setTitle('Family Tree').catch(() => {});
    };
  }, [data?.name]);

  // web: other people may be editing the same family; reload when its data changes
  const version = useRef<string | null>(null);
  useEffect(() => {
    if (!IS_WEB) return;
    let stop = false;
    const tick = async () => {
      try {
        const v = await api.treeVersion();
        if (version.current != null && v !== version.current && !document.querySelector('.fui-DialogSurface, .editor :focus')) await reload();
        if (version.current == null || !document.querySelector('.fui-DialogSurface, .editor :focus')) version.current = v;
      } catch {
        /* offline for a moment */
      }
      if (!stop) setTimeout(tick, 4000);
    };
    tick();
    return () => {
      stop = true;
    };
  }, [reload]);

  const act: Act = useCallback(
    async (f) => {
      try {
        const r = await f();
        await reload();
        return r;
      } catch (e) {
        setError(errorText(e));
        await reload();
        return undefined;
      }
    },
    [reload],
  );

  // files dropped from Explorer: onto a card -> that person, onto the profile -> the selected person
  const dropRef = useRef<(paths: string[], x: number, y: number, files?: File[]) => void>(() => {});
  const targetAt = (x: number, y: number): { person: number | null; label: string } => {
    const el = document.elementFromPoint(x, y);
    const card = el?.closest('[data-person]');
    if (card) {
      const id = Number(card.getAttribute('data-person'));
      return { person: id, label: displayName(data?.people.find((p) => p.id === id)) };
    }
    if (el?.closest('.profile') && selected != null) return { person: selected, label: displayName(data?.people.find((p) => p.id === selected)) };
    return { person: null, label: 'the tree (not linked to anyone yet)' };
  };
  dropRef.current = async (paths, x, y, files) => {
    if (!canEdit) return;
    const t = targetAt(x, y);
    const r = await act(() => (files ? api.uploadMedia(files, t.person) : api.importMedia(paths, t.person)));
    if (r) {
      if (r.added.length) setNotice(`Added ${r.added.length} file${r.added.length === 1 ? '' : 's'} to ${t.label}`);
      if (r.skipped.length) setError(`Not added: ${r.skipped.join('; ')}`);
    }
  };
  const overRef = useRef<(x: number, y: number) => void>(() => {});
  overRef.current = (x, y) => setDropTarget(targetAt(x, y).label);
  useEffect(() => {
    if (IS_WEB) {
      // browser drag and drop of files
      const over = (e: DragEvent) => {
        if (!e.dataTransfer?.types.includes('Files')) return;
        e.preventDefault();
        overRef.current(e.clientX, e.clientY);
      };
      const leave = (e: DragEvent) => {
        if (!e.relatedTarget) setDropTarget(null);
      };
      const drop = (e: DragEvent) => {
        if (!e.dataTransfer?.files.length) return;
        e.preventDefault();
        setDropTarget(null);
        dropRef.current([], e.clientX, e.clientY, [...e.dataTransfer.files]);
      };
      window.addEventListener('dragover', over);
      window.addEventListener('dragleave', leave);
      window.addEventListener('drop', drop);
      return () => {
        window.removeEventListener('dragover', over);
        window.removeEventListener('dragleave', leave);
        window.removeEventListener('drop', drop);
      };
    }
    let un: (() => void) | undefined;
    let gone = false;
    getCurrentWebview()
      .onDragDropEvent((e) => {
        const p = e.payload;
        const scale = window.devicePixelRatio || 1;
        if (p.type === 'over' || p.type === 'enter') overRef.current(p.position.x / scale, p.position.y / scale);
        else if (p.type === 'drop') {
          setDropTarget(null);
          if (p.paths.length) dropRef.current(p.paths, p.position.x / scale, p.position.y / scale);
        } else setDropTarget(null);
      })
      .then((f) => (gone ? f() : (un = f)));
    return () => {
      gone = true;
      un?.();
    };
  }, []);

  const people = useMemo(() => new Map((data?.people ?? []).map((p) => [p.id, p])), [data]);
  const all = useMemo(() => (data ? toLayoutInput(data) : null), [data]);
  const view = useMemo(() => (all ? selectView(all, { mode, focus, up, down, collapsed }) : null), [all, mode, focus, up, down, collapsed]);
  const layout = useMemo(() => (view ? layoutTree(view.input) : null), [view]);
  const highlight = useMemo(() => (data && selected != null && people.has(selected) ? lineage(data, selected) : null), [data, selected, people]);
  const hasParents = (id: number | null) => !!data && id != null && data.links.some((l) => l.child_id === id);
  const hasChildren = (id: number) => !!data && data.links.some((l) => l.parent_id === id);

  // re-fit when the view changes
  const viewKey = `${mode}|${focus}|${up}|${down}|${page}`;
  const lastKey = useRef(viewKey);
  useEffect(() => {
    if (lastKey.current !== viewKey) {
      lastKey.current = viewKey;
      requestAnimationFrame(() => canvas.current?.fit());
    }
  }, [viewKey, layout]);

  const doUndo = useCallback(
    async (redo = false) => {
      try {
        const label = await (redo ? api.redo() : api.undo());
        if (label) setNotice(`${redo ? 'Redone' : 'Undone'}: ${label}`);
        await reload();
      } catch (e) {
        setError(errorText(e));
      }
    },
    [reload],
  );
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 3500);
    return () => clearTimeout(t);
  }, [notice]);

  const dialogOpen = addReq != null || editPartnership != null || editParents != null || confirmDelete != null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const inField = (e.target as HTMLElement).closest('input, textarea, [contenteditable], [role=dialog]');
      if (e.ctrlKey && !inField && (e.key === 'z' || e.key === 'y')) {
        e.preventDefault();
        doUndo(e.key === 'y' || e.shiftKey);
      } else if (e.ctrlKey && e.key === 'f') {
        e.preventDefault();
        document.querySelector<HTMLInputElement>('.search input')?.focus();
      } else if (inField || dialogOpen) return;
      else if (e.key === 'f' || e.key === 'F') canvas.current?.fit();
      else if (e.key === 'Escape') setSelected(null);
      else if (!canEdit) return;
      else if (e.key === 'Delete' && selected != null) setConfirmDelete(selected);
      else if (selected != null && !e.ctrlKey) {
        const rel = ({ p: 'parent', c: 'child', s: 'sibling', a: 'partner' } as Record<string, Relation>)[e.key.toLowerCase()];
        if (rel && (rel !== 'sibling' || hasParents(selected))) setAddReq({ relation: rel, anchor: selected });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doUndo, selected, dialogOpen, data]);

  // search: names in memory instantly, then full text (biography, places) from the database
  useEffect(() => {
    const q = query.trim().toLowerCase();
    if (!q || !data) return setHits([]);
    const local = data.people
      .filter((p) => [p.given, p.middle, p.surname, p.nickname, p.birth_surname].some((x) => x?.toLowerCase().includes(q)))
      .map((p) => p.id);
    setHits(local.slice(0, 30));
    let stale = false;
    const t = setTimeout(() => {
      api
        .search(q)
        .then((ids) => !stale && setHits([...new Set([...local, ...ids])].slice(0, 30)))
        .catch(() => {});
    }, 180);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [query, data]);

  const goTo = (id: number) => {
    setSelected(id);
    setPage('tree');
    if (!layout?.byId.has(id)) {
      setMode('family');
      setFocus(id);
    } else requestAnimationFrame(() => canvas.current?.centerOn(id));
  };
  const focusOn = (id: number, m: ViewMode = 'family') => {
    setPage('tree');
    setMode(m);
    setFocus(id);
    setSelected(id);
  };
  const toggleCollapse = (id: number) =>
    setCollapsed((c) => {
      const n = new Set(c);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  if (!data || !layout || !view) {
    return <div className="center muted">{error ?? 'Opening…'}</div>;
  }

  const menuPerson = menu ? people.get(menu.id) : undefined;
  const deletePerson = confirmDelete != null ? people.get(confirmDelete) : undefined;

  const viewSelect = (
    <Dropdown
      className="view-select"
      aria-label="View"
      value={mode === 'all' ? VIEW_LABEL.all : VIEW_LABEL[mode].replace('…', ` ${displayName(people.get(focus ?? -1))}`)}
      selectedOptions={[mode]}
      onOptionSelect={(_, d) => {
        const m = d.optionValue as ViewMode;
        setMode(m);
        if (m !== 'all') setFocus(selected ?? focus ?? data.people[0]?.id ?? null);
      }}
    >
      {(Object.keys(VIEW_LABEL) as ViewMode[]).map((m) => (
        <Option key={m} value={m}>
          {VIEW_LABEL[m].replace('…', '')}
        </Option>
      ))}
    </Dropdown>
  );
  const searchBox = (autoFocus: boolean) => (
    <Combobox
      className="search"
      placeholder="Search people, places, stories"
      freeform
      autoFocus={autoFocus}
      value={query}
      onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
      onOptionSelect={(_, d) => {
        if (d.optionValue) goTo(Number(d.optionValue));
        setQuery('');
        setSearching(false);
      }}
      aria-label="Search"
    >
      {hits.map((id) => {
        const p = people.get(id);
        if (!p) return null;
        return (
          <Option key={id} value={String(id)} text={displayName(p)}>
            <span>
              {displayName(p)} <span className="muted">{lifeYears(p)}</span>
            </span>
          </Option>
        );
      })}
    </Combobox>
  );
  const tabs = (
    <TabList size="small" selectedValue={page} onTabSelect={(_, d) => setPage(d.value as 'tree' | 'people' | 'photos')} className="page-tabs">
      <Tab value="tree">Tree</Tab>
      <Tab value="people">People</Tab>
      <Tab value="photos">Photos</Tab>
    </TabList>
  );
  const moreMenu = (
    <Menu>
      <MenuTrigger disableButtonEnhancement>
        <Tooltip content="Export, back up and more" relationship="label">
          <Button appearance="subtle" icon={<MoreHorizontalRegular />} aria-label="More" />
        </Tooltip>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          {narrow && canEdit && (
            <MenuItem icon={<ArrowRedoRegular />} disabled={!history.redo} onClick={() => doUndo(true)}>
              {history.redo ? `Redo: ${history.redo}` : 'Nothing to redo'}
            </MenuItem>
          )}
          {narrow && page === 'tree' && (
            <MenuItem icon={<FullScreenMaximizeRegular />} onClick={() => canvas.current?.fit()}>
              Show the whole tree
            </MenuItem>
          )}
          <MenuItem icon={<ArrowExportRegular />} onClick={() => setExportOpen(true)}>
            Export poster or GEDCOM…
          </MenuItem>
          <MenuItem icon={<SaveRegular />} onClick={backupNow}>
            {IS_WEB ? 'Download for the desktop app (backup zip)' : 'Back up to a file…'}
          </MenuItem>
          {onMembers && (
            <MenuItem icon={<PeopleTeamRegular />} onClick={onMembers}>
              Family members and sharing…
            </MenuItem>
          )}
          {!IS_WEB && (
          <MenuItem
            icon={<FolderRegular />}
            onClick={() =>
              api
                .treeFolder()
                .then(api.revealPath)
                .catch((e) => setError(errorText(e)))
            }
          >
            Show the tree's folder
          </MenuItem>
          )}
        </MenuList>
      </MenuPopover>
    </Menu>
  );

  return (
    <div className={`tree-screen${narrow ? ' is-narrow' : ''}`}>
      {narrow ? (
        <header className="topbar narrow">
          <div className="mrow">
            <Button appearance="subtle" icon={<ArrowLeftRegular />} aria-label="Close this tree" onClick={onClose} />
            {searching ? (
              <>
                <div className="grow msearch">{searchBox(true)}</div>
                <Button appearance="subtle" onClick={() => (setSearching(false), setQuery(''))}>
                  Cancel
                </Button>
              </>
            ) : (
              <>
                <div className="tree-title grow">{data.name}</div>
                <Button appearance="subtle" icon={<SearchRegular />} aria-label="Search" onClick={() => setSearching(true)} />
                {canEdit && (
                  <Button appearance="subtle" icon={<ArrowUndoRegular />} aria-label={history.undo ? `Undo: ${history.undo}` : 'Nothing to undo'} disabled={!history.undo} onClick={() => doUndo(false)} />
                )}
                {moreMenu}
              </>
            )}
          </div>
          <div className="mrow">
            {tabs}
            {page === 'tree' && viewSelect}
          </div>
        </header>
      ) : (
      <header className="topbar">
        <div className="tree-title" title={info.path}>
          {data.name}
          <span className="muted"> · {data.people.length} people</span>
        </div>
        {tabs}
        <Toolbar size="small" className="toolbar">
          {canEdit && (
            <Button appearance="primary" size="small" icon={<PersonAddRegular />} onClick={() => setAddReq({ relation: 'none', anchor: null })}>
              Add person
            </Button>
          )}
          <ToolbarDivider />
          {page === 'tree' && (
            <>
              {viewSelect}
              {mode !== 'all' && mode !== 'descendants' && (
                <label className="gen">
                  Up
                  <SpinButton size="small" min={1} max={12} value={up} onChange={(_, d) => setUp(d.value ?? up)} aria-label="Generations up" />
                </label>
              )}
              {mode !== 'all' && mode !== 'ancestors' && (
                <label className="gen">
                  Down
                  <SpinButton size="small" min={1} max={12} value={down} onChange={(_, d) => setDown(d.value ?? down)} aria-label="Generations down" />
                </label>
              )}
              <ToolbarDivider />
            </>
          )}
          {searchBox(false)}
          <ToolbarDivider />
          <Tooltip content={history.undo ? `Undo: ${history.undo} (Ctrl+Z)` : 'Nothing to undo'} relationship="label">
            <Button appearance="subtle" icon={<ArrowUndoRegular />} disabled={!history.undo} onClick={() => doUndo(false)} />
          </Tooltip>
          <Tooltip content={history.redo ? `Redo: ${history.redo} (Ctrl+Y)` : 'Nothing to redo'} relationship="label">
            <Button appearance="subtle" icon={<ArrowRedoRegular />} disabled={!history.redo} onClick={() => doUndo(true)} />
          </Tooltip>
          {page === 'tree' && (
            <>
              <ToolbarDivider />
              <Tooltip content="Zoom out" relationship="label">
                <Button appearance="subtle" icon={<ZoomOutRegular />} onClick={() => canvas.current?.zoomBy(1 / 1.4)} />
              </Tooltip>
              <Tooltip content="Zoom in" relationship="label">
                <Button appearance="subtle" icon={<ZoomInRegular />} onClick={() => canvas.current?.zoomBy(1.4)} />
              </Tooltip>
              <Tooltip content="Fit to window (F)" relationship="label">
                <Button appearance="subtle" icon={<FullScreenMaximizeRegular />} onClick={() => canvas.current?.fit()} />
              </Tooltip>
            </>
          )}
          <ToolbarDivider />
          {moreMenu}
          <Tooltip content="Close this tree" relationship="label">
            <Button appearance="subtle" icon={<FolderOpenRegular />} onClick={onClose} />
          </Tooltip>
        </Toolbar>
      </header>
      )}
      {error && (
        <MessageBar intent="error" className="banner">
          <MessageBarBody>{error}</MessageBarBody>
          <Button appearance="transparent" icon={<DismissRegular />} onClick={() => setError(null)} aria-label="Dismiss" />
        </MessageBar>
      )}
      <div className="workspace">
        {page === 'tree' ? (
          <TreeCanvas
            ref={canvas}
            layout={layout}
            people={people}
            selected={selected}
            highlight={highlight}
            hidden={view.hidden}
            more={view.more}
            onSelect={(id) => {
              setSelected(id);
              if (id == null) setEditing(false);
            }}
            onOpen={(id) => focusOn(id)}
            onExpand={toggleCollapse}
            onContext={(id, e) => {
              // on a phone the profile would cover the whole screen behind the menu
              if (!narrow) setSelected(id);
              setMenu({ id, x: e.clientX, y: e.clientY });
            }}
            onAdd={canEdit ? (relation) => selected != null && setAddReq({ relation, anchor: selected }) : undefined}
            onEditPartnership={canEdit ? setEditPartnership : undefined}
            onEditParents={canEdit ? setEditParents : undefined}
            canAddSibling={hasParents(selected)}
            narrow={narrow}
          />
        ) : page === 'people' ? (
          <PeopleView data={data} selected={selected} onSelect={setSelected} onShowInTree={goTo} />
        ) : (
          <PhotosPage data={data} list={media} act={act} canEdit={canEdit} onOpen={(id) => setViewer({ id, ids: null })} onError={setError} />
        )}
        {selected != null && people.has(selected) && (
          <ProfilePanel
            data={data}
            id={selected}
            onSelect={page === 'tree' ? goTo : setSelected}
            onFocus={(id) => focusOn(id)}
            onClose={() => {
              setSelected(null);
              setEditing(false);
            }}
            act={act}
            editing={editing}
            setEditing={setEditing}
            onAdd={(relation) => setAddReq({ relation, anchor: selected })}
            onEditParents={() => setEditParents(selected)}
            onEditPartnership={setEditPartnership}
            onDelete={() => setConfirmDelete(selected)}
            onOpenMedia={(id, ids) => setViewer({ id, ids })}
            onError={setError}
            canEdit={canEdit}
          />
        )}
        {page === 'tree' && data.people.length === 0 && (
          <div className="empty">
            <div className="empty-card">
              <h2>{canEdit ? 'Start with one person' : 'Nobody here yet'}</h2>
              <p className="muted">{canEdit ? 'Usually yourself, or the oldest ancestor you know. Then add parents, partners and children around them.' : 'The family’s editors haven’t added anyone yet.'}</p>
              {canEdit && <Button appearance="primary" icon={<PersonAddRegular />} onClick={() => setAddReq({ relation: 'none', anchor: null })}>
                Add the first person
              </Button>}
            </div>
          </div>
        )}
        {page === 'tree' && data.people.length > 0 && (
          <div className="status muted">
            {notice ?? (narrow ? (selected == null ? 'Pinch to zoom · tap a person · press and hold for more' : '') : selected != null && canEdit ? 'P parent · A partner · C child · S sibling · Del delete · right-click for more' : 'Drag to pan · scroll to zoom · double-click a person to show their family')}
          </div>
        )}
        {page !== 'tree' && notice && <div className="status muted">{notice}</div>}
        {narrow && canEdit && page !== 'photos' && selected == null && (
          <Button className="fab" appearance="primary" shape="circular" size="large" icon={<PersonAddRegular />} aria-label="Add person" onClick={() => setAddReq({ relation: 'none', anchor: null })} />
        )}
        {dropTarget && <div className="drop-hint">Drop to add to {dropTarget}</div>}
      </div>

      <datalist id="places">
        {places.map((p) => (
          <option key={p} value={p} />
        ))}
      </datalist>

      <AddRelativeDialog req={addReq} data={data} act={act} onClose={() => setAddReq(null)} onAdded={(id) => setSelected(id)} />
      <PartnershipDialog id={editPartnership} data={data} act={act} onClose={() => setEditPartnership(null)} />
      {(
        <ParentsDialog
          child={editParents}
          data={data}
          act={act}
          onClose={() => setEditParents(null)}
          onAddParent={(child) => {
            setEditParents(null);
            setAddReq({ relation: 'parent', anchor: child });
          }}
        />
      )}

      {(
        <MediaViewer
          id={viewer?.id ?? null}
          list={viewer?.ids ? (viewer.ids.map((i) => media.find((m) => m.id === i)).filter(Boolean) as MediaRow[]) : media}
          data={data}
          act={act}
          person={selected}
          onNavigate={(id) => setViewer((v) => (v ? { ...v, id } : v))}
          onClose={() => setViewer(null)}
          onError={setError}
        />
      )}

      <ExportDialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        treeName={data.name}
        viewLabel={mode === 'all' ? 'everyone' : `${VIEW_LABEL[mode].replace('…', '').toLowerCase()} ${displayName(people.get(focus ?? -1))}`}
        layout={layout}
        people={people}
        hidden={view.hidden}
      />

      <Dialog open={deletePerson != null} onOpenChange={(_, d) => !d.open && setConfirmDelete(null)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Delete {deletePerson ? displayName(deletePerson) : ''}?</DialogTitle>
            <DialogContent>
              Their details, events and links to relatives are removed. Their relatives stay in the tree. You can undo this with Ctrl+Z.
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setConfirmDelete(null)}>Cancel</Button>
              <Button
                appearance="primary"
                onClick={async () => {
                  const id = confirmDelete!;
                  setConfirmDelete(null);
                  setSelected(null);
                  setEditing(false);
                  await act(() => api.deletePerson(id));
                }}
              >
                Delete
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      <Menu
        open={menu != null}
        onOpenChange={(_, d) => !d.open && setMenu(null)}
        positioning={{
          positioningRef: menuPos,
          target: menu
            ? { getBoundingClientRect: () => ({ x: menu.x, y: menu.y, left: menu.x, top: menu.y, right: menu.x, bottom: menu.y, width: 0, height: 0 }) as DOMRect }
            : undefined,
        }}
      >
        <MenuPopover>
          {menuPerson && (
            <MenuList>
              {canEdit && (
                <MenuItem
                  onClick={() => {
                    setSelected(menuPerson.id);
                    setEditing(true);
                  }}
                >
                  Edit details
                </MenuItem>
              )}
              {canEdit && <MenuDivider />}
              {canEdit && <MenuItem onClick={() => setAddReq({ relation: 'parent', anchor: menuPerson.id })}>Add parent…</MenuItem>}
              {canEdit && <MenuItem onClick={() => setAddReq({ relation: 'partner', anchor: menuPerson.id })}>Add partner…</MenuItem>}
              {canEdit && <MenuItem onClick={() => setAddReq({ relation: 'child', anchor: menuPerson.id })}>Add child…</MenuItem>}
              {canEdit && (
                <MenuItem disabled={!hasParents(menuPerson.id)} onClick={() => setAddReq({ relation: 'sibling', anchor: menuPerson.id })}>
                  Add brother or sister…
                </MenuItem>
              )}
              {canEdit && hasParents(menuPerson.id) && <MenuItem onClick={() => setEditParents(menuPerson.id)}>Change parents…</MenuItem>}
              {canEdit && <MenuDivider />}
              <MenuItem onClick={() => focusOn(menuPerson.id, 'family')}>Show their family</MenuItem>
              <MenuItem onClick={() => focusOn(menuPerson.id, 'ancestors')}>Show their ancestors</MenuItem>
              <MenuItem onClick={() => focusOn(menuPerson.id, 'descendants')}>Show their descendants</MenuItem>
              {hasChildren(menuPerson.id) && (
                <MenuItem onClick={() => toggleCollapse(menuPerson.id)}>{collapsed.has(menuPerson.id) ? 'Show descendants here' : 'Hide descendants here'}</MenuItem>
              )}
              {canEdit && <MenuDivider />}
              {canEdit && <MenuItem onClick={() => setConfirmDelete(menuPerson.id)}>Delete…</MenuItem>}
            </MenuList>
          )}
        </MenuPopover>
      </Menu>
    </div>
  );
}
