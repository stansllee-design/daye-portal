// 大業里便民服務網：網站 + 里辦後台
// 只用 Node.js 內建功能（需要 Node 22.5 以上），資料存在 SQLite 檔案。
// 環境變數：ADMIN_PASSWORD（里長主帳號 admin 的密碼，必填）、DATA_DIR（資料夾，Railway 請設 /data）、PORT
//          RESEND_API_KEY（選填，有新通報時寄通知信）、NOTIFY_EMAIL（選填，收通知的信箱，沒填就用基本資料裡的電子郵件）
//          GEMINI_API_KEY（選填，大業小幫手改用 Google Gemini 回答）、GEMINI_MODEL
//          ANTHROPIC_API_KEY（選填，改用 Claude 回答）、ANTHROPIC_MODEL；兩把都設時用 BOT_AI=gemini 或 claude 指定
//          BOT_DAILY_LIMIT（AI 每天最多回答幾次，預設 300）
//          ADMIN_2FA_OFF（緊急用：設為 1 時，里長主帳號登入暫時不用動態密碼，例如手機遺失時）
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const qr = require('./qr.js');

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const RESEND_API_KEY = process.env.RESEND_API_KEY || '';
const NOTIFY_EMAIL = process.env.NOTIFY_EMAIL || '';
const ADMIN_2FA_OFF = /^(1|true|yes)$/i.test(process.env.ADMIN_2FA_OFF || '');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'daye.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY, d TEXT, cat TEXT, t TEXT, b TEXT, m TEXT, pin INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS lins(n INTEGER PRIMARY KEY, leader TEXT DEFAULT '', tel TEXT DEFAULT '', area TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS photos(id INTEGER PRIMARY KEY, t TEXT, d TEXT, mime TEXT, data BLOB, created TEXT);
CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY, cat TEXT, loc TEXT, descr TEXT, name TEXT, tel TEXT,
  photo BLOB, photo_mime TEXT, status INTEGER DEFAULT 0, pct INTEGER DEFAULT 10, public INTEGER DEFAULT 0, created TEXT, updated TEXT);
CREATE TABLE IF NOT EXISTS report_updates(id INTEGER PRIMARY KEY, report_id TEXT, status INTEGER, pct INTEGER, note TEXT, created TEXT);
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE, name TEXT, hash TEXT, salt TEXT, role TEXT,
  disabled INTEGER DEFAULT 0, created TEXT, last_login TEXT);
CREATE TABLE IF NOT EXISTS logs(id INTEGER PRIMARY KEY, at TEXT, who TEXT, action TEXT, detail TEXT);`);

// ---- 舊資料庫升級（已上線的網站更新時會自動補上新欄位） ----
const cols = t => db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
const addCol = (t, c, type) => { if (!cols(t).includes(c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${type}`); };
addCol('reports', 'memo', "TEXT DEFAULT ''");
addCol('reports', 'source', "TEXT DEFAULT '網站'");
addCol('report_updates', 'who', "TEXT DEFAULT ''");
addCol('posts', 'img', 'BLOB');
addCol('posts', 'img_mime', 'TEXT');
addCol('posts', 'created', "TEXT DEFAULT ''");
addCol('posts', 'updated', "TEXT DEFAULT ''");
addCol('users', 'totp', "TEXT DEFAULT ''");
addCol('users', 'totp_pending', "TEXT DEFAULT ''");
addCol('users', 'totp_last', 'INTEGER DEFAULT 0');
db.exec('CREATE TABLE IF NOT EXISTS bot_used(nonce TEXT PRIMARY KEY, exp INTEGER)');
// 多張照片：通報最多 5 張、公告最多 20 張。舊版只有一張的照片自動搬進來。
db.exec(`CREATE TABLE IF NOT EXISTS report_photos(id INTEGER PRIMARY KEY, rid TEXT, seq INTEGER, mime TEXT, data BLOB);
CREATE INDEX IF NOT EXISTS report_photos_rid ON report_photos(rid);
CREATE TABLE IF NOT EXISTS post_images(id INTEGER PRIMARY KEY, pid INTEGER, seq INTEGER, mime TEXT, data BLOB);
CREATE INDEX IF NOT EXISTS post_images_pid ON post_images(pid);
INSERT INTO report_photos(rid,seq,mime,data) SELECT id,0,photo_mime,photo FROM reports WHERE photo IS NOT NULL;
UPDATE reports SET photo=NULL,photo_mime=NULL WHERE photo IS NOT NULL;
INSERT INTO post_images(pid,seq,mime,data) SELECT id,0,img_mime,img FROM posts WHERE img IS NOT NULL;
UPDATE posts SET img=NULL,img_mime=NULL WHERE img IS NOT NULL;`);
const MAX_REPORT_PHOTOS = 5, MAX_POST_IMAGES = 20;

// ---- 瀏覽人數統計：每次打開網站算一人次（同一個分頁 30 分鐘內重整不重算），另外記各功能被使用的次數 ----
db.exec(`CREATE TABLE IF NOT EXISTS visit_days(d TEXT PRIMARY KEY, n INTEGER DEFAULT 0, u INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS visit_seen(h TEXT PRIMARY KEY, d TEXT);
CREATE TABLE IF NOT EXISTS page_hits(p TEXT PRIMARY KEY, n INTEGER DEFAULT 0);`);
const FEATURES = ['report', 'lookup', 'board', 'events', 'work', 'roads', 'lin', 'photos', 'contact', 'bot'];
const twDay = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const isBot = req => /bot|spider|crawl|slurp|facebookexternalhit|preview|headless|curl|wget|python|node-fetch/i.test(req.headers['user-agent'] || '');
function visitStats() {
  const d = twDay(), t = db.prepare('SELECT COALESCE(SUM(n),0) n FROM visit_days').get().n, td = db.prepare('SELECT n FROM visit_days WHERE d=?').get(d);
  const top = db.prepare('SELECT p FROM page_hits ORDER BY n DESC, p LIMIT 3').all().map(r => r.p);
  return { total: t + ((getSet('visit_base') || 0) | 0), today: td ? td.n : 0, top };
}
if (!cols('sessions').length || !cols('sessions').includes('role')) {
  db.exec('DROP TABLE IF EXISTS sessions; CREATE TABLE sessions(sid TEXT PRIMARY KEY, exp INTEGER, uid INTEGER, uname TEXT, name TEXT, role TEXT)');
}

// ---- 設定與預設內容 ----
const getSet = k => { const r = db.prepare('SELECT v FROM settings WHERE k=?').get(k); return r ? JSON.parse(r.v) : null; };
const putSet = (k, v) => db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(v));
if (!getSet('contact')) {
  putSet('contact', { office: '大業里辦公處', leader: '李訓賓', leaderTitle: '大業里里長', addr: '桃園市桃園區民有11街102號',
    addrNote: '可用 Google 地圖導航前往', phone: '0900-056-380', email: 'stansllee1126@gmail.com', hours: '' });
  putSet('stats', { people: 6200, households: 2800, area: 20 });
}
if (!db.prepare('SELECT COUNT(*) c FROM lins').get().c) for (let n = 1; n <= 16; n++) db.prepare('INSERT INTO lins(n) VALUES(?)').run(n);

