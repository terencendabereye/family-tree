import { useEffect, useState } from 'react';
import { pickOpen as open } from './dialogs';
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
} from '@fluentui/react-components';
import { AddRegular, FolderOpenRegular, SparkleRegular, DismissRegular, ArrowImportRegular, HistoryRegular } from '@fluentui/react-icons';
import { Spinner } from '@fluentui/react-components';
import { api, errorText, type ImportReport, type Recent, type TreeInfo } from './api';

export function StartScreen({ onOpened }: { onOpened: (t: TreeInfo, report?: ImportReport) => void }) {
  const [recent, setRecent] = useState<Recent[]>([]);
  const [dir, setDir] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [location, setLocation] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.recentTrees().then(setRecent).catch(() => {});
    api.defaultDir().then((d) => {
      setDir(d);
      setLocation(d);
    });
  }, []);

  const run = async (f: () => Promise<TreeInfo>, report?: () => ImportReport | undefined) => {
    setBusy(true);
    setError(null);
    try {
      const t = await f();
      // close the dialog before this screen goes away: unmounting an open Fluent dialog
      // leaves the page aria-hidden
      setCreating(false);
      const t0 = performance.now();
      const wait = () => {
        const stillOpen = document.querySelector('.fui-DialogSurface') || document.getElementById('root')?.getAttribute('aria-hidden') === 'true';
        if (stillOpen && performance.now() - t0 < 1500) requestAnimationFrame(wait);
        else onOpened(t, report?.());
      };
      requestAnimationFrame(wait);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const browseOpen = async () => {
    const path = await open({ directory: true, title: 'Open a family tree folder', defaultPath: dir || undefined });
    if (typeof path === 'string') run(() => api.openTree(path));
  };

  const importGedcom = async () => {
    const file = await open({
      title: 'Import a GEDCOM file',
      filters: [{ name: 'GEDCOM', extensions: ['ged', 'gdz', 'GED'] }],
    });
    if (typeof file !== 'string') return;
    let report: ImportReport | undefined;
    await run(async () => {
      const r = await api.importGedcom(dir, file);
      report = r.report;
      return r.tree;
    }, () => report);
  };

  const restoreBackup = async () => {
    const file = await open({
      title: 'Restore a backup (it opens as a new tree; nothing is overwritten)',
      filters: [{ name: 'Family Tree backup', extensions: ['zip', 'db'] }],
    });
    if (typeof file === 'string') run(() => api.restoreBackup(file, dir));
  };

  const browseLocation = async () => {
    const path = await open({ directory: true, title: 'Where should the family tree be kept?', defaultPath: location || undefined });
    if (typeof path === 'string') setLocation(path);
  };

  return (
    <div className="start">
      <div className="start-card">
        <img src="/app-icon.svg" alt="" className="start-logo" />
        <h1>Family Tree</h1>
        <p className="muted">Record your family, their stories and photos, and see everyone together.</p>
        {error && (
          <MessageBar intent="error">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        )}
        <div className="start-actions">
          <Button appearance="primary" size="large" icon={<AddRegular />} onClick={() => setCreating(true)} disabled={busy}>
            New family tree
          </Button>
          <Button size="large" icon={<FolderOpenRegular />} onClick={browseOpen} disabled={busy}>
            Open…
          </Button>
          <Button size="large" appearance="subtle" icon={<SparkleRegular />} onClick={() => run(() => api.createSample(dir))} disabled={busy || !dir}>
            Try the sample family
          </Button>
        </div>
        <div className="start-more">
          <Button appearance="transparent" icon={<ArrowImportRegular />} onClick={importGedcom} disabled={busy || !dir}>
            Import a GEDCOM file…
          </Button>
          <Button appearance="transparent" icon={<HistoryRegular />} onClick={restoreBackup} disabled={busy || !dir}>
            Restore a backup…
          </Button>
          {busy && <Spinner size="tiny" />}
        </div>
        {recent.length > 0 && (
          <div className="recent">
            <div className="rel-title">Recent</div>
            {recent.map((r) => (
              <div key={r.path} className="recent-row">
                <button className="recent-open" onClick={() => run(() => api.openTree(r.path))} disabled={busy}>
                  <span className="recent-name">{r.name}</span>
                  <span className="muted recent-path">{r.path}</span>
                </button>
                <Button
                  appearance="subtle"
                  size="small"
                  icon={<DismissRegular />}
                  aria-label={`Remove ${r.name} from the list`}
                  title="Remove from this list (the tree itself is kept)"
                  onClick={async () => {
                    await api.forgetRecent(r.path);
                    setRecent((l) => l.filter((x) => x.path !== r.path));
                  }}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      <Dialog open={creating} onOpenChange={(_, d) => setCreating(d.open)}>
        <DialogSurface>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(() => api.createTree(location, name));
            }}
          >
            <DialogBody>
              <DialogTitle>New family tree</DialogTitle>
              <DialogContent className="form">
                <Field label="Name" required hint="For example: The Mukasa family">
                  <Input value={name} onChange={(_, d) => setName(d.value)} autoFocus />
                </Field>
                <Field label="Kept in" hint="A folder with this name is made here for the tree, its photos and backups.">
                  <div className="row">
                    <Input value={location} onChange={(_, d) => setLocation(d.value)} className="grow" />
                    <Button onClick={browseLocation}>Browse…</Button>
                  </div>
                </Field>
              </DialogContent>
              <DialogActions>
                <Button onClick={() => setCreating(false)}>Cancel</Button>
                <Button appearance="primary" type="submit" disabled={!name.trim() || busy}>
                  Create
                </Button>
              </DialogActions>
            </DialogBody>
          </form>
        </DialogSurface>
      </Dialog>
    </div>
  );
}
