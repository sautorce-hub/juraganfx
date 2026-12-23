import React, { useEffect, useState } from 'react';
import { Award, CheckCircle2, Crown, ExternalLink, Lock, MessageSquare, Send, Users } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';
import { hapticResult, hapticTap } from '../../lib/telegram.ts';
import { formatMinTierLabel } from './MembershipGateUi.tsx';
import { MiniAppView } from './types.ts';

interface CommunityPayload {
  enabled: boolean;
  botConfigured: boolean;
  effectiveTier: string;
  communities: Array<{
    id: number;
    code: string;
    name: string;
    descriptionId: string;
    descriptionEn: string;
    minMembershipTier: string;
    eligible: boolean;
    chatConfigured: boolean;
    readyForInvite: boolean;
    accessRecord: {
      status: string;
      inviteLink: string | null;
      inviteExpiresAt: string | null;
    } | null;
  }>;
}

export function VipCommunityView({
  lang,
  onNavigate,
}: {
  lang: Lang;
  onNavigate?: (view: MiniAppView) => void;
}) {
  const [data, setData] = useState<CommunityPayload | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [inviteInfo, setInviteInfo] = useState<
    Record<number, { inviteUrl: string | null; expiresAt: string | null; diagnostic: string | null }>
  >({});
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = async () => {
    setErrorMsg(null);
    const res = await apiRequest<CommunityPayload>('/api/community');
    setData(res);
  };

  useEffect(() => {
    load().catch((err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load VIP community access');
    });
  }, []);

  const requestInvite = async (communityId: number) => {
    setBusyId(communityId);
    hapticTap('medium');
    try {
      const res = await apiRequest<{
        configured: boolean;
        inviteUrl: string | null;
        expiresAt: string | null;
        diagnostic: string | null;
      }>(`/api/community/${communityId}/invite`, { method: 'POST' });
      setInviteInfo((prev) => ({ ...prev, [communityId]: res }));
      if (res.inviteUrl) hapticResult('success');
    } catch (err) {
      setInviteInfo((prev) => ({
        ...prev,
        [communityId]: {
          inviteUrl: null,
          expiresAt: null,
          diagnostic: err instanceof Error ? err.message : 'Invite generation failed',
        },
      }));
      hapticResult('error');
    } finally {
      setBusyId(null);
    }
  };

  if (errorMsg) {
    return (
      <div className="rounded-2xl jfx-glass p-6 text-center space-y-3 text-xs">
        <div className="w-11 h-11 rounded-2xl bg-[#F97316]/15 border border-[#F97316]/40 flex items-center justify-center mx-auto text-[#FFB25E]">
          <Lock className="w-5 h-5" />
        </div>
        <div className="text-sm font-bold text-[#FFF8F0]">
          {lang === 'id' ? 'Akses Komunitas VIP Terkunci' : 'VIP Community Access Locked'}
        </div>
        <p className="text-[#B8A99A] max-w-md mx-auto">{errorMsg}</p>
        {onNavigate && (
          <div className="flex flex-wrap justify-center gap-2 pt-1">
            <button
              onClick={() => onNavigate('onboarding')}
              className="px-3.5 py-2 rounded-xl bg-[#F97316] text-[#0A0908] font-bold"
            >
              {lang === 'id' ? 'Daftar via Link IB' : 'Register via IB Link'}
            </button>
            <button
              onClick={() => onNavigate('vip')}
              className="px-3.5 py-2 rounded-xl bg-[#0A0908] border border-[#F97316]/40 text-[#FFB25E] font-bold"
            >
              {lang === 'id' ? 'Lihat Benefit VIP' : 'View VIP Benefits'}
            </button>
          </div>
        )}
      </div>
    );
  }

  if (!data) {
    return <div className="h-44 rounded-2xl jfx-skeleton" />;
  }

  return (
    <div className="space-y-4 text-xs">
      <div className="rounded-2xl jfx-glass-gold p-4 flex items-center justify-between gap-3">
        <div>
          <div className="text-sm font-bold text-[#FFF8F0] flex items-center gap-2">
            <Users className="w-4 h-4 text-[#F97316]" />
            <span>{lang === 'id' ? 'Komunitas Telegram VIP Eksklusif' : 'Exclusive VIP Telegram Communities'}</span>
          </div>
          <p className="text-[11px] text-[#B8A99A] mt-1">
            {lang === 'id'
              ? `Tier aktif Anda: ${data.effectiveTier.toUpperCase()}. Tautan undangan bersifat single-use (15 menit) dan terverifikasi otomatis oleh bot.`
              : `Your active tier: ${data.effectiveTier.toUpperCase()}. Invite links are single-use (15 min expiry) and auto-verified by our bot.`}
          </p>
        </div>
        {onNavigate && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => onNavigate('vip_chat')}
              className="px-3 py-1.5 rounded-xl bg-[#F97316] text-[#0A0908] font-bold inline-flex items-center gap-1"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>{lang === 'id' ? 'Chat Diskusi VIP' : 'VIP Chat'}</span>
            </button>
            <button
              onClick={() => onNavigate('vip')}
              className="px-3 py-1.5 rounded-xl bg-[#0A0908] border border-[#F97316]/40 text-[#FFB25E] font-bold"
            >
              VIP Center
            </button>
          </div>
        )}
      </div>

      {!data.enabled && (
        <div className="rounded-xl bg-[#171310] border border-[#241C15] p-4 text-[#B8A99A]">
          {lang === 'id'
            ? 'Fitur komunitas Telegram VIP sedang dinonaktifkan oleh administrator.'
            : 'VIP Telegram Community access is currently disabled by administrator.'}
        </div>
      )}

      <div className="space-y-3">
        {data.communities.map((comm) => {
          const invite = inviteInfo[comm.id];
          return (
            <div key={comm.id} className={`rounded-2xl p-4 space-y-3 ${comm.eligible ? 'jfx-glass' : 'jfx-glass opacity-80'}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="font-bold text-sm text-[#FFF8F0] flex items-center gap-2">
                    <Crown className="w-4 h-4 text-[#F97316]" />
                    <span>{comm.name}</span>
                  </div>
                  <p className="text-[#B8A99A]">{lang === 'id' ? comm.descriptionId : comm.descriptionEn}</p>
                </div>
                <span className="px-2.5 py-1 rounded-lg bg-[#0A0908] border border-[#3A2E22] text-[10px] font-semibold text-[#FFB25E] shrink-0">
                  {formatMinTierLabel(comm.minMembershipTier)}
                </span>
              </div>

              {!comm.eligible ? (
                <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#241C15]">
                  <span className="inline-flex items-center gap-1.5 text-[#B8A99A]">
                    <Lock className="w-3.5 h-3.5 text-[#C2703D]" />
                    <span>
                      {lang === 'id'
                        ? `Khusus member ${formatMinTierLabel(comm.minMembershipTier)}.`
                        : `Requires ${formatMinTierLabel(comm.minMembershipTier)}.`}
                    </span>
                  </span>
                  {onNavigate && (
                    <button
                      onClick={() => onNavigate('vip')}
                      className="px-3 py-1.5 rounded-lg bg-[#F97316]/15 border border-[#F97316]/40 text-[#FFB25E] font-bold"
                    >
                      {lang === 'id' ? 'Cek Syarat' : 'View Tiers'}
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-2 pt-2 border-t border-[#241C15]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[#10B981] font-semibold inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{lang === 'id' ? 'Memenuhi Syarat Akses' : 'Eligible for Access'}</span>
                    </span>
                    <button
                      onClick={() => requestInvite(comm.id)}
                      disabled={busyId === comm.id}
                      className="px-3.5 py-2 rounded-xl bg-[#F97316] text-[#0A0908] font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>{busyId === comm.id ? '...' : lang === 'id' ? 'Buat Tautan Undangan' : 'Generate Invite'}</span>
                    </button>
                  </div>

                  {invite?.inviteUrl && (
                    <div className="rounded-xl bg-[#10B981]/15 border border-[#10B981]/40 p-3 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-bold text-[#10B981]">Single-Use VIP Invite Ready</div>
                        <div className="text-[10px] text-[#B8A99A]">
                          Expires {invite.expiresAt ? new Date(invite.expiresAt).toLocaleTimeString() : 'in 15m'}
                        </div>
                      </div>
                      <a
                        href={invite.inviteUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-3 py-1.5 rounded-lg bg-[#10B981] text-[#0A0908] font-bold inline-flex items-center gap-1"
                      >
                        <span>Join Group</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  )}

                  {invite?.diagnostic && (
                    <div className="rounded-xl bg-[#0A0908] border border-[#241C15] p-2.5 text-[11px] text-[#B8A99A]">
                      {invite.diagnostic}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface BadgeItem {
  id: number;
  code: string;
  titleId: string;
  titleEn: string;
  descriptionId: string;
  descriptionEn: string;
  badgeColor: string;
  category: string;
  pointsReward: number;
  unlocked: boolean;
  unlockedAt: string | null;
}

export function BadgesView({ lang }: { lang: Lang }) {
  const [badges, setBadges] = useState<BadgeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<{ achievements?: BadgeItem[] }>('/api/rewards')
      .then((res) => setBadges(res.achievements || []))
      .catch((err) => setErrorMsg(err instanceof Error ? err.message : 'Rewards locked'))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return <div className="h-44 rounded-2xl jfx-skeleton" />;
  }

  if (errorMsg) {
    return (
      <div className="rounded-2xl jfx-glass p-6 text-center space-y-2 text-xs">
        <Lock className="w-6 h-6 text-[#F97316] mx-auto" />
        <div className="font-bold text-[#FFF8F0]">{lang === 'id' ? 'Lencana VIP Terkunci' : 'VIP Badges Locked'}</div>
        <p className="text-[#B8A99A]">{errorMsg}</p>
      </div>
    );
  }

  const unlockedCount = badges.filter((b) => b.unlocked).length;

  return (
    <div className="space-y-4 text-xs">
      <div className="rounded-2xl jfx-glass-gold p-4 flex items-center justify-between">
        <div>
          <h3 className="text-sm font-bold text-[#FFF8F0]">
            {lang === 'id' ? 'Koleksi Lencana VIP & Pencapaian' : 'Collectible VIP Badges & Milestones'}
          </h3>
          <p className="text-[11px] text-[#B8A99A]">
            {lang === 'id'
              ? `${unlockedCount} dari ${badges.length} lencana telah terbuka`
              : `${unlockedCount} of ${badges.length} badges unlocked`}
          </p>
        </div>
        <Award className="w-7 h-7 text-[#F97316]" />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {badges.map((b) => (
          <div
            key={b.id}
            className={`rounded-2xl p-4 space-y-2 border ${
              b.unlocked
                ? 'jfx-glass-gold border-[#F97316]/45'
                : 'jfx-glass opacity-75 border-[#241C15]'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div
                  className="w-9 h-9 rounded-xl flex items-center justify-center border shrink-0"
                  style={{
                    borderColor: b.unlocked ? b.badgeColor : '#3A2E22',
                    backgroundColor: b.unlocked ? `${b.badgeColor}22` : '#0A0908',
                    color: b.unlocked ? b.badgeColor : '#8A7B6B',
                  }}
                >
                  <Award className="w-5 h-5" />
                </div>
                <div>
                  <div className="font-bold text-[#FFF8F0]">{lang === 'id' ? b.titleId : b.titleEn}</div>
                  <div className="text-[11px] text-[#B8A99A]">+{b.pointsReward} JFX Pts</div>
                </div>
              </div>
              {b.unlocked ? (
                <span className="text-[10px] font-bold text-[#10B981]">UNLOCKED</span>
              ) : (
                <Lock className="w-3.5 h-3.5 text-[#8A7B6B]" />
              )}
            </div>
            <p className="text-[#B8A99A]">{lang === 'id' ? b.descriptionId : b.descriptionEn}</p>
            {b.unlockedAt && (
              <div className="text-[10px] text-[#FFB25E]">
                {lang === 'id' ? 'Diperoleh:' : 'Earned:'} {new Date(b.unlockedAt).toLocaleDateString()}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
