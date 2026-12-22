import React, { useEffect, useState } from 'react';
import { Calendar, Clock, Lock, X } from 'lucide-react';
import { ActivityFeedItemDTO, TaskCommentDTO, TaskDTO } from '../shared/types';
import { ApiClient } from '../utils/apiClient';
import { getTaskDeadlineDisplay, taskHasRunningDeadline } from '../utils/formatTaskDeadline';
import { useSecondClock } from '../utils/useSecondClock';
import { TaskMetricLines } from './TaskMetricLines';

interface TaskDetailSheetProps {
  task: TaskDTO | null;
  api: ApiClient;
  onClose: () => void;
}

export const TaskDetailSheet: React.FC<TaskDetailSheetProps> = React.memo(
  ({ task, api, onClose }) => {
    const nowMs = useSecondClock(task ? taskHasRunningDeadline(task) : false);
    const [history, setHistory] = useState<ActivityFeedItemDTO[]>([]);
    const [historyLoading, setHistoryLoading] = useState(false);
    const [historyError, setHistoryError] = useState('');
    const [reloadHistory, setReloadHistory] = useState(0);
    const [previousMessagesOpen, setPreviousMessagesOpen] = useState(false);
    const [previousMessages, setPreviousMessages] = useState<TaskCommentDTO[]>([]);
    const [messagesLoading, setMessagesLoading] = useState(false);
    const [messagesError, setMessagesError] = useState('');
    const [reloadMessages, setReloadMessages] = useState(0);

    useEffect(() => {
      setPreviousMessagesOpen(false);
      setPreviousMessages([]);
      setMessagesError('');
    }, [task?.id]);

    useEffect(() => {
      if (!task || !previousMessagesOpen) return;
      let active = true;
      setMessagesLoading(true);
      setMessagesError('');
      api.request<{ comments: TaskCommentDTO[] }>(`/tasks/${encodeURIComponent(task.id)}/comments`)
        .then(({ comments }) => { if (active) setPreviousMessages(comments); })
        .catch((error: unknown) => {
          if (active) setMessagesError(error instanceof Error ? error.message : 'Unable to load previous messages.');
        })
        .finally(() => { if (active) setMessagesLoading(false); });
      return () => { active = false; };
    }, [api, task?.id, previousMessagesOpen, reloadMessages]);

    useEffect(() => {
      if (!task) return;
      let active = true;
      setHistory([]);
      setHistoryLoading(true);
      setHistoryError('');

      api
        .request<{ feed: ActivityFeedItemDTO[] }>(
          `/activity-feed?taskId=${encodeURIComponent(task.id)}`
        )
        .then(({ feed }) => {
          if (active) setHistory(feed);
        })
        .catch((error: unknown) => {
          if (!active) return;
          setHistoryError(error instanceof Error ? error.message : 'Unable to load task history.');
        })
        .finally(() => {
          if (active) setHistoryLoading(false);
        });

      return () => {
        active = false;
      };
    }, [api, task?.id, reloadHistory]);

    if (!task) return null;

    const deadlineDisplay = getTaskDeadlineDisplay(task, nowMs);
    const taskTypeLabel = task.task_type === 'GROUP' ? 'Group' : 'Individual';
    const statusText = task.status === 'SUBMITTED' ? 'Awaiting Review' : task.status.replace(/_/g, ' ');
    const statusTone =
      task.status === 'COMPLETED'
        ? 'text-emerald-700'
        : task.status === 'SUBMITTED'
        ? 'text-blue-700'
        : task.status === 'CANCELLED' || task.status === 'EXPIRED'
        ? 'text-red-700'
        : 'text-slate-600';

    return (
      <div className="fixed inset-0 z-50 flex items-end bg-slate-900/35 backdrop-blur-[2px] md:items-stretch md:justify-end">
        <div className="flex max-h-[92vh] w-full flex-col rounded-t-3xl bg-white shadow-2xl md:max-h-screen md:max-w-2xl md:rounded-none md:border-l md:border-slate-200/90">
          <div className="px-6 py-4 border-b border-slate-200/80 flex items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                <span className="font-semibold text-slate-700">{taskTypeLabel}</span>
                <span aria-hidden="true">·</span>
                <span>{task.category}</span>
                <span aria-hidden="true">·</span>
                <span className={`font-semibold ${statusTone}`}>{statusText}</span>
                {task.visibility === 'PRIVATE' && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1 text-slate-700">
                      <Lock className="h-3 w-3" /> Private
                    </span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span className="inline-flex flex-wrap items-center gap-x-1 font-mono text-[11px] tabular-nums">
                  <Calendar className="h-3 w-3 text-slate-400" />
                  <span>{deadlineDisplay.label}</span>
                  {deadlineDisplay.remaining && (
                    <>
                      <Clock className="h-3 w-3 text-slate-400" />
                      <span className={deadlineDisplay.remaining.startsWith('Overdue') ? 'font-bold text-red-600' : 'font-bold text-blue-700'}>
                        {deadlineDisplay.remaining}
                      </span>
                    </>
                  )}
                </span>
              </div>
              <h2 className="mt-1 text-lg font-bold tracking-tight text-slate-900 leading-snug">
                {task.title}
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close task history"
              className="flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-900"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="border-b border-slate-200/80 bg-slate-50/70 px-6 py-3.5">
            <TaskMetricLines
              task={task}
              maxPoints={Math.max(task.current_points, task.base_points, 1000)}
              compact
            />
          </div>

          <main className="flex-1 space-y-3 overflow-y-auto p-4 sm:p-6">
            <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">Task History</h3>
                <span className="text-xs font-mono text-slate-500">
                  {history.length} event{history.length === 1 ? '' : 's'}
                </span>
              </div>
              <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
                {historyLoading ? (
                  <p className="p-4 text-sm text-slate-500">Loading task history…</p>
                ) : historyError ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 p-4" role="alert">
                    <p className="text-sm text-red-700">{historyError}</p>
                    <button
                      type="button"
                      onClick={() => setReloadHistory((value) => value + 1)}
                      className="min-h-[36px] rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Retry
                    </button>
                  </div>
                ) : history.length === 0 ? (
                  <p className="p-4 text-sm text-slate-500">No task history yet.</p>
                ) : (
                  history.map((event) => (
                    <div key={event.id} className="flex items-start justify-between gap-3 p-3.5">
                      <div className="min-w-0">
                        <div className="text-xs text-slate-500">
                          {event.actor_name || 'System'} · {event.event_type}
                        </div>
                        <div className="mt-0.5 text-sm font-medium text-slate-900">
                          {event.summary}
                        </div>
                      </div>
                      <time
                        className="shrink-0 text-xs tabular-nums text-slate-500"
                        dateTime={event.created_at}
                      >
                        {new Date(event.created_at).toLocaleString()}
                      </time>
                    </div>
                  ))
                )}
              </div>
            </section>
            <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
              <button
                type="button"
                aria-expanded={previousMessagesOpen}
                onClick={() => setPreviousMessagesOpen((open) => !open)}
                className="text-sm font-semibold text-slate-900"
              >
                Previous task messages
              </button>
              {previousMessagesOpen && (
                <div className="mt-3 space-y-2">
                  {messagesLoading ? (
                    <p className="text-sm text-slate-600">Loading previous messages...</p>
                  ) : messagesError ? (
                    <div role="alert" className="flex items-center gap-2 text-sm text-red-700">
                      <span>{messagesError}</span>
                      <button type="button" className="font-semibold underline" onClick={() => setReloadMessages((value) => value + 1)}>Retry</button>
                    </div>
                  ) : previousMessages.length === 0 ? (
                    <p className="text-sm text-slate-600">No previous task messages.</p>
                  ) : previousMessages.map((message) => (
                    <div key={message.id} className="rounded-lg border border-slate-200 p-3">
                      <div className="flex flex-wrap justify-between gap-2 text-xs text-slate-600">
                        <span>
                          <strong className="text-slate-900">{message.author_name || 'User'}</strong>
                          {message.recipient_name && <> → {message.recipient_name}</>}
                        </span>
                        <time dateTime={message.created_at}>{new Date(message.created_at).toLocaleString()}</time>
                      </div>
                      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-800">{message.body}</p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </main>
        </div>
      </div>
    );
  }
);

TaskDetailSheet.displayName = 'TaskDetailSheet';
