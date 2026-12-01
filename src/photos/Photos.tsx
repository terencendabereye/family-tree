import { useEffect, useMemo, useRef, useState } from 'react';
import { IS_WEB } from '../platform';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogActions,
  Slider,
  Tooltip,
  ToggleButton,
} from '@fluentui/react-components';
import {
  AddRegular,
  DeleteRegular,
  DismissRegular,
  DocumentRegular,
  DocumentPdfRegular,
  FolderOpenRegular,
  OpenRegular,
  PersonCircleRegular,
  ChevronLeftRegular,
  ChevronRightRegular,
} from '@fluentui/react-icons';
import { api, errorText } from '../api';
import { displayName, initials, type MediaRow, type PersonRow, type TreeData } from '../model';
import { fileUrl, formatSize, isImage, isPdf, portraitBox, portraitOf, thumbUrl, type Crop } from '../media';
import { familyColour } from '../tree/text';
import { AutoField } from '../edit/PersonEditor';
import { PersonPicker, useSticky, type Act } from '../edit/common';

/** Round portrait for HTML (profile, lists): the photo crop, or initials. */
export function Portrait({ p, size }: { p: PersonRow; size: number }) {
  const [bg, fg] = familyColour(p.birth_surname || p.surname);
  const info = portraitOf(p, size > 120 ? 1024 : 256);
  if (!info) {
    return (
      <div className="portrait-html" style={{ width: size, height: size, background: bg, color: fg, borderColor: fg, fontSize: size * 0.34 }}>
        {initials(p)}
      </div>
    );
  }
  const k = size / info.box.side;
  return (
    <div className="portrait-html photo" style={{ width: size, height: size, borderColor: fg }}>
      <img src={info.url} alt="" draggable={false} style={{ width: info.w * k, height: info.h * k, left: -info.box.x * k, top: -info.box.y * k }} />
    </div>
  );
}


export function MediaThumb({ m, onClick, badge }: { m: MediaRow; onClick: () => void; badge?: string }) {
  return (
    <button className="media-thumb" onClick={onClick} title={m.caption ?? m.file_name ?? ''} data-media={m.id}>
      {isImage(m) ? (
        <img src={thumbUrl(m.hash)} alt={m.caption ?? ''} loading="lazy" draggable={false} />
      ) : (
        <span className="doc">
          {isPdf(m) ? <DocumentPdfRegular /> : <DocumentRegular />}
          <span className="doc-name">{m.file_name}</span>
        </span>
      )}
      {badge && <span className="media-badge">{badge}</span>}
    </button>
  );
}

/** Photos of one person, in the profile panel. */
export function PhotoStrip(props: { person: PersonRow; media: MediaRow[]; act: Act; onOpen: (id: number) => void; onError: (e: string) => void; canEdit?: boolean }) {
  const add = async () => {
    const r = await props.act(() => api.addMedia(props.person.id));
    if (r?.skipped.length) props.onError(`Not added: ${r.skipped.join('; ')}`);
  };
  if (!props.media.length && props.canEdit === false) return null;
  return (
    <section>
      <h3>Photos and documents</h3>
      <div className="media-grid small">
        {props.media.map((m) => (
          <MediaThumb key={m.id} m={m} onClick={() => props.onOpen(m.id)} badge={m.id === props.person.portrait_media ? 'Portrait' : undefined} />
        ))}
        {props.canEdit !== false && (
          <button className="media-thumb add" onClick={add}>
            <AddRegular />
            <span>Add</span>
          </button>
        )}
      </div>
      {props.media.length === 0 && props.canEdit !== false && <p className="muted small-print">Or drag photos from Explorer onto this panel or onto their card.</p>}
    </section>
  );
}