const DEFAULT_SITE = {
  heroTag: '線上通報 24 小時受理',
  heroTitle: '美好大業里\n共創幸福家園',
  heroLead: '里民通報・社區服務・活動資訊・成果透明。路燈、坑洞、環境髒亂，拍照填地點一分鐘完成，里長親自到場處理並回報進度。',
  roadsTitle: '大業好家在',
  roadsSub: '你家這條路，最近改善了什麼？依路段查看通報與改善件數，點進去看每一件的處理進度。',
  show: { roads: true, results: true, know: true, work: true, posts: true, recent: true, events: true },
  reportNote: '填寫後直接送到里辦公處並產生案件編號，可用編號查詢處理進度。緊急事故請撥 110 或 119，本網站不提供緊急救援。',
  stages: [
    { n: '已受理', p: 10, d: '收到通報，建立案件' },
    { n: '現場會勘', p: 40, d: '里長到場了解、拍照紀錄' },
    { n: '反映追蹤', p: 70, d: '向公所、市府權責單位反映' },
    { n: '已結案', p: 100, d: '回報結果給通報人' },
  ],
  cats: ['路燈故障', '道路坑洞', '交通號誌與安全', '環境清潔', '噪音與違停', '公園與公共設施', '長輩或弱勢關懷', '其他'],
  postCats: ['里務', '里長動態', '活動', '安全', '停水停電', '其他'],
  privacy: '依個人資料保護法，說明本網站如何蒐集與使用你的資料。\n\n【蒐集哪些資料】通報時填寫的聯絡人、聯絡電話、問題地點、說明與現場照片。真實姓名與聯絡電話為必填。\n\n【用在哪裡】僅用於處理你通報的案件：聯繫你了解狀況、向權責單位反映、回報處理結果。不會用於其他用途，也不會提供給與案件無關的人。\n\n【哪些內容會公開】里辦公處可能把案件公開在「公開案件」，只顯示案件編號、類別、地點、處理狀態與進度。你的姓名、電話與照片一律不公開。\n\n【保存與刪除】資料保存至案件處理完畢後一段合理期間。若想查詢、更正或刪除你的資料，請來電或來信里辦公處。',
  footerNote: '本網站為線上通報與資訊查詢平台，非緊急救援管道。緊急狀況請撥 110 或 119。',
};
const getSite = () => {
  const s = { ...DEFAULT_SITE, ...(getSet('site') || {}) };
  s.show = { ...DEFAULT_SITE.show, ...(s.show || {}) };
  if (!Array.isArray(s.stages) || s.stages.length !== 4) s.stages = DEFAULT_SITE.stages;
  return s;
};
const statusList = () => getSite().stages.map(x => [x.n, x.p]);
const LAST = 3; // 第 4 個階段代表結案

// 大業好家在：大業里範圍內的路段（後台可修改）
const DEFAULT_ROADS = [
  { n: '民有十一街', note: '里辦公處所在', a: [] }, { n: '民有十二街', note: '', a: [] },
  { n: '民富九街', note: '', a: [] }, { n: '民富十一街', note: '', a: [] },
  { n: '大業路一段', note: '部分路段，黃昏市場一帶', a: ['大業路'] }, { n: '經國路', note: '部分路段，JC PARK 一帶', a: [] },
  { n: '寶山街', note: '部分路段', a: ['寶山路'] }, { n: '春日路610巷', note: '', a: [] },
  { n: '春日路632巷', note: '', a: [] }, { n: '春日路685巷', note: '', a: [] }, { n: '福元街248巷', note: '', a: [] },
];
const getRoads = () => getSet('roads') || DEFAULT_ROADS;
// 統一寫法：去空白、國字數字改阿拉伯數字（十一→11、九→9、一段→1段）
const canon = t => String(t || '').replace(/\s+/g, '').replace(/臺/g, '台')
  .replace(/([一二三四五六七八九])?十([一二三四五六七八九])?/g, (m, a, b) => String((a ? '一二三四五六七八九'.indexOf(a) + 1 : 1) * 10 + (b ? '一二三四五六七八九'.indexOf(b) + 1 : 0)))
  .replace(/([一二三四五六七八九])(?=[段街巷弄])/g, m => String('一二三四五六七八九'.indexOf(m) + 1));
const roadOf = (loc, roads = getRoads()) => {
  const t = canon(loc); let best = '', at = Infinity, len = 0;
  for (const r of roads) for (const a of [r.n, ...(r.a || [])]) {
    const c = canon(a); if (!c) continue; const i = t.indexOf(c);
    if (i >= 0 && (i < at || (i === at && c.length > len))) { at = i; len = c.length; best = r.n; }
  }
  return best;
};

// ---- 共用 ----
const now = () => new Date().toISOString();
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const int = (v, lo, hi, def) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def; };
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v);
const list = (v, max, each) => (Array.isArray(v) ? v : []).map(x => str(x, each)).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).slice(0, max);

function send(res, code, body, headers = {}) {
  const json = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(code, { 'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(json ? JSON.stringify(body) : body);
}
const fail = (res, code, msg) => send(res, code, { error: msg });
const err = (status, msg) => Object.assign(new Error(msg), { status });

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return reject(err(415, '需要 JSON'));
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(err(413, '資料太大')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(err(400, '格式錯誤')); } });
    req.on('error', reject);
  });
}

// data:image/...;base64 → {mime, buf}，檢查檔頭確定真的是圖片
function decodeImage(dataUrl, maxBytes) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > maxBytes) return null;
  const h = buf.subarray(0, 12).toString('hex');
  const ok = (m[1] === 'image/jpeg' && h.startsWith('ffd8ff')) || (m[1] === 'image/png' && h.startsWith('89504e47')) ||
    (m[1] === 'image/webp' && h.startsWith('52494646') && buf.subarray(8, 12).toString() === 'WEBP');
  return ok ? { mime: m[1], buf } : null;
}
// 一次解多張照片（舊版欄位 photo 也收）；有任何一張格式不對就回傳 null
function decodeImages(list, max, each = 5e6, total = 14e6) {
  if (!Array.isArray(list)) list = list ? [list] : [];
  list = list.filter(Boolean);
  if (list.length > max) throw err(400, `照片最多 ${max} 張。`);
  const out = []; let sum = 0;
  for (const x of list) { const img = decodeImage(x, each); if (!img) return null; sum += img.buf.length; out.push(img); }
  if (sum > total) throw err(400, '照片檔案太大，請減少張數再試一次。');
  return out;
}
const saveReportPhotos = (rid, imgs) => imgs.forEach((img, i) => db.prepare('INSERT INTO report_photos(rid,seq,mime,data) VALUES(?,?,?,?)').run(rid, i, img.mime, img.buf));
const ext = mime => mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
function sendImage(res, mime, data, priv) {
  res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': priv ? 'private, no-store' : 'public, max-age=604800', 'X-Content-Type-Options': 'nosniff' });
  res.end(Buffer.from(data));
}

// 簡單的次數限制（每個 IP）
const hits = new Map();
const clientIp = req => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
function limited(req, key, max, windowMs) {
  const ip = clientIp(req);
  const k = key + '|' + ip, t = Date.now();
  const arr = (hits.get(k) || []).filter(x => t - x < windowMs);
  arr.push(t); hits.set(k, arr);
  return arr.length > max;
}
setInterval(() => { const t = Date.now(); for (const [k, a] of hits) if (!a.some(x => t - x < 3600e3)) hits.delete(k); }, 600e3).unref();

