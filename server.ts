// dotenv MUST load before any other import: ESM evaluates imports
// before this module's body runs, and src/db/index.ts binds the `db`
// instance at import time. With dotenv.config() after the imports,
// DATABASE_URL was still unset when `db` was created, so the server
// silently used the PGlite fallback even though .env had DATABASE_URL
// (and /api/health still reported "postgres" from the env label).
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { bootstrapDatabase } from './src/db/bootstrap.ts';
import { closeDatabase } from './src/db/index.ts';
import { createExpressApp } from './src/server/app.ts';
import { startBackgroundJobScheduler, stopBackgroundJobScheduler } from './src/server/services/jobs.ts';
import { attachVipChatWebSocketServer } from './src/server/services/vipChatWs.ts';
import { setupTelegramBotProfile } from './src/server/services/telegram.ts';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

async function startServer() {
  await bootstrapDatabase();

  const app = createExpressApp();

  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(
        express.static(distDir, {
          setHeaders: (res, filePath) => {
            if (filePath.endsWith('index.html')) {
              // Never cache the entry HTML: Telegram WebView otherwise
              // flashes the previous splash/logo after a redesign.
              res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            } else if (/-[A-Za-z0-9_-]{8,}\.(js|css)$/.test(filePath)) {
              res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            } else {
              res.setHeader('Cache-Control', 'public, max-age=86400');
            }
          },
        })
      );
      app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api/') || req.path.startsWith('/ws/')) return next();
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Juragan FX server running on port ${PORT} (${IS_PROD ? 'production' : 'development'})`);
  });

  attachVipChatWebSocketServer(server);

  startBackgroundJobScheduler();
  // Perintah + deskripsi bot terbaru (banner/menu/Ganti IB); gagal tidak fatal.
  void setupTelegramBotProfile();

  const shutdown = async (signal: string) => {
    console.log(`Received ${signal}, shutting down gracefully...`);
    stopBackgroundJobScheduler();
    server.close(async () => {
      await closeDatabase();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer().catch((err) => {
  console.error('Failed to start Juragan FX server:', err);
  process.exit(1);
});
