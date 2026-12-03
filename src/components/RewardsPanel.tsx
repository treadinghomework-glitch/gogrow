import React, { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowRightLeft,
  ArrowUpRight,
  Banknote,
  Calendar,
  Check,
  CheckCircle2,
  Coins,
  Receipt,
  Send,
  X,
  XCircle,
} from 'lucide-react';
import {
  CashRewardRequestDTO,
  PointsLedgerDTO,
  UserProfile,
} from '../shared/types';
import { ApiClient } from '../utils/apiClient';

interface RewardsPanelProps {
  activeUser: UserProfile;
  orgUsers: UserProfile[];
  ledger: PointsLedgerDTO[];
  cashRewardRequests: CashRewardRequestDTO[];
  api: ApiClient;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, isError?: boolean) => void;
}

type RewardsTab = 'ledger' | 'transfer' | 'cash' | 'paid';
type LedgerFilter = 'ALL' | 'EARNING' | 'EXPENDITURE';

function formatDated(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getLedgerTypeLabel(entry: PointsLedgerDTO): string {
  switch (entry.event_type) {
    case 'POINTS_CREDITED':
      return 'Task Earned';
    case 'TASK_POINTS_SPENT':
      return 'Task Expenditure';
    case 'POINTS_TRANSFER_IN':
      return 'Transfer Received';
    case 'POINTS_TRANSFER_OUT':
      return 'Transfer Sent';
    case 'BONUS_ADDED':
      return 'Bonus Earned';
    case 'PENALTY_APPLIED':
      return 'Penalty';
    default:
      return entry.delta >= 0 ? 'Earning' : 'Expenditure';
  }
}

export const RewardsPanel: React.FC<RewardsPanelProps> = React.memo(({
  activeUser,
  orgUsers,
  ledger,
  cashRewardRequests,
  api,
  onRefresh,
  onToast,
}) => {
  const [activeTab, setActiveTab] = useState<RewardsTab>('ledger');
  const [ledgerFilter, setLedgerFilter] = useState<LedgerFilter>('ALL');

  // Transfer Form State
  const [transferRecipientId, setTransferRecipientId] = useState('');
  const [transferPoints, setTransferPoints] = useState('');
  const [transferNote, setTransferNote] = useState('');
  const [transferring, setTransferring] = useState(false);

  // Cash Reward Request Form State
  const [cashRecipientId, setCashRecipientId] = useState('');
  const [cashPoints, setCashPoints] = useState('');
  const [cashNote, setCashNote] = useState('');
  const [sendingCashReq, setSendingCashReq] = useState(false);
  const [respondingId, setRespondingId] = useState<string | null>(null);
  const [responseNotes, setResponseNotes] = useState<Record<string, string>>({});

  const selectableUsers = useMemo(
    () => orgUsers.filter((u) => u.id !== activeUser.id),
    [orgUsers, activeUser.id]
  );

  // Strictly exclude any collapsed cash rewards from Earnings & Expenditure
  const earningsExpenditureRows = useMemo(
    () => ledger.filter((entry) => entry.event_type !== 'CASH_REWARD_COLLAPSED'),
    [ledger]
  );

  const filteredLedger = useMemo(() => {
    if (ledgerFilter === 'EARNING') {
      return earningsExpenditureRows.filter((e) => e.delta > 0);
    }
    if (ledgerFilter === 'EXPENDITURE') {
      return earningsExpenditureRows.filter((e) => e.delta < 0);
    }
    return earningsExpenditureRows;
  }, [earningsExpenditureRows, ledgerFilter]);

  const totalEarned = useMemo(
    () => earningsExpenditureRows.filter((e) => e.delta > 0).reduce((s, e) => s + e.delta, 0),
    [earningsExpenditureRows]
  );

  const totalExpenditure = useMemo(
    () =>
      earningsExpenditureRows
        .filter((e) => e.delta < 0)
        .reduce((s, e) => s + Math.abs(e.delta), 0),
    [earningsExpenditureRows]
  );

  const incomingPendingCash = useMemo(
    () =>
      cashRewardRequests.filter(
        (r) => r.recipient_id === activeUser.id && r.status === 'PENDING'
      ),
    [cashRewardRequests, activeUser.id]
  );

  const outgoingPendingCash = useMemo(
    () =>
      cashRewardRequests.filter(
        (r) => r.requester_id === activeUser.id && r.status === 'PENDING'
      ),
    [cashRewardRequests, activeUser.id]
  );

  const deniedCashRequests = useMemo(
    () => cashRewardRequests.filter((r) => r.status === 'DENIED'),
    [cashRewardRequests]
  );

  // Paid page shows ONLY accepted (collapsed) cash reward records on date
  const paidRecords = useMemo(
    () => cashRewardRequests.filter((r) => r.status === 'ACCEPTED'),
    [cashRewardRequests]
  );

  const totalCollapsedPaidPoints = useMemo(
    () => paidRecords.reduce((sum, r) => sum + r.points, 0),
    [paidRecords]
  );

  const reservedPendingPoints = useMemo(
    () => outgoingPendingCash.reduce((sum, r) => sum + r.points, 0),
    [outgoingPendingCash]
  );

  const availablePoints = Math.max(0, activeUser.points_balance - reservedPendingPoints);

  const handleTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const pts = Math.floor(Number(transferPoints));
    if (!transferRecipientId) {
      onToast('Please select a user to transfer points to.', true);
      return;
    }
    if (!Number.isFinite(pts) || pts < 1) {
      onToast('Enter at least 1 point to transfer.', true);
      return;
    }
    if (pts > availablePoints) {
      onToast(`Insufficient available points (${availablePoints} pts available).`, true);
      return;
    }

    setTransferring(true);
    try {
      await api.request('/rewards/transfer', {
        method: 'POST',
        body: JSON.stringify({
          recipient_id: transferRecipientId,
          points: pts,
          note: transferNote.trim(),
        }),
      });
      const recipient = selectableUsers.find((u) => u.id === transferRecipientId);
      onToast(
        `Transferred ${pts.toLocaleString()} pts to ${recipient?.name || 'user'}.`
      );
      setTransferRecipientId('');
      setTransferPoints('');
      setTransferNote('');
      await onRefresh();
      setActiveTab('ledger');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to transfer points', true);
    } finally {
      setTransferring(false);
    }
  };

  const handleSendCashRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    const pts = Math.floor(Number(cashPoints));
    if (!cashRecipientId) {
      onToast('Please select a user for this cash reward request.', true);
      return;
    }
    if (!Number.isFinite(pts) || pts < 1) {
      onToast('Enter at least 1 point for the cash reward request.', true);
      return;
    }
    if (pts > availablePoints) {
      onToast(`Insufficient available points (${availablePoints} pts available).`, true);
      return;
    }

    setSendingCashReq(true);
    try {
      await api.request('/rewards/cash-requests', {
        method: 'POST',
        body: JSON.stringify({
          recipient_id: cashRecipientId,
          points: pts,
          note: cashNote.trim(),
        }),
      });
      const recipient = selectableUsers.find((u) => u.id === cashRecipientId);
      onToast(
        `Cash reward request for ${pts.toLocaleString()} pts sent to ${recipient?.name || 'user'}.`
      );
      setCashRecipientId('');
      setCashPoints('');
      setCashNote('');
      await onRefresh();
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Unable to send cash reward request',
        true
      );
    } finally {
      setSendingCashReq(false);
    }
  };

  const handleRespondCashRequest = async (
    requestId: string,
    decision: 'ACCEPT' | 'DENY'
  ) => {
    setRespondingId(requestId);
    try {
      const res = await api.request<{
        ok: boolean;
        decision: 'ACCEPT' | 'DENY';
        collapsedPoints: number;
      }>(`/rewards/cash-requests/${encodeURIComponent(requestId)}/respond`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          response_note: (responseNotes[requestId] || '').trim(),
        }),
      });

      if (res.decision === 'ACCEPT') {
        onToast(
          `Cash reward accepted — ${res.collapsedPoints.toLocaleString()} pts collapsed and recorded on the Paid page.`
        );
        setActiveTab('paid');
      } else {
        onToast('Cash reward request declined. Points remain unchanged.');
      }
      setResponseNotes((prev) => {
        const next = { ...prev };
        delete next[requestId];
        return next;
      });
      await onRefresh();
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Unable to respond to cash reward request',
        true
      );
    } finally {
      setRespondingId(null);
    }
  };

  const handleCancelCashRequest = async (requestId: string) => {
    setRespondingId(requestId);
    try {
      await api.request(`/rewards/cash-requests/${encodeURIComponent(requestId)}`, {
        method: 'DELETE',
      });
      onToast('Pending cash reward request cancelled.');
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to cancel request', true);
    } finally {
      setRespondingId(null);
    }
  };

  return (
    <section className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden">
      {/* Rewards Panel Header & KPI Strip */}
      <div className="p-5 border-b border-slate-200/80 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold tracking-tight text-slate-900 flex items-center gap-2">
              <Coins className="w-4 h-4 text-blue-600 shrink-0" />
              <span>Rewards Panel</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Track dated task earnings &amp; expenditures, transfer points to users, or settle cash rewards into the Paid record.
            </p>
          </div>
          {incomingPendingCash.length > 0 && (
            <button
              type="button"
              onClick={() => setActiveTab('cash')}
              className="self-start sm:self-auto min-h-[36px] px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-300/80 text-amber-900 text-xs font-semibold hover:bg-amber-100 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Banknote className="w-3.5 h-3.5 text-amber-700" />
              <span>
                {incomingPendingCash.length} Incoming Cash{' '}
                {incomingPendingCash.length === 1 ? 'Request' : 'Requests'}
              </span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-200/80 rounded-xl border border-slate-200/80 bg-slate-50/50 overflow-hidden">
          <div className="px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Current Balance
            </div>
            <div className="mt-0.5 font-mono text-lg font-bold text-slate-900 tabular-nums">
              {activeUser.points_balance.toLocaleString()} pts
            </div>
            {reservedPendingPoints > 0 && (
              <div className="text-[11px] text-amber-700 font-medium mt-0.5 tabular-nums">
                {availablePoints.toLocaleString()} pts available · {reservedPendingPoints.toLocaleString()} pending cash
              </div>
            )}
          </div>

          <div className="px-4 py-3 bg-white">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Total Earnings
            </div>
            <div className="mt-0.5 font-mono text-lg font-bold text-emerald-700 tabular-nums">
              +{totalEarned.toLocaleString()} pts
            </div>
          </div>

          <div className="px-4 py-3 bg-white">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Total Expenditure
            </div>
            <div className="mt-0.5 font-mono text-lg font-bold text-rose-700 tabular-nums">
              -{totalExpenditure.toLocaleString()} pts
            </div>
          </div>
        </div>

        {/* Sub-navigation Tabs */}
        <div className="flex flex-wrap gap-2 pt-1">
          {(
            [
              {
                id: 'ledger',
                label: 'Earnings & Expenditure',
                Icon: Receipt,
                count: earningsExpenditureRows.length,
              },
              {
                id: 'transfer',
                label: 'Transfer',
                Icon: ArrowRightLeft,
                count: 0,
              },
              {
                id: 'cash',
                label: 'Cash Rewards',
                Icon: Banknote,
                count: incomingPendingCash.length,
              },
              {
                id: 'paid',
                label: 'Paid',
                Icon: CheckCircle2,
                count: paidRecords.length,
              },
            ] as const
          ).map(({ id, label, Icon, count }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`min-h-[40px] px-3.5 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap border ${
                  active
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{label}</span>
                {count > 0 && (
                  <span
                    className={`font-mono text-[11px] tabular-nums ${
                      active
                        ? 'text-blue-100'
                        : id === 'cash'
                        ? 'text-amber-700 font-bold'
                        : 'text-slate-500'
                    }`}
                  >
                    ({count})
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Tab 1: Earnings & Expenditure (Dated Task & Transfer Ledger — Excludes Cash Paid) */}
      {activeTab === 'ledger' && (
        <div className="p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {(
                [
                  { id: 'ALL', label: 'All Dated' },
                  { id: 'EARNING', label: 'Earnings' },
                  { id: 'EXPENDITURE', label: 'Expenditure' },
                ] as const
              ).map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setLedgerFilter(id)}
                  className={`min-h-[34px] px-3 py-1 rounded-md text-xs font-semibold border transition-colors ${
                    ledgerFilter === id
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="text-[11px] text-slate-500">
              Accepted cash rewards collapse coins and appear only on the Paid tab.
            </span>
          </div>

          {filteredLedger.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-xl">
              No earnings or expenditure records yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
              {filteredLedger.map((entry) => {
                const isEarning = entry.delta >= 0;
                return (
                  <div
                    key={entry.id}
                    className="px-4 py-3 bg-white hover:bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <div
                        className={`mt-0.5 w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                          isEarning
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-rose-50 text-rose-700'
                        }`}
                      >
                        {isEarning ? (
                          <ArrowDownLeft className="w-4 h-4" />
                        ) : (
                          <ArrowUpRight className="w-4 h-4" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="text-sm font-semibold text-slate-900 break-words">
                            {entry.reason}
                          </span>
                          <span className="text-[11px] font-medium text-slate-500">
                            · {getLedgerTypeLabel(entry)}
                          </span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
                          <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                            <Calendar className="w-3 h-3 text-slate-400" />
                            {formatDated(entry.created_at)}
                          </span>
                          {entry.task_title && (
                            <span className="truncate max-w-[260px]">
                              Task: <strong className="font-medium text-slate-700">{entry.task_title}</strong>
                            </span>
                          )}
                          {entry.actor_name && (
                            <span>
                              User: <strong className="font-medium text-slate-700">{entry.actor_name}</strong>
                              {entry.actor_user_code && (
                                <span className="font-mono text-blue-700 ml-1">
                                  @{entry.actor_user_code}
                                </span>
                              )}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="sm:text-right shrink-0 pl-11 sm:pl-0">
                      <div
                        className={`font-mono text-sm font-bold tabular-nums ${
                          isEarning ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {isEarning ? '+' : ''}
                        {entry.delta.toLocaleString()} pts
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                        Bal: {entry.balance_after.toLocaleString()} pts
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Transfer Points to Another User */}
      {activeTab === 'transfer' && (
        <form onSubmit={handleTransferSubmit} className="p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Transfer Points to User</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Send points directly from your balance to another user. Recorded on date in both users&apos; Earnings &amp; Expenditure ledger.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Select User *
              </label>
              <select
                required
                value={transferRecipientId}
                onChange={(e) => setTransferRecipientId(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm bg-white"
              >
                <option value="">Choose a user...</option>
                {selectableUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} (@{u.user_code})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Points to Transfer * (Available: {availablePoints.toLocaleString()} pts)
              </label>
              <input
                required
                type="number"
                min={1}
                max={availablePoints || undefined}
                step={1}
                value={transferPoints}
                onChange={(e) => setTransferPoints(e.target.value)}
                placeholder="e.g., 100"
                className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm font-mono tabular-nums"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Note (optional)
            </label>
            <input
              type="text"
              maxLength={240}
              value={transferNote}
              onChange={(e) => setTransferNote(e.target.value)}
              placeholder="e.g., Shared bonus for shift handoff"
              className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm"
            />
          </div>

          <div className="flex items-center justify-end">
            <button
              type="submit"
              disabled={transferring || availablePoints < 1 || !transferRecipientId || !transferPoints}
              className="min-h-[44px] px-5 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-2 whitespace-nowrap"
            >
              <ArrowRightLeft className="w-4 h-4" />
              <span>{transferring ? 'Transferring...' : 'Transfer Points'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Tab 3: Cash Rewards (Send Request + Accept / Deny Incoming Requests) */}
      {activeTab === 'cash' && (
        <div className="p-5 space-y-6">
          {/* Incoming Cash Reward Requests requiring Accept or Deny */}
          {incomingPendingCash.length > 0 && (
            <div className="space-y-3">
              <h3 className="text-sm font-bold text-slate-900">
                Incoming Cash Reward Requests ({incomingPendingCash.length})
              </h3>
              <div className="space-y-3">
                {incomingPendingCash.map((req) => (
                  <div
                    key={req.id}
                    className="rounded-xl border border-amber-300 bg-amber-50/40 p-4 space-y-3"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-slate-900">
                          {req.requester_name}{' '}
                          <span className="font-mono text-xs font-semibold text-blue-700">
                            @{req.requester_user_code}
                          </span>
                        </div>
                        <div className="text-xs text-slate-600 mt-0.5 flex flex-wrap items-center gap-x-2">
                          <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                            <Calendar className="w-3 h-3 text-slate-400" />
                            {formatDated(req.created_at)}
                          </span>
                          {req.note && <span>· Note: &ldquo;{req.note}&rdquo;</span>}
                        </div>
                      </div>
                      <div className="font-mono text-base font-bold text-slate-900 tabular-nums shrink-0">
                        {req.points.toLocaleString()} pts
                      </div>
                    </div>

                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                      <input
                        type="text"
                        maxLength={240}
                        value={responseNotes[req.id] || ''}
                        onChange={(e) =>
                          setResponseNotes((prev) => ({ ...prev, [req.id]: e.target.value }))
                        }
                        placeholder="Optional payment reference or decline reason..."
                        className="flex-1 min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-xs"
                      />
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={respondingId === req.id}
                          onClick={() => handleRespondCashRequest(req.id, 'ACCEPT')}
                          className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Accept &amp; Collapse Coins</span>
                        </button>
                        <button
                          type="button"
                          disabled={respondingId === req.id}
                          onClick={() => handleRespondCashRequest(req.id, 'DENY')}
                          className="min-h-[40px] px-3.5 py-1.5 rounded-lg border border-red-200 bg-white text-red-700 text-xs font-semibold hover:bg-red-50 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>Deny</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Send Cash Reward Request Form */}
          <form
            onSubmit={handleSendCashRequest}
            className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 space-y-4"
          >
            <div>
              <h3 className="text-sm font-bold text-slate-900">Send Cash Reward Request</h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Select a user and points to request cash settlement. When the selected user accepts, those coins collapse out of balance and are recorded exclusively on the <strong>Paid</strong> page (not in Earnings &amp; Expenditure).
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Select User *
                </label>
                <select
                  required
                  value={cashRecipientId}
                  onChange={(e) => setCashRecipientId(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm bg-white"
                >
                  <option value="">Choose a user...</option>
                  {selectableUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} (@{u.user_code})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Cash Points * (Available: {availablePoints.toLocaleString()} pts)
                </label>
                <input
                  required
                  type="number"
                  min={1}
                  max={availablePoints || undefined}
                  step={1}
                  value={cashPoints}
                  onChange={(e) => setCashPoints(e.target.value)}
                  placeholder="e.g., 250"
                  className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm font-mono tabular-nums bg-white"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Cash Payment Note (optional)
              </label>
              <input
                type="text"
                maxLength={240}
                value={cashNote}
                onChange={(e) => setCashNote(e.target.value)}
                placeholder="e.g., Cash payout for completed sprint points"
                className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm bg-white"
              />
            </div>

            <div className="flex items-center justify-end">
              <button
                type="submit"
                disabled={sendingCashReq || availablePoints < 1 || !cashRecipientId || !cashPoints}
                className="min-h-[44px] px-5 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-2 whitespace-nowrap"
              >
                <Send className="w-4 h-4" />
                <span>{sendingCashReq ? 'Sending...' : 'Send Cash Request'}</span>
              </button>
            </div>
          </form>

          {/* Outgoing Pending & Declined Cash Requests */}
          {(outgoingPendingCash.length > 0 || deniedCashRequests.length > 0) && (
            <div className="space-y-3">
              <h3 className="text-sm font-bold text-slate-900">
                Pending &amp; Declined Cash Requests
              </h3>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                {[...outgoingPendingCash, ...deniedCashRequests].map((req) => {
                  const isSender = req.requester_id === activeUser.id;
                  return (
                    <div
                      key={req.id}
                      className="px-4 py-3 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900">
                          {isSender ? (
                            <>
                              To {req.recipient_name}{' '}
                              <span className="font-mono text-xs text-blue-700">
                                @{req.recipient_user_code}
                              </span>
                            </>
                          ) : (
                            <>
                              From {req.requester_name}{' '}
                              <span className="font-mono text-xs text-blue-700">
                                @{req.requester_user_code}
                              </span>
                            </>
                          )}
                          <span
                            className={`ml-2 text-xs font-semibold ${
                              req.status === 'PENDING' ? 'text-amber-700' : 'text-red-700'
                            }`}
                          >
                            · {req.status === 'PENDING' ? 'Awaiting Response' : 'Denied'}
                          </span>
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2">
                          <span className="font-mono tabular-nums">
                            {formatDated(req.responded_at || req.created_at)}
                          </span>
                          {req.note && <span>· {req.note}</span>}
                          {req.response_note && (
                            <span className="text-slate-600">· Reply: {req.response_note}</span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                          {req.points.toLocaleString()} pts
                        </span>
                        {req.status === 'PENDING' && isSender && (
                          <button
                            type="button"
                            disabled={respondingId === req.id}
                            onClick={() => handleCancelCashRequest(req.id)}
                            className="min-h-[34px] px-2.5 py-1 rounded-md border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1"
                          >
                            <XCircle className="w-3.5 h-3.5 text-slate-500" />
                            <span>Cancel</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 4: Paid Page (ONLY Accepted / Collapsed Cash Reward Records on Date) */}
      {activeTab === 'paid' && (
        <div className="p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Paid Cash Rewards Record
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Collapsed coins settled via accepted cash reward requests on date. Excluded from Earnings &amp; Expenditure.
              </p>
            </div>
            <div className="sm:text-right">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Total Paid ({paidRecords.length})
              </div>
              <div className="font-mono text-base font-bold text-slate-900 tabular-nums">
                {totalCollapsedPaidPoints.toLocaleString()} pts collapsed
              </div>
            </div>
          </div>

          {paidRecords.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-xl">
              No paid cash reward records yet. Accepted cash reward requests appear here once coins are collapsed.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
              {paidRecords.map((rec) => {
                const isRequester = rec.requester_id === activeUser.id;
                return (
                  <div
                    key={rec.id}
                    className="px-4 py-3.5 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="mt-0.5 w-8 h-8 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0">
                        <Banknote className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900">
                          {isRequester ? (
                            <>
                              Paid via {rec.recipient_name}{' '}
                              <span className="font-mono text-xs text-blue-700">
                                @{rec.recipient_user_code}
                              </span>
                            </>
                          ) : (
                            <>
                              Paid to {rec.requester_name}{' '}
                              <span className="font-mono text-xs text-blue-700">
                                @{rec.requester_user_code}
                              </span>
                            </>
                          )}
                          <span className="ml-2 text-xs font-semibold text-emerald-700">
                            · Paid (Coins Collapsed)
                          </span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
                          <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                            <Calendar className="w-3 h-3 text-slate-400" />
                            Paid on {formatDated(rec.responded_at || rec.created_at)}
                          </span>
                          {rec.note && <span>· Note: {rec.note}</span>}
                          {rec.response_note && <span>· Ref: {rec.response_note}</span>}
                        </div>
                      </div>
                    </div>

                    <div className="sm:text-right shrink-0 pl-11 sm:pl-0">
                      <div className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                        {rec.points.toLocaleString()} pts
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Coins Collapsed
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
});