// ---- 帳號與登入 ----
// 里長主帳號：帳號 admin，密碼是 Railway 上的 ADMIN_PASSWORD（忘記密碼時可在 Railway 改）。
// 權限由高到低：里長（主帳號 admin，最高管理者）＞ 管理員（owner）＞ 代理人（editor）。
// 只有里長可以新增、修改、刪除管理員；管理員只能管理代理人；代理人可改帳號管理以外的所有內容。
const SESSION_MS = 7 * 864e5;
const sidHash = sid => crypto.createHash('sha256').update(String(sid || '')).digest('hex');
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(s => s.trim().split('=')).filter(p => p[0]).map(([k, ...v]) => [k, v.join('=')]));
const secure = req => (req.headers['x-forwarded-proto'] || '') === 'https';
const hashPw = (pw, salt) => crypto.scryptSync(String(pw), salt, 64).toString('hex');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const masterOk = p => !!ADMIN_PASSWORD && same(crypto.createHash('sha256').update(String(p)).digest('hex'), crypto.createHash('sha256').update(ADMIN_PASSWORD).digest('hex'));
const ROLE_NAME = { owner: '管理員', editor: '代理人' };
const roleName = s => (!s.uid ? '里長（最高管理者）' : ROLE_NAME[s.role]);
function sessionOf(req) {
  const r = db.prepare('SELECT * FROM sessions WHERE sid=?').get(sidHash(cookies(req).sid));
  if (!r || r.exp < Date.now()) return null;
  if (r.uid) { const u = db.prepare('SELECT disabled,role,name FROM users WHERE id=?').get(r.uid); if (!u || u.disabled) return null; r.role = u.role; r.name = u.name; }
  return r;
}
const log = (s, action, detail = '') => db.prepare('INSERT INTO logs(at,who,action,detail) VALUES(?,?,?,?)').run(now(), s ? `${s.name}（${s.uname}）` : '系統', action, str(detail, 300));
const checkPw = pw => { if (String(pw || '').length < 8) throw err(400, '密碼至少 8 個字。'); };

// ---- 動態密碼（驗證器 App，TOTP 標準：每 30 秒換一組 6 碼，Google Authenticator、Microsoft Authenticator 都能用） ----
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32enc = buf => { let bits = 0, val = 0, out = ''; for (const b of buf) { val = ((val << 8) | b) & 0xffff; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } } if (bits) out += B32[(val << (5 - bits)) & 31]; return out; };
const b32dec = str_ => { let bits = 0, val = 0; const out = []; for (const c of String(str_).toUpperCase().replace(/[\s=]/g, '')) { const i = B32.indexOf(c); if (i < 0) continue; val = ((val << 5) | i) & 0xffff; bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); };
function totpAt(secret, counter) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const d = crypto.createHmac('sha1', b32dec(secret)).update(msg).digest(), o = d[d.length - 1] & 15;
  return String((d.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
// 對了就回傳這組密碼的時間格（同一組不能重複使用），不對回傳 0。前後各容許 30 秒誤差。
function checkTotp(secret, code, last = 0) {
  code = String(code || '').replace(/\s/g, '');
  if (!secret || !/^\d{6}$/.test(code)) return 0;
  const c = Math.floor(Date.now() / 30000);
  for (const k of [c - 1, c, c + 1]) if (k > last && same(totpAt(secret, k), code)) return k;
  return 0;
}
// 讀寫某個帳號的動態密碼設定（里長主帳號存在 settings，其他帳號存在 users）
function tfa(s) {
  if (!s.uid) {
    const t = { secret: '', pending: '', last: 0, ...(getSet('totp_admin') || {}) };
    return { ...t, save: o => putSet('totp_admin', { secret: t.secret, pending: t.pending, last: t.last, ...o }) };
  }
  const u = db.prepare('SELECT totp,totp_pending,totp_last FROM users WHERE id=?').get(s.uid) || {};
  const t = { secret: u.totp || '', pending: u.totp_pending || '', last: u.totp_last || 0 };
  return { ...t, save: o => { const n = { ...t, ...o }; db.prepare('UPDATE users SET totp=?,totp_pending=?,totp_last=? WHERE id=?').run(n.secret, n.pending, n.last, s.uid); } };
}
const tfaRequired = s => !!tfa(s).secret && !(!s.uid && ADMIN_2FA_OFF);

// ---- 通報的防機器人驗證：按下「我不是機器人」時，瀏覽器要先算出一道小題目（約 1 秒），每張驗證只能用一次 ----
const BOT_BITS = 14;
const BOT_KEY = (() => { let k = getSet('bot_key'); if (!k) { k = crypto.randomBytes(32).toString('hex'); putSet('bot_key', k); } return k; })();
const botSig = (ts, nonce) => crypto.createHmac('sha256', BOT_KEY).update(`${ts}.${nonce}`).digest('hex').slice(0, 32);
const zeroBits = buf => { let n = 0; for (const x of buf) { if (!x) { n += 8; continue; } n += Math.clz32(x) - 24; break; } return n; };
function newChallenge() { const ts = Date.now(), nonce = crypto.randomBytes(12).toString('hex'); return { token: `${ts}.${nonce}.${botSig(ts, nonce)}`, bits: BOT_BITS }; }
function botCheck(hv) {
  const [ts, nonce, sig] = String((hv && hv.token) || '').split('.');
  if (!ts || !nonce || !sig || !same(sig, botSig(ts, nonce))) return '請先按「我不是機器人」完成驗證。';
  if (Date.now() - +ts > 2 * 3600e3) return '驗證已過期，請重新按「我不是機器人」。';
  const n = String(hv.n ?? '');
  if (!/^\d{1,9}$/.test(n) || zeroBits(crypto.createHash('sha256').update(`${ts}.${nonce}.${n}`).digest()) < BOT_BITS) return '機器人驗證沒有通過，請重新按「我不是機器人」。';
  db.prepare('DELETE FROM bot_used WHERE exp<?').run(Date.now());
  if (db.prepare('SELECT 1 FROM bot_used WHERE nonce=?').get(nonce)) return '這次驗證已經用過了，請重新按「我不是機器人」。';
  db.prepare('INSERT INTO bot_used(nonce,exp) VALUES(?,?)').run(nonce, +ts + 2 * 3600e3);
  return '';
}

// ---- 新通報通知信（透過 Resend 寄送；Railway 免費方案不能用一般 SMTP） ----
const notifyTo = () => NOTIFY_EMAIL || (getSet('contact') || {}).email || '';
const h = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function sendMail({ subject, html, attachments }) {
  const to = notifyTo();
  if (!RESEND_API_KEY) throw err(400, '尚未設定 RESEND_API_KEY。');
  if (!to) throw err(400, '沒有收件信箱，請在基本資料填寫電子郵件。');
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: '大業里便民服務網 <onboarding@resend.dev>', to: [to], subject, html, attachments }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) { const t = await r.text().catch(() => ''); throw err(502, `寄信失敗（${r.status}）：${t.slice(0, 200)}`); }
  return to;
}
function notifyReport(req, rep, imgs = []) {
  if (!RESEND_API_KEY) return;
  const base = `${secure(req) ? 'https' : 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`;
  const row = (k, v) => `<tr><td style="padding:6px 12px 6px 0;color:#667;white-space:nowrap;vertical-align:top">${k}</td><td style="padding:6px 0">${h(v) || '—'}</td></tr>`;
  const html = `<div style="font-family:'Noto Sans TC',Arial,sans-serif;font-size:15px;color:#1f2933;max-width:560px">
<h2 style="margin:0 0 6px;color:#2e7d32">大業里有新的通報</h2><p style="margin:0 0 14px;color:#667">${h(new Date(rep.created).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }))}</p>
<table style="border-collapse:collapse">${row('案件編號', rep.id)}${row('類別', rep.cat)}${row('地點', rep.loc)}${row('說明', rep.descr)}${row('通報人', rep.name)}${row('電話', rep.tel)}${row('現場照片', imgs.length ? `${imgs.length} 張，見附件` : '沒有')}</table>
<p style="margin:18px 0"><a href="${h(base)}/admin#cases" style="background:#2e7d32;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;display:inline-block">到里辦後台處理</a></p>
<p style="color:#99a;font-size:12px">這封信由大業里便民服務網自動寄出。信裡有里民的個人資料，請勿轉寄。</p></div>`;
  sendMail({ subject: `【大業里新通報】${rep.id} ${rep.cat}｜${rep.loc}`, html,
    attachments: imgs.length ? imgs.map((img, i) => ({ filename: `${rep.id}-${i + 1}.${ext(img.mime)}`, content: img.buf.toString('base64') })) : undefined })
    .catch(e => { console.error('通知信', e.message); log(null, '通知信寄送失敗', `${rep.id}：${e.message}`); });
}

