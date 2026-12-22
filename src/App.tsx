import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  Bell,
  History,
  Home,
  Leaf,
  MessageSquare,
  PenSquare,
  Plus,
  User,
} from 'lucide-react';
import {
  CashRewardRequestDTO,
  GroupDTO,
  MessageDTO,
  NotificationItemDTO,
  NotificationPreferencesDTO,
  PointsLedgerDTO,
  PriorityLevel,
  TaskDTO,
  UnreadCountersDTO,
  UserConnectionDTO,
  UserProfile,
} from './shared/types';
import { ApiClient } from './utils/apiClient';
import { usePulseGridSocket } from './utils/usePulseGridSocket';
import { playAlertChime, triggerHapticAlert } from './utils/soundAndHaptics';
import { updateTaskAlerts } from './utils/taskAlerts';
import { mergeRefreshScopes, WorkspaceRefreshCoordinator, type RefreshScope } from './utils/workspaceRefresh';
import { MarketplaceAndTasksView } from './components/MarketplaceAndTasksView';
import { ProfileSetupScreen } from './components/ProfileSetupScreen';
import { PWAInstallButton } from './components/PWAInstallButton';
import { AppUpdateBanner, OfflineIndicator } from './components/AppStatus';

type AppTab = 'dashboard' | 'creator' | 'history' | 'profile';

const CreatorView = lazy(() =>
  import('./components/CreatorView').then((module) => ({ default: module.CreatorView }))
);
const ChatView = lazy(() =>
  import('./components/ChatView').then((module) => ({ default: module.ChatView }))
);
const NotificationCenterView = lazy(() =>
  import('./components/NotificationCenterView').then((module) => ({ default: module.NotificationCenterView }))
);
const TaskHistoryView = lazy(() =>
  import('./components/TaskHistoryView').then((module) => ({ default: module.TaskHistoryView }))
);
const ProfileView = lazy(() =>
  import('./components/ProfileView').then((module) => ({ default: module.ProfileView }))
);
const TaskDetailSheet = lazy(() =>
  import('./components/TaskDetailSheet').then((module) => ({ default: module.TaskDetailSheet }))
);

interface WorkspaceSyncPayload {
  activeUser: UserProfile;
  allUsers: UserProfile[];
  counters: UnreadCountersDTO;
  tasks: TaskDTO[];
  groups: GroupDTO[];
  notifications: NotificationItemDTO[];
  preferences: NotificationPreferencesDTO;
  balance: number;
  ledger: PointsLedgerDTO[];
  cashRewardRequests?: CashRewardRequestDTO[];
  connections: UserConnectionDTO[];
  messages: MessageDTO[];
}

interface AlertsSyncPayload {
  counters: UnreadCountersDTO | null;
  notifications: NotificationItemDTO[];
  groups: GroupDTO[];
  taskAlerts: Array<{ task_id: string; unread_cnt: number; crit_cnt: number }>;
}

