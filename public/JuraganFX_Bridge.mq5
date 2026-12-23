//+------------------------------------------------------------------+
//| JuraganFX_Bridge.mq5                                             |
//| EA Bridge Robot Trading Juragan FX (tanpa MetaApi).              |
//| EA ini berjalan di MT5 member (demo/live), terhubung ke server   |
//| Juragan FX, menerima perintah bot XAU dan mengeksekusinya di     |
//| akun member sendiri. Password MT5 TIDAK pernah dikirim ke mana   |
//| pun. Satu posisi per bot, tanpa martingale/grid/layering.        |
//|                                                                  |
//| Cara pasang:                                                     |
//| 1. Salin file ini ke MQL5/Experts, compile di MetaEditor (F7).   |
//| 2. Tools > Options > Expert Advisors > centang                   |
//|    "Allow WebRequest for listed URL", tambah:                    |
//|    https://app.spudgo.fun                                        |
//| 3. Nyalakan tombol Algo Trading di MT5.                          |
//| 4. Pasang EA di chart XAUUSD (mis. XAUUSDm), isi Kode Pairing    |
//|    dari Mini App Juragan FX > Robot Trading > Akun Exness.       |
//| 5. Status di Mini App harus berubah jadi Online.                 |
//| Uji di akun DEMO dulu. MT5 harus tetap menyala agar EA online.   |
//+------------------------------------------------------------------+
#property copyright "Juragan FX"
#property version   "1.00"
#property strict

input string InpPairingCode = "";            // Kode Pairing dari Mini App (sekali pakai)
input string InpServerUrl   = "https://app.spudgo.fun"; // URL server Juragan FX
input int    InpPollSeconds = 3;             // Interval polling perintah (detik)
input long   InpMagic       = 770001;        // Magic number robot Juragan FX
input int    InpSlippage    = 30;           // Deviasi harga maks (points)

string   g_token       = "";
string   g_status      = "Belum terhubung";
datetime g_lastBeat    = 0;
bool     g_paired      = false;

//+------------------------------------------------------------------+
//| Util JSON sederhana (tanpa library eksternal)                    |
//+------------------------------------------------------------------+
string JsonEscape(string s)
  {
   StringReplace(s, "\\", "\\\\");
   StringReplace(s, "\"", "\\\"");
   return s;
  }

string JsonGetString(string json, string key)
  {
   string pat = "\"" + key + "\"";
   int p = StringFind(json, pat);
   if(p < 0) return "";
   p = StringFind(json, ":", p + StringLen(pat));
   if(p < 0) return "";
   p++;
   while(p < StringLen(json) && (StringGetCharacter(json, p) == ' ')) p++;
   if(p >= StringLen(json)) return "";
   if(StringGetCharacter(json, p) == '"')
     {
      int e = StringFind(json, "\"", p + 1);
      if(e < 0) return "";
      return StringSubstr(json, p + 1, e - p - 1);
     }
   int e = p;
   while(e < StringLen(json))
     {
      ushort c = StringGetCharacter(json, e);
      if(c == ',' || c == '}' || c == ']') break;
      e++;
     }
   string v = StringSubstr(json, p, e - p);
   StringTrimLeft(v);
   StringTrimRight(v);
   if(v == "null") return "";
   return v;
  }

double JsonGetDouble(string json, string key)
  {
   string v = JsonGetString(json, key);
   if(v == "") return 0.0;
   return StringToDouble(v);
  }

long JsonGetLong(string json, string key)
  {
   string v = JsonGetString(json, key);
   if(v == "") return 0;
   return StringToInteger(v);
  }