// ---- 案件 ----
function newCaseId() {
  const ymd = new Date(Date.now() + 8 * 3600e3).toISOString().slice(2, 10).replace(/-/g, '');
  const last = db.prepare("SELECT id FROM reports WHERE id LIKE ? ORDER BY id DESC LIMIT 1").get(`DY-${ymd}-%`);
  const n = last ? +last.id.split('-')[2] + 1 : 1;
  return `DY-${ymd}-${String(n).padStart(3, '0')}`;
}
const publicCase = (r, roads, st) => ({ id: r.id, cat: r.cat, loc: r.loc, road: roadOf(r.loc, roads), status: r.status, statusName: (st[r.status] || st[0])[0], pct: r.pct, created: r.created, updated: r.updated });

// 大業小幫手（網站右下角的里務問答機器人）
const bot = require('./bot.js')({ db, getSet, putSet, getRoads, statusList, publicCase, roadOf });

function siteData() {
  const site = getSite(), st = statusList(), R = getRoads();
  const all = db.prepare('SELECT loc,status FROM reports').all();
  const roads = R.map(r => ({ k: r.n, n: r.n, note: r.note || '', a: r.a || [], total: 0, done: 0 }));
  for (const r of all) { const x = roads.find(y => y.k === roadOf(r.loc, R)); if (x) { x.total++; if (r.status === LAST) x.done++; } }
  const closed = all.filter(r => r.status === LAST).length;
  return {
    site, roads, status: st, cats: site.cats, postCats: site.postCats, bot: bot.publicInfo(),
    contact: getSet('contact'), stats: getSet('stats'),
    cases: { total: all.length, open: all.length - closed, closed },
    posts: (() => {
      const imgs = {};
      for (const r of db.prepare('SELECT id,pid FROM post_images ORDER BY pid,seq,id').all()) (imgs[r.pid] = imgs[r.pid] || []).push(r.id);
      return db.prepare('SELECT id,d,cat,t,b,m,pin,created,updated FROM posts ORDER BY pin DESC, d DESC, id DESC').all().map(p => ({ ...p, imgs: imgs[p.id] || [] }));
    })(),
    lins: db.prepare('SELECT n,leader,tel,area FROM lins ORDER BY n').all(),
    photos: db.prepare('SELECT id,t,d,created FROM photos ORDER BY d DESC, id DESC').all(),
    publicCases: db.prepare('SELECT * FROM reports WHERE public=1 ORDER BY updated DESC LIMIT 60').all().map(r => publicCase(r, R, st)),
  };
}

// ---- 靜態檔案 ----
const PUB = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };
const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
function serveStatic(req, res, p) {
  if (p === '/') p = '/index.html';
  if (p === '/admin' || p === '/admin/') p = '/admin.html';
  const file = path.join(PUB, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(PUB + path.sep)) return fail(res, 404, '找不到');
  fs.readFile(file, (e, buf) => {
    if (e) return fail(res, 404, '找不到頁面');
    const ext = path.extname(file);
    res.writeHead(200, { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
      'Cache-Control': ext === '.html' || p === '/sw.js' ? 'no-cache' : 'public, max-age=86400' });
    res.end(buf);
  });
}