/** Large view of one photo or document with caption, people in it, portrait and delete. */
export function MediaViewer(props: {
  id: number | null;
  list: MediaRow[];
  data: TreeData;
  act: Act;
  person: number | null;
  onNavigate: (id: number) => void;
  onClose: () => void;
  onError: (e: string) => void;
}) {
  const { data } = props;
  const stickyId = useSticky(props.id);
  const m = props.list.find((x) => x.id === stickyId);
  const [crop, setCrop] = useState<PersonRow | null>(null);
  const cropFor = useSticky(crop);
  const [tag, setTag] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    setConfirm(false);
    setTag(null);
  }, [props.id]);
  if (!m) return null;
  const idx = props.list.indexOf(m);
  const people = (m.people ?? []).map((l) => ({ ...l, p: data.people.find((x) => x.id === l.person) })).filter((x) => x.p);

  return (
    <Dialog open={props.id != null} onOpenChange={(_, d) => !d.open && props.onClose()}>
      <DialogSurface className="viewer">
        <DialogBody className="viewer-body">
          <div className="viewer-stage">
            {isImage(m) ? (
              <img src={thumbUrl(m.hash, 1024)} alt={m.caption ?? ''} />
            ) : isPdf(m) ? (
              <iframe src={fileUrl(m)} title={m.file_name ?? 'document'} />
            ) : (
              <div className="viewer-doc">
                <DocumentRegular />
                <div>{m.file_name}</div>
                <Button icon={<OpenRegular />} onClick={() => (IS_WEB ? window.open(fileUrl(m), '_blank') : api.openMedia(m.id).catch((e) => props.onError(errorText(e))))}>
                  Open
                </Button>
              </div>
            )}
            {idx > 0 && <Button className="nav prev" shape="circular" icon={<ChevronLeftRegular />} onClick={() => props.onNavigate(props.list[idx - 1].id)} aria-label="Previous" />}
            {idx < props.list.length - 1 && (
              <Button className="nav next" shape="circular" icon={<ChevronRightRegular />} onClick={() => props.onNavigate(props.list[idx + 1].id)} aria-label="Next" />
            )}
          </div>
          <div className="viewer-side">
            <div className="row">
              <DialogTitle className="grow">{m.caption || m.file_name}</DialogTitle>
              <Button appearance="subtle" icon={<DismissRegular />} onClick={props.onClose} aria-label="Close" />
            </div>
            <DialogContent className="form">
              <AutoField label="Caption" value={m.caption} onSave={(caption) => props.act(() => api.updateRow('media', m.id, { caption }, 'Edit caption'))} />
              <AutoField label="Date" value={m.date_taken} onSave={(date_taken) => props.act(() => api.updateRow('media', m.id, { date_taken }, 'Edit photo date'))} placeholder="about 1965" />
              <AutoField label="Description" value={m.description} multiline onSave={(description) => props.act(() => api.updateRow('media', m.id, { description }, 'Edit description'))} />
              <div>
                <div className="rel-title">People</div>
                <div className="chips">
                  {people.map((l) => (
                    <span key={l.link} className="chip">
                      {displayName(l.p)}
                      <button aria-label={`Remove ${displayName(l.p)}`} onClick={() => props.act(() => api.deleteRow('media_link', l.link, 'Untag person'))}>
                        <DismissRegular />
                      </button>
                    </span>
                  ))}
                </div>
                <div className="row">
                  <div className="grow">
                    <PersonPicker data={data} exclude={new Set(people.map((l) => l.person))} value={tag} onChange={setTag} placeholder="Add a person in this photo" />
                  </div>
                  <Button
                    disabled={tag == null}
                    onClick={async () => {
                      await props.act(() => api.addRow('media_link', { media_id: m.id, person_id: tag, ord: 99 }, 'Tag person'));
                      setTag(null);
                    }}
                  >
                    Add
                  </Button>
                </div>
              </div>
              {isImage(m) && people.length > 0 && (
                <div>
                  <div className="rel-title">Use as portrait of</div>
                  <div className="chips">
                    {people.map((l) => (
                      <Button key={l.link} size="small" icon={<PersonCircleRegular />} onClick={() => setCrop(l.p!)}>
                        {displayName(l.p)}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              <div className="muted small-print">
                {m.file_name} · {formatSize(m.size)}
                {m.width ? ` · ${m.width}×${m.height}` : ''}
              </div>
            </DialogContent>
            <DialogActions fluid className="viewer-actions">
              <Tooltip content="Open in the Windows app for this file" relationship="label">
                <Button icon={<OpenRegular />} onClick={() => (IS_WEB ? window.open(fileUrl(m), '_blank') : api.openMedia(m.id).catch((e) => props.onError(errorText(e))))} />
              </Tooltip>
              {!IS_WEB && (
                <Tooltip content="Show the file in Explorer" relationship="label">
                  <Button icon={<FolderOpenRegular />} onClick={() => api.openMedia(m.id, true).catch((e) => props.onError(errorText(e)))} />
                </Tooltip>
              )}
              <span className="grow" />
              {confirm ? (
                <Button
                  appearance="primary"
                  onClick={async () => {
                    await props.act(() => api.deleteRow('media', m.id, `Delete ${m.caption || m.file_name}`));
                    props.onClose();
                  }}
                >
                  Delete from tree (undo with Ctrl+Z)
                </Button>
              ) : (
                <Button icon={<DeleteRegular />} onClick={() => setConfirm(true)}>
                  Delete
                </Button>
              )}
            </DialogActions>
          </div>
        </DialogBody>
        {cropFor && <CropDialog key={cropFor.id} open={crop != null} media={m} person={cropFor} act={props.act} onClose={() => setCrop(null)} />}
      </DialogSurface>
    </Dialog>
  );
}

/** Choose the square of a photo that becomes someone's round portrait. */
function CropDialog({ open, media, person, act, onClose }: { open: boolean; media: MediaRow; person: PersonRow; act: Act; onClose: () => void }) {
  const w = media.width ?? 1;
  const h = media.height ?? 1;
  const min = Math.min(w, h);
  const start = portraitBox(w, h, person.portrait_media === media.id ? (person.portrait_crop ? JSON.parse(person.portrait_crop) : null) : null);
  const [box, setBox] = useState(start);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; bx: number; by: number } | null>(null);
  const view = Math.min(420, window.innerWidth - 72);
  const k = view / Math.max(w, h);
  const clamp = (b: typeof box) => ({ side: b.side, x: Math.min(Math.max(0, b.x), w - b.side), y: Math.min(Math.max(0, b.y), h - b.side) });

  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Portrait of {displayName(person)}</DialogTitle>
          <DialogContent className="form">
            <p className="muted">Drag the circle onto their face and use the slider to zoom.</p>
            <div
              ref={stage}
              className="crop-stage"
              style={{ width: w * k, height: h * k, backgroundImage: `url(${thumbUrl(media.hash, 1024)})` }}
              onPointerMove={(e) => {
                const d = drag.current;
                if (!d) return;
                setBox((b) => clamp({ ...b, x: d.bx + (e.clientX - d.x) / k, y: d.by + (e.clientY - d.y) / k }));
              }}
              onPointerUp={() => (drag.current = null)}
            >
              <div
                className="crop-box"
                style={{ left: box.x * k, top: box.y * k, width: box.side * k, height: box.side * k }}
                onPointerDown={(e) => {
                  (e.target as HTMLElement).setPointerCapture(e.pointerId);
                  drag.current = { x: e.clientX, y: e.clientY, bx: box.x, by: box.y };
                }}
                onPointerMove={(e) => {
                  const d = drag.current;
                  if (!d) return;
                  setBox((b) => clamp({ ...b, x: d.bx + (e.clientX - d.x) / k, y: d.by + (e.clientY - d.y) / k }));
                }}
                onPointerUp={() => (drag.current = null)}
              />
            </div>
            <Slider
              min={10}
              max={100}
              value={Math.round((box.side / min) * 100)}
              onChange={(_, d) => {
                const side = (d.value / 100) * min;
                setBox((b) => clamp({ side, x: b.x + (b.side - side) / 2, y: b.y + (b.side - side) / 2 }));
              }}
              aria-label="Zoom"
            />
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>Cancel</Button>
            <Button
              appearance="primary"
              onClick={async () => {
                const crop: Crop = { x: box.x / w, y: box.y / h, s: box.side / min };
                await act(() => api.updatePerson(person.id, { portrait_media: media.id, portrait_crop: JSON.stringify(crop) }));
                onClose();
              }}
            >
              Use as portrait
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** Every photo and document in the tree. */
export function PhotosPage(props: { data: TreeData; list: MediaRow[]; act: Act; onOpen: (id: number) => void; onError: (e: string) => void; canEdit?: boolean }) {
  const [unlinked, setUnlinked] = useState(false);
  const shown = useMemo(() => (unlinked ? props.list.filter((m) => !m.people?.length) : props.list), [props.list, unlinked]);
  const add = async () => {
    const r = await props.act(() => api.addMedia(null));
    if (r?.skipped.length) props.onError(`Not added: ${r.skipped.join('; ')}`);
  };
  return (
    <div className="photos-page">
      <div className="people-bar">
        {props.canEdit !== false && (
          <Button appearance="primary" icon={<AddRegular />} onClick={add}>
            Add photos or documents
          </Button>
        )}
        <ToggleButton size="small" checked={unlinked} onClick={() => setUnlinked(!unlinked)} appearance={unlinked ? 'primary' : 'subtle'}>
          Not linked to anyone
        </ToggleButton>
        <span className="grow" />
        <span className="muted">{props.list.length} items · drag files here</span>
      </div>
      {shown.length === 0 ? (
        <div className="center muted">No photos yet.</div>
      ) : (
        <div className="media-grid">
          {shown.map((m) => (
            <div key={m.id} className="media-cell">
              <MediaThumb m={m} onClick={() => props.onOpen(m.id)} />
              <div className="media-caption ellipsis">{m.caption || m.file_name}</div>
              <div className="media-people">
                {(m.people ?? []).slice(0, 4).map((l) => {
                  const p = props.data.people.find((x) => x.id === l.person);
                  return p ? <Portrait key={l.link} p={p} size={22} /> : null;
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