//+------------------------------------------------------------------+
//| HTTP POST/GET JSON via WebRequest                                |
//+------------------------------------------------------------------+
int HttpJson(string method, string path, string body, string &response)
  {
   string url = InpServerUrl + path;
   string headers = "Content-Type: application/json\r\n";
   if(g_token != "")
      headers += "Authorization: Bearer " + g_token + "\r\n";
   char post[];
   char result[];
   string resultHeaders;
   if(body != "")
      StringToCharArray(body, post, 0, StringLen(body), CP_UTF8);
   ResetLastError();
   int code = WebRequest(method, url, headers, 8000, post, result, resultHeaders);
   response = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   if(code == -1)
     {
      int err = GetLastError();
      if(err == 4014)
         g_status = "WebRequest ditolak: Allow WebRequest + tambah " + InpServerUrl + " di Tools > Options > Expert Advisors";
      else
         g_status = "WebRequest error " + IntegerToString(err);
      Print("JuraganFX Bridge: ", g_status);
     }
   return code;
  }

string AccountMode()
  {
   return (AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_DEMO) ? "demo" : "live";
  }

string AccountInfoJson()
  {
   return "\"login\":\"" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "\""
        + ",\"server\":\"" + JsonEscape(AccountInfoString(ACCOUNT_SERVER)) + "\""
        + ",\"mode\":\"" + AccountMode() + "\""
        + ",\"balance\":" + DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 2)
        + ",\"equity\":" + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 2)
        + ",\"currency\":\"" + JsonEscape(AccountInfoString(ACCOUNT_CURRENCY)) + "\""
        + ",\"xauSymbol\":\"" + JsonEscape(_Symbol) + "\""
        + ",\"algoTrading\":" + (TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) ? "true" : "false");
  }

string PositionsJson()
  {
   string out = "[";
   bool first = true;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      if(PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      if(!first) out += ",";
      first = false;
      out += "{\"ticket\":\"" + IntegerToString((long)ticket) + "\""
           + ",\"symbol\":\"" + JsonEscape(PositionGetString(POSITION_SYMBOL)) + "\""
           + ",\"side\":\"" + (PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? "BUY" : "SELL") + "\""
           + ",\"volume\":" + DoubleToString(PositionGetDouble(POSITION_VOLUME), 2)
           + ",\"priceOpen\":" + DoubleToString(PositionGetDouble(POSITION_PRICE_OPEN), 2)
           + ",\"profit\":" + DoubleToString(PositionGetDouble(POSITION_PROFIT), 2)
           + ",\"comment\":\"" + JsonEscape(PositionGetString(POSITION_COMMENT)) + "\"}";
     }
   out += "]";
   return out;
  }

string ClosedDealsJson()
  {
   string out = "[";
   bool first = true;
   datetime from = TimeCurrent() - 7 * 24 * 3600;
   if(HistorySelect(from, TimeCurrent()))
     {
      int total = HistoryDealsTotal();
      int sent = 0;
      for(int i = total - 1; i >= 0 && sent < 30; i--)
        {
         ulong deal = HistoryDealGetTicket(i);
         if(deal == 0) continue;
         if(HistoryDealGetInteger(deal, DEAL_MAGIC) != InpMagic) continue;
         if(HistoryDealGetInteger(deal, DEAL_ENTRY) != DEAL_ENTRY_OUT) continue;
         if(!first) out += ",";
         first = false;
         sent++;
         out += "{\"ticket\":\"" + IntegerToString(HistoryDealGetInteger(deal, DEAL_POSITION_ID)) + "\""
              + ",\"price\":" + DoubleToString(HistoryDealGetDouble(deal, DEAL_PRICE), 2)
              + ",\"profitUsd\":" + DoubleToString(HistoryDealGetDouble(deal, DEAL_PROFIT)
                    + HistoryDealGetDouble(deal, DEAL_SWAP)
                    + HistoryDealGetDouble(deal, DEAL_COMMISSION), 2)
              + "}";
        }
     }
   out += "]";
   return out;
  }

