import type { Server as HttpServer, IncomingMessage } from 'node:http';
import { eq } from 'drizzle-orm';
import { WebSocket, WebSocketServer } from 'ws';
import { db } from '../../db/index.ts';
import { userSessions, users } from '../../db/schema.ts';
import { hashToken, verifySessionToken } from '../utils/crypto.ts';
import { getUserFeatureAccessSnapshot, registerVipSocketEvictor } from './ibVerification.ts';
import {
  assertVipRoomAccess,
  postVipChatMessage,
  registerVipChatRealtimeHooks,
  VipChatBroadcastEvent,
  VipChatOnlineParticipant,
} from './vipChat.ts';

interface ConnectedVipSocket extends WebSocket {
  userId?: number;
  firstName?: string;
  username?: string | null;
  tier?: string;
  isDevPreview?: boolean;
  roomCode?: string | null;
  isAlive?: boolean;
}

async function authenticateWsRequest(req: IncomingMessage) {
  const url = new URL(req.url || '/', 'http://localhost');
  const token = url.searchParams.get('token')?.trim();
  if (!token) return null;

  const payload = verifySessionToken<{ kind: string; userId: number; isDevPreview?: boolean }>(token);
  if (!payload || payload.kind !== 'user' || !payload.userId) return null;

  const tokenHash = hashToken(token);
  const [session] = await db
    .select()
    .from(userSessions)
    .where(eq(userSessions.tokenHash, tokenHash));

  if (!session || session.expiresAt < new Date()) return null;

  const isDevPreview = session.authSource === 'dev_preview' || Boolean(payload.isDevPreview);
  if (isDevPreview && process.env.NODE_ENV === 'production') return null;

  const [user] = await db.select().from(users).where(eq(users.id, payload.userId));
  if (!user || user.isBanned) return null;

  const snapshot = await getUserFeatureAccessSnapshot(db, user.id);
  const effectiveSuperAdmin = !isDevPreview && snapshot.isVipSuperAdmin;
  const hasVipChatAccess =
    (snapshot.hasActiveMembership || effectiveSuperAdmin) && snapshot.gates.vip_chat.allowed;

  return {
    userId: user.id,
    firstName: user.firstName,
    username: user.username,
    tier: snapshot.currentTier,
    ibVerified: snapshot.ibVerified,
    isVipSuperAdmin: effectiveSuperAdmin,
    vipChatAllowed: hasVipChatAccess,
    forbiddenReason:
      !snapshot.hasActiveMembership && !effectiveSuperAdmin
        ? 'Active VIP membership required'
        : !snapshot.gates.vip_chat.allowed
        ? `Requires ${snapshot.gates.vip_chat.minTier.toUpperCase()} VIP membership`
        : null,
    isDevPreview,
  };
}