export default function App() {
  const [profileGate, setProfileGate] = useState<'checking' | 'setup_required' | 'ready'>('checking');
  const [profileExists, setProfileExists] = useState(false);
  const [activeUserId, setActiveUserId] = useState<string>('');
  const [tab, setTab] = useState<AppTab>('dashboard');

  const [activeUser, setActiveUser] = useState<UserProfile | null>(null);
  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);
  const [counters, setCounters] = useState<UnreadCountersDTO | null>(null);
  const [tasks, setTasks] = useState<TaskDTO[]>([]);
  const [groups, setGroups] = useState<GroupDTO[]>([]);
  const [notifications, setNotifications] = useState<NotificationItemDTO[]>([]);
  const [preferences, setPreferences] = useState<NotificationPreferencesDTO | null>(null);
  const [walletBalance, setWalletBalance] = useState<number>(0);
  const [ledger, setLedger] = useState<PointsLedgerDTO[]>([]);
  const [cashRewardRequests, setCashRewardRequests] = useState<CashRewardRequestDTO[]>([]);
  const [connections, setConnections] = useState<UserConnectionDTO[]>([]);
  const [messages, setMessages] = useState<MessageDTO[]>([]);

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatTarget, setChatTarget] = useState<{ userId: string; sequence: number } | null>(null);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [recentlyRewardedTaskIds, setRecentlyRewardedTaskIds] = useState<Record<string, number>>({});
  const [toast, setToast] = useState<{ msg: string; isError?: boolean } | null>(null);
  const [loading, setLoading] = useState(true);

  const api = useMemo(() => new ApiClient(), []);
  const prefsRef = useRef<NotificationPreferencesDTO | null>(null);
  prefsRef.current = preferences;

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wsDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshSeqRef = useRef(0);
  const refreshCoordinator = useMemo(() => new WorkspaceRefreshCoordinator(), []);

  const showToast = useCallback((msg: string, isError = false) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ msg, isError });
    toastTimerRef.current = setTimeout(() => {
      setToast((curr) => (curr?.msg === msg ? null : curr));
    }, 3600);
  }, []);

  const openTaskChat = useCallback((task: TaskDTO) => {
    if (!activeUser) return;
    const targetId = task.creator_id === activeUser.id ? task.assignee_id : task.creator_id;
    if (!targetId || targetId === activeUser.id) {
      showToast('This task has no other holder to message.', true);
      return;
    }
    const connection = connections.find((item) =>
      item.status === 'ACCEPTED' && item.other_user.id === targetId
    );
    if (!connection) {
      showToast('Add this user to your Chat Box before sending a direct message.', true);
      return;
    }
    setChatTarget((previous) => ({ userId: targetId, sequence: (previous?.sequence || 0) + 1 }));
    setAlertsOpen(false);
    setChatOpen(true);
  }, [activeUser, connections, showToast]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (wsDebounceRef.current) clearTimeout(wsDebounceRef.current);
    };
  }, []);

  // Restore this browser's session without sharing identity with other devices.
  useEffect(() => {
    let cancelled = false;
    const checkProfiles = async () => {
      try {
        const res = await fetch('/api/app-profile');
        const data = (await res.json()) as {
          initialized?: boolean;
          profile?: UserProfile | null;
        };
        if (cancelled) return;
        setProfileExists(Boolean(data.initialized));
        if (data.profile) {
          setActiveUser(data.profile);
          setActiveUserId(data.profile.id);
          setProfileGate('ready');
          setLoading(true);
        } else {
          setProfileGate('setup_required');
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setProfileExists(false);
          setProfileGate('setup_required');
          setLoading(false);
        }
      }
    };
    void checkProfiles();
    return () => {
      cancelled = true;
    };
  }, []);

  const executeWorkspaceSync = useCallback(async (scope: RefreshScope = 'full') => {
    if (!activeUserId) return;
    const seq = ++refreshSeqRef.current;
    try {
      if (scope === 'preferences') {
        const data = await api.request<{ preferences: NotificationPreferencesDTO }>('/preferences');
        if (seq === refreshSeqRef.current) setPreferences(data.preferences);
        return;
      }
      if (scope === 'alerts') {
        const data = await api.request<AlertsSyncPayload>('/workspace/alerts');
        if (seq !== refreshSeqRef.current) return;
        if (data.counters) setCounters(data.counters);
        setNotifications(data.notifications);
        setGroups(data.groups);
        setTasks((current) => updateTaskAlerts(current, data.taskAlerts));
        return;
      }
      const wsData = await api.request<WorkspaceSyncPayload>('/workspace?includeActivity=0');
      if (seq !== refreshSeqRef.current) return;

      setActiveUser(wsData.activeUser);
      setAllUsers(wsData.allUsers);
      setCounters(wsData.counters);
      setTasks(wsData.tasks);
      setGroups(wsData.groups);
      setNotifications(wsData.notifications);
      setPreferences(wsData.preferences);
      setWalletBalance(wsData.balance);
      setLedger(wsData.ledger);
      setCashRewardRequests(wsData.cashRewardRequests || []);
      setConnections(wsData.connections || []);
      setMessages(wsData.messages || []);
    } catch (err) {
      if (seq === refreshSeqRef.current) {
        showToast(err instanceof Error ? err.message : 'Failed to sync workspace', true);
      }
    } finally {
      if (seq === refreshSeqRef.current) {
        setLoading(false);
      }
    }
  }, [api, activeUserId, showToast]);

  // Coalesce concurrent refreshes so burst mutations/WS events never flood the server
  const refreshAll = useCallback((scope: RefreshScope = 'full') => {
    if (!activeUserId) return Promise.resolve();
    return refreshCoordinator.refresh(scope, executeWorkspaceSync);
  }, [activeUserId, executeWorkspaceSync, refreshCoordinator]);

  const pendingWsScopesRef = useRef<Set<RefreshScope>>(new Set());
  const scheduleWsRefresh = useCallback((scope: RefreshScope = 'full') => {
    pendingWsScopesRef.current.add(scope);
    if (wsDebounceRef.current) clearTimeout(wsDebounceRef.current);
    wsDebounceRef.current = setTimeout(() => {
      wsDebounceRef.current = null;
      const pending = pendingWsScopesRef.current;
      const next = mergeRefreshScopes(pending);
      pending.clear();
      void refreshAll(next);
    }, 120);
  }, [refreshAll]);

  useEffect(() => {
    if (profileGate !== 'ready' || !activeUserId) return;
    refreshCoordinator.reset();
    void refreshAll();
  }, [profileGate, activeUserId, refreshAll, refreshCoordinator]);

  const appendMessageIdempotent = useCallback((msg: MessageDTO) => {
    setMessages((prev) => {
      if (prev.some((m) => m.id === msg.id)) return prev;
      return [...prev, msg];
    });
  }, []);

  const handleWsEvent = useCallback(
    (eventName: string, payload: Record<string, unknown>) => {
      if (eventName === 'chat:message') {
        const msg = payload.message as MessageDTO | undefined;
        if (msg && msg.id) {
          appendMessageIdempotent(msg);
        }
      } else if (eventName === 'task:message') {
        window.dispatchEvent(new CustomEvent('pulsegrid:task_message', { detail: payload }));
        scheduleWsRefresh();
      } else if (eventName === 'notification:new') {
        if (['NOTE_CREATED', 'NOTE_UPDATED', 'NOTE_ASSIGNED', 'NOTE_MENTIONED'].includes(String(payload.eventType))) {
          window.dispatchEvent(new CustomEvent('pulsegrid:task_note', { detail: { taskId: payload.taskId } }));
        }
        const prio = (payload.priority as PriorityLevel) || 'P3_NORMAL';
        const p = prefsRef.current;
        if (p) {
          playAlertChime(prio, p.sound_enabled);
          triggerHapticAlert(prio, p.vibration_enabled);
        }
        scheduleWsRefresh();
      } else if (eventName === 'task:reward_updated') {
        const tid = String(payload.taskId || '');
        if (tid) {
          setRecentlyRewardedTaskIds((prev) => ({ ...prev, [tid]: Date.now() + 3500 }));
        }
        scheduleWsRefresh();
      } else if (eventName === 'preferences:updated') {
        scheduleWsRefresh('preferences');
      } else if (
        eventName === 'counters:sync' &&
        ['READ', 'READ_ALL', 'ACKNOWLEDGE', 'ARCHIVE'].includes(String(payload.action))
      ) {
        scheduleWsRefresh('alerts');
      } else if (eventName === 'counters:sync' || eventName === 'workspace:sync' || eventName === 'ws:connected') {
        scheduleWsRefresh();
      }
    },
    [appendMessageIdempotent, scheduleWsRefresh]
  );

  usePulseGridSocket(activeUserId, false, handleWsEvent);

  const openTaskSheet = useCallback((taskId: string) => setSelectedTaskId(taskId), []);

  const handleSelectTask = useCallback((t: TaskDTO) => openTaskSheet(t.id), [openTaskSheet]);
  const handleOpenCreator = useCallback(() => setTab('creator'), []);
  const handleOpenProfile = useCallback(() => setTab('profile'), []);
  const handleCloseTaskSheet = useCallback(() => setSelectedTaskId(null), []);
  const handleProfileCreated = useCallback(
    (profile: UserProfile) => {
      setActiveUser(profile);
      setActiveUserId(profile.id);
      setLoading(true);
      setProfileGate('ready');
      showToast(`Welcome to GoForGrow, ${profile.name} (@${profile.user_code})!`);
    },
    [showToast]
  );
  const handleProfileAccessEnded = useCallback((hasProfiles: boolean) => {
    refreshSeqRef.current += 1;
    refreshCoordinator.reset();
    pendingWsScopesRef.current.clear();
    if (wsDebounceRef.current) clearTimeout(wsDebounceRef.current);
    wsDebounceRef.current = null;
    setActiveUserId('');
    setActiveUser(null);
    setAllUsers([]);
    setCounters(null);
    setTasks([]);
    setGroups([]);
    setNotifications([]);
    setPreferences(null);
    setWalletBalance(0);
    setLedger([]);
    setCashRewardRequests([]);
    setConnections([]);
    setMessages([]);
    setSelectedTaskId(null);
    setChatOpen(false);
    setAlertsOpen(false);
    setProfileExists(hasProfiles);
    setProfileGate('setup_required');
    setLoading(false);
    setTab('dashboard');
  }, [refreshCoordinator]);

  useEffect(() => {
    const handleUnauthorized = () => {
      if (profileGate === 'ready') handleProfileAccessEnded(true);
    };
    window.addEventListener('goforgrow:unauthorized', handleUnauthorized);
    return () => window.removeEventListener('goforgrow:unauthorized', handleUnauthorized);
  }, [handleProfileAccessEnded, profileGate]);

  const selectedTask = useMemo(
    () => tasks.find((t) => t.id === selectedTaskId) || null,
    [tasks, selectedTaskId]
  );

  const reducedMotion = Boolean(preferences?.reduced_motion);
  const blinkingEnabled = preferences ? preferences.blinking_enabled : true;
  const totalUnread = counters?.total_unread ?? 0;
  const criticalCount = (counters?.critical_unread ?? 0) + (counters?.urgent_unread ?? 0);

  const bellShouldBlink = useMemo(
    () =>
      !reducedMotion &&
      blinkingEnabled &&
      notifications.some((n) => n.blink_active && !n.is_read),
    [reducedMotion, blinkingEnabled, notifications]
  );

  const unresolvedCritical = useMemo(
    () =>
      notifications.filter(
        (n) => (n.priority === 'P0_CRITICAL' || n.priority === 'P1_URGENT') && !n.is_acknowledged && !n.is_archived
      ),
    [notifications]
  );

  if (profileGate === 'setup_required') {
    return (
      <ProfileSetupScreen
        initialMode={profileExists ? 'login' : 'create'}
        onProfileCreated={handleProfileCreated}
      />
    );
  }

  if (profileGate === 'checking' || (loading && !activeUser)) {
    return (
      <div className="min-h-screen bg-[#F6F8FB] flex items-center justify-center p-6">
        <div className="w-full max-w-md space-y-4">
          <div className="flex items-center justify-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-slate-900 text-white font-display font-bold text-sm flex items-center justify-center">
              G
            </div>
            <span className="text-base font-display font-bold text-slate-900 tracking-tight">
              GoForGrow
            </span>
          </div>
          <div className="bg-white border border-slate-200/80 rounded-2xl p-6 space-y-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="h-3.5 w-2/3 rounded bg-slate-100 animate-pulse" />
            <div className="h-3 w-full rounded bg-slate-100 animate-pulse" />
            <div className="h-3 w-5/6 rounded bg-slate-100 animate-pulse" />
          </div>
        </div>
      </div>
    );
  }

  const incomingChatReqCount = connections.filter(
    (c) => c.status === 'PENDING' && c.direction === 'INCOMING'
  ).length;

  return (
    <div className={`app-shell min-h-screen text-slate-900 pb-24 md:pb-12 ${reducedMotion ? 'reduced-motion' : ''}`}>
      {/* Crisp 3-Zone Top Navigation Bar */}
      <header className="sticky top-0 z-30 bg-white/92 backdrop-blur-md border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-2 sm:gap-4 lg:gap-8">
          {/* Zone 1: Brand Wordmark */}
          <button
            type="button"
            onClick={() => setTab('dashboard')}
            className="inline-flex items-center gap-2.5 text-lg font-display font-bold tracking-tight text-slate-900 hover:text-blue-600 transition-colors whitespace-nowrap shrink-0"
          >
            <span className="app-brand-mark w-7 h-7 rounded-lg bg-slate-900 text-white text-xs font-bold inline-flex items-center justify-center shadow-xs">
              <Leaf className="w-4 h-4" aria-hidden="true" />
            </span>
            <span className="max-[359px]:sr-only">GoForGrow</span>
          </button>

          {/* Zone 2: Clean Single-Line Text Navigation */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600" aria-label="Primary navigation">
            {(
              [
                ['dashboard', 'Dashboard'],
                ['creator', 'Creator'],
                ['history', 'History'],
                ['profile', 'Profile'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`relative py-5 text-sm transition-colors whitespace-nowrap shrink-0 ${
                  tab === id
                    ? 'text-slate-950 font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
                {tab === id && (
                  <span className="absolute inset-x-0 bottom-0 h-0.5 bg-amber-400 rounded-full" />
                )}
              </button>
            ))}
          </nav>

          {/* Zone 3: Install App & Primary Action */}
          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            <PWAInstallButton variant="header" onToast={showToast} />
            <button
              type="button"
              onClick={handleOpenCreator}
              className="min-h-[40px] px-3 sm:px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 active:scale-[0.99] shadow-[0_1px_2px_rgba(37,99,235,0.25)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              <span>New Task</span>
            </button>
          </div>
        </div>
      </header>

      {/* Calm Unresolved Urgent / Critical Alert Strip */}
      {unresolvedCritical.length > 0 && (
        <div className="bg-red-50/90 border-b border-red-200/80">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-red-900 font-medium min-w-0">
              <AlertOctagon className="w-4 h-4 text-red-600 shrink-0" />
              <span className="truncate">
                <strong className="font-semibold">
                  {unresolvedCritical.length} urgent alert{unresolvedCritical.length > 1 ? 's' : ''}
                </strong>
                {' — '}
                {unresolvedCritical[0].title}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setChatOpen(false);
                setAlertsOpen(true);
              }}
              className="text-xs font-semibold text-red-700 hover:text-red-900 underline underline-offset-2 whitespace-nowrap shrink-0"
            >
              Review Alerts
            </button>
          </div>
        </div>
      )}

      {/* Main Content Viewport */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        {tab === 'dashboard' && activeUser && (
          <MarketplaceAndTasksView
            tasks={tasks}
            groups={groups}
            activeUser={activeUser}
            reducedMotion={reducedMotion}
            blinkingEnabled={blinkingEnabled}
            recentlyRewardedTaskIds={recentlyRewardedTaskIds}
            api={api}
            onSelectTask={handleSelectTask}
            onOpenTaskChat={openTaskChat}
            onRepublishTask={handleOpenCreator}
            onOpenCreator={handleOpenCreator}
            onOpenProfile={handleOpenProfile}
            onRefresh={refreshAll}
            onToast={showToast}
          />
        )}

        {tab === 'creator' && activeUser && (
          <Suspense fallback={null}>
            <CreatorView
              tasks={tasks}
              groups={groups}
              users={allUsers}
              activeUser={activeUser}
              api={api}
              onSelectTask={handleSelectTask}
              onOpenTaskChat={openTaskChat}
              onRefresh={refreshAll}
              onToast={showToast}
            />
          </Suspense>
        )}

        {tab === 'history' && activeUser && (
          <Suspense fallback={null}>
            <TaskHistoryView
              tasks={tasks}
              groups={groups}
              activeUser={activeUser}
              ledger={ledger}
              totalBalance={walletBalance}
              api={api}
              onSelectTask={handleSelectTask}
              onOpenTaskChat={openTaskChat}
              onRefresh={refreshAll}
              onToast={showToast}
            />
          </Suspense>
        )}

        {tab === 'profile' && activeUser && (
          <Suspense fallback={null}>
            <ProfileView
              activeUser={activeUser}
              users={allUsers}
              groups={groups}
              ledger={ledger}
              cashRewardRequests={cashRewardRequests}
              api={api}
              onRefresh={refreshAll}
              onToast={showToast}
              onProfileAccessEnded={handleProfileAccessEnded}
            />
          </Suspense>
        )}
      </main>

      {/* Mobile Fixed Bottom Thumb Navigation: Dashboard, Creator, History, Profile */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200/90 grid grid-cols-4 h-16 px-1"
      >
        {(
          [
            { id: 'dashboard', label: 'Dashboard', Icon: Home },
            { id: 'creator', label: 'Creator', Icon: PenSquare },
            { id: 'history', label: 'History', Icon: History },
            { id: 'profile', label: 'Profile', Icon: User },
          ] as const
        ).map(({ id, label, Icon }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-lg ${
                active ? 'text-blue-600 font-semibold' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span className="text-[11px] tracking-tight truncate max-w-[72px]">{label}</span>
            </button>
          );
        })}
      </nav>

      {/* Bottom-Left Floating Chat Dock & Bottom-Right Floating Alerts Bell Dock */}
      {activeUser && (
        <>
          <button
            type="button"
            onClick={() => {
              setChatOpen((prev) => {
                const next = !prev;
                if (next) {
                  setAlertsOpen(false);
                  setChatTarget(null);
                }
                return next;
              });
            }}
            aria-label={chatOpen ? 'Close Chat Box' : 'Open Chat Box'}
            className={`fixed left-4 bottom-20 md:left-6 md:bottom-6 z-40 min-h-[46px] px-4 py-2.5 rounded-full shadow-[0_8px_24px_rgba(15,23,42,0.16)] border inline-flex items-center gap-2 text-sm font-semibold active:scale-[0.98] whitespace-nowrap ${
              chatOpen
                ? 'bg-slate-900 text-white border-slate-800 hover:bg-slate-800'
                : 'bg-white text-slate-900 border-slate-200/90 hover:bg-slate-50'
            }`}
          >
            <MessageSquare className={`w-4 h-4 shrink-0 ${chatOpen ? 'text-blue-400' : 'text-blue-600'}`} />
            <span>Chat</span>
            {incomingChatReqCount > 0 && (
              <span className="font-mono text-xs font-bold tabular-nums text-blue-600">
                {incomingChatReqCount}
              </span>
            )}
          </button>

          {chatOpen && (
            <div className="fixed inset-x-3 top-18 bottom-36 md:inset-auto md:left-6 md:bottom-20 z-50 md:w-[760px] md:max-w-[calc(100vw-3rem)] md:h-[540px] md:max-h-[calc(100vh-7rem)]">
              <Suspense fallback={null}>
                <ChatView
                  key={chatTarget ? `${chatTarget.userId}-${chatTarget.sequence}` : 'default'}
                  activeUser={activeUser}
                  connections={connections}
                  groups={groups}
                  messages={messages}
                  api={api}
                  initialPeerId={chatTarget?.userId}
                  onAppendMessage={appendMessageIdempotent}
                  onRefresh={refreshAll}
                  onToast={showToast}
                  onClose={() => setChatOpen(false)}
                />
              </Suspense>
            </div>
          )}

          {/* Bottom-Right Floating Bell Icon & Expandable Alerts Box (Opposite Chat Box) */}
          <button
            type="button"
            onClick={() => {
              setAlertsOpen((prev) => {
                const next = !prev;
                if (next) setChatOpen(false);
                return next;
              });
            }}
            aria-label={alertsOpen ? 'Close Alerts Box' : 'Open Alerts Box'}
            className={`fixed right-4 bottom-20 md:right-6 md:bottom-6 z-40 min-h-[46px] min-w-[46px] px-3.5 py-2.5 rounded-full shadow-[0_8px_24px_rgba(15,23,42,0.16)] border inline-flex items-center justify-center gap-1.5 text-sm font-semibold active:scale-[0.98] whitespace-nowrap ${
              alertsOpen
                ? 'bg-slate-900 text-white border-slate-800 hover:bg-slate-800'
                : bellShouldBlink
                ? criticalCount > 0
                  ? 'alert-blink-critical bg-red-600 text-white border-red-700 hover:bg-red-700'
                  : 'alert-blink-normal bg-blue-600 text-white border-blue-700 hover:bg-blue-700'
                : 'bg-white text-slate-900 border-slate-200/90 hover:bg-slate-50'
            }`}
          >
            <Bell
              className={`w-4 h-4 shrink-0 ${
                alertsOpen || bellShouldBlink ? 'text-white' : 'text-slate-700'
              }`}
            />
            {totalUnread > 0 && (
              <span
                className={`font-mono text-xs font-bold tabular-nums ${
                  alertsOpen || bellShouldBlink ? 'text-white' : 'text-blue-600'
                }`}
              >
                {totalUnread}
              </span>
            )}
          </button>

          {alertsOpen && (
            <div className="fixed inset-x-3 top-18 bottom-36 md:inset-auto md:right-6 md:bottom-20 z-50 md:w-[700px] md:max-w-[calc(100vw-3rem)] md:h-[540px] md:max-h-[calc(100vh-7rem)]">
              <Suspense fallback={null}>
                <NotificationCenterView
                  notifications={notifications}
                  users={allUsers}
                  activeUser={activeUser}
                  reducedMotion={reducedMotion}
                  blinkingEnabled={blinkingEnabled}
                  api={api}
                  onOpenTask={openTaskSheet}
                  onOpenProfile={handleOpenProfile}
                  onRefresh={refreshAll}
                  onToast={showToast}
                  onClose={() => setAlertsOpen(false)}
                />
              </Suspense>
            </div>
          )}
        </>
      )}

      {/* Task Detail Sheet / Drawer */}
      {selectedTask && activeUser && (
        <Suspense fallback={null}>
          <TaskDetailSheet
            task={selectedTask}
            api={api}
            onClose={handleCloseTaskSheet}
          />
        </Suspense>
      )}

      {/* App Update Banner & Offline Connectivity Indicator */}
      <AppUpdateBanner onToast={showToast} />
      <OfflineIndicator />

      {/* Clean Centered Toast Feedback */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-50 max-w-md px-4 py-3 rounded-xl shadow-[0_12px_32px_rgba(15,23,42,0.22)] border text-sm font-medium ${
            toast.isError
              ? 'bg-red-950 text-white border-red-800'
              : 'bg-slate-900 text-white border-slate-800'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}
