import { http, upload } from '../platform';
import type { ImportReport } from '../api';

export type Role = 'owner' | 'editor' | 'viewer';

export interface User {
  id: number;
  username: string;
  displayName: string;
  isAdmin: boolean;
  disabled: boolean;
}
export interface Family {
  id: number;
  name: string;
  role: Role;
  members: number;
}
export interface Member {
  userId: number;
  username: string;
  displayName: string;
  role: Role;
}
export interface PendingInvite {
  id: string;
  role: Role;
  note: string | null;
  expires: number;
}

export const web = {
  session: () => http<{ user: User | null; setupNeeded: boolean }>('GET', '/api/session'),
  setup: (username: string, displayName: string, password: string) => http<{ user: User }>('POST', '/api/setup', { username, displayName, password }),
  login: (username: string, password: string) => http<{ user: User }>('POST', '/api/login', { username, password }),
  logout: () => http('POST', '/api/logout', {}),
  inviteInfo: (token: string) => http<{ invite: { treeId: number | null; treeName: string | null; role: Role } | null }>('GET', `/api/invite/${token}`),
  acceptInvite: (token: string) => http<{ tree: number | null }>('POST', `/api/invite/${token}/accept`, {}),
  register: (token: string, username: string, displayName: string, password: string) =>
    http<{ user: User }>('POST', '/api/register', { token, username, displayName, password }),
  account: (currentPassword: string, displayName?: string, newPassword?: string) =>
    http<{ user: User }>('POST', '/api/account', { currentPassword, displayName, newPassword }),
  families: () => http<{ trees: Family[] }>('GET', '/api/trees'),
  createFamily: (name: string) => http<{ id: number }>('POST', '/api/trees', { name }),
  createSample: () => http<{ id: number }>('POST', '/api/trees/sample', {}),
  importGedcom: (file: File) => upload<{ id: number; report: ImportReport }>('/api/trees/import', [file]),
  restore: (file: File) => upload<{ id: number }>('/api/trees/restore', [file]),
  members: (tree: number) => http<{ members: Member[]; invites: PendingInvite[]; role: Role }>('GET', `/api/t/${tree}/members`),
  setMember: (tree: number, who: { userId?: number; username?: string }, role: Role | null) =>
    http<{ members: Member[] }>('POST', `/api/t/${tree}/members`, { ...who, role }),
  invite: (tree: number, role: Role, note?: string) => http<{ token: string }>('POST', `/api/t/${tree}/invites`, { role, note }),
  revokeInvite: (tree: number, id: string) => http('DELETE', `/api/t/${tree}/invites/${id}`),
  renameFamily: (tree: number, name: string) => http('POST', `/api/t/${tree}/rename`, { name }),
  deleteFamily: (tree: number) => http('DELETE', `/api/t/${tree}`),
  users: () => http<{ users: User[] }>('GET', '/api/admin/users'),
  createUser: (username: string, displayName: string, password: string, isAdmin: boolean) =>
    http<{ user: User }>('POST', '/api/admin/users', { username, displayName, password, isAdmin }),
  updateUser: (id: number, change: { displayName?: string; isAdmin?: boolean; disabled?: boolean; password?: string }) =>
    http<{ user: User }>('POST', `/api/admin/users/${id}`, change),
  accountInvite: (note?: string) => http<{ token: string }>('POST', '/api/admin/invites', { note }),
};

export const inviteLink = (token: string) => `${location.origin}/?invite=${token}`;