//+------------------------------------------------------------------+
//| Pairing: tukar kode sekali pakai dengan token EA                 |
//+------------------------------------------------------------------+
bool PairWithServer()
  {
   string code = InpPairingCode;
   StringTrimLeft(code);
   StringTrimRight(code);
   if(code == "")
     {
      g_status = "Isi Kode Pairing dari Mini App di input EA";
      return false;
     }
   string body = "{\"code\":\"" + JsonEscape(code) + "\"," + AccountInfoJson() + "}";
   string resp;
   int http = HttpJson("POST", "/api/ea-bridge/pair", body, resp);
   if(http != 200)
     {
      g_status = "Pairing gagal (" + IntegerToString(http) + "): " + JsonGetString(resp, "error");
      Print("JuraganFX Bridge: ", g_status);
      return false;
     }
   g_token = JsonGetString(resp, "token");
   if(g_token == "")
     {
      g_status = "Pairing gagal: token kosong dari server";
      return false;
     }
   // Simpan token di terminal (bertahan restart MT5), per akun+server.
   string gv = "JFX_EA_TOKEN_" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN));
   GlobalVariableSet(gv, 1.0);
   // GlobalVariable hanya angka; token disimpan di file lokal terminal.
   int fh = FileOpen("JuraganFX_Bridge_token.txt", FILE_WRITE | FILE_TXT | FILE_ANSI);
   if(fh != INVALID_HANDLE)
     {
      FileWriteString(fh, g_token);
      FileClose(fh);
     }
   g_paired = true;
   g_status = "Terhubung (" + AccountMode() + ")";
   Print("JuraganFX Bridge: pairing berhasil, mode ", AccountMode());
   return true;
  }

bool LoadSavedToken()
  {
   int fh = FileOpen("JuraganFX_Bridge_token.txt", FILE_READ | FILE_TXT | FILE_ANSI);
   if(fh == INVALID_HANDLE) return false;
   g_token = FileReadString(fh);
   FileClose(fh);
   StringTrimLeft(g_token);
   StringTrimRight(g_token);
   if(g_token == "") return false;
   g_paired = true;
   return true;
  }

//+------------------------------------------------------------------+
//| Heartbeat + ambil perintah                                       |
//+------------------------------------------------------------------+
void SendHeartbeat()
  {
   string body = "{" + AccountInfoJson()
               + ",\"positions\":" + PositionsJson()
               + ",\"closedDeals\":" + ClosedDealsJson() + "}";
   string resp;
   int http = HttpJson("POST", "/api/ea-bridge/heartbeat", body, resp);
   if(http == 200)
     {
      g_lastBeat = TimeCurrent();
      g_status = "Online (" + AccountMode() + ")";
     }
   else if(http == 401)
     {
      g_status = "Token ditolak/dicabut. Buat kode pairing baru di Mini App, isi ulang input EA";
      g_paired = false;
      g_token = "";
     }
   else
      g_status = "Heartbeat gagal (" + IntegerToString(http) + ")";
  }

bool PositionExistsForBot(long botId)
  {
   string needle = "JFX bot " + IntegerToString(botId);
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      if(PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      if(StringFind(PositionGetString(POSITION_COMMENT), needle) >= 0)
         return true;
     }
   return false;
  }

ulong FindTicketForBot(long botId)
  {
   string needle = "JFX bot " + IntegerToString(botId);
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      if(PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      if(StringFind(PositionGetString(POSITION_COMMENT), needle) >= 0)
         return ticket;
     }
   return 0;
  }

void ReportResult(long commandId, bool success, ulong ticket, double price,
                  double profit, string error, int retcode)
  {
   string body = "{\"commandId\":" + IntegerToString(commandId)
               + ",\"success\":" + (success ? "true" : "false")
               + ",\"ticket\":" + (ticket > 0 ? "\"" + IntegerToString((long)ticket) + "\"" : "null")
               + ",\"price\":" + (price > 0 ? DoubleToString(price, 2) : "null")
               + ",\"profitUsd\":" + DoubleToString(profit, 2)
               + ",\"symbol\":\"" + JsonEscape(_Symbol) + "\""
               + ",\"error\":" + (error != "" ? "\"" + JsonEscape(error) + "\"" : "null")
               + ",\"retcode\":" + IntegerToString(retcode) + "}";
   string resp;
   HttpJson("POST", "/api/ea-bridge/command-result", body, resp);
  }

