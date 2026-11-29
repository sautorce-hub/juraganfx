import React, { useEffect, useRef, useState } from 'react';
import { Bot, MessageSquare, RotateCcw, Send, X } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

const CHAT_COPY = {
  id: {
    subtitle: 'Asisten Mitra & Edukasi · Gemini',
    welcome:
      'Halo! Saya Juragan AI. Ada yang ingin Anda tanyakan seputar simulasi cashback Exness/HFM, cara menautkan akun, atau fitur VIP Juragan FX?',
    quickLabel: 'Pertanyaan cepat:',
    quickQuestions: [
      'Berapa estimasi cashback per lot Exness & HFM?',
      'Bagaimana cara menautkan akun trading?',
      'Apa saja metode pencairan cashback?',
    ],
    loading: 'Menyiapkan jawaban...',
    placeholder: 'Tanya seputar rebate, Exness, HFM...',
    sendAria: 'Kirim pesan',
    closeAria: 'Tutup chat AI',
    openBtn: 'Tanya Juragan AI',
    closeBtn: 'Tutup AI',
    retry: 'Coba lagi',
    genericError: 'Gagal terhubung ke layanan asisten AI. Silakan coba lagi.',
  },
  en: {
    subtitle: 'Partner & Education Assistant · Gemini',
    welcome:
      'Hello! I am Juragan AI. Ask anything about Exness/HFM cashback simulations, linking your trading account, or Juragan FX VIP features.',
    quickLabel: 'Quick questions:',
    quickQuestions: [
      'What is the estimated cashback per lot for Exness & HFM?',
      'How do I link my trading account?',
      'What withdrawal methods are supported?',
    ],
    loading: 'Preparing answer...',
    placeholder: 'Ask about rebates, Exness, HFM...',
    sendAria: 'Send message',
    closeAria: 'Close AI chat',
    openBtn: 'Ask Juragan AI',
    closeBtn: 'Close AI',
    retry: 'Retry',
    genericError: 'Unable to connect to the AI assistant. Please try again.',
  },
} as const;

