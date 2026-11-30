import { useState } from 'react';
import { pickSave as save } from './dialogs';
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
  Radio,
  RadioGroup,
  Switch,
  MessageBar,
  MessageBarBody,
  Spinner,
} from '@fluentui/react-components';
import { api, errorText } from './api';
import { download, IS_WEB, webTree } from './platform';
import type { LayoutResult } from './layout/types';
import type { PersonRow } from './model';
import { buildPosterSvg, type PosterTheme, type Privacy } from './tree/poster';

type Format = 'pdf' | 'png' | 'svg' | 'ged' | 'gdz';

const FORMATS: { value: Format; label: string; hint: string }[] = [
  { value: 'pdf', label: 'Poster as PDF', hint: 'For printing: one large page, or A4/A3 sheets to tape together' },
  { value: 'png', label: 'Poster as a picture (PNG)', hint: 'To share or put in a document' },
  { value: 'svg', label: 'Poster as SVG', hint: 'To edit further in a drawing program' },
  { value: 'ged', label: 'GEDCOM 5.5.1 (.ged)', hint: IS_WEB ? 'Works with almost every family tree program; with photos it downloads as a zip' : 'Works with almost every family tree program; photos go in a folder next to it' },
  { value: 'gdz', label: 'GEDCOM 7 (.gdz)', hint: 'The newest standard; one file with the photos inside' },
];

