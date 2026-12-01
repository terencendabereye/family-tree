import { useCallback, useEffect, useState } from 'react';
import {
  Badge,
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
  Spinner,
  Switch,
  Tooltip,
} from '@fluentui/react-components';
import {
  AddRegular,
  ArrowImportRegular,
  CopyRegular,
  DeleteRegular,
  HistoryRegular,
  PeopleTeamRegular,
  PersonRegular,
  ShieldPersonRegular,
  SignOutRegular,
  SparkleRegular,
  ShareRegular,
} from '@fluentui/react-icons';
import { errorText, type ImportReport } from '../api';
import { pickFiles, setWebTree } from '../platform';
import { TreeScreen } from '../TreeScreen';
import { Select, useSticky } from '../edit/common';
import { inviteLink, web, type Family, type Member, type PendingInvite, type Role, type User } from './webapi';

const ROLES: { value: Role; label: string }[] = [
  { value: 'viewer', label: 'Can look' },
  { value: 'editor', label: 'Can edit' },
  { value: 'owner', label: 'Owner (can share)' },
];

export function WebApp() {
  const [state, setState] = useState<{ user: User | null; setupNeeded: boolean } | null>(null);
  const [invite, setInvite] = useState(() => new URLSearchParams(location.search).get('invite'));
  const [family, setFamily] = useState<Family | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const shownReport = useSticky(report);

  const refresh = useCallback(() => web.session().then(setState).catch(() => setState({ user: null, setupNeeded: false })), []);
  useEffect(() => {
    refresh();
    const out = () => {
      setFamily(null);
      refresh();
    };
    window.addEventListener('ft-signed-out', out);
    return () => window.removeEventListener('ft-signed-out', out);
  }, [refresh]);

  if (!state) return <div className="center muted">Loading…</div>;
  if (state.setupNeeded) return <AuthScreen mode="setup" onDone={refresh} />;
  const signedIn = (registered?: boolean) => {
    // a new account has already used the invitation
    if (registered) {
      setInvite(null);
      history.replaceState(null, '', '/');
    }
    refresh();
  };
  if (!state.user) return invite ? <AuthScreen mode="register" token={invite} onDone={signedIn} /> : <AuthScreen mode="login" onDone={signedIn} />;

  const user = state.user;
  return (
    <>
      {family ? (
        <FamilyView family={family} user={user} onClose={() => setFamily(null)} />
      ) : (
        <Families
          user={user}
          invite={invite}
          onOpen={(f, r) => {
            setWebTree(f.id);
            setFamily(f);
            if (r) setReport(r);
          }}
          onSignedOut={refresh}
          onUserChanged={refresh}
        />
      )}
      <Dialog open={report != null} onOpenChange={(_, d) => !d.open && setReport(null)}>
        <DialogSurface>
          {shownReport && (
            <DialogBody>
              <DialogTitle>Imported {shownReport.people} people</DialogTitle>
              <DialogContent>
                {shownReport.families} families, {shownReport.sources} sources and {shownReport.media} photos (GEDCOM {shownReport.version}).
                {shownReport.warnings.length > 0 && <p className="muted">{shownReport.warnings.length} notes from the import.</p>}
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

// ---------------------------------------------------------------- sign in / set up / register

function AuthScreen({ mode, token, onDone }: { mode: 'login' | 'setup' | 'register'; token?: string; onDone: (registered?: boolean) => void }) {
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [inviteInfo, setInviteInfo] = useState<{ treeName: string | null; role: Role } | null | undefined>(undefined);
  const [wantLogin, setWantLogin] = useState(false);
  const register = mode === 'register' && !wantLogin;

  useEffect(() => {
    if (mode === 'register' && token) web.inviteInfo(token).then((r) => setInviteInfo(r.invite)).catch(() => setInviteInfo(null));
  }, [mode, token]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if ((mode === 'setup' || register) && password !== password2) return setError('The two passwords are different.');
    setBusy(true);
    try {
      if (mode === 'setup') await web.setup(username, displayName, password);
      else if (register) await web.register(token!, username, displayName, password);
      else await web.login(username, password);
      onDone(register);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const title = mode === 'setup' ? 'Set up Family Tree' : register ? 'Join the family tree' : 'Sign in';
  return (
    <div className="start">
      <form className="start-card auth" onSubmit={submit}>
        <img src="/app-icon.svg" alt="" className="start-logo" />
        <h1>{title}</h1>
        {mode === 'setup' && <p className="muted">Create the administrator account. You can invite your family after this.</p>}
        {register && inviteInfo === null && (
          <MessageBar intent="warning">
            <MessageBarBody>This invitation link has expired or was already used. Ask for a new one, or sign in.</MessageBarBody>
          </MessageBar>
        )}
        {register && inviteInfo && (
          <p className="muted">
            {inviteInfo.treeName ? (
              <>
                You're invited to <strong>{inviteInfo.treeName}</strong>. Create your account to {inviteInfo.role === 'viewer' ? 'see' : 'work on'} it.
              </>
            ) : (
              'Create your account.'
            )}
          </p>
        )}
        <div className="form">
          <Field label="Username">
            <Input value={username} onChange={(_, d) => setUsername(d.value)} autoFocus autoComplete="username" />
          </Field>
          {(mode === 'setup' || register) && (
            <Field label="Your name" hint="How others in the family see you">
              <Input value={displayName} onChange={(_, d) => setDisplayName(d.value)} />
            </Field>
          )}
          <Field label="Password" hint={mode === 'setup' || register ? 'At least 8 characters' : undefined}>
            <Input type="password" value={password} onChange={(_, d) => setPassword(d.value)} autoComplete={mode === 'login' || wantLogin ? 'current-password' : 'new-password'} />
          </Field>
          {(mode === 'setup' || register) && (
            <Field label="Password again">
              <Input type="password" value={password2} onChange={(_, d) => setPassword2(d.value)} autoComplete="new-password" />
            </Field>
          )}
          {error && (
            <MessageBar intent="error">
              <MessageBarBody>{error}</MessageBarBody>
            </MessageBar>
          )}
          <Button appearance="primary" type="submit" disabled={busy || !username || !password || (register && !inviteInfo)}>
            {mode === 'setup' ? 'Create account' : register ? 'Create account and join' : 'Sign in'}
          </Button>
          {mode === 'register' && (
            <Button appearance="transparent" onClick={() => setWantLogin(!wantLogin)}>
              {wantLogin ? 'I need a new account' : 'I already have an account'}
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------- families list

function Families(props: { user: User; invite: string | null; onOpen: (f: Family, r?: ImportReport) => void; onSignedOut: () => void; onUserChanged: () => void }) {
  const [list, setList] = useState<Family[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [account, setAccount] = useState(false);
  const [admin, setAdmin] = useState(false);

  const load = useCallback(() => web.families().then((r) => setList(r.trees)).catch((e) => setError(errorText(e))), []);

  // signed in with an invitation link: join that family
  useEffect(() => {
    const go = async () => {
      if (props.invite) {
        try {
          await web.acceptInvite(props.invite);
        } catch (e) {
          setError(errorText(e));
        }
        history.replaceState(null, '', '/');
      }
      load();
    };
    go();
  }, []);

  const openById = async (id: number, r?: ImportReport) => {
    const fams = (await web.families()).trees;
    setList(fams);
    const f = fams.find((x) => x.id === id);
    if (f) props.onOpen(f, r);
  };
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="start">
      <div className="start-card families">
        <div className="row">
          <img src="/app-icon.svg" alt="" className="start-logo small" />
          <h1 className="grow">Family Tree</h1>
          <Tooltip content="Your account" relationship="label">
            <Button appearance="subtle" icon={<PersonRegular />} onClick={() => setAccount(true)} aria-label="Your account">
              <span className="user-name">{props.user.displayName}</span>
            </Button>
          </Tooltip>
          {props.user.isAdmin && (
            <Tooltip content="Accounts on this server" relationship="label">
              <Button appearance="subtle" icon={<ShieldPersonRegular />} onClick={() => setAdmin(true)} aria-label="Accounts" />
            </Tooltip>
          )}
          <Tooltip content="Sign out" relationship="label">
            <Button appearance="subtle" icon={<SignOutRegular />} onClick={() => web.logout().then(props.onSignedOut)} aria-label="Sign out" />
          </Tooltip>
        </div>
        {error && (
          <MessageBar intent="error">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        )}
        <div className="rel-title">Your families</div>
        {list == null ? (
          <Spinner size="tiny" />
        ) : list.length === 0 ? (
          <p className="muted">You're not in any family tree yet. Start one, or ask someone for an invitation link.</p>
        ) : (
          list.map((f) => (
            <button key={f.id} className="recent-open family-row" onClick={() => props.onOpen(f)}>
              <span className="recent-name">{f.name}</span>
              <span className="muted recent-path">
                {ROLES.find((r) => r.value === f.role)?.label} · {f.members} member{f.members === 1 ? '' : 's'}
              </span>
            </button>
          ))
        )}
        <div className="start-actions">
          <Button appearance="primary" icon={<AddRegular />} onClick={() => setCreating(true)} disabled={busy}>
            New family tree
          </Button>
          <Button
            icon={<ArrowImportRegular />}
            disabled={busy}
            onClick={async () => {
              const [file] = await pickFiles('.ged,.gdz', false);
              if (file) run(async () => {
                const r = await web.importGedcom(file);
                await openById(r.id, r.report);
              });
            }}
          >
            Import GEDCOM…
          </Button>
          <Button
            icon={<HistoryRegular />}
            disabled={busy}
            title="A backup zip from here or from the desktop app"
            onClick={async () => {
              const [file] = await pickFiles('.zip,.db', false);
              if (file) run(async () => openById((await web.restore(file)).id));
            }}
          >
            Upload a backup…
          </Button>
          <Button appearance="subtle" icon={<SparkleRegular />} disabled={busy} onClick={() => run(async () => openById((await web.createSample()).id))}>
            Sample family
          </Button>
          {busy && <Spinner size="tiny" />}
        </div>
      </div>

      <Dialog open={creating} onOpenChange={(_, d) => setCreating(d.open)}>
        <DialogSurface>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setCreating(false);
              run(async () => openById((await web.createFamily(name)).id));
            }}
          >
            <DialogBody>
              <DialogTitle>New family tree</DialogTitle>
              <DialogContent>
                <Field label="Name" hint="For example: The Mukasa family">
                  <Input value={name} onChange={(_, d) => setName(d.value)} autoFocus />
                </Field>
              </DialogContent>
              <DialogActions>
                <Button onClick={() => setCreating(false)}>Cancel</Button>
                <Button appearance="primary" type="submit" disabled={!name.trim()}>
                  Create
                </Button>
              </DialogActions>
            </DialogBody>
          </form>
        </DialogSurface>
      </Dialog>
      <AccountDialog open={account} user={props.user} onClose={() => setAccount(false)} onChanged={props.onUserChanged} />
      <AdminDialog open={admin} me={props.user} onClose={() => setAdmin(false)} />
    </div>
  );
}

// ---------------------------------------------------------------- one family

function FamilyView({ family, user, onClose }: { family: Family; user: User; onClose: () => void }) {
  const [members, setMembers] = useState(false);
  return (
    <>
      <TreeScreen key={family.id} info={{ path: String(family.id), name: family.name }} onClose={onClose} role={family.role} onMembers={() => setMembers(true)} />
      <MembersDialog open={members} family={family} me={user} onClose={() => setMembers(false)} onLeft={onClose} />
    </>
  );
}

function MembersDialog(props: { open: boolean; family: Family; me: User; onClose: () => void; onLeft: () => void }) {
  const { family } = props;
  const [data, setData] = useState<{ members: Member[]; invites: PendingInvite[]; role: Role } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [role, setRole] = useState<Role>('editor');
  const [link, setLink] = useState<string | null>(null);
  const [username, setUsername] = useState('');
  const [copied, setCopied] = useState(false);
  const owner = data?.role === 'owner';

  const load = useCallback(() => web.members(family.id).then(setData).catch((e) => setError(errorText(e))), [family.id]);
  useEffect(() => {
    if (props.open) {
      setLink(null);
      setError(null);
      load();
    }
  }, [props.open, load]);
  const run = async (f: () => Promise<unknown>) => {
    setError(null);
    try {
      await f();
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={(_, d) => !d.open && props.onClose()}>
      <DialogSurface className="wide-dialog">
        <DialogBody>
          <DialogTitle>Who can see {family.name}</DialogTitle>
          <DialogContent className="form">
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {data?.members.map((m) => (
              <div key={m.userId} className="member-row">
                <span className="grow">
                  <strong>{m.displayName}</strong> <span className="muted">@{m.username}</span>
                  {m.userId === props.me.id && <Badge appearance="tint" size="small" className="you">you</Badge>}
                </span>
                {owner ? (
                  <Select value={m.role} options={ROLES} onChange={(r) => run(() => web.setMember(family.id, { userId: m.userId }, r))} className="member-role" />
                ) : (
                  <span className="muted">{ROLES.find((r) => r.value === m.role)?.label}</span>
                )}
                {(owner || m.userId === props.me.id) && (
                  <Tooltip content={m.userId === props.me.id ? 'Leave this family' : 'Remove from this family'} relationship="label">
                    <Button
                      appearance="subtle"
                      icon={<DeleteRegular />}
                      onClick={() =>
                        run(async () => {
                          await web.setMember(family.id, { userId: m.userId }, null);
                          if (m.userId === props.me.id) props.onLeft();
                        })
                      }
                    />
                  </Tooltip>
                )}
              </div>
            ))}
            {owner && (
              <>
                <h4>Invite someone</h4>
                <p className="muted small-print">Make a link and send it to them (WhatsApp, email…). It works once, for 14 days, and lets them create an account and join.</p>
                <div className="row">
                  <Select value={role} options={ROLES} onChange={setRole} className="member-role" />
                  <Button appearance="primary" icon={<PeopleTeamRegular />} onClick={() => run(async () => setLink(inviteLink((await web.invite(family.id, role)).token)))}>
                    Make an invitation link
                  </Button>
                </div>
                {link && (
                  <div className="row">
                    <Input value={link} readOnly className="grow invite-link" />
                    <Button
                      icon={<CopyRegular />}
                      onClick={() => {
                        navigator.clipboard.writeText(link);
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                      }}
                    >
                      {copied ? 'Copied' : 'Copy'}
                    </Button>
                    {'share' in navigator && (
                      <Button
                        appearance="primary"
                        icon={<ShareRegular />}
                        onClick={() => navigator.share({ title: `Join ${family.name}`, text: `You're invited to our family tree, ${family.name}:`, url: link }).catch(() => {})}
                      >
                        Share…
                      </Button>
                    )}
                  </div>
                )}
                <div className="row">
                  <Input className="grow" placeholder="Or add someone who already has an account: username" value={username} onChange={(_, d) => setUsername(d.value)} />
                  <Button disabled={!username.trim()} onClick={() => run(async () => (await web.setMember(family.id, { username }, role), setUsername('')))}>
                    Add
                  </Button>
                </div>
                {data && data.invites.length > 0 && (
                  <>
                    <div className="rel-title">Unused invitation links</div>
                    {data.invites.map((i) => (
                      <div key={i.id} className="member-row">
                        <span className="grow muted">
                          {ROLES.find((r) => r.value === i.role)?.label} · until {new Date(i.expires * 1000).toLocaleDateString()}
                        </span>
                        <Button size="small" onClick={() => run(() => web.revokeInvite(family.id, i.id))}>
                          Cancel link
                        </Button>
                      </div>
                    ))}
                  </>
                )}
              </>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={props.onClose}>
              Done
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

// ---------------------------------------------------------------- account and admin

function AccountDialog(props: { open: boolean; user: User; onClose: () => void; onChanged: () => void }) {
  const [displayName, setDisplayName] = useState(props.user.displayName);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  useEffect(() => {
    if (props.open) {
      setDisplayName(props.user.displayName);
      setCurrent('');
      setNext('');
      setError(null);
      setOk(false);
    }
  }, [props.open]);
  return (
    <Dialog open={props.open} onOpenChange={(_, d) => !d.open && props.onClose()}>
      <DialogSurface>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            try {
              await web.account(current, displayName, next || undefined);
              setOk(true);
              props.onChanged();
            } catch (e) {
              setError(errorText(e));
            }
          }}
        >
          <DialogBody>
            <DialogTitle>Your account</DialogTitle>
            <DialogContent className="form">
              <p className="muted">Signed in as @{props.user.username}</p>
              <Field label="Your name">
                <Input value={displayName} onChange={(_, d) => setDisplayName(d.value)} />
              </Field>
              <Field label="New password" hint="Leave empty to keep it. Changing it signs you out everywhere else.">
                <Input type="password" value={next} onChange={(_, d) => setNext(d.value)} autoComplete="new-password" />
              </Field>
              <Field label="Current password" required>
                <Input type="password" value={current} onChange={(_, d) => setCurrent(d.value)} autoComplete="current-password" />
              </Field>
              {error && (
                <MessageBar intent="error">
                  <MessageBarBody>{error}</MessageBarBody>
                </MessageBar>
              )}
              {ok && (
                <MessageBar intent="success">
                  <MessageBarBody>Saved.</MessageBarBody>
                </MessageBar>
              )}
            </DialogContent>
            <DialogActions>
              <Button onClick={props.onClose}>Close</Button>
              <Button appearance="primary" type="submit" disabled={!current}>
                Save
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}

function AdminDialog(props: { open: boolean; me: User; onClose: () => void }) {
  const [users, setUsers] = useState<User[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [nu, setNu] = useState({ username: '', displayName: '', password: '', isAdmin: false });
  const [link, setLink] = useState<string | null>(null);
  const [reset, setReset] = useState<{ id: number; password: string } | null>(null);
  const load = useCallback(() => web.users().then((r) => setUsers(r.users)).catch((e) => setError(errorText(e))), []);
  useEffect(() => {
    if (props.open) {
      setLink(null);
      load();
    }
  }, [props.open, load]);
  const run = async (f: () => Promise<unknown>) => {
    setError(null);
    try {
      await f();
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <Dialog open={props.open} onOpenChange={(_, d) => !d.open && props.onClose()}>
      <DialogSurface className="wide-dialog">
        <DialogBody>
          <DialogTitle>Accounts on this server</DialogTitle>
          <DialogContent className="form">
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {users.map((u) => (
              <div key={u.id} className="member-row">
                <span className="grow">
                  <strong>{u.displayName}</strong> <span className="muted">@{u.username}</span>
                  {u.disabled && <Badge appearance="tint" color="danger" size="small" className="you">disabled</Badge>}
                </span>
                <Switch label="Admin" checked={u.isAdmin} onChange={(_, d) => run(() => web.updateUser(u.id, { isAdmin: d.checked }))} />
                {u.id !== props.me.id && (
                  <Switch label="Active" checked={!u.disabled} onChange={(_, d) => run(() => web.updateUser(u.id, { disabled: !d.checked }))} />
                )}
                <Button size="small" onClick={() => setReset({ id: u.id, password: '' })}>
                  New password…
                </Button>
              </div>
            ))}
            {reset && (
              <div className="row">
                <Input
                  className="grow"
                  type="password"
                  placeholder={`New password for @${users.find((u) => u.id === reset.id)?.username}`}
                  value={reset.password}
                  onChange={(_, d) => setReset({ ...reset, password: d.value })}
                />
                <Button appearance="primary" onClick={() => run(async () => (await web.updateUser(reset.id, { password: reset.password }), setReset(null)))}>
                  Set
                </Button>
                <Button onClick={() => setReset(null)}>Cancel</Button>
              </div>
            )}
            <h4>Add an account</h4>
            <div className="grid3">
              <Input placeholder="Username" value={nu.username} onChange={(_, d) => setNu({ ...nu, username: d.value })} />
              <Input placeholder="Name" value={nu.displayName} onChange={(_, d) => setNu({ ...nu, displayName: d.value })} />
              <Input placeholder="Password (8+)" type="password" value={nu.password} onChange={(_, d) => setNu({ ...nu, password: d.value })} />
            </div>
            <div className="row">
              <Switch label="Administrator" checked={nu.isAdmin} onChange={(_, d) => setNu({ ...nu, isAdmin: d.checked })} />
              <span className="grow" />
              <Button
                appearance="primary"
                disabled={!nu.username || !nu.password}
                onClick={() => run(async () => (await web.createUser(nu.username, nu.displayName, nu.password, nu.isAdmin), setNu({ username: '', displayName: '', password: '', isAdmin: false })))}
              >
                Add account
              </Button>
            </div>
            <div className="row">
              <Button onClick={() => run(async () => setLink(inviteLink((await web.accountInvite()).token)))}>Make a sign-up link (no family)</Button>
              {link && <Input value={link} readOnly className="grow invite-link" />}
            </div>
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={props.onClose}>
              Done
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
