# Juragan FX — Ubuntu VPS Deployment Guide

## 1. Prerequisites
- Ubuntu 22.04+ LTS
- Node.js 20+ (`nvm` or NodeSource)
- PostgreSQL 15+
- Nginx & Certbot (`sudo apt install nginx certbot python3-certbot-nginx`)
- PM2 (`npm install -g pm2`)

## 2. Database Setup & Migrations
```bash
sudo -u postgres psql -c "CREATE USER juraganfx WITH PASSWORD 'STRONG_PASSWORD';"
sudo -u postgres psql -c "CREATE DATABASE juragan_fx OWNER juraganfx;"
```
Configure `.env` from `.env.example` with `DATABASE_URL="postgresql://juraganfx:STRONG_PASSWORD@127.0.0.1:5432/juragan_fx"`.

Run Drizzle migrations:
```bash
npm install
npm run db:generate
npm run db:migrate
```

## 3. Build & Start with PM2
```bash
npm run build
sudo mkdir -p /var/log/juragan-fx
pm2 start deploy/ecosystem.config.cjs
pm2 save
pm2 startup
```

## 4. Nginx & HTTPS
```bash
sudo cp deploy/nginx.conf /etc/nginx/sites-available/juragan-fx
sudo ln -s /etc/nginx/sites-available/juragan-fx /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d yourdomain.com
```

## 5. BotFather & Telegram Webhook Setup
1. Message `@BotFather`: `/newbot` and `/newapp` pointing to `https://yourdomain.com/app`.
2. Set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_MINI_APP_SHORT_NAME`, `TELEGRAM_WEBHOOK_SECRET`, and `APP_URL=https://yourdomain.com` in `.env`.
3. Register webhook:
```bash
curl -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  -H "Content-Type: application/json" \
  -d "{\"url\":\"https://yourdomain.com/api/telegram/webhook\",\"secret_token\":\"${TELEGRAM_WEBHOOK_SECRET}\"}"
```

## 6. Database Backup & Restore
Backup:
```bash
pg_dump "$DATABASE_URL" --format=custom --file="juragan_fx_$(date +%F).dump"
```
Restore:
```bash
pg_restore --dbname="$DATABASE_URL" --clean --if-exists juragan_fx_YYYY-MM-DD.dump
```
