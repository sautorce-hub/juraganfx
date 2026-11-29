import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CornerUpLeft,
  Crown,
  Lock,
  MessageSquare,
  Pin,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { apiRequest, getUserSessionToken } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';
import { hapticResult, hapticTap } from '../../lib/telegram.ts';
import { MiniAppView } from './types.ts';
import { formatMinTierLabel } from './MembershipGateUi.tsx';
import { getVipBadgeStyle } from './VipClubView.tsx';

interface VipChatRoomItem {
  id: number;
  code: string;
  nameId: string;
  nameEn: string;
  descriptionId: string;
  descriptionEn: string;
  minMembershipTier: string;
  eligible: boolean;
  onlineCount: number;
  totalMessages: number;
  lastMessageAt: string | null;
}

interface VipChatRoomsPayload {
  ibVerified?: boolean;
  isVipSuperAdmin?: boolean;
  effectiveTier: string;
  effectiveRank: number;
  isVipMember: boolean;
  rooms: VipChatRoomItem[];
}

interface VipChatMessageItem {
  id: number;
  roomId: number;
  roomCode: string;
  userId: number;
  author: {
    id: number;
    firstName: string;
    lastName: string | null;
    username: string | null;
    photoUrl: string | null;
    tier: string;
  };
  instrumentTag: string | null;
  message: string;
  replyToMessageId: number | null;
  replyTo: {
    id: number;
    authorName: string;
    messageSnippet: string;
    isDeleted: boolean;
  } | null;
  clientNonce: string | null;
  isPinned: boolean;
  createdAt: string;
}

interface VipChatOnlineUser {
  userId: number;
  firstName: string;
  username: string | null;
  tier: string;
}

interface VipChatMessagesPayload {
  room: {
    id: number;
    code: string;
    nameId: string;
    nameEn: string;
    descriptionId: string;
    descriptionEn: string;
    minMembershipTier: string;
  };
  messages: VipChatMessageItem[];
  pinnedMessages: VipChatMessageItem[];
  onlineUsers: VipChatOnlineUser[];
}

const INSTRUMENT_TAGS = ['XAU/USD', 'EUR/USD', 'GBP/USD', 'USD/JPY', 'BTC/USD', 'MACRO', 'RISK'] as const;