bool CloseTicket(ulong ticket, double &closePrice, double &profit, string &error, int &retcode)
  {
   if(!PositionSelectByTicket(ticket))
     {
      error = "Posisi ticket " + IntegerToString((long)ticket) + " tidak ditemukan (mungkin sudah tertutup)";
      retcode = 0;
      // Anggap selesai: posisi memang sudah tidak ada.
      return true;
     }
   long type = PositionGetInteger(POSITION_TYPE);
   double volume = PositionGetDouble(POSITION_VOLUME);
   string symbol = PositionGetString(POSITION_SYMBOL);
   profit = PositionGetDouble(POSITION_PROFIT) + PositionGetDouble(POSITION_SWAP);
   MqlTick tick;
   if(!SymbolInfoTick(symbol, tick))
     {
      error = "Harga simbol tidak tersedia";
      return false;
     }
   MqlTradeRequest req = {};
   MqlTradeResult res = {};
   req.action = TRADE_ACTION_DEAL;
   req.position = ticket;
   req.symbol = symbol;
   req.volume = volume;
   req.type = (type == POSITION_TYPE_BUY) ? ORDER_TYPE_SELL : ORDER_TYPE_BUY;
   req.price = (type == POSITION_TYPE_BUY) ? tick.bid : tick.ask;
   req.deviation = InpSlippage;
   req.magic = InpMagic;
   req.comment = "JFX close";
   req.type_filling = ORDER_FILLING_IOC;
   if(!OrderSend(req, res))
     {
      retcode = (int)res.retcode;
      error = "OrderSend tutup gagal retcode " + IntegerToString(retcode);
      return false;
     }
   retcode = (int)res.retcode;
   closePrice = res.price;
   return (res.retcode == TRADE_RETCODE_DONE || res.retcode == TRADE_RETCODE_DONE_PARTIAL);
  }