// ---- 公開路由 ----
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname, M = req.method;
  let m;
  if (M === 'GET' && p === '/api/site') return send(res, 200, siteData());
  if (M === 'GET' && (m = /^\/photos\/(\d+)$/.exec(p))) {
    const r = db.prepare('SELECT mime,data FROM photos WHERE id=?').get(+m[1]);
    return r ? sendImage(res, r.mime, r.data) : fail(res, 404, '找不到照片');
  }
  if (M === 'GET' && (m = /^\/post-img\/(\d+)(?:\/(\d+))?$/.exec(p))) {  // /post-img/公告編號/圖片編號（沒給圖片編號就給第一張）
    const r = m[2] ? db.prepare('SELECT mime,data FROM post_images WHERE pid=? AND id=?').get(+m[1], +m[2])
      : db.prepare('SELECT mime,data FROM post_images WHERE pid=? ORDER BY seq,id LIMIT 1').get(+m[1]);
    return r ? sendImage(res, r.mime, r.data) : fail(res, 404, '找不到圖片');
  }
  if (M === 'POST' && p === '/api/hit') {
    if (isBot(req) || limited(req, 'hit', 60, 60e3)) return send(res, 200, visitStats());
    const b = await readJson(req, 1e3), d = twDay();
    if (b.visit) {
      db.prepare('INSERT INTO visit_days(d,n,u) VALUES(?,1,0) ON CONFLICT(d) DO UPDATE SET n=n+1').run(d);
      const h = crypto.createHash('sha256').update(`${d}|${clientIp(req)}|${req.headers['user-agent'] || ''}|${BOT_KEY}`).digest('hex').slice(0, 24);
      if (!db.prepare('SELECT 1 FROM visit_seen WHERE h=?').get(h)) {
        db.prepare('INSERT INTO visit_seen(h,d) VALUES(?,?)').run(h, d);
        db.prepare('UPDATE visit_days SET u=u+1 WHERE d=?').run(d);
        db.prepare('DELETE FROM visit_seen WHERE d<?').run(d);
      }
    }
    if (FEATURES.includes(b.p)) db.prepare('INSERT INTO page_hits(p,n) VALUES(?,1) ON CONFLICT(p) DO UPDATE SET n=n+1').run(b.p);
    return send(res, 200, visitStats());
  }
  if (M === 'GET' && p === '/api/challenge') {
    if (limited(req, 'challenge', 30, 600e3)) return fail(res, 429, '操作太頻繁，請稍後再試。');
    return send(res, 200, newChallenge());
  }
  if (M === 'POST' && p === '/api/reports') {
    if (limited(req, 'report', 5, 600e3)) return fail(res, 429, '送出太頻繁，請稍後再試或直接來電。');
    const b = await readJson(req, 20e6), cats = getSite().cats;
    const cat = cats.includes(b.cat) ? b.cat : '', loc = str(b.loc, 120), descr = str(b.desc, 2000);
    if (!cat || !loc || !descr) return fail(res, 400, '請填寫類別、地點與問題說明。');
    const name = str(b.name, 40), tel = str(b.tel, 30);
    if (!name || !tel) return fail(res, 400, '請填寫真實姓名與聯絡電話。');
    if (tel.replace(/\D/g, '').length < 8) return fail(res, 400, '聯絡電話格式不正確，請填寫市話或手機號碼。');
    if (str(b.website, 200)) return fail(res, 400, '送出失敗，請重新整理頁面再試一次。');
    const imgs = decodeImages(b.photos || b.photo, MAX_REPORT_PHOTOS);
    if (!imgs) return fail(res, 400, '照片格式不支援，請改用 JPG 或 PNG。');
    const bad = botCheck(b.human);
    if (bad) return fail(res, 400, bad);
    const id = newCaseId(), t = now(), p0 = statusList()[0][1];
    db.prepare("INSERT INTO reports(id,cat,loc,descr,name,tel,status,pct,public,created,updated,source) VALUES(?,?,?,?,?,?,0,?,0,?,?,'網站')")
      .run(id, cat, loc, descr, name, tel, p0, t, t);
    saveReportPhotos(id, imgs);
    db.prepare("INSERT INTO report_updates(report_id,status,pct,note,created,who) VALUES(?,0,?,?,?,'')").run(id, p0, '收到通報，已建立案件。', t);
    notifyReport(req, { id, cat, loc, descr, name, tel, created: t }, imgs);
    return send(res, 201, { id });
  }
  if (M === 'GET' && (m = /^\/api\/reports\/([A-Za-z0-9-]{4,20})$/.exec(p))) {
    if (limited(req, 'lookup', 60, 600e3)) return fail(res, 429, '查詢太頻繁，請稍後再試。');
    const r = db.prepare('SELECT * FROM reports WHERE id=?').get(m[1].toUpperCase());
    if (!r) return fail(res, 404, '查無此案件編號。');
    const updates = db.prepare('SELECT status,pct,note,created FROM report_updates WHERE report_id=? ORDER BY id').all(r.id);
    return send(res, 200, { ...publicCase(r, getRoads(), statusList()), updates });
  }
  if (M === 'POST' && p === '/api/chat') {
    if (limited(req, 'chat', 20, 300e3)) return fail(res, 429, '問題有點多，請稍等幾分鐘再問。');
    if (!bot.getBot().enabled) return fail(res, 403, '小幫手目前暫停服務。');
    const b = await readJson(req, 2e4), q = str(b.q, 300);
    if (!q) return fail(res, 400, '請輸入問題。');
    return send(res, 200, await bot.answer(q, b.history));
  }
  if (M === 'POST' && p === '/api/login') {
    if (limited(req, 'login', 8, 900e3)) return fail(res, 429, '嘗試太多次，請 15 分鐘後再試。');
    const b = await readJson(req, 4e3);
    const uname = str(b.username, 40).toLowerCase(), pw = String(b.password || '');
    let s = null;
    if (uname === 'admin') {
      if (!ADMIN_PASSWORD) return fail(res, 503, '尚未設定里長主帳號密碼（ADMIN_PASSWORD）。');
      if (masterOk(pw)) s = { uid: 0, uname: 'admin', name: getSet('contact')?.leader || '里長', role: 'owner' };
    } else {
      const u = db.prepare('SELECT * FROM users WHERE username=?').get(uname);
      if (u && !u.disabled && same(hashPw(pw, u.salt), u.hash)) {
        s = { uid: u.id, uname: u.username, name: u.name, role: u.role };
        db.prepare('UPDATE users SET last_login=? WHERE id=?').run(now(), u.id);
      }
    }
    if (!s) return fail(res, 401, '帳號或密碼錯誤。');
    if (tfaRequired(s)) {
      const t = tfa(s);
      if (!String(b.code || '').trim()) return fail(res, 401, '這個帳號已啟用動態密碼，請輸入驗證器 App 上的 6 碼。');
      const k = checkTotp(t.secret, b.code, t.last);
      if (!k) { log(s, '動態密碼錯誤'); return fail(res, 401, '動態密碼錯誤或已過期，請輸入驗證器 App 上最新的 6 碼。'); }
      t.save({ last: k });
    }
    const sid = crypto.randomBytes(32).toString('hex');
    db.prepare('DELETE FROM sessions WHERE exp<?').run(Date.now());
    db.prepare('INSERT INTO sessions(sid,exp,uid,uname,name,role) VALUES(?,?,?,?,?,?)').run(sidHash(sid), Date.now() + SESSION_MS, s.uid, s.uname, s.name, s.role);
    log(s, '登入');
    return send(res, 200, { ok: true }, { 'Set-Cookie': `sid=${sid}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${secure(req) ? '; Secure' : ''}` });
  }
  if (p.startsWith('/api/admin/')) {
    const s = sessionOf(req);
    if (!s) return fail(res, 401, '請先登入。');
    if (M !== 'GET' && !(req.headers['content-type'] || '').startsWith('application/json')) return fail(res, 415, '需要 JSON');
    return admin(req, res, p, M, url, s);
  }
  if (p.startsWith('/api/')) return fail(res, 404, '找不到');
  if (M === 'GET' || M === 'HEAD') return serveStatic(req, res, p);
  return fail(res, 405, '不支援');
}