export function VipChatView({
  lang,
  currentUserId,
  isDevPreview,
  onNavigate,
}: {
  lang: Lang;
  currentUserId: number;
  isDevPreview?: boolean;
  onNavigate?: (view: MiniAppView) => void;
}) {
  const [roomsData, setRoomsData] = useState<VipChatRoomsPayload | null>(null);
  const [selectedRoomCode, setSelectedRoomCode] = useState<string>('vip-lounge');
  const [messages, setMessages] = useState<VipChatMessageItem[]>([]);
  const [pinnedMessages, setPinnedMessages] = useState<VipChatMessageItem[]>([]);
  const [onlineUsers, setOnlineUsers] = useState<VipChatOnlineUser[]>([]);
  const [loadingRooms, setLoadingRooms] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);

  const [draft, setDraft] = useState('');
  const [selectedTag, setSelectedTag] = useState<string>('');
  const [replyTo, setReplyTo] = useState<VipChatMessageItem | null>(null);
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [wsStatus, setWsStatus] = useState<'connecting' | 'connected' | 'offline'>('offline');

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectedRoomRef = useRef<string>(selectedRoomCode);
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  selectedRoomRef.current = selectedRoomCode;

  const selectedRoom = useMemo(
    () => roomsData?.rooms.find((r) => r.code === selectedRoomCode) || null,
    [roomsData, selectedRoomCode]
  );

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      feedEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    });
  }, []);

  const loadRooms = useCallback(async () => {
    try {
      const res = await apiRequest<VipChatRoomsPayload>('/api/vip-chat/rooms');
      setRoomsData(res);
      setSelectedRoomCode((prev) => {
        if (res.rooms.some((r) => r.code === prev)) return prev;
        const firstEligible = res.rooms.find((r) => r.eligible);
        return firstEligible?.code || res.rooms[0]?.code || 'vip-lounge';
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load VIP chat rooms');
    } finally {
      setLoadingRooms(false);
    }
  }, []);

  const loadRoomMessages = useCallback(
    async (roomCode: string) => {
      const targetRoom = roomsData?.rooms.find((r) => r.code === roomCode);
      if (!targetRoom || !targetRoom.eligible) {
        setMessages([]);
        setPinnedMessages([]);
        setOnlineUsers([]);
        return;
      }

      setLoadingMessages(true);
      setErrorMsg(null);
      try {
        const res = await apiRequest<VipChatMessagesPayload>(
          `/api/vip-chat/rooms/${encodeURIComponent(roomCode)}/messages`
        );
        setMessages(res.messages || []);
        setPinnedMessages(res.pinnedMessages || []);
        setOnlineUsers(res.onlineUsers || []);
        scrollToBottom();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to load messages');
      } finally {
        setLoadingMessages(false);
      }
    },
    [roomsData, scrollToBottom]
  );

  useEffect(() => {
    loadRooms();
  }, [loadRooms]);

  useEffect(() => {
    if (roomsData && selectedRoomCode) {
      loadRoomMessages(selectedRoomCode);
    }
  }, [roomsData, selectedRoomCode, loadRoomMessages]);

  // Real-time WebSocket connection for instant VIP messages & live online presence
  useEffect(() => {
    const token = getUserSessionToken();
    if (!token || !roomsData?.isVipMember) {
      setWsStatus('offline');
      return;
    }

    let unmounted = false;
    let attempt = 0;

    const connect = () => {
      if (unmounted) return;
      setWsStatus('connecting');
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws/vip-chat?token=${encodeURIComponent(token)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (unmounted) return;
        attempt = 0;
        setWsStatus('connected');
        if (selectedRoomRef.current) {
          ws.send(JSON.stringify({ type: 'room:join', roomCode: selectedRoomRef.current }));
        }
      };

      ws.onmessage = (evt) => {
        if (unmounted) return;
        try {
          const data = JSON.parse(evt.data) as {
            type: string;
            roomCode?: string;
            message?: VipChatMessageItem | string;
            messageId?: number;
            onlineCount?: number;
            onlineUsers?: VipChatOnlineUser[];
          };

          if (data.type === 'room:presence' && data.roomCode) {
            setRoomsData((prev) =>
              prev
                ? {
                    ...prev,
                    rooms: prev.rooms.map((r) =>
                      r.code === data.roomCode
                        ? { ...r, onlineCount: data.onlineCount ?? r.onlineCount }
                        : r
                    ),
                  }
                : prev
            );
            if (data.roomCode === selectedRoomRef.current && Array.isArray(data.onlineUsers)) {
              setOnlineUsers(data.onlineUsers);
            }
          } else if (
            data.type === 'chat:message' &&
            data.roomCode === selectedRoomRef.current &&
            data.message &&
            typeof data.message === 'object'
          ) {
            const incoming = data.message as VipChatMessageItem;
            setMessages((prev) => {
              if (prev.some((m) => m.id === incoming.id)) return prev;
              return [...prev, incoming];
            });
            scrollToBottom();
          } else if (
            data.type === 'chat:deleted' &&
            data.roomCode === selectedRoomRef.current &&
            typeof data.messageId === 'number'
          ) {
            setMessages((prev) => prev.filter((m) => m.id !== data.messageId));
          } else if (data.type === 'error' && typeof data.message === 'string') {
            setErrorMsg(data.message);
          }
        } catch {
          // Ignore malformed WS frames
        }
      };

      ws.onclose = () => {
        if (unmounted) return;
        setWsStatus('offline');
        const delayMs = Math.min(10_000, 1200 * Math.pow(1.6, attempt));
        attempt += 1;
        reconnectTimerRef.current = setTimeout(connect, delayMs);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    return () => {
      unmounted = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [roomsData?.isVipMember, scrollToBottom]);

  // Re-join WebSocket room when user switches VIP room
  useEffect(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && selectedRoom?.eligible) {
      ws.send(JSON.stringify({ type: 'room:join', roomCode: selectedRoom.code }));
    }
  }, [selectedRoom?.code, selectedRoom?.eligible]);

  const handleSend = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || !selectedRoom || !selectedRoom.eligible || sending) return;

    setSending(true);
    setErrorMsg(null);
    hapticTap('medium');

    const clientNonce = `${currentUserId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    try {
      const res = await apiRequest<{ message: VipChatMessageItem }>(
        `/api/vip-chat/rooms/${encodeURIComponent(selectedRoom.code)}/messages`,
        {
          method: 'POST',
          body: JSON.stringify({
            message: trimmed,
            instrumentTag: selectedTag || null,
            replyToMessageId: replyTo?.id || null,
            clientNonce,
          }),
        }
      );

      setMessages((prev) => {
        if (prev.some((m) => m.id === res.message.id)) return prev;
        return [...prev, res.message];
      });
      setDraft('');
      setReplyTo(null);
      hapticResult('success');
      scrollToBottom();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal mengirim pesan');
      hapticResult('error');
    } finally {
      setSending(false);
    }
  };

  const handleDeleteMessage = async (messageId: number) => {
    hapticTap();
    try {
      await apiRequest(`/api/vip-chat/messages/${messageId}`, { method: 'DELETE' });
      setMessages((prev) => prev.filter((m) => m.id !== messageId));
      hapticResult('success');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal menghapus pesan');
      hapticResult('error');
    }
  };

  if (loadingRooms) {
    return (
      <div className="space-y-3">
        <div className="h-24 rounded-2xl jfx-skeleton" />
        <div className="h-72 rounded-2xl jfx-skeleton" />
      </div>
    );
  }

  return (
    <div className="space-y-4 text-xs">
      {/* Header Banner */}
      <div className="rounded-2xl jfx-glass-gold p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <MessageSquare className="w-4 h-4 text-[#D4AF37]" />
            <h2 className="text-sm font-bold text-[#F8FAFC]">
              {lang === 'id' ? 'Forum Diskusi Khusus Member VIP' : 'VIP Member Discussion Lounge'}
            </h2>
            {roomsData && (
              <span
                className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase border ${getVipBadgeStyle(
                  roomsData.effectiveTier
                )}`}
              >
                {roomsData.effectiveTier}
              </span>
            )}
          </div>
          <p className="text-[11px] text-[#94A3B8]">
            {lang === 'id'
              ? 'Diskusi real-time antar trader VIP terverifikasi seputar setup teknikal, manajemen risiko, dan eksekusi broker.'
              : 'Real-time discussion among verified VIP traders on technical setups, risk discipline, and broker insights.'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {roomsData?.isVipMember && (
            <span className="px-2.5 py-1.5 rounded-xl bg-[#080D15]/80 border border-slate-700/80 text-[10px] font-semibold inline-flex items-center gap-1.5">
              <Radio
                className={`w-3 h-3 ${
                  wsStatus === 'connected'
                    ? 'text-[#10B981]'
                    : wsStatus === 'connecting'
                    ? 'text-[#F59E0B] animate-pulse'
                    : 'text-[#94A3B8]'
                }`}
              />
              <span className="text-[#F8FAFC]">
                {wsStatus === 'connected'
                  ? 'Live WS'
                  : wsStatus === 'connecting'
                  ? 'Syncing...'
                  : 'Reconnect'}
              </span>
            </span>
          )}
          {onNavigate && (
            <button
              onClick={() => {
                hapticTap();
                onNavigate('community');
              }}
              className="px-3 py-1.5 rounded-xl bg-[#080D15] border border-[#D4AF37]/40 text-[#F3D97E] font-bold inline-flex items-center gap-1"
            >
              <Users className="w-3.5 h-3.5" />
              <span>{lang === 'id' ? 'Grup Telegram' : 'Telegram'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Load Error / Gate Banner when rooms failed to fetch */}
      {!roomsData && errorMsg && (
        <div className="rounded-2xl jfx-glass p-6 text-center space-y-3">
          <div className="w-11 h-11 rounded-2xl bg-[#D4AF37]/15 border border-[#D4AF37]/40 flex items-center justify-center mx-auto text-[#F3D97E]">
            <Lock className="w-5 h-5" />
          </div>
          <div className="text-sm font-bold text-[#F8FAFC]">
            {lang === 'id' ? 'Live Chat VIP Terkunci' : 'VIP Live Chat Locked'}
          </div>
          <p className="text-xs text-[#94A3B8] max-w-md mx-auto">{errorMsg}</p>
          {onNavigate && (
            <div className="flex flex-wrap justify-center gap-2 pt-1">
              <button
                onClick={() => onNavigate('vip')}
                className="px-3.5 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] font-bold"
              >
                {lang === 'id' ? 'Beli Membership VIP' : 'Buy VIP Membership'}
              </button>
              <button
                onClick={() => onNavigate('onboarding')}
                className="px-3.5 py-2 rounded-xl bg-[#080D15] border border-[#D4AF37]/40 text-[#F3D97E] font-bold"
              >
                {lang === 'id' ? 'Hubungkan Broker (Opsional)' : 'Connect Broker (Optional)'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Room Switcher */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
        {(roomsData?.rooms || []).map((room) => {
          const active = room.code === selectedRoomCode;
          return (
            <button
              key={room.id}
              onClick={() => {
                hapticTap();
                setSelectedRoomCode(room.code);
                setErrorMsg(null);
              }}
              className={`rounded-xl p-3 text-left border transition-all flex flex-col justify-between gap-2 ${
                active
                  ? 'bg-[#D4AF37]/15 border-[#D4AF37] shadow-lg shadow-[#D4AF37]/10'
                  : 'jfx-glass hover:border-[#D4AF37]/45'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-[#F8FAFC] flex items-center gap-1.5 truncate">
                  {room.eligible ? (
                    <Crown className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
                  ) : (
                    <Lock className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />
                  )}
                  <span className="truncate">{lang === 'id' ? room.nameId : room.nameEn}</span>
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[9px] font-semibold border shrink-0 ${getVipBadgeStyle(
                    room.minMembershipTier
                  )}`}
                >
                  {formatMinTierLabel(room.minMembershipTier)}
                </span>
              </div>
              <div className="flex items-center justify-between text-[10px] text-[#94A3B8] tabular-nums">
                <span>
                  {room.eligible
                    ? lang === 'id'
                      ? `${room.onlineCount} online · ${room.totalMessages} pesan`
                      : `${room.onlineCount} online · ${room.totalMessages} msgs`
                    : lang === 'id'
                    ? `Khusus ${formatMinTierLabel(room.minMembershipTier)}`
                    : `Requires ${formatMinTierLabel(room.minMembershipTier)}`}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Room Body: Gated or Active Real-Time Chat */}
      {selectedRoom && !selectedRoom.eligible ? (
        <div className="rounded-2xl jfx-glass p-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-[#D4AF37]/12 border border-[#D4AF37]/30 flex items-center justify-center mx-auto text-[#B89B5E]">
            <Lock className="w-5 h-5" />
          </div>
          <div className="space-y-1.5 max-w-md mx-auto">
            <h3 className="text-sm font-bold text-[#F8FAFC]">
              {lang === 'id'
                ? `${selectedRoom.nameId} Khusus Member ${formatMinTierLabel(selectedRoom.minMembershipTier)}`
                : `${selectedRoom.nameEn} Exclusive to ${formatMinTierLabel(selectedRoom.minMembershipTier)}`}
            </h3>
            <p className="text-xs text-[#94A3B8] leading-relaxed">
              {lang === 'id' ? selectedRoom.descriptionId : selectedRoom.descriptionEn}
            </p>
            <p className="text-[11px] text-[#F3D97E] pt-1">
              {lang === 'id'
                ? `Tier Anda saat ini: ${(roomsData?.effectiveTier || 'bronze').toUpperCase()}. Tautkan & verifikasi akun Exness/HFM atau tingkatkan volume lot untuk membuka ruang diskusi VIP.`
                : `Your current tier: ${(roomsData?.effectiveTier || 'bronze').toUpperCase()}. Link & verify an Exness/HFM account or redeem a VIP pass to join VIP rooms.`}
            </p>
          </div>

          {onNavigate && (
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                onClick={() => {
                  hapticTap();
                  onNavigate('accounts');
                }}
                className="px-4 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] font-bold inline-flex items-center gap-1.5"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>{lang === 'id' ? 'Tautkan Akun Broker' : 'Link Broker Account'}</span>
              </button>
              <button
                onClick={() => {
                  hapticTap();
                  onNavigate('vip');
                }}
                className="px-4 py-2 rounded-xl bg-[#080D15] border border-[#D4AF37]/40 text-[#F3D97E] font-bold inline-flex items-center gap-1.5"
              >
                <Crown className="w-4 h-4" />
                <span>{lang === 'id' ? 'Lihat Syarat VIP' : 'View VIP Tiers'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => {
                  hapticTap();
                  onNavigate('rewards');
                }}
                className="px-4 py-2 rounded-xl bg-[#080D15] border border-slate-700 text-[#F8FAFC] font-semibold inline-flex items-center gap-1.5"
              >
                <Sparkles className="w-4 h-4 text-[#D4AF37]" />
                <span>{lang === 'id' ? 'Tukar Poin VIP' : 'Redeem VIP Pass'}</span>
              </button>
            </div>
          )}
        </div>
      ) : selectedRoom ? (
        <div className="rounded-2xl jfx-glass overflow-hidden flex flex-col">
          {/* Room Header & Online VIP Counter */}
          <div className="px-4 py-3 border-b border-slate-800/90 bg-[#080D15]/70 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="font-bold text-[#F8FAFC] flex items-center gap-2">
                <span>{lang === 'id' ? selectedRoom.nameId : selectedRoom.nameEn}</span>
                <span className="text-[10px] font-semibold text-[#10B981] inline-flex items-center gap-1 tabular-nums">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]" />
                  {Math.max(1, onlineUsers.length)} VIP online
                </span>
              </div>
              <p className="text-[11px] text-[#94A3B8] truncate">
                {lang === 'id' ? selectedRoom.descriptionId : selectedRoom.descriptionEn}
              </p>
            </div>
            <button
              onClick={() => loadRoomMessages(selectedRoom.code)}
              className="p-2 rounded-lg bg-[#0B111C] border border-slate-700/80 text-[#94A3B8] hover:text-[#F8FAFC] shrink-0"
              aria-label="Refresh messages"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingMessages ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {/* Pinned Messages Banner */}
          {pinnedMessages.length > 0 && (
            <div className="px-4 py-2.5 bg-[#D4AF37]/10 border-b border-[#D4AF37]/25 space-y-1">
              {pinnedMessages.map((pm) => (
                <div key={pm.id} className="flex items-start gap-2 text-[11px]">
                  <Pin className="w-3.5 h-3.5 text-[#D4AF37] shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <span className="font-bold text-[#F3D97E] mr-1.5">{pm.author.firstName}:</span>
                    <span className="text-[#F8FAFC]">{pm.message}</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Compliance Note */}
          <div className="px-4 py-1.5 bg-[#080D15]/50 border-b border-slate-800/70 text-[10px] text-[#94A3B8]">
            {lang === 'id'
              ? 'Etika Diskusi VIP: Dilarang membagikan password MT4/MT5, tautan phishing, atau ajakan investasi menjanjikan profit pasti.'
              : 'VIP Lounge Rules: Never share MT4/MT5 passwords, external phishing links, or guaranteed profit solicitations.'}
          </div>

          {/* Message Feed */}
          <div className="h-[420px] overflow-y-auto px-4 py-4 space-y-3 bg-[#070B12]/50">
            {loadingMessages && messages.length === 0 ? (
              <div className="space-y-3">
                <div className="h-14 rounded-xl jfx-skeleton" />
                <div className="h-14 rounded-xl jfx-skeleton" />
              </div>
            ) : messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center space-y-2 text-[#94A3B8] px-4">
                <MessageSquare className="w-8 h-8 text-[#D4AF37]/50" />
                <div className="text-xs font-semibold text-[#F8FAFC]">
                  {lang === 'id' ? 'Belum ada pesan di ruang ini' : 'No messages in this room yet'}
                </div>
                <p className="text-[11px] max-w-xs">
                  {lang === 'id'
                    ? 'Jadilah member VIP pertama yang memulai diskusi setup pasar atau manajemen risiko hari ini.'
                    : 'Start the conversation by sharing a technical outlook or risk management note.'}
                </p>
              </div>
            ) : (
              messages.map((msg) => {
                const isOwn = msg.userId === currentUserId;
                const authorName =
                  `${msg.author.firstName}${msg.author.lastName ? ` ${msg.author.lastName}` : ''}`.trim() ||
                  (msg.author.username ? `@${msg.author.username}` : 'VIP Trader');

                return (
                  <div
                    key={msg.id}
                    className={`flex gap-2.5 ${isOwn ? 'flex-row-reverse' : 'flex-row'}`}
                  >
                    {msg.author.photoUrl ? (
                      <img
                        src={msg.author.photoUrl}
                        alt={authorName}
                        referrerPolicy="no-referrer"
                        className="w-8 h-8 rounded-full object-cover border border-[#D4AF37]/40 shrink-0 mt-0.5"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-full bg-[#17212F] border border-[#D4AF37]/40 flex items-center justify-center text-[10px] font-bold text-[#D4AF37] shrink-0 mt-0.5">
                        {authorName.slice(0, 2).toUpperCase()}
                      </div>
                    )}

                    <div className={`max-w-[82%] space-y-1 ${isOwn ? 'items-end flex flex-col' : ''}`}>
                      <div
                        className={`flex items-center gap-1.5 flex-wrap text-[10px] ${
                          isOwn ? 'justify-end' : 'justify-start'
                        }`}
                      >
                        <span className="font-bold text-[#F8FAFC]">{authorName}</span>
                        <span
                          className={`px-1.5 py-0.2 rounded text-[9px] font-bold uppercase border ${getVipBadgeStyle(
                            msg.author.tier
                          )}`}
                        >
                          {msg.author.tier}
                        </span>
                        {msg.instrumentTag && (
                          <span className="px-1.5 py-0.2 rounded bg-sky-500/15 border border-sky-400/35 text-sky-300 font-mono-num text-[9px] font-bold">
                            {msg.instrumentTag}
                          </span>
                        )}
                        <span className="text-[#64748B] tabular-nums">
                          {new Date(msg.createdAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>

                      <div
                        className={`rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed border ${
                          isOwn
                            ? 'bg-[#D4AF37]/15 border-[#D4AF37]/40 text-[#F8FAFC] rounded-tr-sm'
                            : 'bg-[#0E1624] border-slate-800 text-[#E2E8F0] rounded-tl-sm'
                        }`}
                      >
                        {msg.replyTo && (
                          <div className="mb-1.5 pl-2.5 border-l-2 border-[#D4AF37]/60 text-[10px] text-[#94A3B8]">
                            <div className="font-semibold text-[#F3D97E]">{msg.replyTo.authorName}</div>
                            <div className="truncate">{msg.replyTo.messageSnippet}</div>
                          </div>
                        )}
                        <p className="whitespace-pre-wrap break-words">{msg.message}</p>
                      </div>

                      <div className={`flex items-center gap-2 text-[10px] text-[#64748B] ${isOwn ? 'justify-end' : ''}`}>
                        <button
                          type="button"
                          onClick={() => {
                            hapticTap();
                            setReplyTo(msg);
                          }}
                          className="hover:text-[#F3D97E] inline-flex items-center gap-1"
                        >
                          <CornerUpLeft className="w-3 h-3" />
                          <span>{lang === 'id' ? 'Balas' : 'Reply'}</span>
                        </button>
                        {(isOwn || roomsData?.isVipSuperAdmin) && !isDevPreview && (
                          <button
                            type="button"
                            onClick={() => handleDeleteMessage(msg.id)}
                            className="hover:text-[#EF4444] inline-flex items-center gap-1"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>{lang === 'id' ? 'Hapus' : 'Delete'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
            <div ref={feedEndRef} />
          </div>

          {/* Error Banner */}
          {errorMsg && (
            <div className="px-4 py-2 bg-[#EF4444]/15 border-t border-[#EF4444]/40 text-[11px] text-[#FCA5A5] flex items-center justify-between gap-2">
              <span>{errorMsg}</span>
              <button onClick={() => setErrorMsg(null)} className="text-[#FCA5A5] hover:text-white">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Composer */}
          <form onSubmit={handleSend} className="p-3 border-t border-slate-800 bg-[#080D15]/90 space-y-2.5">
            {replyTo && (
              <div className="px-3 py-1.5 rounded-lg bg-[#0E1624] border border-[#D4AF37]/30 flex items-center justify-between gap-2 text-[11px]">
                <div className="min-w-0">
                  <span className="text-[#F3D97E] font-semibold">
                    {lang === 'id' ? 'Membalas' : 'Replying to'} {replyTo.author.firstName}:
                  </span>{' '}
                  <span className="text-[#94A3B8] truncate">{replyTo.message}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setReplyTo(null)}
                  className="text-[#94A3B8] hover:text-[#F8FAFC] shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Instrument Tag Picker */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              <button
                type="button"
                onClick={() => setSelectedTag('')}
                className={`px-2 py-1 rounded-lg text-[10px] font-semibold border shrink-0 transition-colors ${
                  selectedTag === ''
                    ? 'bg-[#D4AF37]/20 border-[#D4AF37] text-[#F3D97E]'
                    : 'bg-[#0B111C] border-slate-800 text-[#94A3B8]'
                }`}
              >
                {lang === 'id' ? 'Umum' : 'General'}
              </button>
              {INSTRUMENT_TAGS.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setSelectedTag((prev) => (prev === tag ? '' : tag))}
                  className={`px-2 py-1 rounded-lg text-[10px] font-mono-num font-semibold border shrink-0 transition-colors ${
                    selectedTag === tag
                      ? 'bg-sky-500/20 border-sky-400 text-sky-300'
                      : 'bg-[#0B111C] border-slate-800 text-[#94A3B8]'
                  }`}
                >
                  {tag}
                </button>
              ))}
            </div>

            {isDevPreview ? (
              <div className="rounded-xl bg-[#0B111C] border border-slate-800 px-3 py-2.5 text-[11px] text-[#94A3B8]">
                {lang === 'id'
                  ? 'Mode Dev Preview bersifat baca-saja. Login sebagai member VIP terverifikasi melalui Telegram Mini App untuk mengirim pesan.'
                  : 'Dev Preview mode is read-only. Authenticate via Telegram Mini App as a verified VIP member to post messages.'}
              </div>
            ) : (
              <div className="flex items-end gap-2">
                <textarea
                  rows={2}
                  maxLength={1000}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                  placeholder={
                    lang === 'id'
                      ? `Tulis diskusi ke ${selectedRoom.nameId}... (Enter untuk kirim)`
                      : `Message ${selectedRoom.nameEn}... (Enter to send)`
                  }
                  className="flex-1 rounded-xl bg-[#0B111C] border border-slate-700/80 focus:border-[#D4AF37] px-3 py-2 text-xs text-[#F8FAFC] placeholder:text-[#64748B] outline-none resize-none"
                />
                <button
                  type="submit"
                  disabled={sending || !draft.trim()}
                  className="h-10 px-4 rounded-xl bg-gradient-to-r from-[#C89F28] to-[#D4AF37] text-[#080D15] font-extrabold inline-flex items-center gap-1.5 disabled:opacity-40 shrink-0"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{sending ? '...' : lang === 'id' ? 'Kirim' : 'Send'}</span>
                </button>
              </div>
            )}
          </form>
        </div>
      ) : null}
    </div>
  );
}
