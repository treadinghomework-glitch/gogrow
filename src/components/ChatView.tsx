import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  MessageSquare,
  Search,
  Send,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  GroupDTO,
  MessageDTO,
  UserConnectionDTO,
  UserLookupResultDTO,
  UserProfile,
} from '../shared/types';
import { ApiClient } from '../utils/apiClient';

interface ChatViewProps {
  activeUser: UserProfile;
  connections: UserConnectionDTO[];
  groups: GroupDTO[];
  messages: MessageDTO[];
  api: ApiClient;
  initialPeerId?: string;
  onAppendMessage: (msg: MessageDTO) => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, isError?: boolean) => void;
  onClose?: () => void;
}

type ChatUser = Pick<
  UserConnectionDTO['other_user'],
  'id' | 'user_code' | 'name' | 'role' | 'avatar_initials'
>;

type SelectedChat =
  | { type: 'INDIVIDUAL'; user: ChatUser }
  | { type: 'GROUP'; group: GroupDTO };

function formatMessageTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export const ChatView: React.FC<ChatViewProps> = React.memo(
  ({
    activeUser,
    connections,
    groups,
    messages,
    api,
    initialPeerId,
    onAppendMessage,
    onRefresh,
    onToast,
    onClose,
  }) => {
    const [searchQuery, setSearchQuery] = useState('');
    const [lookupResults, setLookupResults] = useState<UserLookupResultDTO[]>([]);
    const [searching, setSearching] = useState(false);
    const [busyConnId, setBusyConnId] = useState<string | null>(null);

    const [selectedChat, setSelectedChat] = useState<SelectedChat | null>(() => {
      const peer = connections.find((connection) =>
        connection.status === 'ACCEPTED' && connection.other_user.id === initialPeerId
      )?.other_user;
      return peer ? { type: 'INDIVIDUAL', user: peer } : null;
    });
    const [mobilePanel, setMobilePanel] = useState<'list' | 'thread'>(initialPeerId ? 'thread' : 'list');
    const [draft, setDraft] = useState('');
    const [sending, setSending] = useState(false);

    const messagesEndRef = useRef<HTMLDivElement | null>(null);

    const addedPersons = useMemo(
      () =>
        connections
          .filter((c) => c.status === 'ACCEPTED')
          .map((c) => c.other_user),
      [connections]
    );

    const incomingRequests = useMemo(
      () => connections.filter((c) => c.status === 'PENDING' && c.direction === 'INCOMING'),
      [connections]
    );

    const outgoingRequests = useMemo(
      () => connections.filter((c) => c.status === 'PENDING' && c.direction === 'OUTGOING'),
      [connections]
    );

    // Keep selected chat valid when switching active user or refreshing connections
    useEffect(() => {
      if (selectedChat?.type === 'INDIVIDUAL') {
        const stillAdded = addedPersons.find((u) => u.id === selectedChat.user.id);
        if (!stillAdded) {
          setSelectedChat(addedPersons[0] ? { type: 'INDIVIDUAL', user: addedPersons[0] } : null);
        }
      } else if (selectedChat?.type === 'GROUP') {
        const stillMember = groups.find((g) => g.id === selectedChat.group.id);
        if (!stillMember) {
          setSelectedChat(addedPersons[0] ? { type: 'INDIVIDUAL', user: addedPersons[0] } : null);
        }
      } else if (!selectedChat && addedPersons.length > 0) {
        setSelectedChat({ type: 'INDIVIDUAL', user: addedPersons[0] });
      }
    }, [addedPersons, groups, selectedChat]);

    // Debounced live profile search for adding users into Chat Box
    useEffect(() => {
      const q = searchQuery.trim();
      if (q.length < 2) {
        setLookupResults([]);
        setSearching(false);
        return;
      }
      let cancelled = false;
      setSearching(true);
      const timer = setTimeout(async () => {
        try {
          const res = await api.request<{ users: UserLookupResultDTO[] }>(
            `/users/lookup?q=${encodeURIComponent(q)}`
          );
          if (!cancelled) {
            setLookupResults(res.users);
          }
        } catch {
          if (!cancelled) setLookupResults([]);
        } finally {
          if (!cancelled) setSearching(false);
        }
      }, 220);

      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }, [searchQuery, api, connections]);

    // Latest message preview map per peer user ID and per group ID
    const { lastDirectByPeer, lastGroupById } = useMemo(() => {
      const direct = new Map<string, MessageDTO>();
      const grp = new Map<string, MessageDTO>();
      for (const m of messages) {
        if (m.scope_type === 'INDIVIDUAL') {
          const peerId = m.sender_id === activeUser.id ? m.recipient_id : m.sender_id;
          if (peerId) direct.set(peerId, m);
        } else if (m.scope_type === 'GROUP') {
          grp.set(m.scope_id, m);
        }
      }
      return { lastDirectByPeer: direct, lastGroupById: grp };
    }, [messages, activeUser.id]);

    // Active conversation thread
    const activeMessages = useMemo(() => {
      if (!selectedChat) return [];
      if (selectedChat.type === 'INDIVIDUAL') {
        const peerId = selectedChat.user.id;
        return messages.filter(
          (m) =>
            m.scope_type === 'INDIVIDUAL' &&
            ((m.sender_id === activeUser.id && m.recipient_id === peerId) ||
              (m.sender_id === peerId && m.recipient_id === activeUser.id))
        );
      }
      const gid = selectedChat.group.id;
      return messages.filter((m) => m.scope_type === 'GROUP' && m.scope_id === gid);
    }, [messages, selectedChat, activeUser.id]);

    useEffect(() => {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [activeMessages.length, selectedChat, mobilePanel]);

    const openConversation = (next: SelectedChat) => {
      setSelectedChat(next);
      setMobilePanel('thread');
    };

    const handleSendAddRequest = async (target: UserLookupResultDTO) => {
      setBusyConnId(target.id);
      try {
        await api.request('/connections/request', {
          method: 'POST',
          body: JSON.stringify({ targetUserId: target.user_code || target.id }),
        });
        onToast(`Chat add request sent to ${target.name} (@${target.user_code})`);
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to send add request', true);
      } finally {
        setBusyConnId(null);
      }
    };

    const handleRespondRequest = async (
      connId: string,
      action: 'ACCEPT' | 'REJECT',
      userToOpen?: ChatUser
    ) => {
      setBusyConnId(connId);
      try {
        await api.request(`/connections/${connId}/respond`, {
          method: 'POST',
          body: JSON.stringify({ action }),
        });
        onToast(
          action === 'ACCEPT'
            ? `${userToOpen ? userToOpen.name : 'User'} added to your Chat Box`
            : 'Request declined'
        );
        await onRefresh();
        if (action === 'ACCEPT' && userToOpen) {
          openConversation({ type: 'INDIVIDUAL', user: userToOpen });
          setSearchQuery('');
        }
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to update request', true);
      } finally {
        setBusyConnId(null);
      }
    };

    const handleSendMessage = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!selectedChat) return;
      const clean = draft.trim();
      if (!clean) return;

      setSending(true);
      try {
        const payload =
          selectedChat.type === 'INDIVIDUAL'
            ? {
                scope_type: 'INDIVIDUAL' as const,
                scope_id: [activeUser.id, selectedChat.user.id].sort().join(':'),
                recipient_id: selectedChat.user.id,
                body: clean,
              }
            : {
                scope_type: 'GROUP' as const,
                scope_id: selectedChat.group.id,
                recipient_id: null,
                body: clean,
              };

        const res = await api.request<{ id: string; message?: MessageDTO }>('/messages', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setDraft('');
        if (res.message) {
          onAppendMessage(res.message);
        } else {
          await onRefresh();
        }
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Failed to send message', true);
      } finally {
        setSending(false);
      }
    };

    return (
      <div className="h-full flex flex-col bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden">
        {/* Top Bar of Floating Chat Box */}
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-3 bg-white shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <MessageSquare className="w-4 h-4 text-blue-600 shrink-0" />
            <h2 className="text-sm font-bold text-slate-900 truncate">Chat Box</h2>
            <span className="text-xs font-mono text-slate-500 tabular-nums shrink-0">
              · {addedPersons.length} added
            </span>
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Chat Box"
              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Body: Left Added Persons + Search Profile | Right Conversation Thread */}
        <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-12">
          {/* Left Panel: Search Profile & Add + Already Added Persons */}
          <div
            className={`md:col-span-5 md:border-r border-slate-200 flex flex-col min-h-0 ${
              mobilePanel === 'thread' ? 'hidden md:flex' : 'flex'
            }`}
          >
            {/* Search Profile to Add in Chat Box */}
            <div className="p-3.5 border-b border-slate-200 space-y-2.5 shrink-0">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search profile by name or @user_id..."
                  className="w-full min-h-[40px] pl-9 pr-8 rounded-lg border border-slate-300 text-xs sm:text-sm focus:outline-none focus:border-blue-500"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear profile search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Search Profile Lookup Results */}
              {searchQuery.trim().length >= 2 && (
                <div className="rounded-lg border border-slate-200 divide-y divide-slate-100 bg-slate-50/60 max-h-48 overflow-y-auto">
                  {searching ? (
                    <div className="p-2.5 text-xs text-slate-500">Searching profiles...</div>
                  ) : lookupResults.length === 0 ? (
                    <div className="p-2.5 text-xs text-slate-500">
                      No matching profile found for "{searchQuery.trim()}".
                    </div>
                  ) : (
                    lookupResults.map((u) => {
                      const isAccepted = u.connection_status === 'ACCEPTED';
                      const isIncoming = u.connection_status === 'PENDING_INCOMING';
                      const isOutgoing = u.connection_status === 'PENDING_OUTGOING';

                      return (
                        <div
                          key={u.id}
                          className="p-2.5 flex items-center justify-between gap-2 bg-white"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-900 truncate">
                              {u.name}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate">
                              <span className="font-mono text-blue-700">@{u.user_code}</span>
                            </div>
                          </div>

                          {isAccepted ? (
                            <button
                              type="button"
                              onClick={() => {
                                openConversation({ type: 'INDIVIDUAL', user: u });
                                setSearchQuery('');
                              }}
                              className="min-h-[34px] px-2.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                            >
                              <MessageSquare className="w-3 h-3" />
                              Chat
                            </button>
                          ) : isIncoming && u.connection_id ? (
                            <button
                              type="button"
                              disabled={busyConnId === u.connection_id}
                              onClick={() =>
                                handleRespondRequest(u.connection_id!, 'ACCEPT', u)
                              }
                              className="min-h-[34px] px-2.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 inline-flex items-center gap-1 whitespace-nowrap shrink-0 disabled:opacity-50"
                            >
                              <Check className="w-3 h-3" />
                              Accept
                            </button>
                          ) : isOutgoing ? (
                            <span className="text-[11px] font-semibold text-amber-700 whitespace-nowrap shrink-0">
                              Requested
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={busyConnId === u.id}
                              onClick={() => handleSendAddRequest(u)}
                              className="min-h-[34px] px-2.5 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 text-xs font-semibold hover:bg-blue-100 inline-flex items-center gap-1 whitespace-nowrap shrink-0 disabled:opacity-50"
                            >
                              <UserPlus className="w-3 h-3" />
                              Add
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            {/* Incoming Pending Chat Requests */}
            {incomingRequests.length > 0 && (
              <div className="p-3 border-b border-slate-200 bg-amber-50/50 space-y-2 shrink-0">
                <div className="text-[11px] font-bold text-amber-900">
                  Incoming Chat Requests ({incomingRequests.length})
                </div>
                <div className="space-y-1.5">
                  {incomingRequests.map((req) => (
                    <div
                      key={req.id}
                      className="p-2 rounded-lg bg-white border border-amber-200 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 truncate">
                          {req.other_user.name}
                        </div>
                        <div className="text-[11px] font-mono text-blue-700 truncate">
                          @{req.other_user.user_code}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={busyConnId === req.id}
                          onClick={() => handleRespondRequest(req.id, 'ACCEPT', req.other_user)}
                          className="min-h-[32px] px-2 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold hover:bg-emerald-700"
                        >
                          Accept
                        </button>
                        <button
                          type="button"
                          disabled={busyConnId === req.id}
                          onClick={() => handleRespondRequest(req.id, 'REJECT')}
                          className="min-h-[32px] px-2 rounded-lg border border-slate-200 text-slate-600 text-[11px] font-semibold hover:bg-slate-50"
                        >
                          Decline
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Already Added Users & Groups */}
            <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
              <div className="px-3.5 py-2 bg-slate-50 text-[11px] font-semibold text-slate-600 flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5">
                  <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
                  Added Persons
                </span>
                <span className="font-mono tabular-nums">{addedPersons.length}</span>
              </div>

              {addedPersons.length === 0 ? (
                <div className="p-4 text-center space-y-1">
                  <p className="text-xs font-semibold text-slate-800">No added persons yet</p>
                  <p className="text-[11px] text-slate-500">
                    Search a profile above to add them into your chat box.
                  </p>
                </div>
              ) : (
                addedPersons.map((person) => {
                  const isActive =
                    selectedChat?.type === 'INDIVIDUAL' && selectedChat.user.id === person.id;
                  const lastMsg = lastDirectByPeer.get(person.id);

                  return (
                    <button
                      key={person.id}
                      type="button"
                      onClick={() => openConversation({ type: 'INDIVIDUAL', user: person })}
                      className={`w-full text-left px-3.5 py-2.5 flex items-center gap-2.5 transition-colors ${
                        isActive ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div
                        className={`w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0 ${
                          isActive
                            ? 'bg-blue-600 text-white'
                            : 'bg-slate-100 text-slate-700 border border-slate-200'
                        }`}
                      >
                        {person.avatar_initials || person.name.slice(0, 2).toUpperCase()}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-900 truncate">
                            {person.name}
                          </span>
                          {lastMsg && (
                            <span className="text-[10px] font-mono tabular-nums text-slate-400 shrink-0">
                              {formatMessageTime(lastMsg.created_at)}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate mt-0.5">
                          {lastMsg ? (
                            <>
                              {lastMsg.sender_id === activeUser.id ? 'You: ' : ''}
                              {lastMsg.body}
                            </>
                          ) : (
                            <span className="font-mono text-blue-700">@{person.user_code}</span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}

              {outgoingRequests.length > 0 && (
                <>
                  <div className="px-3.5 py-1.5 bg-slate-50 text-[11px] font-semibold text-slate-500">
                    Pending Sent ({outgoingRequests.length})
                  </div>
                  {outgoingRequests.map((req) => (
                    <div
                      key={req.id}
                      className="px-3.5 py-2 flex items-center justify-between gap-2 text-[11px] text-slate-600"
                    >
                      <span className="truncate">
                        <strong className="text-slate-800">{req.other_user.name}</strong>{' '}
                        <span className="font-mono text-blue-700">@{req.other_user.user_code}</span>
                      </span>
                      <span className="text-amber-700 font-medium shrink-0">Pending</span>
                    </div>
                  ))}
                </>
              )}

              {groups.length > 0 && (
                <>
                  <div className="px-3.5 py-2 bg-slate-50 text-[11px] font-semibold text-slate-600 flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5">
                      <Users className="w-3.5 h-3.5 text-blue-600" />
                      Group Chats
                    </span>
                    <span className="font-mono tabular-nums">{groups.length}</span>
                  </div>
                  {groups.map((grp) => {
                    const isActive =
                      selectedChat?.type === 'GROUP' && selectedChat.group.id === grp.id;
                    const lastMsg = lastGroupById.get(grp.id);
                    return (
                      <button
                        key={grp.id}
                        type="button"
                        onClick={() => openConversation({ type: 'GROUP', group: grp })}
                        className={`w-full text-left px-3.5 py-2.5 flex items-center gap-2.5 transition-colors ${
                          isActive ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div
                          className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                            isActive
                              ? 'bg-blue-600 text-white'
                              : 'bg-slate-100 text-slate-700 border border-slate-200'
                          }`}
                        >
                          <Users className="w-3.5 h-3.5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-slate-900 truncate">
                              {grp.name}
                            </span>
                            <span className="text-[10px] text-slate-400 shrink-0">
                              {grp.members.length}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 truncate mt-0.5">
                            {lastMsg
                              ? `${lastMsg.sender_name || 'Member'}: ${lastMsg.body}`
                              : `Admin: ${grp.leader_name || 'Group Admin'}`}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          </div>

          {/* Right Panel: Real-Time Conversation Box */}
          <div
            className={`md:col-span-7 flex flex-col min-h-0 ${
              mobilePanel === 'list' ? 'hidden md:flex' : 'flex'
            }`}
          >
            {!selectedChat ? (
              <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
                <MessageSquare className="w-9 h-9 text-slate-300" />
                <h3 className="mt-2.5 text-sm font-bold text-slate-900">Select an added person</h3>
                <p className="mt-1 text-xs text-slate-500 max-w-xs">
                  Pick any already added user from the list or search a profile by @user_id to add them.
                </p>
              </div>
            ) : (
              <>
                {/* Conversation Header */}
                <div className="px-4 py-2.5 border-b border-slate-200 flex items-center gap-2.5 bg-white shrink-0">
                  <button
                    type="button"
                    onClick={() => setMobilePanel('list')}
                    aria-label="Back to added persons"
                    className="md:hidden min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 shrink-0"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>

                  {selectedChat.type === 'INDIVIDUAL' ? (
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-full bg-blue-600 text-white flex items-center justify-center text-xs font-bold shrink-0">
                        {selectedChat.user.avatar_initials ||
                          selectedChat.user.name.slice(0, 2).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                          {selectedChat.user.name}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          <span className="font-mono text-blue-700">
                            @{selectedChat.user.user_code}
                          </span>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0">
                        <Users className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                          {selectedChat.group.name}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          Admin: {selectedChat.group.leader_name} · {selectedChat.group.members.length}{' '}
                          members
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Messages Feed */}
                <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/50">
                  {activeMessages.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center text-center py-8">
                      <MessageSquare className="w-7 h-7 text-slate-300" />
                      <p className="mt-2 text-xs font-medium text-slate-700">No messages yet</p>
                      <p className="text-[11px] text-slate-500">
                        Send a message below — updates sync live.
                      </p>
                    </div>
                  ) : (
                    activeMessages.map((msg) => {
                      const isMine = msg.sender_id === activeUser.id;
                      return (
                        <div
                          key={msg.id}
                          className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                        >
                          <div className="flex items-center gap-1.5 text-[10px] text-slate-500 mb-0.5 px-1">
                            <span className="font-semibold text-slate-700">
                              {isMine ? 'You' : msg.sender_name || msg.sender_id}
                            </span>
                            {!isMine && msg.sender_user_code && (
                              <span className="font-mono text-blue-700">@{msg.sender_user_code}</span>
                            )}
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">
                              {formatMessageTime(msg.created_at)}
                            </span>
                          </div>
                          <div
                            className={`max-w-[85%] px-3 py-2 rounded-xl text-xs sm:text-sm leading-relaxed whitespace-pre-wrap break-words ${
                              isMine
                                ? 'bg-blue-600 text-white'
                                : 'bg-white text-slate-900 border border-slate-200'
                            }`}
                          >
                            {msg.body}
                          </div>
                        </div>
                      );
                    })
                  )}
                  <div ref={messagesEndRef} />
                </div>

                {/* Message Composer */}
                <form
                  onSubmit={handleSendMessage}
                  className="p-3 border-t border-slate-200 bg-white flex items-center gap-2 shrink-0"
                >
                  <input
                    type="text"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder={
                      selectedChat.type === 'INDIVIDUAL'
                        ? `Message ${selectedChat.user.name}...`
                        : `Message ${selectedChat.group.name}...`
                    }
                    maxLength={2000}
                    className="flex-1 min-h-[42px] px-3 rounded-lg border border-slate-300 text-xs sm:text-sm focus:outline-none focus:border-blue-500"
                  />
                  <button
                    type="submit"
                    disabled={sending || !draft.trim()}
                    className="min-h-[42px] px-3.5 rounded-lg bg-blue-600 text-white text-xs sm:text-sm font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Send</span>
                  </button>
                </form>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }
);

ChatView.displayName = 'ChatView';
