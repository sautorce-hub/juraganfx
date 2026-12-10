import getpass, pathlib
p = pathlib.Path(".env")
lines = p.read_text().splitlines()
env = {}
for line in lines:
    if "=" in line and not line.strip().startswith("#"):
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip()
def ask(label, key, secret=True):
    cur = env.get(key, "")
    print(label + " [" + key + "] saat ini: " + ("TERISI" if cur else "KOSONG") + " - Enter untuk lewati")
    fn = getpass.getpass if secret else input
    val = fn(f"{label}: ").strip()
    if val:
        env[key] = val
        print("  -> diisi")
    else:
        print("  -> dilewati")
print("Isi kunci integrasi di VPS ini saja. Jangan kirim kunci ke chat.")
print("Tekan Enter untuk melewati kunci yang belum ada.")
ask("Market data API key (TwelveData)", "MARKET_DATA_API_KEY")
ask("Gemini API key", "GEMINI_API_KEY")
ask("OpenAI API key", "OPENAI_API_KEY")
ask("Upstage API key", "UPSTAGE_API_KEY")
ask("Exchange rate API key", "EXCHANGE_RATE_API_KEY")
ask("Exness API key", "EXNESS_API_KEY")
ask("Exness secret key", "EXNESS_SECRET_KEY")
ask("Exness API base URL", "EXNESS_API_BASE_URL", secret=False)
ask("Exness IB link", "EXNESS_IB_LINK", secret=False)
ask("HFM API key", "HFM_API_KEY")
ask("HFM API secret", "HFM_API_SECRET")
ask("HFM API base URL", "HFM_API_BASE_URL", secret=False)
ask("HFM IB link", "HFM_IB_LINK", secret=False)
ask("Telegram VIP channel ID", "TELEGRAM_VIP_CHANNEL_ID", secret=False)
ask("Telegram Gold group ID", "TELEGRAM_GOLD_GROUP_ID", secret=False)
ask("Telegram Platinum group ID", "TELEGRAM_PLATINUM_GROUP_ID", secret=False)
ask("Telegram Diamond group ID", "TELEGRAM_DIAMOND_GROUP_ID", secret=False)
ask("Telegram public group ID", "TELEGRAM_PUBLIC_GROUP_ID", secret=False)
ask("Telegram educational channel ID", "TELEGRAM_EDUCATIONAL_CHANNEL_ID", secret=False)
ask("Telegram support handle", "TELEGRAM_SUPPORT_HANDLE", secret=False)
ask("Telegram super admin IDs (pisah koma)", "TELEGRAM_SUPER_ADMIN_IDS", secret=False)
out = []
seen = set()
for line in lines:
    if "=" in line and not line.strip().startswith("#"):
        k = line.split("=", 1)[0].strip()
        out.append(f"{k}={env.get(k, )}")
        seen.add(k)
    else:
        out.append(line)
for k, v in env.items():
    if k not in seen:
        out.append(f"{k}={v}")
p.write_text("\n".join(out) + "\n")
print("Selesai. .env diperbarui di VPS ini saja.")