void ExecuteCommand(string cmdJson)
  {
   long commandId = JsonGetLong(cmdJson, "id");
   string type = JsonGetString(cmdJson, "type");
   long botId = JsonGetLong(cmdJson, "botId");
   if(commandId <= 0 || type == "") return;

   if(!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED))
     {
      ReportResult(commandId, false, 0, 0, 0,
                   "Algo Trading mati di MT5. Nyalakan tombol Algo Trading.", 0);
      return;
     }

   if(type == "OPEN")
     {
      string side = JsonGetString(cmdJson, "side");
      double lot = JsonGetDouble(cmdJson, "lotSize");
      double sl = JsonGetDouble(cmdJson, "stopLoss");
      double tp = JsonGetDouble(cmdJson, "takeProfit");
      // Idempotent: satu posisi per bot. Perintah yang sama dikirim ulang
      // tidak membuka posisi kedua.
      ulong existing = FindTicketForBot(botId);
      if(existing > 0 && PositionSelectByTicket(existing))
        {
         ReportResult(commandId, true, existing,
                      PositionGetDouble(POSITION_PRICE_OPEN), 0, "", 0);
         return;
        }
      if(lot <= 0)
        {
         ReportResult(commandId, false, 0, 0, 0, "Lot tidak valid dari server", 0);
         return;
        }
      MqlTick tick;
      if(!SymbolInfoTick(_Symbol, tick))
        {
         ReportResult(commandId, false, 0, 0, 0, "Harga XAU tidak tersedia di chart ini", 0);
         return;
        }
      MqlTradeRequest req = {};
      MqlTradeResult res = {};
      req.action = TRADE_ACTION_DEAL;
      req.symbol = _Symbol;
      req.volume = lot;
      req.type = (side == "BUY") ? ORDER_TYPE_BUY : ORDER_TYPE_SELL;
      req.price = (side == "BUY") ? tick.ask : tick.bid;
      req.sl = sl;
      req.tp = tp;
      req.deviation = InpSlippage;
      req.magic = InpMagic;
      req.comment = "JFX bot " + IntegerToString(botId);
      req.type_filling = ORDER_FILLING_IOC;
      if(!OrderSend(req, res))
        {
         ReportResult(commandId, false, 0, 0, 0,
                      "OrderSend gagal retcode " + IntegerToString((int)res.retcode),
                      (int)res.retcode);
         return;
        }
      bool ok = (res.retcode == TRADE_RETCODE_DONE || res.retcode == TRADE_RETCODE_DONE_PARTIAL);
      ulong ticket = ok ? FindTicketForBot(botId) : 0;
      ReportResult(commandId, ok, ticket, res.price, 0,
                   ok ? "" : "Broker menolak order retcode " + IntegerToString((int)res.retcode),
                   (int)res.retcode);
      return;
     }

   if(type == "CLOSE" || type == "STOP")
     {
      string ticketStr = JsonGetString(cmdJson, "ticket");
      ulong ticket = (ticketStr != "") ? (ulong)StringToInteger(ticketStr) : FindTicketForBot(botId);
      if(ticket == 0)
        {
         // Tidak ada posisi robot untuk bot ini: selesai tanpa order.
         ReportResult(commandId, true, 0, 0, 0, "", 0);
         return;
        }
      double closePrice = 0, profit = 0;
      string error = "";
      int retcode = 0;
      bool ok = CloseTicket(ticket, closePrice, profit, error, retcode);
      ReportResult(commandId, ok, ticket, closePrice, profit, error, retcode);
      return;
     }

   ReportResult(commandId, false, 0, 0, 0, "Tipe perintah tidak dikenal: " + type, 0);
  }

void PollCommand()
  {
   string resp;
   int http = HttpJson("GET", "/api/ea-bridge/next-command", "", resp);
   if(http == 401)
     {
      g_status = "Token ditolak/dicabut. Pairing ulang dari Mini App";
      g_paired = false;
      g_token = "";
      return;
     }
   if(http != 200) return;
   if(StringFind(resp, "\"command\":null") >= 0) return;
   int p = StringFind(resp, "\"command\":");
   if(p < 0) return;
   string cmdJson = StringSubstr(resp, p);
   ExecuteCommand(cmdJson);
  }

void DrawPanel()
  {
   string text = "Juragan FX EA Bridge\n"
               + "Status: " + g_status + "\n"
               + "Akun: " + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))
               + " (" + AccountMode() + ") " + AccountInfoString(ACCOUNT_SERVER) + "\n"
               + "Simbol: " + _Symbol + "  Magic: " + IntegerToString(InpMagic) + "\n"
               + "Heartbeat: " + (g_lastBeat > 0 ? TimeToString(g_lastBeat, TIME_SECONDS) : "-");
   Comment(text);
  }

//+------------------------------------------------------------------+
int OnInit()
  {
   if(StringFind(_Symbol, "XAU") < 0)
      Print("JuraganFX Bridge: PERINGATAN chart bukan XAU (", _Symbol,
            "). Pasang EA di chart XAUUSD Exness.");
   LoadSavedToken();
   if(!g_paired)
      PairWithServer();
   if(g_paired)
      SendHeartbeat();
   EventSetTimer(MathMax(2, InpPollSeconds));
   DrawPanel();
   return INIT_SUCCEEDED;
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
   Comment("");
  }

void OnTimer()
  {
   if(!g_paired)
     {
      // Coba pairing lagi (mis. kode baru diisi / WebRequest baru diizinkan).
      if(PairWithServer())
         SendHeartbeat();
      DrawPanel();
      return;
     }
   SendHeartbeat();
   PollCommand();
   DrawPanel();
  }
//+------------------------------------------------------------------+