export function PublicAiChatbot({
  lang = 'id',
  containerClassName = 'fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-50 flex flex-col items-end',
}: {
  lang?: Lang;
  containerClassName?: string;
}) {
  const copy = CHAT_COPY[lang];
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastFailedText, setLastFailedText] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content: CHAT_COPY[lang].welcome,
    },
  ]);

  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setMessages((prev) =>
      prev.map((m) => (m.id === 'welcome' ? { ...m, content: CHAT_COPY[lang].welcome } : m))
    );
  }, [lang]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, loading, errorMsg, open]);

  const sendMessage = async (rawText?: string, isRetry = false) => {
    const text = (rawText ?? input).trim();
    if (!text || loading) return;

    setErrorMsg(null);
    setLastFailedText(null);

    let nextHistory: ChatMessage[];
    if (isRetry) {
      nextHistory = messages;
    } else {
      const userEntry: ChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: text,
      };
      nextHistory = [...messages, userEntry];
      setMessages(nextHistory);
      if (!rawText) setInput('');
    }
    setLoading(true);

    try {
      const apiMessages = nextHistory
        .filter((m) => m.id !== 'welcome')
        .map((m) => ({ role: m.role, content: m.content }));

      const res = await apiRequest<{ reply: string; model: string }>('/api/public/chat', {
        method: 'POST',
        authMode: 'none',
        body: JSON.stringify({ messages: apiMessages, language: lang }),
      });

      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          content: res.reply,
        },
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : copy.genericError;
      setErrorMsg(msg);
      setLastFailedText(text);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className={containerClassName}>
      {open && (
        <div
          role="dialog"
          aria-label="Juragan AI Chatbot"
          className="mb-3 w-[calc(100vw-2rem)] sm:w-[376px] max-h-[75dvh] rounded-2xl bg-[#0D1017]/95 backdrop-blur-xl border border-white/[0.12] shadow-[0_24px_64px_-12px_rgba(0,0,0,0.9)] flex flex-col overflow-hidden"
        >
          {/* Header */}
          <div className="px-4 py-3.5 border-b border-white/[0.07] bg-[#131722] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-[#E5B95C]/15 border border-[#E5B95C]/40 flex items-center justify-center shrink-0">
                <Bot className="w-4 h-4 text-[#E5B95C]" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-bold text-[#F8FAFC] truncate">Juragan AI</div>
                <div className="text-[10px] text-slate-400 truncate">{copy.subtitle}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={copy.closeAria}
              className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Messages */}
          <div
            ref={scrollRef}
            className="flex-1 overflow-y-auto p-4 space-y-3 text-xs leading-relaxed max-h-[360px]"
          >
            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 whitespace-pre-wrap ${
                    m.role === 'user'
                      ? 'bg-[#E5B95C] text-[#07080B] font-medium rounded-br-sm'
                      : 'bg-[#131722] border border-white/[0.07] text-slate-200 rounded-bl-sm'
                  }`}
                >
                  {m.content}
                </div>
              </div>
            ))}

            {loading && (
              <div className="flex justify-start">
                <div className="rounded-2xl rounded-bl-sm px-3.5 py-2.5 bg-[#131722] border border-white/[0.07] text-slate-400">
                  {copy.loading}
                </div>
              </div>
            )}

            {errorMsg && (
              <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 px-3 py-2.5 text-[11px] text-rose-200 space-y-2">
                <div>{errorMsg}</div>
                {lastFailedText && (
                  <button
                    type="button"
                    onClick={() => sendMessage(lastFailedText, true)}
                    className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#F9ECC4] hover:underline"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>{copy.retry}</span>
                  </button>
                )}
              </div>
            )}

            {messages.length <= 1 && !loading && (
              <div className="pt-1 space-y-1.5">
                <div className="text-[10px] text-slate-400">{copy.quickLabel}</div>
                <div className="flex flex-col gap-1.5">
                  {copy.quickQuestions.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => sendMessage(q)}
                      className="text-left px-3 py-2 rounded-xl bg-[#07080B] border border-white/[0.08] text-[11px] text-slate-300 hover:border-[#E5B95C]/50 hover:text-[#F9ECC4] transition-colors"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Input Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage();
            }}
            className="p-3 border-t border-white/[0.07] bg-[#0D1017] flex items-center gap-2"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={copy.placeholder}
              maxLength={800}
              className="flex-1 min-h-[40px] px-3 py-2 rounded-xl bg-[#131722] border border-white/[0.08] text-xs text-[#F8FAFC] placeholder:text-slate-500 focus:outline-none focus:border-[#E5B95C]/60"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              aria-label={copy.sendAria}
              className="w-10 h-10 rounded-xl bg-[#E5B95C] text-[#07080B] flex items-center justify-center hover:bg-[#F3D283] disabled:opacity-45 transition-colors shrink-0"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </div>
      )}

      {/* Floating Toggle Button */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={open ? copy.closeAria : 'Juragan AI Chatbot'}
        className="min-h-[48px] px-4 py-2.5 rounded-full bg-[#131722] border border-[#E5B95C]/55 text-[#F9ECC4] shadow-[0_12px_32px_-8px_rgba(0,0,0,0.85),0_0_20px_-6px_rgba(229,185,92,0.45)] hover:bg-[#1A202E] transition-all inline-flex items-center gap-2 text-xs font-bold whitespace-nowrap"
      >
        {open ? (
          <>
            <X className="w-4 h-4 text-[#E5B95C]" />
            <span>{copy.closeBtn}</span>
          </>
        ) : (
          <>
            <MessageSquare className="w-4 h-4 text-[#E5B95C]" />
            <span>{copy.openBtn}</span>
          </>
        )}
      </button>
    </div>
  );
}