// ---- 後台路由 ----
async function admin(req, res, p, M, url, s) {
  let m;
  const ok = (action, detail) => { if (action) log(s, action, detail); return send(res, 200, { ok: true }); };
  const owner = () => { if (s.role !== 'owner') throw err(403, '只有里長或管理員可以做這件事。'); };
  const chief = (msg = '只有里長可以設定或變更管理員。') => { if (s.uid) throw err(403, msg); };

  if (p === '/api/admin/me') return send(res, 200, { uname: s.uname, name: s.name, role: s.role, roleName: roleName(s), master: !s.uid, twofa: !!tfa(s).secret, twofaOff: !s.uid && ADMIN_2FA_OFF, notify: { enabled: !!RESEND_API_KEY, to: notifyTo(), fixed: !!NOTIFY_EMAIL } });
  if (M === 'POST' && p === '/api/admin/notify-test') {
    const to = await sendMail({ subject: '【大業里便民服務網】測試通知信', html: `<div style="font-family:Arial,sans-serif;font-size:15px"><h2 style="color:#2e7d32">通知信設定成功</h2><p>以後里民送出通報時，就會寄到這個信箱。</p><p style="color:#99a;font-size:12px">由 ${h(s.name)} 在里辦後台寄出測試。</p></div>` });
    return ok('寄送測試通知信', to);
  }
  // 動態密碼：自己開啟、關閉
  if (M === 'POST' && p === '/api/admin/2fa/setup') {
    const t = tfa(s);
    if (t.secret) return fail(res, 400, '已經啟用動態密碼了。');
    const secret = b32enc(crypto.randomBytes(20)), label = `大業里後台:${s.uname}`;
    t.save({ pending: secret });
    const uri = `otpauth://totp/${encodeURIComponent(label)}?secret=${secret}&issuer=${encodeURIComponent('大業里後台')}&algorithm=SHA1&digits=6&period=30`;
    return send(res, 200, { secret: secret.match(/.{1,4}/g).join(' '), qr: qr.svg(uri) });
  }
  if (M === 'POST' && p === '/api/admin/2fa/enable') {
    const b = await readJson(req, 2e3), t = tfa(s);
    if (t.secret) return fail(res, 400, '已經啟用動態密碼了。');
    if (!t.pending) return fail(res, 400, '請先按「開始設定」。');
    const k = checkTotp(t.pending, b.code);
    if (!k) return fail(res, 400, '驗證碼不對。請確認手機時間是自動設定，再輸入 App 上最新的 6 碼。');
    t.save({ secret: t.pending, pending: '', last: k });
    return ok('啟用動態密碼');
  }
  if (M === 'POST' && p === '/api/admin/2fa/disable') {
    const b = await readJson(req, 2e3), t = tfa(s);
    if (!t.secret) return fail(res, 400, '目前沒有啟用動態密碼。');
    if (!checkTotp(t.secret, b.code, t.last)) return fail(res, 400, '動態密碼錯誤，請輸入驗證器 App 上最新的 6 碼。');
    t.save({ secret: '', pending: '', last: 0 });
    return ok('關閉動態密碼');
  }
  if (M === 'POST' && p === '/api/admin/logout') {
    db.prepare('DELETE FROM sessions WHERE sid=?').run(sidHash(cookies(req).sid));
    log(s, '登出');
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' });
  }
  if (M === 'POST' && p === '/api/admin/password') {
    if (!s.uid) return fail(res, 400, '里長主帳號的密碼請在 Railway 的 Variables 修改 ADMIN_PASSWORD。');
    const b = await readJson(req, 4e3), u = db.prepare('SELECT * FROM users WHERE id=?').get(s.uid);
    if (!same(hashPw(b.old, u.salt), u.hash)) return fail(res, 400, '目前的密碼不對。');
    checkPw(b.new);
    const salt = crypto.randomBytes(16).toString('hex');
    db.prepare('UPDATE users SET hash=?,salt=? WHERE id=?').run(hashPw(b.new, salt), salt, s.uid);
    return ok('修改自己的密碼');
  }

  // 案件
  if (M === 'GET' && p === '/api/admin/reports')
    return send(res, 200, db.prepare('SELECT id,cat,loc,descr,name,tel,status,pct,public,memo,source,created,updated FROM reports ORDER BY created DESC').all().map(r => {
      const ph = db.prepare('SELECT id FROM report_photos WHERE rid=? ORDER BY seq,id').all(r.id).map(x => x.id);
      return { ...r, photos: ph, hasPhoto: ph.length > 0 };
    }));
  if (M === 'GET' && p === '/api/admin/reports.csv') {
    const st = statusList();
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = db.prepare('SELECT * FROM reports ORDER BY created DESC').all();
    const csv = '\ufeff' + [['案件編號', '來源', '類別', '地點', '說明', '通報人', '電話', '狀態', '進度%', '公開', '內部備註', '通報時間', '更新時間'].map(q).join(',')]
      .concat(rows.map(r => [r.id, r.source, r.cat, r.loc, r.descr, r.name, r.tel, (st[r.status] || st[0])[0], r.pct, r.public ? '是' : '否', r.memo,
        new Date(r.created).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }), new Date(r.updated).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false })].map(q).join(','))).join('\r\n');
    log(s, '匯出案件 CSV');
    return send(res, 200, csv, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="daye-cases-${new Date().toISOString().slice(0, 10)}.csv"` });
  }
  if (M === 'GET' && (m = /^\/api\/admin\/reports\/([A-Z0-9-]+)\/photo(?:\/(\d+))?$/.exec(p))) {  // .../photo/照片編號（沒給就第一張）
    const r = m[2] ? db.prepare('SELECT mime,data FROM report_photos WHERE rid=? AND id=?').get(m[1], +m[2])
      : db.prepare('SELECT mime,data FROM report_photos WHERE rid=? ORDER BY seq,id LIMIT 1').get(m[1]);
    return r ? sendImage(res, r.mime, r.data, true) : fail(res, 404, '沒有照片');
  }
  if (M === 'GET' && (m = /^\/api\/admin\/reports\/([A-Z0-9-]+)\/updates$/.exec(p)))
    return send(res, 200, db.prepare('SELECT status,pct,note,created,who FROM report_updates WHERE report_id=? ORDER BY id').all(m[1]));
  if (M === 'POST' && p === '/api/admin/reports') { // 里辦自己登記（電話、現場反映）
    const b = await readJson(req, 20e6), cats = getSite().cats;
    const cat = cats.includes(b.cat) ? b.cat : '', loc = str(b.loc, 120), descr = str(b.descr, 2000);
    if (!cat || !loc || !descr) return fail(res, 400, '請填寫類別、地點與說明。');
    const imgs = decodeImages(b.photos || b.photo, MAX_REPORT_PHOTOS);
    if (!imgs) return fail(res, 400, '照片格式不支援。');
    const id = newCaseId(), t = now(), p0 = statusList()[0][1];
    db.prepare('INSERT INTO reports(id,cat,loc,descr,name,tel,status,pct,public,created,updated,source,memo) VALUES(?,?,?,?,?,?,0,?,0,?,?,?,?)')
      .run(id, cat, loc, descr, str(b.name, 40), str(b.tel, 30), p0, t, t, str(b.source, 20) || '電話', str(b.memo, 2000));
    saveReportPhotos(id, imgs);
    db.prepare('INSERT INTO report_updates(report_id,status,pct,note,created,who) VALUES(?,0,?,?,?,?)').run(id, p0, '已建立案件。', t, s.name);
    log(s, '新增案件', id);
    return send(res, 201, { id });
  }
  if (M === 'POST' && (m = /^\/api\/admin\/reports\/([A-Z0-9-]+)$/.exec(p))) {
    const r = db.prepare('SELECT * FROM reports WHERE id=?').get(m[1]);
    if (!r) return fail(res, 404, '找不到案件');
    const b = await readJson(req, 2e4), cats = getSite().cats;
    const status = int(b.status, 0, LAST, r.status), pct = int(b.pct, 0, 100, r.pct), note = str(b.note, 1000), t = now();
    const v = {
      cat: b.cat !== undefined && cats.includes(b.cat) ? b.cat : r.cat,
      loc: b.loc !== undefined ? str(b.loc, 120) || r.loc : r.loc,
      descr: b.descr !== undefined ? str(b.descr, 2000) || r.descr : r.descr,
      name: b.name !== undefined ? str(b.name, 40) : r.name,
      tel: b.tel !== undefined ? str(b.tel, 30) : r.tel,
      memo: b.memo !== undefined ? str(b.memo, 2000) : r.memo,
      pub: b.public !== undefined ? (b.public ? 1 : 0) : r.public,
    };
    db.prepare('UPDATE reports SET cat=?,loc=?,descr=?,name=?,tel=?,memo=?,public=?,status=?,pct=?,updated=? WHERE id=?')
      .run(v.cat, v.loc, v.descr, v.name, v.tel, v.memo, v.pub, status, pct, t, r.id);
    if (status !== r.status || pct !== r.pct || note)
      db.prepare('INSERT INTO report_updates(report_id,status,pct,note,created,who) VALUES(?,?,?,?,?,?)').run(r.id, status, pct, note, t, s.name);
    return ok('更新案件', `${r.id} → ${statusList()[status][0]} ${pct}%`);
  }
  if (M === 'DELETE' && (m = /^\/api\/admin\/reports\/([A-Z0-9-]+)$/.exec(p))) {
    db.prepare('DELETE FROM report_updates WHERE report_id=?').run(m[1]);
    db.prepare('DELETE FROM report_photos WHERE rid=?').run(m[1]);
    db.prepare('DELETE FROM reports WHERE id=?').run(m[1]);
    return ok('刪除案件', m[1]);
  }

  // 公佈欄（含社區活動、里長動態）
  if (M === 'POST' && p === '/api/admin/posts') {
    const b = await readJson(req, 7e6), cats = getSite().postCats;
    const d = isDate(b.d) ? b.d : '', t = str(b.t, 80);
    if (!d || !t) return fail(res, 400, '請填寫日期與標題。');
    const vals = [d, cats.includes(b.cat) ? b.cat : cats[0], t, str(b.b, 4000), str(b.m, 200), b.pin ? 1 : 0];
    let id = int(b.id, 0, 1e9, 0);
    const at = now();  // 作業當下的時間：新增時記為發布時間，之後每次修改記為更新時間
    if (id) db.prepare("UPDATE posts SET d=?,cat=?,t=?,b=?,m=?,pin=?,updated=?,created=CASE WHEN created='' OR created IS NULL THEN ? ELSE created END WHERE id=?").run(...vals, at, at, id);
    else id = Number(db.prepare('INSERT INTO posts(d,cat,t,b,m,pin,created,updated) VALUES(?,?,?,?,?,?,?,?)').run(...vals, at, at).lastInsertRowid);
    log(s, b.id ? '修改公告' : '新增公告', `${vals[1]}：${t}`);
    return send(res, 200, { ok: true, id });  // 圖片另外一張一張上傳（/api/admin/posts/編號/images）
  }
  if (M === 'POST' && (m = /^\/api\/admin\/posts\/(\d+)\/images$/.exec(p))) {
    const pid = +m[1], r = db.prepare('SELECT t FROM posts WHERE id=?').get(pid);
    if (!r) return fail(res, 404, '找不到公告');
    const n = db.prepare('SELECT COUNT(*) n FROM post_images WHERE pid=?').get(pid).n;
    if (n >= MAX_POST_IMAGES) return fail(res, 400, `每則公告最多 ${MAX_POST_IMAGES} 張圖片。`);
    const b = await readJson(req, 9e6), img = decodeImage(b.image, 6e6);
    if (!img) return fail(res, 400, '圖片格式不支援，請改用 JPG 或 PNG。');
    const seq = (db.prepare('SELECT MAX(seq) m FROM post_images WHERE pid=?').get(pid).m ?? -1) + 1;
    const iid = Number(db.prepare('INSERT INTO post_images(pid,seq,mime,data) VALUES(?,?,?,?)').run(pid, seq, img.mime, img.buf).lastInsertRowid);
    db.prepare('UPDATE posts SET updated=? WHERE id=?').run(now(), pid);
    return send(res, 200, { ok: true, id: iid });
  }
  if (M === 'DELETE' && (m = /^\/api\/admin\/posts\/(\d+)\/images\/(\d+)$/.exec(p))) {
    const r = db.prepare('SELECT t FROM posts WHERE id=?').get(+m[1]);
    db.prepare('DELETE FROM post_images WHERE pid=? AND id=?').run(+m[1], +m[2]);
    return ok('刪除公告圖片', r ? r.t : '');
  }
  if (M === 'DELETE' && (m = /^\/api\/admin\/posts\/(\d+)$/.exec(p))) {
    const r = db.prepare('SELECT t FROM posts WHERE id=?').get(+m[1]);
    db.prepare('DELETE FROM post_images WHERE pid=?').run(+m[1]);
    db.prepare('DELETE FROM posts WHERE id=?').run(+m[1]); return ok('刪除公告', r ? r.t : '');
  }

  // 各鄰（可增減鄰數）
  if (M === 'PUT' && p === '/api/admin/lins') {
    const b = await readJson(req, 2e5);
    if (!Array.isArray(b) || !b.length) return fail(res, 400, '至少要有一鄰。');
    db.exec('BEGIN');
    try {
      db.exec('DELETE FROM lins');
      const ins = db.prepare('INSERT OR REPLACE INTO lins(n,leader,tel,area) VALUES(?,?,?,?)');
      for (const x of b.slice(0, 60)) { const n = int(x.n, 1, 99, 0); if (n) ins.run(n, str(x.leader, 30), str(x.tel, 30), str(x.area, 600)); }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return ok('更新各鄰鄰長', `共 ${b.length} 鄰`);
  }
  // 路段
  if (M === 'PUT' && p === '/api/admin/roads') {
    const b = await readJson(req, 5e4);
    if (!Array.isArray(b)) return fail(res, 400, '格式錯誤');
    const seen = new Set(), out = [];
    for (const x of b.slice(0, 80)) {
      const n = str(x.n, 30); if (!n || seen.has(n)) continue; seen.add(n);
      const a = (Array.isArray(x.a) ? x.a : String(x.a || '').split(/[,，、\s]+/)).map(v => str(v, 30)).filter(Boolean).slice(0, 8);
      out.push({ n, note: str(x.note, 60), a });
    }
    if (!out.length) return fail(res, 400, '至少要有一個路段。');
    putSet('roads', out);
    return ok('更新路段', `共 ${out.length} 個`);
  }
  // 照片
  if (M === 'POST' && p === '/api/admin/photos') {
    const b = await readJson(req, 9e6), img = decodeImage(b.image, 6e6);
    if (!img) return fail(res, 400, '照片格式不支援，請改用 JPG 或 PNG。');
    db.prepare('INSERT INTO photos(t,d,mime,data,created) VALUES(?,?,?,?,?)').run(str(b.t, 60) || '活動照片', isDate(b.d) ? b.d : '', img.mime, img.buf, now());
    return ok('上傳照片', str(b.t, 60));
  }
  if (M === 'POST' && (m = /^\/api\/admin\/photos\/(\d+)$/.exec(p))) {
    const b = await readJson(req, 4e3);
    db.prepare('UPDATE photos SET t=?,d=? WHERE id=?').run(str(b.t, 60) || '活動照片', isDate(b.d) ? b.d : '', +m[1]);
    return ok('修改照片說明', str(b.t, 60));
  }
  if (M === 'DELETE' && (m = /^\/api\/admin\/photos\/(\d+)$/.exec(p))) {
    db.prepare('DELETE FROM photos WHERE id=?').run(+m[1]); return ok('刪除照片', m[1]);
  }
  // 基本資料
  if (M === 'PUT' && p === '/api/admin/settings') {
    const b = await readJson(req, 2e4), c = b.contact || {}, st = b.stats || {};
    putSet('contact', { office: str(c.office, 40) || '大業里辦公處', leader: str(c.leader, 30), leaderTitle: str(c.leaderTitle, 30), addr: str(c.addr, 100),
      addrNote: str(c.addrNote, 100), phone: str(c.phone, 30), email: str(c.email, 80), hours: str(c.hours, 100) });
    putSet('stats', { people: int(st.people, 0, 1e6, 0), households: int(st.households, 0, 1e6, 0), area: int(st.area, 0, 1e4, 0) });
    return ok('更新基本資料');
  }
  // 網站內容（首頁文字、區塊開關、通報類別、處理階段、公告分類、隱私權、頁尾）
  // 瀏覽統計（後台總覽用）
  if (M === 'GET' && p === '/api/admin/visits') {
    const days = db.prepare('SELECT d,n,u FROM visit_days ORDER BY d DESC LIMIT 30').all();
    return send(res, 200, { ...visitStats(), base: (getSet('visit_base') || 0) | 0, days, pages: db.prepare('SELECT p,n FROM page_hits ORDER BY n DESC').all() });
  }
  if (M === 'PUT' && p === '/api/admin/visits/base') {
    chief();
    const b = await readJson(req, 1e3), n = Math.max(0, Math.min(99999999, Math.floor(+b.base || 0)));
    putSet('visit_base', n);
    return ok('設定瀏覽人次起始值', String(n));
  }
  // 大業小幫手設定
  if (M === 'GET' && p === '/api/admin/bot') return send(res, 200, { bot: bot.getBot(), ...bot.status(), daily: bot.daily, usage: bot.usageToday(), log: bot.log() });
  if (M === 'PUT' && p === '/api/admin/bot/gemini-key') {
    owner();
    const b = await readJson(req, 2e3), k = String(b.key || '').trim();
    // Google 從 2026 年起新建的金鑰是 AQ. 開頭（Auth key），舊的是 AIza 開頭，兩種都收
    if (k && !/^(AIza[0-9A-Za-z_-]{30,60}|AQ\.[0-9A-Za-z._-]{20,500})$/.test(k)) return fail(res, 400, '金鑰格式不對：Gemini 金鑰是 AQ. 或 AIza 開頭的一長串英數字，請按 AI Studio 的複製按鈕重新複製一次。');
    bot.setGeminiKey(k);
    return ok(k ? '設定 Gemini 金鑰' : '移除 Gemini 金鑰', k ? `末四碼 ${k.slice(-4)}` : '');
  }
  if (M === 'PUT' && p === '/api/admin/bot/model') {
    owner();
    const b = await readJson(req, 1e3), m = String(b.model || '');
    if (!/^gemini-[0-9a-z.-]{3,40}$/.test(m)) return fail(res, 400, '模型名稱不正確。');
    bot.setModel(m);
    return ok('更換小幫手 AI 模型', m);
  }
  if (M === 'POST' && p === '/api/admin/bot/test') {
    const b = await readJson(req, 2e3);
    try { const r = await bot.testAI(str(b.q, 200)); return send(res, 200, { ok: true, a: r.text, sources: r.sources, suggest: r.suggest, status: bot.status() }); }
    catch (e) { return fail(res, 400, 'AI 沒有接通：' + String(e.message || e).slice(0, 300)); }
  }
  if (M === 'PUT' && p === '/api/admin/bot') {
    const b = await readJson(req, 2e5), d = bot.DEFAULT_BOT;
    const faq = (Array.isArray(b.faq) ? b.faq : []).slice(0, 80).map(f => ({ q: str(f.q, 100), k: str(f.k, 200), a: str(f.a, 1000) })).filter(f => f.q && f.a);
    putSet('bot', { enabled: !!b.enabled, search: b.search !== false, name: str(b.name, 20) || d.name, greeting: str(b.greeting, 400) || d.greeting, chips: list(b.chips, 8, 30), faq });
    return ok('修改小幫手設定', `常見問答 ${faq.length} 則`);
  }
  if (M === 'POST' && p === '/api/admin/bot/reset') { owner(); putSet('bot', bot.DEFAULT_BOT); return ok('小幫手恢復預設'); }
  if (M === 'DELETE' && p === '/api/admin/bot/log') { owner(); db.exec('DELETE FROM chat_log'); return ok('清除小幫手提問紀錄'); }
  if (M === 'PUT' && p === '/api/admin/site') {
    const b = await readJson(req, 6e4), d = DEFAULT_SITE;
    const stages = Array.isArray(b.stages) && b.stages.length === 4 ? b.stages.map((x, i) => ({ n: str(x.n, 20) || d.stages[i].n, p: int(x.p, 0, 100, d.stages[i].p), d: str(x.d, 60) })) : d.stages;
    stages[LAST].p = 100;
    const show = {}; for (const k of Object.keys(d.show)) show[k] = !!(b.show || {})[k];
    const cats = list(b.cats, 30, 20), postCats = list(b.postCats, 20, 12);
    putSet('site', {
      heroTag: str(b.heroTag, 40), heroTitle: str(b.heroTitle, 60) || d.heroTitle, heroLead: str(b.heroLead, 300),
      roadsTitle: str(b.roadsTitle, 20) || d.roadsTitle, roadsSub: str(b.roadsSub, 200), show,
      reportNote: str(b.reportNote, 300), stages, cats: cats.length ? cats : d.cats, postCats: postCats.length ? postCats : d.postCats,
      privacy: str(b.privacy, 6000), footerNote: str(b.footerNote, 200),
    });
    return ok('更新網站內容');
  }
  if (M === 'POST' && p === '/api/admin/site/reset') { chief('只有里長可以把網站內容恢復預設。'); db.prepare("DELETE FROM settings WHERE k='site'").run(); return ok('網站內容恢復預設'); }

  // 帳號管理（只有管理員）
  if (M === 'GET' && p === '/api/admin/users') {
    owner();
    return send(res, 200, db.prepare('SELECT id,username,name,role,disabled,created,last_login,(totp<>\'\') AS twofa FROM users ORDER BY id').all());
  }
  if (M === 'POST' && p === '/api/admin/users') {
    owner();
    const b = await readJson(req, 4e3);
    const username = str(b.username, 30).toLowerCase(), name = str(b.name, 30);
    if (!/^[a-z0-9._-]{3,30}$/.test(username) || username === 'admin') return fail(res, 400, '帳號請用 3 個字以上的英文小寫、數字（不能用 admin）。');
    if (!name) return fail(res, 400, '請填寫姓名。');
    checkPw(b.password);
    if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) return fail(res, 400, '這個帳號已經有人用了。');
    if (b.role === 'owner') chief();
    const salt = crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO users(username,name,hash,salt,role,created) VALUES(?,?,?,?,?,?)').run(username, name, hashPw(b.password, salt), salt, b.role === 'owner' ? 'owner' : 'editor', now());
    return ok('新增帳號', `${name}（${username}）`);
  }
  if (M === 'POST' && (m = /^\/api\/admin\/users\/(\d+)$/.exec(p))) {
    owner();
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(+m[1]);
    if (!u) return fail(res, 404, '找不到帳號');
    const b = await readJson(req, 4e3);
    if (u.role === 'owner' || b.role === 'owner') chief();
    const name = str(b.name, 30) || u.name, role = b.role === 'owner' ? 'owner' : b.role === 'editor' ? 'editor' : u.role, disabled = b.disabled === undefined ? u.disabled : (b.disabled ? 1 : 0);
    db.prepare('UPDATE users SET name=?,role=?,disabled=? WHERE id=?').run(name, role, disabled, u.id);
    if (b.password) { checkPw(b.password); const salt = crypto.randomBytes(16).toString('hex'); db.prepare('UPDATE users SET hash=?,salt=? WHERE id=?').run(hashPw(b.password, salt), salt, u.id); }
    if (b.reset2fa) db.prepare("UPDATE users SET totp='',totp_pending='',totp_last=0 WHERE id=?").run(u.id);
    if (disabled || b.password || b.reset2fa) db.prepare('DELETE FROM sessions WHERE uid=?').run(u.id);
    return ok('修改帳號', `${name}（${u.username}）${b.password ? '，重設密碼' : ''}${b.reset2fa ? '，重設動態密碼' : ''}${disabled ? '，停用' : ''}`);
  }
  if (M === 'DELETE' && (m = /^\/api\/admin\/users\/(\d+)$/.exec(p))) {
    owner();
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(+m[1]);
    if (!u) return fail(res, 404, '找不到帳號');
    if (u.role === 'owner') chief();
    db.prepare('DELETE FROM sessions WHERE uid=?').run(u.id);
    db.prepare('DELETE FROM users WHERE id=?').run(u.id);
    return ok('刪除帳號', `${u.name}（${u.username}）`);
  }

  // 操作紀錄與備份
  if (M === 'GET' && p === '/api/admin/logs')
    return send(res, 200, db.prepare('SELECT at,who,action,detail FROM logs ORDER BY id DESC LIMIT 300').all());
  if (M === 'GET' && p === '/api/admin/backup') {
    owner();
    const data = { exported: now(), settings: db.prepare("SELECT * FROM settings WHERE k NOT IN ('totp_admin','bot_key','bot_keys')").all(), posts: db.prepare('SELECT id,d,cat,t,b,m,pin,created,updated FROM posts').all(),
      lins: db.prepare('SELECT * FROM lins').all(), reports: db.prepare('SELECT id,cat,loc,descr,name,tel,status,pct,public,memo,source,created,updated FROM reports').all(),
      report_updates: db.prepare('SELECT * FROM report_updates').all(), photos: db.prepare('SELECT id,t,d,created FROM photos').all() };
    log(s, '下載備份');
    return send(res, 200, JSON.stringify(data, null, 1), { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="daye-backup-${new Date().toISOString().slice(0, 10)}.json"` });
  }
  return fail(res, 404, '找不到');
}

http.createServer((req, res) => {
  handle(req, res).catch(e => { if (!res.headersSent) fail(res, e.status || 500, e.status ? e.message : '系統錯誤'); if (!e.status) console.error(e); });
}).listen(PORT, () => console.log(`大業里便民服務網 http://localhost:${PORT}  里辦後台 /admin${ADMIN_PASSWORD ? '' : '（尚未設定 ADMIN_PASSWORD，主帳號無法登入）'}`));
