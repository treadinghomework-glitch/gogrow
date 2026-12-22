import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Coins,
  Lock,
  LogOut,
  Mail,
  Pencil,
  Plus,
  Search,
  Send,
  Shield,
  Smartphone,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  CashRewardRequestDTO,
  GroupDTO,
  PointsLedgerDTO,
  UserConnectionDTO,
  UserLookupResultDTO,
  UserProfile,
} from '../shared/types';
import { ApiClient } from '../utils/apiClient';
import { RewardsPanel } from './RewardsPanel';
import { PWAInstallButton } from './PWAInstallButton';

interface ProfileViewProps {
  activeUser: UserProfile;
  users: UserProfile[];
  groups: GroupDTO[];
  ledger: PointsLedgerDTO[];
  cashRewardRequests: CashRewardRequestDTO[];
  api: ApiClient;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, isError?: boolean) => void;
  onProfileAccessEnded: (hasProfiles: boolean) => void;
}

export const ProfileView: React.FC<ProfileViewProps> = React.memo(({
  activeUser,
  users,
  groups,
  ledger,
  cashRewardRequests,
  api,
  onRefresh,
  onToast,
  onProfileAccessEnded,
}) => {
  const orgUsers = useMemo(
    () => users.filter((u) => u.org_id === activeUser.org_id),
    [users, activeUser.org_id]
  );

  // Edit Active Profile State (User ID is permanently immutable)
  const [editingProfile, setEditingProfile] = useState(false);
  const [editName, setEditName] = useState(activeUser.name);
  const [editMobileId, setEditMobileId] = useState(activeUser.mobile_id);
  const [editEmail, setEditEmail] = useState(activeUser.email);
  const [savingEdit, setSavingEdit] = useState(false);

  // Lookup Search & Connections State
  const [lookupQuery, setLookupQuery] = useState('');
  const [lookupResults, setLookupResults] = useState<UserLookupResultDTO[]>([]);
  const [searchingLookup, setSearchingLookup] = useState(false);
  const [connections, setConnections] = useState<UserConnectionDTO[]>([]);
  const [busyConn, setBusyConn] = useState(false);
  const [accountActionBusy, setAccountActionBusy] = useState(false);
  const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteConfirmation, setDeleteConfirmation] = useState('');

  // Group Management & Fixed Popup Modal State
  const [groupName, setGroupName] = useState('');
  const [groupDesc, setGroupDesc] = useState('');
  const [createGroupPopupOpen, setCreateGroupPopupOpen] = useState(false);
  const [selectedNewGroupMemberIds, setSelectedNewGroupMemberIds] = useState<string[]>([]);
  const [creatingGroup, setCreatingGroup] = useState(false);

  const [addMemberPopupGroup, setAddMemberPopupGroup] = useState<GroupDTO | null>(null);
  const [selectedAddMemberIds, setSelectedAddMemberIds] = useState<string[]>([]);

  const [removeMemberPopupGroup, setRemoveMemberPopupGroup] = useState<GroupDTO | null>(null);
  const [selectedRemoveMemberIds, setSelectedRemoveMemberIds] = useState<string[]>([]);

  const [groupBusyId, setGroupBusyId] = useState<string | null>(null);

  // Sync edit fields when switching active user
  useEffect(() => {
    setEditName(activeUser.name);
    setEditMobileId(activeUser.mobile_id);
    setEditEmail(activeUser.email);
    setEditingProfile(false);
    setSelectedNewGroupMemberIds([]);
    setCreateGroupPopupOpen(false);
    setAddMemberPopupGroup(null);
    setRemoveMemberPopupGroup(null);
  }, [activeUser]);

  const loadConnections = useCallback(async () => {
    try {
      const res = await api.request<{ connections: UserConnectionDTO[] }>('/connections');
      setConnections(res.connections);
    } catch {
      // ignore transient
    }
  }, [api]);

  useEffect(() => {
    loadConnections();
  }, [loadConnections, activeUser.id]);

  // Search-only lookup by unique user ID or name
  useEffect(() => {
    const clean = lookupQuery.trim();
    if (clean.length < 2) {
      setLookupResults([]);
      return;
    }
    let cancelled = false;
    setSearchingLookup(true);
    const timer = setTimeout(async () => {
      try {
        const res = await api.request<{ users: UserLookupResultDTO[] }>(
          `/users/lookup?q=${encodeURIComponent(clean)}`
        );
        if (!cancelled) setLookupResults(res.users);
      } catch {
        if (!cancelled) setLookupResults([]);
      } finally {
        if (!cancelled) setSearchingLookup(false);
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [lookupQuery, api, connections]);

  const handleSaveProfileEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingEdit(true);
    try {
      await api.request<{ user: UserProfile }>('/users/me', {
        method: 'PATCH',
        body: JSON.stringify({
          name: editName.trim(),
          mobile_id: editMobileId.trim(),
          email: editEmail.trim(),
        }),
      });
      setEditingProfile(false);
      onToast('Profile updated (User ID remains permanently locked)');
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to update profile', true);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleSignOut = async () => {
    setAccountActionBusy(true);
    try {
      const result = await api.request<{ initialized: boolean }>('/auth/logout', { method: 'POST' });
      onProfileAccessEnded(result.initialized);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to sign out', true);
      setAccountActionBusy(false);
    }
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setAccountActionBusy(true);
    try {
      const result = await api.request<{ initialized: boolean }>('/account', {
        method: 'DELETE',
        body: JSON.stringify({ password: deletePassword, confirmation: deleteConfirmation }),
      });
      onProfileAccessEnded(result.initialized);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to delete account', true);
      setAccountActionBusy(false);
    }
  };

  const handleSendAddRequest = async (targetUserCodeOrId: string) => {
    setBusyConn(true);
    try {
      await api.request('/connections/request', {
        method: 'POST',
        body: JSON.stringify({ targetUserId: targetUserCodeOrId }),
      });
      onToast(`Add User request sent to @${targetUserCodeOrId}`);
      await loadConnections();
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to send request', true);
    } finally {
      setBusyConn(false);
    }
  };

  const handleRespondRequest = async (connId: string, action: 'ACCEPT' | 'REJECT') => {
    setBusyConn(true);
    try {
      await api.request(`/connections/${connId}/respond`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      onToast(action === 'ACCEPT' ? 'User added! You can now create groups together.' : 'Request rejected');
      await loadConnections();
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to respond to request', true);
    } finally {
      setBusyConn(false);
    }
  };

  const handleRemoveConnection = async (connId: string) => {
    setBusyConn(true);
    try {
      await api.request(`/connections/${connId}`, { method: 'DELETE' });
      onToast('Connection removed');
      await loadConnections();
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to remove connection', true);
    } finally {
      setBusyConn(false);
    }
  };

  const toggleIdInList = (
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    uid: string
  ) => {
    setter((prev) => (prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]));
  };

  const handleOpenCreateGroupPopup = (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupName.trim()) return;
    setSelectedNewGroupMemberIds([]);
    setCreateGroupPopupOpen(true);
  };

  const handleConfirmCreateGroup = async () => {
    if (!groupName.trim()) return;
    setCreatingGroup(true);
    try {
      await api.request('/groups', {
        method: 'POST',
        body: JSON.stringify({
          name: groupName.trim(),
          description: groupDesc.trim(),
          memberIds: selectedNewGroupMemberIds,
        }),
      });
      setGroupName('');
      setGroupDesc('');
      setSelectedNewGroupMemberIds([]);
      setCreateGroupPopupOpen(false);
      onToast('Group created with you as Group Admin');
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to create group', true);
    } finally {
      setCreatingGroup(false);
    }
  };

  const handleConfirmAddMembers = async () => {
    if (!addMemberPopupGroup || selectedAddMemberIds.length === 0) return;
    const g = addMemberPopupGroup;
    setGroupBusyId(g.id);
    try {
      for (const uid of selectedAddMemberIds) {
        await api.request(`/groups/${g.id}/members`, {
          method: 'POST',
          body: JSON.stringify({ userId: uid }),
        });
      }
      onToast(`Added ${selectedAddMemberIds.length} member(s) to "${g.name}"`);
      setAddMemberPopupGroup(null);
      setSelectedAddMemberIds([]);
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to add selected members', true);
    } finally {
      setGroupBusyId(null);
    }
  };

  const handleConfirmRemoveMembers = async () => {
    if (!removeMemberPopupGroup || selectedRemoveMemberIds.length === 0) return;
    const g = removeMemberPopupGroup;
    setGroupBusyId(g.id);
    try {
      for (const uid of selectedRemoveMemberIds) {
        await api.request(`/groups/${g.id}/members/${encodeURIComponent(uid)}`, {
          method: 'DELETE',
        });
      }
      onToast(`Removed ${selectedRemoveMemberIds.length} member(s) from "${g.name}"`);
      setRemoveMemberPopupGroup(null);
      setSelectedRemoveMemberIds([]);
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to remove selected members', true);
    } finally {
      setGroupBusyId(null);
    }
  };

  const handleDeleteOrLeaveGroup = async (group: GroupDTO) => {
    setGroupBusyId(group.id);
    try {
      const res = await api.request<{
        ok: boolean;
        removedUserId: string;
        newAdminUser: { id: string; name: string; user_code: string } | null;
        groupDeleted: boolean;
      }>(`/groups/${group.id}/members/${encodeURIComponent(activeUser.id)}`, {
        method: 'DELETE',
      });

      if (res.groupDeleted) {
        onToast(`Group "${group.name}" deleted`);
      } else if (res.newAdminUser) {
        onToast(
          `Left "${group.name}". Group Admin automatically shifted to ${res.newAdminUser.name} (@${res.newAdminUser.user_code}).`
        );
      } else {
        onToast(`Left "${group.name}"`);
      }
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to remove group', true);
    } finally {
      setGroupBusyId(null);
    }
  };

  const incomingRequests = connections.filter(
    (c) => c.status === 'PENDING' && c.direction === 'INCOMING'
  );
  const outgoingRequests = connections.filter(
    (c) => c.status === 'PENDING' && c.direction === 'OUTGOING'
  );
  const addedUsers = connections.filter((c) => c.status === 'ACCEPTED');
  const pendingIncomingCashCount = useMemo(
    () =>
      cashRewardRequests.filter(
        (r) => r.recipient_id === activeUser.id && r.status === 'PENDING'
      ).length,
    [cashRewardRequests, activeUser.id]
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Profile &amp; Account</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Manage your personal profile, rewards wallet, groups, and trusted workspace connections.
          </p>
        </div>

        <div className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 self-start sm:self-auto">
          <Lock className="w-3.5 h-3.5 text-slate-400" />
          <span>Single Profile · Bound to this app</span>
        </div>
      </div>

      {/* Active Profile Card + Edit Profile (User ID Permanently Locked) */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-5 space-y-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <div className="w-12 h-12 rounded-2xl bg-slate-900 text-white font-bold text-base flex items-center justify-center shrink-0 shadow-[0_2px_6px_rgba(15,23,42,0.16)]">
              {activeUser.avatar_initials}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold tracking-tight text-slate-900 truncate">{activeUser.name}</h2>
                <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-blue-700">
                  @{activeUser.user_code}
                  <Lock className="w-3 h-3 text-slate-400" aria-label="Permanent User ID" />
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1.5 font-mono">
                  <Smartphone className="w-3.5 h-3.5 text-slate-400" />
                  {activeUser.mobile_id}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5 text-slate-400" />
                  {activeUser.email}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
            <div className="text-left sm:text-right">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Points Balance</div>
              <div className="font-mono text-xl font-bold text-slate-900 tabular-nums">
                {activeUser.points_balance.toLocaleString()} <span className="text-xs font-semibold text-slate-400">pts</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setEditingProfile((v) => !v)}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 hover:text-slate-900 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Pencil className="w-3.5 h-3.5" />
              <span>{editingProfile ? 'Cancel Edit' : 'Edit Profile'}</span>
            </button>
          </div>
        </div>

        {editingProfile && (
          <form
            onSubmit={handleSaveProfileEdit}
            className="pt-4 border-t border-slate-100 space-y-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Name</label>
                <input
                  required
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  User ID (Locked — cannot be changed)
                </label>
                <div className="relative">
                  <input
                    type="text"
                    disabled
                    readOnly
                    value={`@${activeUser.user_code}`}
                    className="w-full min-h-[44px] pl-3 pr-9 rounded-lg border border-slate-200 bg-slate-100 text-slate-500 text-sm font-mono cursor-not-allowed"
                  />
                  <Lock className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Mobile ID</label>
                <input
                  required
                  type="text"
                  value={editMobileId}
                  onChange={(e) => setEditMobileId(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Mail ID</label>
                <input
                  required
                  type="email"
                  value={editEmail}
                  onChange={(e) => setEditEmail(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
            </div>

            <div className="flex items-center justify-end">
              <button
                type="submit"
                disabled={savingEdit}
                className="min-h-[44px] px-5 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center justify-center gap-2 whitespace-nowrap"
              >
                <Check className="w-4 h-4" />
                Save Profile Changes
              </button>
            </div>
          </form>
        )}

        <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-slate-500">Manage access to this profile on this app.</p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={accountActionBusy}
              onClick={() => void handleSignOut()}
              className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
            <button
              type="button"
              disabled={accountActionBusy}
              onClick={() => setDeleteAccountOpen(true)}
              className="min-h-[40px] px-3.5 py-2 rounded-lg border border-red-200 bg-white text-red-700 text-xs font-semibold hover:bg-red-50 disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete Account
            </button>
          </div>
        </div>
      </div>

      {/* Cross-Platform App Installer (Android, iOS, Tablet & PC) */}
      <PWAInstallButton variant="profile" onToast={onToast} />

      <div className="flex flex-col gap-6">
      <nav aria-label="Profile sections" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <a
          href="#profile-connections"
          className="flex min-h-[76px] items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-slate-700 shadow-sm transition hover:border-blue-300 hover:bg-blue-50/40"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-700">
            <UserPlus className="h-5 w-5" />
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-semibold">Connections</span>
            <span className="block text-xs text-slate-500">
              {addedUsers.length} added
              {incomingRequests.length > 0 ? ` · ${incomingRequests.length} new` : ''}
            </span>
          </span>
        </a>
        <a
          href="#profile-groups"
          className="flex min-h-[76px] items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-slate-700 shadow-sm transition hover:border-blue-300 hover:bg-blue-50/40"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700">
            <Users className="h-5 w-5" />
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-semibold">Groups</span>
            <span className="block text-xs text-slate-500">
              {groups.length} {groups.length === 1 ? 'group' : 'groups'}
            </span>
          </span>
        </a>
        <a
          href="#profile-rewards"
          className="flex min-h-[76px] items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-slate-700 shadow-sm transition hover:border-blue-300 hover:bg-blue-50/40"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
            <Coins className="h-5 w-5" />
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-semibold">Rewards &amp; Wallet</span>
            <span className="block text-xs text-slate-500">
              {pendingIncomingCashCount > 0
                ? `${pendingIncomingCashCount} pending request${pendingIncomingCashCount === 1 ? '' : 's'}`
                : 'Points, rewards, and activity'}
            </span>
          </span>
        </a>
      </nav>

      <section id="profile-connections" className="order-1 scroll-mt-4 space-y-5">
      <div>
        <h2 className="text-lg font-bold tracking-tight text-slate-900">Connections</h2>
        <p className="mt-1 text-sm text-slate-500">Find people, manage requests, and view your added users.</p>
      </div>
      {/* Search Lookup ID -> Send Add User Request */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-5 space-y-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div>
          <h2 className="text-base font-bold text-slate-900">Find &amp; Request User</h2>
          <p className="text-xs text-slate-500">
            Search by name or unique User ID to send an Add User request. Once accepted, you can create groups and assign members together.
          </p>
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={lookupQuery}
            onChange={(e) => setLookupQuery(e.target.value)}
            placeholder="Search by name or @user_id..."
            className="w-full min-h-[44px] pl-9 pr-3 rounded-lg border border-slate-300 text-sm"
          />
        </div>

        {lookupQuery.trim().length < 2 ? (
          <div className="text-xs text-slate-500 py-2">
            Type at least 2 characters to look up a user and send an Add User request.
          </div>
        ) : searchingLookup ? (
          <div className="text-xs text-slate-500 py-2">Searching users...</div>
        ) : lookupResults.length === 0 ? (
          <div className="text-sm text-slate-500 py-2">
            No user found matching &ldquo;{lookupQuery.trim()}&rdquo;.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
            {lookupResults.map((u) => (
              <div
                key={u.id}
                className="p-3.5 sm:px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-sm text-slate-900">{u.name}</span>
                    <span className="font-mono text-xs font-semibold text-blue-700">
                      @{u.user_code}
                    </span>
                  </div>
                </div>

                {u.connection_status === 'ACCEPTED' ? (
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 shrink-0">
                    <CheckCircle2 className="w-4 h-4" />
                    Added User
                  </span>
                ) : u.connection_status === 'PENDING_OUTGOING' ? (
                  <span className="text-xs font-semibold text-amber-700 shrink-0">
                    Request Sent (Pending)
                  </span>
                ) : u.connection_status === 'PENDING_INCOMING' && u.connection_id ? (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={busyConn}
                      onClick={() => handleRespondRequest(u.connection_id!, 'ACCEPT')}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700"
                    >
                      Accept Request
                    </button>
                    <button
                      type="button"
                      disabled={busyConn}
                      onClick={() => handleRespondRequest(u.connection_id!, 'REJECT')}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Reject
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={busyConn}
                    onClick={() => handleSendAddRequest(u.user_code)}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Send Add Request
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Requests & Accepted Added Users */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Pending Requests (Incoming & Outgoing) */}
        <div className="bg-white border border-slate-200/80 rounded-2xl p-5 space-y-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900">Add User Requests</h2>
            <span className="font-mono text-xs text-slate-500">
              {incomingRequests.length + outgoingRequests.length} pending
            </span>
          </div>

          {incomingRequests.length === 0 && outgoingRequests.length === 0 ? (
            <p className="text-xs text-slate-500 py-3">
              No pending Add User requests. Search for a user above to send a request.
            </p>
          ) : (
            <div className="space-y-3">
              {incomingRequests.map((c) => (
                <div
                  key={c.id}
                  className="p-3 rounded-lg border border-blue-200 bg-blue-50/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-blue-700">Incoming Request</div>
                    <div className="text-sm font-bold text-slate-900 truncate">
                      {c.other_user.name}{' '}
                      <span className="font-mono text-xs font-semibold text-blue-700">
                        @{c.other_user.user_code}
                      </span>
                    </div>
                    <div className="text-xs text-slate-500">
                      {c.other_user.mobile_id} · {c.other_user.email}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={busyConn}
                      onClick={() => handleRespondRequest(c.id, 'ACCEPT')}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 inline-flex items-center gap-1"
                    >
                      <Check className="w-3.5 h-3.5" />
                      Accept
                    </button>
                    <button
                      type="button"
                      disabled={busyConn}
                      onClick={() => handleRespondRequest(c.id, 'REJECT')}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1"
                    >
                      <X className="w-3.5 h-3.5" />
                      Reject
                    </button>
                  </div>
                </div>
              ))}

              {outgoingRequests.map((c) => (
                <div
                  key={c.id}
                  className="p-3 rounded-lg border border-slate-200 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-amber-700">Sent · Waiting Acceptance</div>
                    <div className="text-sm font-semibold text-slate-900 truncate">
                      {c.other_user.name}{' '}
                      <span className="font-mono text-xs text-blue-700">
                        @{c.other_user.user_code}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busyConn}
                    onClick={() => handleRemoveConnection(c.id)}
                    className="min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-300 text-xs font-semibold text-slate-600 hover:bg-slate-50 shrink-0"
                  >
                    Cancel
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Accepted Added Users */}
        <div className="bg-white border border-slate-200/80 rounded-2xl p-5 space-y-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900">Added Users (Group Eligible)</h2>
            <span className="font-mono text-xs text-slate-500">{addedUsers.length} added</span>
          </div>

          {addedUsers.length === 0 ? (
            <p className="text-xs text-slate-500 py-3">
              No added users yet. Once a user accepts your Add User request, they appear here and can be assigned to groups.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
              {addedUsers.map((c) => (
                <div
                  key={c.id}
                  className="p-3 flex items-center justify-between gap-3 bg-white"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900 truncate">
                      {c.other_user.name}{' '}
                      <span className="font-mono text-xs text-blue-700">
                        @{c.other_user.user_code}
                      </span>
                    </div>
                    <div className="text-xs text-slate-500 truncate">
                      {c.other_user.mobile_id} · {c.other_user.email}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busyConn}
                    onClick={() => handleRemoveConnection(c.id)}
                    aria-label={`Remove ${c.other_user.name} from added users`}
                    className="min-h-[36px] px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-500 hover:text-red-700 hover:bg-red-50 shrink-0"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      </section>

      <section id="profile-groups" className="order-2 scroll-mt-4 space-y-3">
      <h2 className="text-lg font-bold tracking-tight text-slate-900">Groups</h2>
      <div className="bg-white border border-slate-200/80 rounded-2xl p-5 space-y-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div>
          <h2 className="text-base font-bold text-slate-900">Groups &amp; Admin Rights</h2>
          <p className="text-xs text-slate-500">
            Create a group to select from your Added Users. Group Admins can add or remove members, and leaving automatically transfers Group Admin to the next member.
          </p>
        </div>

        {/* Clean Create Group Form — clicking Create Group opens the Fixed Added Users Tick Popup */}
        <form
          onSubmit={handleOpenCreateGroupPopup}
          className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center"
        >
          <input
            required
            type="text"
            value={groupName}
            onChange={(e) => setGroupName(e.target.value)}
            placeholder="New group name"
            className="flex-1 min-h-[44px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
          />
          <input
            type="text"
            value={groupDesc}
            onChange={(e) => setGroupDesc(e.target.value)}
            placeholder="Description (optional)"
            className="flex-1 min-h-[44px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
          />
          <button
            type="submit"
            disabled={creatingGroup || !groupName.trim()}
            className="min-h-[44px] px-4 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            Create Group
          </button>
        </form>

        {/* Groups List: Shows Group Name, Admin Name, Add Member, Remove Member, Delete/Remove Group */}
        {groups.length === 0 ? (
          <div className="text-sm text-slate-500 py-4 text-center">
            You are not in any groups yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {groups.map((g) => {
              const isGroupAdmin = g.leader_id === activeUser.id;
              const existingMemberIds = new Set(g.members.map((m) => m.user_id));
              const addableCount = addedUsers.filter(
                (c) => !existingMemberIds.has(c.other_user.id)
              ).length;
              const removableCount = g.members.filter((m) => m.user_id !== g.leader_id).length;

              return (
                <div key={g.id} className="border border-slate-200 rounded-xl p-4 space-y-3 bg-white">
                  <div className="space-y-1">
                    <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                      <Users className="w-4 h-4 text-blue-600 shrink-0" />
                      <span className="break-words">{g.name}</span>
                    </h3>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium text-slate-700">
                      <span className="inline-flex items-center gap-1.5">
                        <Shield className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        Group Admin: <strong>{g.leader_name}</strong>{' '}
                        <span className="font-mono text-blue-700">
                          @{g.leader_user_code || g.leader_id}
                        </span>
                      </span>
                      <span className="text-slate-500">
                        · {g.members.length} {g.members.length === 1 ? 'member' : 'members'}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 pt-1">
                    {isGroupAdmin && (
                      <>
                        <button
                          type="button"
                          disabled={groupBusyId === g.id}
                          onClick={() => {
                            setSelectedAddMemberIds([]);
                            setAddMemberPopupGroup(g);
                          }}
                          className="min-h-[40px] px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <UserPlus className="w-3.5 h-3.5" />
                          <span>Add Member{addableCount > 0 ? ` (${addableCount})` : ''}</span>
                        </button>
                        <button
                          type="button"
                          disabled={groupBusyId === g.id || removableCount === 0}
                          onClick={() => {
                            setSelectedRemoveMemberIds([]);
                            setRemoveMemberPopupGroup(g);
                          }}
                          className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <Trash2 className="w-3.5 h-3.5 text-slate-600" />
                          <span>Remove Member ({removableCount})</span>
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      disabled={groupBusyId === g.id}
                      onClick={() => handleDeleteOrLeaveGroup(g)}
                      title={
                        isGroupAdmin && removableCount > 0
                          ? 'Leaving transfers Group Admin automatically to the next member'
                          : 'Remove yourself from this group'
                      }
                      className="min-h-[40px] px-3 py-1.5 rounded-lg border border-red-200 bg-red-50/50 text-red-700 text-xs font-semibold hover:bg-red-100 inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>
                        {isGroupAdmin && removableCount === 0 ? 'Delete Group' : 'Leave Group'}
                      </span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      </section>
      <section id="profile-rewards" className="order-3 scroll-mt-4 space-y-3">
        <h2 className="text-lg font-bold tracking-tight text-slate-900">Rewards &amp; Wallet</h2>
        <RewardsPanel
          activeUser={activeUser}
          orgUsers={orgUsers}
          ledger={ledger}
          cashRewardRequests={cashRewardRequests}
          api={api}
          onRefresh={onRefresh}
          onToast={onToast}
        />
      </section>
      </div>

      {/* Fixed Popup 1: Select Added Users (Tick) when Creating Group */}
      {createGroupPopupOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[2px] p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-bold text-slate-900 truncate">
                  Select Added Users
                </h3>
                <p className="text-xs text-slate-500 truncate">
                  Group: <strong className="text-slate-700">{groupName.trim()}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCreateGroupPopupOpen(false)}
                aria-label="Close popup"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-2">
              {addedUsers.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-500">
                  No Added Users yet. You can create the group now and add members after accepting requests.
                </div>
              ) : (
                addedUsers.map((c) => {
                  const ticked = selectedNewGroupMemberIds.includes(c.other_user.id);
                  return (
                    <button
                      key={c.other_user.id}
                      type="button"
                      onClick={() => toggleIdInList(setSelectedNewGroupMemberIds, c.other_user.id)}
                      className={`w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-3 text-left transition-colors ${
                        ticked
                          ? 'border-blue-600 bg-blue-50/70'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 truncate">
                          {c.other_user.name}
                        </div>
                        <div className="text-xs font-mono text-blue-700 truncate">
                          @{c.other_user.user_code}
                        </div>
                      </div>
                      <span
                        className={`w-5 h-5 rounded flex items-center justify-center border shrink-0 ${
                          ticked
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'border-slate-300 bg-white'
                        }`}
                      >
                        {ticked && <Check className="w-3.5 h-3.5" />}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateGroupPopupOpen(false)}
                className="min-h-[42px] px-4 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={creatingGroup}
                onClick={handleConfirmCreateGroup}
                className="min-h-[42px] px-4 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50"
              >
                Confirm &amp; Create ({selectedNewGroupMemberIds.length} selected)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fixed Popup 2: Add Members to Group (Added Users only, Tick Selection) */}
      {addMemberPopupGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[2px] p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-bold text-slate-900 truncate">Add Member</h3>
                <p className="text-xs text-slate-500 truncate">
                  Group: <strong className="text-slate-700">{addMemberPopupGroup.name}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAddMemberPopupGroup(null)}
                aria-label="Close popup"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-2">
              {(() => {
                const existing = new Set(addMemberPopupGroup.members.map((m) => m.user_id));
                const candidates = addedUsers.filter((c) => !existing.has(c.other_user.id));
                if (candidates.length === 0) {
                  return (
                    <div className="py-6 text-center text-xs text-slate-500">
                      All of your Added Users are already in this group. Accept more Add User requests first.
                    </div>
                  );
                }
                return candidates.map((c) => {
                  const ticked = selectedAddMemberIds.includes(c.other_user.id);
                  return (
                    <button
                      key={c.other_user.id}
                      type="button"
                      onClick={() => toggleIdInList(setSelectedAddMemberIds, c.other_user.id)}
                      className={`w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-3 text-left transition-colors ${
                        ticked
                          ? 'border-blue-600 bg-blue-50/70'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 truncate">
                          {c.other_user.name}
                        </div>
                        <div className="text-xs font-mono text-blue-700 truncate">
                          @{c.other_user.user_code}
                        </div>
                      </div>
                      <span
                        className={`w-5 h-5 rounded flex items-center justify-center border shrink-0 ${
                          ticked
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'border-slate-300 bg-white'
                        }`}
                      >
                        {ticked && <Check className="w-3.5 h-3.5" />}
                      </span>
                    </button>
                  );
                });
              })()}
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddMemberPopupGroup(null)}
                className="min-h-[42px] px-4 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  groupBusyId === addMemberPopupGroup.id || selectedAddMemberIds.length === 0
                }
                onClick={handleConfirmAddMembers}
                className="min-h-[42px] px-4 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50"
              >
                Add Selected ({selectedAddMemberIds.length})
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fixed Popup 3: Remove Member from Group (Shows ONLY current group members, Tick Selection) */}
      {removeMemberPopupGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[2px] p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-bold text-slate-900 truncate">Remove Member</h3>
                <p className="text-xs text-slate-500 truncate">
                  Group: <strong className="text-slate-700">{removeMemberPopupGroup.name}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRemoveMemberPopupGroup(null)}
                aria-label="Close popup"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-2">
              {(() => {
                const removable = removeMemberPopupGroup.members.filter(
                  (m) => m.user_id !== removeMemberPopupGroup.leader_id
                );
                if (removable.length === 0) {
                  return (
                    <div className="py-6 text-center text-xs text-slate-500">
                      No other members in this group to remove.
                    </div>
                  );
                }
                return removable.map((m) => {
                  const ticked = selectedRemoveMemberIds.includes(m.user_id);
                  return (
                    <button
                      key={m.user_id}
                      type="button"
                      onClick={() => toggleIdInList(setSelectedRemoveMemberIds, m.user_id)}
                      className={`w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-3 text-left transition-colors ${
                        ticked
                          ? 'border-red-500 bg-red-50/70'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 truncate">
                          {m.name}
                        </div>
                        <div className="text-xs font-mono text-blue-700 truncate">
                          @{m.user_code || m.user_id}
                        </div>
                      </div>
                      <span
                        className={`w-5 h-5 rounded flex items-center justify-center border shrink-0 ${
                          ticked
                            ? 'bg-red-600 border-red-600 text-white'
                            : 'border-slate-300 bg-white'
                        }`}
                      >
                        {ticked && <Check className="w-3.5 h-3.5" />}
                      </span>
                    </button>
                  );
                });
              })()}
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setRemoveMemberPopupGroup(null)}
                className="min-h-[42px] px-4 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  groupBusyId === removeMemberPopupGroup.id || selectedRemoveMemberIds.length === 0
                }
                onClick={handleConfirmRemoveMembers}
                className="min-h-[42px] px-4 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-50"
              >
                Remove Selected ({selectedRemoveMemberIds.length})
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteAccountOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-[2px] p-4">
          <form
            onSubmit={handleDeleteAccount}
            className="w-full max-w-md rounded-2xl bg-white border border-red-200 shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-red-100">
              <h2 className="text-lg font-bold text-red-800">Delete Account</h2>
              <p className="mt-1 text-sm text-slate-600">
                This permanently deletes your profile, wallet history, messages, notes, and notifications. Tasks you created or were assigned to, and groups you administer, will also be deleted. This cannot be undone.
              </p>
            </div>
            <div className="p-5 space-y-4">
              <div>
                <label htmlFor="delete-account-password" className="block text-xs font-semibold text-slate-700 mb-1">
                  Confirm with your password
                </label>
                <input
                  id="delete-account-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={deletePassword}
                  onChange={(e) => setDeletePassword(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label htmlFor="delete-account-confirmation" className="block text-xs font-semibold text-slate-700 mb-1">
                  Type DELETE to confirm
                </label>
                <input
                  id="delete-account-confirmation"
                  type="text"
                  required
                  value={deleteConfirmation}
                  onChange={(e) => setDeleteConfirmation(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm font-mono"
                />
              </div>
            </div>
            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={accountActionBusy}
                onClick={() => {
                  setDeleteAccountOpen(false);
                  setDeletePassword('');
                  setDeleteConfirmation('');
                }}
                className="min-h-[42px] px-4 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={accountActionBusy || deleteConfirmation !== 'DELETE' || !deletePassword}
                className="min-h-[42px] px-4 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-50"
              >
                {accountActionBusy ? 'Deleting…' : 'Permanently Delete'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
});

ProfileView.displayName = 'ProfileView';