export function ExportDialog(props: {
  open: boolean;
  onClose: () => void;
  treeName: string;
  viewLabel: string;
  layout: LayoutResult;
  people: Map<number, PersonRow>;
  hidden: Map<number, number>;
}) {
  const [format, setFormat] = useState<Format>('pdf');
  const [privacy, setPrivacy] = useState<Privacy>('none');
  const [title, setTitle] = useState(props.treeName);
  const [subtitle, setSubtitle] = useState('');
  const [theme, setTheme] = useState<PosterTheme>('light');
  const [photos, setPhotos] = useState(true);
  const [paper, setPaper] = useState<'single' | 'a4' | 'a3'>('single');
  const [landscape, setLandscape] = useState(true);
  const [scale, setScale] = useState('2');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ text: string; path: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const poster = format === 'pdf' || format === 'png' || format === 'svg';

  const run = async () => {
    setError(null);
    setResult(null);
    if (IS_WEB) return runWeb();
    const base = (props.treeName || 'Family tree').replace(/[<>:"/\\|?*]/g, '-');
    const ext = format;
    const out = await save({
      title: 'Export',
      defaultPath: `${base}.${ext}`,
      filters: [{ name: FORMATS.find((f) => f.value === format)!.label, extensions: [ext] }],
    });
    if (!out) return;
    setBusy(true);
    try {
      if (poster) {
        const svg = await buildPosterSvg({
          layout: props.layout,
          people: props.people,
          hidden: props.hidden,
          more: new Set(),
          title,
          subtitle,
          theme,
          photos,
          privacy,
        });
        const r = await api.exportPoster(svg, out, { format, paper: format === 'pdf' ? paper : 'single', landscape, scale: Number(scale), printScale: 0.75 });
        setResult({
          path: r.path,
          text: format === 'pdf' ? `Saved ${r.pages} page${r.pages === 1 ? '' : 's'}.` : format === 'png' ? `Saved a ${r.width} × ${r.height} picture.` : 'Saved.',
        });
      } else {
        const r = await api.exportGedcom(out, format === 'gdz' ? '7.0' : '5.5.1', privacy);
        setResult({
          path: r.path,
          text: `Saved ${r.people} people, ${r.families} families and ${r.media} photos or documents${r.private ? ` (${r.private} living people kept private)` : ''}.`,
        });
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const runWeb = async () => {
    setBusy(true);
    try {
      if (poster) {
        const svg = await buildPosterSvg({ layout: props.layout, people: props.people, hidden: props.hidden, more: new Set(), title, subtitle, theme, photos, privacy });
        const r = await download('POST', `/api/t/${webTree()}/export/poster`, {
          svg,
          options: { format, paper: format === 'pdf' ? paper : 'single', landscape, scale: Number(scale), printScale: 0.75 },
        });
        const pages = Number(r.headers.get('x-pages') ?? 1);
        setResult({ path: '', text: `Downloaded ${r.name}${format === 'pdf' ? ` (${pages} page${pages === 1 ? '' : 's'})` : ''}.` });
      } else {
        const r = await download('POST', `/api/t/${webTree()}/export/gedcom`, { version: format === 'gdz' ? '7.0' : '5.5.1', privacy });
        setResult({ path: '', text: `Downloaded ${r.name}.` });
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={(_, d) => !d.open && props.onClose()}>
      <DialogSurface className="export-dialog">
        <DialogBody>
          <DialogTitle>Export</DialogTitle>
          <DialogContent className="form">
            <Field label="As">
              <RadioGroup value={format} onChange={(_, d) => setFormat(d.value as Format)}>
                {FORMATS.map((f) => (
                  <Radio key={f.value} value={f.value} label={<span>{f.label} <span className="muted small-print">· {f.hint}</span></span>} />
                ))}
              </RadioGroup>
            </Field>
            {poster && (
              <>
                <p className="muted small-print">The poster shows the current view: {props.viewLabel} ({props.layout.cards.length} people).</p>
                <div className="grid2">
                  <Field label="Title">
                    <Input value={title} onChange={(_, d) => setTitle(d.value)} />
                  </Field>
                  <Field label="Subtitle">
                    <Input value={subtitle} onChange={(_, d) => setSubtitle(d.value)} placeholder="e.g. Christmas 2026" />
                  </Field>
                </div>
                <div className="row wrap">
                  <Switch checked={photos} onChange={(_, d) => setPhotos(d.checked)} label="Photos" />
                  <Switch checked={theme === 'dark'} onChange={(_, d) => setTheme(d.checked ? 'dark' : 'light')} label="Dark background" />
                </div>
                {format === 'pdf' && (
                  <Field label="Paper">
                    <RadioGroup layout="horizontal" value={paper} onChange={(_, d) => setPaper(d.value as typeof paper)}>
                      <Radio value="single" label="One large page" />
                      <Radio value="a4" label="A4 sheets" />
                      <Radio value="a3" label="A3 sheets" />
                    </RadioGroup>
                  </Field>
                )}
                {format === 'pdf' && paper !== 'single' && <Switch checked={landscape} onChange={(_, d) => setLandscape(d.checked)} label="Landscape sheets" />}
                {format === 'png' && (
                  <Field label="Sharpness">
                    <RadioGroup layout="horizontal" value={scale} onChange={(_, d) => setScale(d.value)}>
                      <Radio value="1" label="Screen" />
                      <Radio value="2" label="Sharp" />
                      <Radio value="4" label="Print" />
                    </RadioGroup>
                  </Field>
                )}
              </>
            )}
            <Field label="Living people">
              <RadioGroup layout="horizontal" value={privacy} onChange={(_, d) => setPrivacy(d.value as Privacy)}>
                <Radio value="none" label="Show everything" />
                <Radio value="details" label="Names only" />
                <Radio value="names" label='Show as "Private"' />
              </RadioGroup>
            </Field>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {result && (
              <MessageBar intent="success">
                <MessageBarBody>
                  {result.text}{' '}
                  {!IS_WEB && (
                    <Button size="small" appearance="transparent" onClick={() => api.revealPath(result.path)}>
                      Show in folder
                    </Button>
                  )}
                </MessageBarBody>
              </MessageBar>
            )}
          </DialogContent>
          <DialogActions>
            {busy && <Spinner size="tiny" label="Exporting…" />}
            <Button onClick={props.onClose}>{result ? 'Done' : 'Cancel'}</Button>
            <Button appearance="primary" onClick={run} disabled={busy}>
              Export…
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
