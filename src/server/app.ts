import cookieParser from 'cookie-parser';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { getDatabaseEngine } from '../db/index.ts';
import { apiErrorHandler } from './middleware/auth.ts';
import { adminRouter } from './routes/admin.ts';
import { authRouter } from './routes/auth.ts';
import { traderRouter } from './routes/trader.ts';
import { memberRouter } from './routes/member.ts';
import { ibChangeRouter } from './routes/ibChange.ts';
import { robotRouter } from './routes/robot.ts';
import { getTelegramWebhookMiddleware } from './services/telegram.ts';

export function createExpressApp() {
  const app = express();
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: false, // Managed cleanly for Vite / Telegram WebView iframe compatibility
      crossOriginEmbedderPolicy: false,
      frameguard: false, // Telegram Mini App runs inside Telegram WebView / iframe
    })
  );

  app.use(
    express.json({
      limit: '4mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    })
  );
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));
  app.use(cookieParser());

  // Prevent caching of sensitive API financial responses
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  });

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      app: process.env.APP_NAME || 'Juragan FX',
      databaseEngine: getDatabaseEngine(),
      timestamp: new Date().toISOString(),
    });
  });

  // Telegram Bot Webhook
  const webhookMw = getTelegramWebhookMiddleware();
  if (webhookMw) {
    app.post('/api/telegram/webhook', webhookMw);
  } else {
    app.post('/api/telegram/webhook', (_req, res) => {
      res.status(503).json({ error: 'TELEGRAM_BOT_TOKEN is not configured' });
    });
  }

  const adminAuthLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many admin auth attempts, please try again later' },
  });

  app.use('/api/auth', authLimiter, authRouter);
  app.use('/api/admin/auth', adminAuthLimiter);
  app.use('/api/admin', adminRouter);
  app.use('/api', memberRouter);
  app.use('/api', robotRouter);
  app.use('/api', ibChangeRouter);
  app.use('/api', traderRouter);

  app.use(apiErrorHandler);

  return app;
}
