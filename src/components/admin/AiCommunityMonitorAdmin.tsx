import React, { useEffect, useState } from 'react';
import { Bot, Cpu, MessageSquare, Play, RefreshCw, Server, Users } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';

interface AppSettingRow {
  key: string;
  value: string;
}

interface CommunityRow {
  id: number;
  code: string;
  name: string;
  communityType: string;
  chatId: string;
  minMembershipTier: 'bronze' | 'silver' | 'gold' | 'platinum' | 'diamond';
  descriptionId: string;
  descriptionEn: string;
  isActive: boolean;
}

interface SyncJobRow {
  id: number;
  jobKey: string;
  intervalSeconds: number;
  isEnabled: boolean;
  lastStatus: string;
  lastRunAt: string | null;
  lastMessage: string | null;
}

interface AiLogRow {
  id: number;
  userId: number | null;
  scope: string;
  provider: string;
  model: string;
  status: string;
  latencyMs: number;
  errorMessage: string | null;
  createdAt: string;
}

interface NotificationQueueRow {
  id: number;
  category: string;
  title: string;
  status: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
}

export function AiCommunityMonitorAdmin({ onNotify }: { onNotify: (msg: string) => void }) {
  const [loading, setLoading] = useState(true);
  const [aiState, setAiState] = useState<{
    settings: AppSettingRow[];
    geminiConfigured: boolean;
    openaiConfigured: boolean;
    usageLogs: AiLogRow[];
  } | null>(null);
  const [commState, setCommState] = useState<{
    communities: CommunityRow[];
    botConfigured: boolean;
  } | null>(null);
  const [monitorState, setMonitorState] = useState<{
    jobs: SyncJobRow[];
    notificationQueue: NotificationQueueRow[];
    pendingQueueCount: number;
    aiErrors: AiLogRow[];
    instrumentsSummary: { total: number; enabled: number; providerSupported: number };
    health: Record<string, boolean>;
  } | null>(null);

  const [aiProvider, setAiProvider] = useState('gemini');
  const [aiModel, setAiModel] = useState('gemini-2.5-flash');
  const [aiDailyLimit, setAiDailyLimit] = useState('10');
  const [aiEnabled, setAiEnabled] = useState('true');
  const [runningJobKey, setRunningJobKey] = useState<string | null>(null);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [ai, comm, mon] = await Promise.all([
        apiRequest<NonNullable<typeof aiState>>('/api/admin/ai/overview', { authMode: 'admin' }),
        apiRequest<NonNullable<typeof commState>>('/api/admin/communities', { authMode: 'admin' }),
        apiRequest<NonNullable<typeof monitorState>>('/api/admin/monitoring', { authMode: 'admin' }),
      ]);
      setAiState(ai);
      setCommState(comm);
      setMonitorState(mon);

      const map = new Map(ai.settings.map((s) => [s.key, s.value]));
      setAiProvider(map.get('ai_provider') || 'gemini');
      setAiModel(map.get('ai_model') || 'gemini-2.5-flash');
      setAiDailyLimit(map.get('ai_daily_limit_per_user') || '10');
      setAiEnabled(map.get('enable_ai_analysis') || 'true');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll().catch((e) => onNotify(e.message));
  }, []);

  const saveAiSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await Promise.all([
        apiRequest('/api/admin/settings', {
          method: 'PATCH',
          authMode: 'admin',
          body: JSON.stringify({ key: 'ai_provider', value: aiProvider }),
        }),
        apiRequest('/api/admin/settings', {
          method: 'PATCH',
          authMode: 'admin',
          body: JSON.stringify({ key: 'ai_model', value: aiModel }),
        }),
        apiRequest('/api/admin/settings', {
          method: 'PATCH',
          authMode: 'admin',
          body: JSON.stringify({ key: 'ai_daily_limit_per_user', value: aiDailyLimit }),
        }),
        apiRequest('/api/admin/settings', {
          method: 'PATCH',
          authMode: 'admin',
          body: JSON.stringify({ key: 'enable_ai_analysis', value: aiEnabled }),
        }),
      ]);
      onNotify('AI orchestration settings updated');
      await loadAll();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save AI settings');
    }
  };

  if (loading && !aiState) {
    return (
      <div className="rounded-xl bg-[#17212F] border border-slate-800 p-6 text-xs text-[#94A3B8]">
        Loading AI orchestration, VIP communities, and worker monitor...
      </div>
    );
  }

  return (
    <div className="space-y-6 text-xs">
      {/* AI Configuration & Usage Logs */}
      {aiState && (
        <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bot className="w-4 h-4 text-[#D4AF37]" />
              <h3 className="text-sm font-bold text-[#F8FAFC]">AI Market & Journal Orchestration</h3>
            </div>
            <div className="flex gap-2 font-mono-num text-[11px]">
              <span className={aiState.geminiConfigured ? 'text-[#10B981]' : 'text-[#F59E0B]'}>
                GEMINI_API_KEY: {aiState.geminiConfigured ? 'CONFIGURED' : 'UNSET'}
              </span>
              <span className="text-slate-600">|</span>
              <span className={aiState.openaiConfigured ? 'text-[#10B981]' : 'text-[#94A3B8]'}>
                OPENAI_API_KEY: {aiState.openaiConfigured ? 'CONFIGURED' : 'UNSET'}
              </span>
            </div>
          </div>

          <form onSubmit={saveAiSettings} className="grid grid-cols-1 sm:grid-cols-5 gap-2.5 bg-[#080D15] border border-slate-800 p-3 rounded-lg">
            <div>
              <label className="text-[10px] text-[#94A3B8]">Default AI Provider</label>
              <select value={aiProvider} onChange={(e) => setAiProvider(e.target.value)} className="w-full mt-0.5 rounded bg-[#111827] border border-slate-700 px-2 py-1.5">
                <option value="gemini">Google Gemini (Default)</option>
                <option value="openai">OpenAI Compatible</option>
                <option value="rule_based">Rule-Based Deterministic Only</option>
              </select>
            </div>
            <div>
              <label className="text-[10px] text-[#94A3B8]">Model Name</label>
              <input value={aiModel} onChange={(e) => setAiModel(e.target.value)} className="w-full mt-0.5 rounded bg-[#111827] border border-slate-700 px-2 py-1.5 font-mono-num" />
            </div>
            <div>
              <label className="text-[10px] text-[#94A3B8]">Daily Limit / User</label>
              <input value={aiDailyLimit} onChange={(e) => setAiDailyLimit(e.target.value)} type="number" className="w-full mt-0.5 rounded bg-[#111827] border border-slate-700 px-2 py-1.5 font-mono-num" />
            </div>
            <div>
              <label className="text-[10px] text-[#94A3B8]">AI Analysis Enabled</label>
              <select value={aiEnabled} onChange={(e) => setAiEnabled(e.target.value)} className="w-full mt-0.5 rounded bg-[#111827] border border-slate-700 px-2 py-1.5">
                <option value="true">Enabled</option>
                <option value="false">Disabled (Rule-Based Only)</option>
              </select>
            </div>
            <div className="flex items-end">
              <button type="submit" className="w-full py-2 rounded bg-[#D4AF37] text-[#080D15] font-bold">
                Save AI Config
              </button>
            </div>
          </form>

          {aiState.usageLogs.length > 0 && (
            <div className="max-h-48 overflow-y-auto border-t border-slate-800 pt-2">
              <div className="text-[11px] font-semibold text-[#94A3B8] mb-1.5">Recent AI Requests & Fallbacks</div>
              <div className="space-y-1 font-mono-num text-[11px]">
                {aiState.usageLogs.slice(0, 15).map((l) => (
                  <div key={l.id} className="flex justify-between border-b border-slate-800/60 pb-1 gap-2">
                    <span className="truncate">
                      {l.scope} · {l.provider}/{l.model} · User #{l.userId ?? 'system'}
                    </span>
                    <span className={l.status === 'error' ? 'text-[#EF4444]' : l.status === 'fallback' ? 'text-[#F59E0B]' : 'text-[#10B981]'}>
                      {l.status} ({l.latencyMs}ms)
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Telegram VIP Communities Management */}
      {commState && (
        <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-[#D4AF37]" />
              <h3 className="text-sm font-bold text-[#F8FAFC]">Telegram VIP Communities & Access Sync</h3>
            </div>
            <div className="flex items-center gap-3">
              <span className={commState.botConfigured ? 'text-[#10B981] font-mono-num' : 'text-[#F59E0B] font-mono-num'}>
                Bot Token: {commState.botConfigured ? 'READY' : 'UNSET'}
              </span>
              <button
                onClick={async () => {
                  const res = await apiRequest<{ result: { synced?: number; revoked?: number } }>(
                    '/api/admin/communities/sync',
                    { method: 'POST', authMode: 'admin' }
                  );
                  onNotify(`Community access sync finished (${JSON.stringify(res.result)})`);
                  await loadAll();
                }}
                className="px-3 py-1.5 rounded-lg bg-[#D4AF37] text-[#080D15] font-bold inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Sync All Access
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {commState.communities.map((c) => (
              <div key={c.id} className="rounded-lg bg-[#080D15] border border-slate-800 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-bold text-[#F8FAFC]">{c.name}</div>
                    <div className="text-[11px] text-[#94A3B8] font-mono-num">{c.code} · {c.communityType}</div>
                  </div>
                  <label className="inline-flex items-center gap-1.5">
                    <input id={`comm-act-${c.id}`} type="checkbox" defaultChecked={c.isActive} className="accent-[#D4AF37]" />
                    <span>Active</span>
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] text-[#94A3B8]">Telegram Chat ID</label>
                    <input
                      id={`comm-chat-${c.id}`}
                      defaultValue={c.chatId}
                      placeholder="-100xxxxxxxxxx"
                      className="w-full mt-0.5 rounded bg-[#111827] border border-slate-700 px-2 py-1 font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-[#94A3B8]">Min VIP Tier</label>
                    <select id={`comm-tier-${c.id}`} defaultValue={c.minMembershipTier} className="w-full mt-0.5 rounded bg-[#111827] border border-slate-700 px-2 py-1">
                      <option value="bronze">Bronze</option>
                      <option value="silver">Silver</option>
                      <option value="gold">Gold</option>
                      <option value="platinum">Platinum</option>
                      <option value="diamond">Diamond</option>
                    </select>
                  </div>
                </div>
                <button
                  onClick={async () => {
                    const chatId = (document.getElementById(`comm-chat-${c.id}`) as HTMLInputElement).value;
                    const minMembershipTier = (document.getElementById(`comm-tier-${c.id}`) as HTMLSelectElement).value;
                    const isActive = (document.getElementById(`comm-act-${c.id}`) as HTMLInputElement).checked;
                    await apiRequest(`/api/admin/communities/${c.id}`, {
                      method: 'PATCH',
                      authMode: 'admin',
                      body: JSON.stringify({ chatId: chatId.trim() || null, minMembershipTier, isActive }),
                    });
                    onNotify(`Updated Telegram community ${c.name}`);
                    await loadAll();
                  }}
                  className="px-3 py-1 rounded bg-[#D4AF37] text-[#080D15] font-bold"
                >
                  Save Community
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* System Monitoring, 14 Background Jobs & Notification Queue */}
      {monitorState && (
        <div className="space-y-4">
          <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Server className="w-4 h-4 text-[#D4AF37]" />
                <h3 className="text-sm font-bold text-[#F8FAFC]">Background Worker Jobs & Health</h3>
              </div>
              <span className="font-mono-num text-[11px] text-[#94A3B8]">
                Instruments: {monitorState.instrumentsSummary.enabled}/{monitorState.instrumentsSummary.total} enabled · Pending Queue: {monitorState.pendingQueueCount}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {monitorState.jobs.map((j) => (
                <div key={j.id} className="rounded-lg bg-[#080D15] border border-slate-800 p-3 flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="font-mono-num font-bold text-[#F8FAFC] flex items-center gap-2">
                      <Cpu className="w-3.5 h-3.5 text-[#D4AF37]" />
                      <span className="truncate">{j.jobKey}</span>
                    </div>
                    <div className="text-[11px] text-[#94A3B8] truncate">
                      Status: <span className={j.lastStatus === 'error' ? 'text-[#EF4444]' : 'text-[#10B981]'}>{j.lastStatus}</span> · Every {j.intervalSeconds}s
                    </div>
                    {j.lastMessage && <div className="text-[10px] text-[#64748B] truncate">{j.lastMessage}</div>}
                  </div>
                  <button
                    disabled={runningJobKey === j.jobKey}
                    onClick={async () => {
                      setRunningJobKey(j.jobKey);
                      try {
                        await apiRequest(`/api/admin/jobs/${j.jobKey}/run`, { method: 'POST', authMode: 'admin' });
                        onNotify(`Job ${j.jobKey} executed`);
                        await loadAll();
                      } catch (err) {
                        onNotify(err instanceof Error ? err.message : `Job ${j.jobKey} failed`);
                      } finally {
                        setRunningJobKey(null);
                      }
                    }}
                    className="px-2.5 py-1.5 rounded bg-[#D4AF37] text-[#080D15] font-bold shrink-0 inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    <Play className="w-3 h-3" /> {runningJobKey === j.jobKey ? 'Running' : 'Run Now'}
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-2">
            <div className="flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-[#D4AF37]" />
              <h3 className="text-sm font-bold text-[#F8FAFC]">Notification Delivery Queue</h3>
            </div>
            {monitorState.notificationQueue.length === 0 ? (
              <p className="text-[#94A3B8]">Notification queue is empty.</p>
            ) : (
              <div className="space-y-1.5 max-h-52 overflow-y-auto font-mono-num text-[11px]">
                {monitorState.notificationQueue.slice(0, 20).map((q) => (
                  <div key={q.id} className="flex justify-between border-t border-slate-800 pt-1.5 gap-2">
                    <span className="truncate">
                      #{q.id} [{q.category}] {q.title}
                    </span>
                    <span className={q.status === 'sent' ? 'text-[#10B981]' : q.status === 'failed' ? 'text-[#EF4444]' : 'text-[#D4AF37]'}>
                      {q.status} (try {q.attempts})
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
