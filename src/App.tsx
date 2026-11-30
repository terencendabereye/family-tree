import { useState } from 'react';
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle } from '@fluentui/react-components';
import { api, type ImportReport, type TreeInfo } from './api';
import { StartScreen } from './StartScreen';
import { TreeScreen } from './TreeScreen';
import { useSticky } from './edit/common';
import { IS_WEB } from './platform';
import { WebApp } from './web/WebApp';

function DesktopApp() {
  const [tree, setTree] = useState<TreeInfo | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const shown = useSticky(report);
  return (
    <>
      {tree ? (
        <TreeScreen
          key={tree.path}
          info={tree}
          onClose={async () => {
            await api.closeTree();
            setTree(null);
          }}
        />
      ) : (
        <StartScreen
          onOpened={(t, r) => {
            setTree(t);
            if (r) setReport(r);
          }}
        />
      )}
      <Dialog open={report != null} onOpenChange={(_, d) => !d.open && setReport(null)}>
        <DialogSurface>
          {shown && (
            <DialogBody>
              <DialogTitle>Imported {shown.people} people</DialogTitle>
              <DialogContent className="form">
                <p>
                  {shown.families} families, {shown.sources} sources and {shown.media} photos or documents
                  {shown.source ? ` from ${shown.source}` : ''} (GEDCOM {shown.version}, {shown.encoding}).
                </p>
                {shown.kept > 0 && <p className="muted">{shown.kept} details this app doesn't show were kept and will be written back when you export to GEDCOM.</p>}
                {shown.media_missing.length > 0 && (
                  <details>
                    <summary>{shown.media_missing.length} photo or document files were not found</summary>
                    <ul className="small-print">
                      {shown.media_missing.slice(0, 50).map((m) => (
                        <li key={m}>{m}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {shown.warnings.length > 0 && (
                  <details>
                    <summary>{shown.warnings.length} notes from the import</summary>
                    <ul className="small-print">
                      {shown.warnings.slice(0, 100).map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </DialogContent>
              <DialogActions>
                <Button appearance="primary" onClick={() => setReport(null)}>
                  OK
                </Button>
              </DialogActions>
            </DialogBody>
          )}
        </DialogSurface>
      </Dialog>
    </>
  );
}

export default IS_WEB ? WebApp : DesktopApp;