export function attachVipChatWebSocketServer(httpServer: HttpServer) {
  const wss = new WebSocketServer({ noServer: true });

  const getOnlineParticipants = (roomCode: string): VipChatOnlineParticipant[] => {
    const byUser = new Map<number, VipChatOnlineParticipant>();
    for (const client of wss.clients) {
      const sock = client as ConnectedVipSocket;
      if (sock.readyState === WebSocket.OPEN && sock.roomCode === roomCode && sock.userId) {
        byUser.set(sock.userId, {
          userId: sock.userId,
          firstName: sock.firstName || 'VIP Trader',
          username: sock.username || null,
          tier: sock.tier || 'silver',
        });
      }
    }
    return Array.from(byUser.values());
  };

  const broadcastToRoom = (roomCode: string, payload: unknown) => {
    const serialized = JSON.stringify(payload);
    for (const client of wss.clients) {
      const sock = client as ConnectedVipSocket;
      if (sock.readyState === WebSocket.OPEN && sock.roomCode === roomCode) {
        sock.send(serialized);
      }
    }
  };

  const emitPresence = (roomCode: string | null | undefined) => {
    if (!roomCode) return;
    const onlineUsers = getOnlineParticipants(roomCode);
    broadcastToRoom(roomCode, {
      type: 'room:presence',
      roomCode,
      onlineCount: onlineUsers.length,
      onlineUsers,
    });
  };

  registerVipChatRealtimeHooks({
    broadcast: (event: VipChatBroadcastEvent) => {
      broadcastToRoom(event.roomCode, event);
    },
    getPresence: getOnlineParticipants,
  });

  registerVipSocketEvictor((userId: number, reason: string) => {
    for (const client of wss.clients) {
      const sock = client as ConnectedVipSocket;
      if (sock.userId === userId && sock.readyState === WebSocket.OPEN) {
        const leftRoom = sock.roomCode;
        sock.roomCode = null;
        try {
          sock.send(
            JSON.stringify({
              type: 'error',
              code: 'ACCESS_REVOKED',
              message: reason,
            })
          );
          sock.close(4003, reason.slice(0, 120));
        } catch {
          sock.terminate();
        }
        if (leftRoom) emitPresence(leftRoom);
      }
    }
  });

  httpServer.on('upgrade', async (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      if (url.pathname !== '/ws/vip-chat') {
        return; // Let other handlers handle or ignore non-VIP-chat upgrades
      }

      const auth = await authenticateWsRequest(req);
      if (!auth) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      if (!auth.vipChatAllowed) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        const client = ws as ConnectedVipSocket;
        client.userId = auth.userId;
        client.firstName = auth.firstName;
        client.username = auth.username;
        client.tier = auth.tier;
        client.isDevPreview = auth.isDevPreview;
        client.roomCode = null;
        client.isAlive = true;

        wss.emit('connection', client, req);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', (ws: ConnectedVipSocket) => {
    ws.send(
      JSON.stringify({
        type: 'connected',
        userId: ws.userId,
        tier: ws.tier,
      })
    );

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', async (raw) => {
      try {
        const parsed = JSON.parse(raw.toString()) as {
          type?: string;
          roomCode?: string;
          message?: string;
          instrumentTag?: string | null;
          replyToMessageId?: number | null;
          clientNonce?: string | null;
        };

        if (parsed.type === 'room:join' && parsed.roomCode) {
          const prevRoom = ws.roomCode;
          try {
            const { eff } = await assertVipRoomAccess(ws.userId!, parsed.roomCode);
            ws.tier = eff.tier;
            ws.roomCode = parsed.roomCode;
            if (prevRoom && prevRoom !== parsed.roomCode) {
              emitPresence(prevRoom);
            }
            emitPresence(parsed.roomCode);
            ws.send(
              JSON.stringify({
                type: 'room:joined',
                roomCode: parsed.roomCode,
              })
            );
          } catch (err) {
            ws.send(
              JSON.stringify({
                type: 'error',
                code: 'FORBIDDEN_ROOM',
                message: err instanceof Error ? err.message : 'Access denied',
              })
            );
            const snapshot = await getUserFeatureAccessSnapshot(db, ws.userId!);
            const hasAccess = (snapshot.hasActiveMembership || (!ws.isDevPreview && snapshot.isVipSuperAdmin)) && snapshot.gates.vip_chat.allowed;
            if (!hasAccess) {
              ws.close(4003, 'VIP Chat access revoked');
            }
          }
          return;
        }

        if (parsed.type === 'chat:send' && parsed.roomCode && typeof parsed.message === 'string') {
          if (ws.isDevPreview) {
            ws.send(
              JSON.stringify({
                type: 'error',
                code: 'DEV_PREVIEW_READONLY',
                message: 'Mode Dev Preview hanya bersifat baca. Gunakan akun VIP terverifikasi untuk mengirim chat.',
              })
            );
            return;
          }
          await postVipChatMessage(ws.userId!, parsed.roomCode, {
            message: parsed.message,
            instrumentTag: parsed.instrumentTag ?? null,
            replyToMessageId: parsed.replyToMessageId ?? null,
            clientNonce: parsed.clientNonce ?? null,
          });
          return;
        }

        if (parsed.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong' }));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Invalid WebSocket message';
        ws.send(
          JSON.stringify({
            type: 'error',
            message: msg,
          })
        );
        if (ws.userId) {
          const snapshot = await getUserFeatureAccessSnapshot(db, ws.userId);
          const hasAccess = (snapshot.hasActiveMembership || (!ws.isDevPreview && snapshot.isVipSuperAdmin)) && snapshot.gates.vip_chat.allowed;
          if (!hasAccess) {
            ws.close(4003, 'Access denied');
          }
        }
      }
    });

    ws.on('close', () => {
      const leftRoom = ws.roomCode;
      ws.roomCode = null;
      if (leftRoom) emitPresence(leftRoom);
    });
  });

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      const sock = client as ConnectedVipSocket;
      if (sock.isAlive === false) {
        const leftRoom = sock.roomCode;
        sock.roomCode = null;
        sock.terminate();
        if (leftRoom) emitPresence(leftRoom);
        continue;
      }
      sock.isAlive = false;
      sock.ping();
    }
  }, 30_000);

  wss.on('close', () => {
    clearInterval(heartbeat);
  });

  return wss;
}
