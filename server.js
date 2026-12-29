// 大業里便民服務網：網站 + 里長管理後台
// 只用 Node.js 內建功能（需要 Node 22.5 以上），資料存在 SQLite 檔案。
// 環境變數：ADMIN_PASSWORD（後台密碼，必填）、DATA_DIR（資料夾，Railway 請設 /data）、PORT
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'daye.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY, d TEXT, cat TEXT, t TEXT, b TEXT, m TEXT, pin INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS lins(n INTEGER PRIMARY KEY, leader TEXT DEFAULT '', tel TEXT DEFAULT '', area TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS photos(id INTEGER PRIMARY KEY, t TEXT, d TEXT, mime TEXT, data BLOB, created TEXT);
CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY, cat TEXT, loc TEXT, descr TEXT, name TEXT, tel TEXT,
  photo BLOB, photo_mime TEXT, status INTEGER DEFAULT 0, pct INTEGER DEFAULT 10, public INTEGER DEFAULT 0, created TEXT, updated TEXT);
CREATE TABLE IF NOT EXISTS sessions(sid TEXT PRIMARY KEY, exp INTEGER);
CREATE TABLE IF NOT EXISTS report_updates(id INTEGER PRIMARY KEY, report_id TEXT, status INTEGER, pct INTEGER, note TEXT, created TEXT);`);

// ---- 第一次啟動的預設資料 ----
const getSet = k => { const r = db.prepare('SELECT v FROM settings WHERE k=?').get(k); return r ? JSON.parse(r.v) : null; };
const putSet = (k, v) => db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(v));
if (!getSet('contact')) {
  putSet('contact', { office: '大業里辦公處', leader: '李訓賓', leaderTitle: '大業里里長', addr: '桃園市桃園區民有11街102號',
    addrNote: '可用 Google 地圖導航前往', phone: '0900-056-380', email: 'stansllee@gmail.com' });
  putSet('stats', { people: 6200, households: 2800, area: 20 });
}
for (let n = 1; n <= 16; n++) db.prepare('INSERT OR IGNORE INTO lins(n) VALUES(?)').run(n);

// ---- 共用 ----
const STATUS = [['已受理', 10], ['現場會勘', 40], ['反映追蹤', 70], ['已結案', 100]];
const CATS = ['路燈故障', '道路坑洞', '交通號誌與安全', '環境清潔', '噪音與違停', '公園與公共設施', '長輩或弱勢關懷', '其他'];
const POST_CATS = ['里務', '里長動態', '活動', '安全', '停水停電', '其他'];
// 大業好家在：大業里範圍內的路段（後台「路段」可修改）
// n 路段名稱、note 範圍說明、a 其他寫法（數字寫法 11/十一 會自動對應，不用另外列）
const DEFAULT_ROADS = [
  { n: '民有十一街', note: '里辦公處所在', a: [] },
  { n: '民有十二街', note: '', a: [] },
  { n: '民富九街', note: '', a: [] },
  { n: '民富十一街', note: '', a: [] },
  { n: '大業路一段', note: '部分路段，黃昏市場一帶', a: ['大業路'] },
  { n: '經國路', note: '部分路段，JC PARK 一帶', a: [] },
  { n: '寶山街', note: '部分路段', a: ['寶山路'] },
  { n: '春日路610巷', note: '', a: [] },
  { n: '春日路632巷', note: '', a: [] },
  { n: '春日路685巷', note: '', a: [] },
  { n: '福元街248巷', note: '', a: [] },
];
const getRoads = () => getSet('roads') || DEFAULT_ROADS;
// 統一寫法：去空白、國字數字改阿拉伯數字（十一→11、九→9、一段→1段）
const canon = t => String(t || '').replace(/\s+/g, '').replace(/臺/g, '台')
  .replace(/([一二三四五六七八九])?十([一二三四五六七八九])?/g, (m, a, b) => String((a ? '一二三四五六七八九'.indexOf(a) + 1 : 1) * 10 + (b ? '一二三四五六七八九'.indexOf(b) + 1 : 0)))
  .replace(/([一二三四五六七八九])(?=[段街巷弄])/g, m => String('一二三四五六七八九'.indexOf(m) + 1));
// 地點寫了好幾條路時，以最先出現的為準；同位置時取名稱較長的（例如「春日路632巷」優先於「春日路」）
const roadOf = (loc, roads = getRoads()) => {
  const t = canon(loc); let best = '', at = Infinity, len = 0;
  for (const r of roads) for (const a of [r.n, ...(r.a || [])]) {
    const c = canon(a); if (!c) continue; const i = t.indexOf(c);
    if (i >= 0 && (i < at || (i === at && c.length > len))) { at = i; len = c.length; best = r.n; }
  }
  return best;
};
const now = () => new Date().toISOString();
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const int = (v, lo, hi, def) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def; };
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v);

function send(res, code, body, headers = {}) {
  const json = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(code, { 'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(json ? JSON.stringify(body) : body);
}
const fail = (res, code, msg) => send(res, code, { error: msg });

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return reject(Object.assign(new Error('需要 JSON'), { status: 415 }));
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(Object.assign(new Error('資料太大'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(Object.assign(new Error('格式錯誤'), { status: 400 })); } });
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

// 簡單的次數限制（每個 IP）
const hits = new Map();
function limited(req, key, max, windowMs) {
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
  const k = key + '|' + ip, t = Date.now();
  const arr = (hits.get(k) || []).filter(x => t - x < windowMs);
  arr.push(t); hits.set(k, arr);
  return arr.length > max;
}
setInterval(() => { const t = Date.now(); for (const [k, a] of hits) if (!a.some(x => t - x < 3600e3)) hits.delete(k); }, 600e3).unref();

// ---- 登入 ----
// 登入狀態存在資料庫，網站休眠或重新啟動後不用重新登入
const sidHash = sid => crypto.createHash('sha256').update(String(sid || '')).digest('hex');
const SESSION_MS = 7 * 864e5;
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(s => s.trim().split('=')).filter(p => p[0]).map(([k, ...v]) => [k, v.join('=')]));
const isAdmin = req => { const r = db.prepare('SELECT exp FROM sessions WHERE sid=?').get(sidHash(cookies(req).sid)); return !!r && r.exp > Date.now(); };
const secure = req => (req.headers['x-forwarded-proto'] || '') === 'https';
function passOk(p) {
  if (!ADMIN_PASSWORD) return false;
  const a = crypto.createHash('sha256').update(String(p)).digest(), b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}

// ---- 案件 ----
function newCaseId() {
  const d = new Date(Date.now() + 8 * 3600e3); // 台灣時間
  const ymd = d.toISOString().slice(2, 10).replace(/-/g, '');
  const n = db.prepare("SELECT COUNT(*) c FROM reports WHERE id LIKE ?").get(`DY-${ymd}-%`).c + 1;
  return `DY-${ymd}-${String(n).padStart(3, '0')}`;
}
const publicCase = (r, roads) => ({ id: r.id, cat: r.cat, loc: r.loc, road: roadOf(r.loc, roads), status: r.status, statusName: STATUS[r.status][0], pct: r.pct, created: r.created, updated: r.updated });

function siteData() {
  const c = db.prepare(`SELECT COUNT(*) total, SUM(status<3) open, SUM(status=3) closed FROM reports`).get();
  const R = getRoads();
  const roads = R.map(r => ({ k: r.n, n: r.n, note: r.note || '', a: r.a || [], total: 0, done: 0 }));
  for (const r of db.prepare('SELECT loc,status FROM reports').all()) {
    const x = roads.find(y => y.k === roadOf(r.loc, R)); if (x) { x.total++; if (r.status === 3) x.done++; }
  }
  return {
    roads,
    contact: getSet('contact'), stats: getSet('stats'), status: STATUS, cats: CATS, postCats: POST_CATS,
    cases: { total: c.total || 0, open: c.open || 0, closed: c.closed || 0 },
    posts: db.prepare('SELECT id,d,cat,t,b,m,pin FROM posts ORDER BY pin DESC, d DESC, id DESC').all(),
    lins: db.prepare('SELECT n,leader,tel,area FROM lins ORDER BY n').all(),
    photos: db.prepare('SELECT id,t,d FROM photos ORDER BY d DESC, id DESC').all(),
    publicCases: db.prepare('SELECT * FROM reports WHERE public=1 ORDER BY updated DESC LIMIT 60').all().map(r => publicCase(r, R)),
  };
}

// ---- 靜態檔案 ----
const PUB = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };
const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
function serveStatic(req, res, p) {
  if (p === '/') p = '/index.html';
  if (p === '/admin') p = '/admin.html';
  const file = path.join(PUB, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(PUB + path.sep)) return fail(res, 404, '找不到');
  fs.readFile(file, (err, buf) => {
    if (err) return fail(res, 404, '找不到頁面');
    const ext = path.extname(file);
    res.writeHead(200, { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
      'Cache-Control': ext === '.html' || p === '/sw.js' ? 'no-cache' : 'public, max-age=86400' });
    res.end(buf);
  });
}

// ---- 路由 ----
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname, M = req.method;
  let m;

  // 公開 API
  if (M === 'GET' && p === '/api/site') return send(res, 200, siteData());
  if (M === 'GET' && (m = /^\/photos\/(\d+)$/.exec(p))) {
    const r = db.prepare('SELECT mime,data FROM photos WHERE id=?').get(+m[1]);
    if (!r) return fail(res, 404, '找不到照片');
    res.writeHead(200, { 'Content-Type': r.mime, 'Cache-Control': 'public, max-age=604800', 'X-Content-Type-Options': 'nosniff' });
    return res.end(Buffer.from(r.data));
  }
  if (M === 'POST' && p === '/api/reports') {
    if (limited(req, 'report', 5, 600e3)) return fail(res, 429, '送出太頻繁，請稍後再試或直接來電。');
    const b = await readJson(req, 7e6);
    const cat = CATS.includes(b.cat) ? b.cat : '', loc = str(b.loc, 120), descr = str(b.desc, 2000);
    if (!cat || !loc || !descr) return fail(res, 400, '請填寫類別、地點與問題說明。');
    let img = null;
    if (b.photo) { img = decodeImage(b.photo, 5e6); if (!img) return fail(res, 400, '照片格式不支援，請改用 JPG 或 PNG。'); }
    const id = newCaseId(), t = now();
    db.prepare('INSERT INTO reports(id,cat,loc,descr,name,tel,photo,photo_mime,status,pct,public,created,updated) VALUES(?,?,?,?,?,?,?,?,0,10,0,?,?)')
      .run(id, cat, loc, descr, str(b.name, 40), str(b.tel, 30), img ? img.buf : null, img ? img.mime : null, t, t);
    db.prepare('INSERT INTO report_updates(report_id,status,pct,note,created) VALUES(?,0,10,?,?)').run(id, '收到通報，已建立案件。', t);
    return send(res, 201, { id });
  }
  if (M === 'GET' && (m = /^\/api\/reports\/([A-Za-z0-9-]{4,20})$/.exec(p))) {
    if (limited(req, 'lookup', 60, 600e3)) return fail(res, 429, '查詢太頻繁，請稍後再試。');
    const r = db.prepare('SELECT * FROM reports WHERE id=?').get(m[1].toUpperCase());
    if (!r) return fail(res, 404, '查無此案件編號。');
    const updates = db.prepare('SELECT status,pct,note,created FROM report_updates WHERE report_id=? ORDER BY id').all(r.id);
    return send(res, 200, { ...publicCase(r, getRoads()), updates });
  }

  // 登入
  if (M === 'POST' && p === '/api/login') {
    if (limited(req, 'login', 8, 900e3)) return fail(res, 429, '嘗試太多次，請 15 分鐘後再試。');
    if (!ADMIN_PASSWORD) return fail(res, 503, '尚未設定後台密碼（ADMIN_PASSWORD）。');
    const b = await readJson(req, 4e3);
    if (!passOk(b.password)) return fail(res, 401, '密碼錯誤。');
    const sid = crypto.randomBytes(32).toString('hex');
    db.prepare('DELETE FROM sessions WHERE exp<?').run(Date.now());
    db.prepare('INSERT INTO sessions(sid,exp) VALUES(?,?)').run(sidHash(sid), Date.now() + SESSION_MS);
    return send(res, 200, { ok: true }, { 'Set-Cookie': `sid=${sid}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${secure(req) ? '; Secure' : ''}` });
  }
  if (p.startsWith('/api/admin/')) {
    if (!isAdmin(req)) return fail(res, 401, '請先登入。');
    if (M !== 'GET' && !(req.headers['content-type'] || '').startsWith('application/json')) return fail(res, 415, '需要 JSON');
    return admin(req, res, p, M, url);
  }
  if (p.startsWith('/api/')) return fail(res, 404, '找不到');
  if (M === 'GET' || M === 'HEAD') return serveStatic(req, res, p);
  return fail(res, 405, '不支援');
}

async function admin(req, res, p, M, url) {
  let m;
  if (p === '/api/admin/me') return send(res, 200, { ok: true });
  if (M === 'POST' && p === '/api/admin/logout') {
    db.prepare('DELETE FROM sessions WHERE sid=?').run(sidHash(cookies(req).sid));
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' });
  }
  // 案件
  if (M === 'GET' && p === '/api/admin/reports') {
    const rows = db.prepare('SELECT id,cat,loc,descr,name,tel,status,pct,public,created,updated,(photo IS NOT NULL) hasPhoto FROM reports ORDER BY created DESC').all();
    return send(res, 200, rows);
  }
  if (M === 'GET' && (m = /^\/api\/admin\/reports\/([A-Z0-9-]+)\/photo$/.exec(p))) {
    const r = db.prepare('SELECT photo,photo_mime FROM reports WHERE id=?').get(m[1]);
    if (!r || !r.photo) return fail(res, 404, '沒有照片');
    res.writeHead(200, { 'Content-Type': r.photo_mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end(Buffer.from(r.photo));
  }
  if (M === 'GET' && (m = /^\/api\/admin\/reports\/([A-Z0-9-]+)\/updates$/.exec(p)))
    return send(res, 200, db.prepare('SELECT status,pct,note,created FROM report_updates WHERE report_id=? ORDER BY id').all(m[1]));
  if (M === 'POST' && (m = /^\/api\/admin\/reports\/([A-Z0-9-]+)$/.exec(p))) {
    const r = db.prepare('SELECT * FROM reports WHERE id=?').get(m[1]);
    if (!r) return fail(res, 404, '找不到案件');
    const b = await readJson(req, 2e4);
    const status = int(b.status, 0, 3, r.status), pct = int(b.pct, 0, 100, r.pct), pub = b.public ? 1 : 0, note = str(b.note, 500), t = now();
    db.prepare('UPDATE reports SET status=?,pct=?,public=?,updated=? WHERE id=?').run(status, pct, pub, t, r.id);
    if (status !== r.status || pct !== r.pct || note)
      db.prepare('INSERT INTO report_updates(report_id,status,pct,note,created) VALUES(?,?,?,?,?)').run(r.id, status, pct, note, t);
    return send(res, 200, { ok: true });
  }
  if (M === 'DELETE' && (m = /^\/api\/admin\/reports\/([A-Z0-9-]+)$/.exec(p))) {
    db.prepare('DELETE FROM report_updates WHERE report_id=?').run(m[1]);
    db.prepare('DELETE FROM reports WHERE id=?').run(m[1]);
    return send(res, 200, { ok: true });
  }
  // 公佈欄
  if (M === 'POST' && p === '/api/admin/posts') {
    const b = await readJson(req, 2e4);
    const d = isDate(b.d) ? b.d : '', t = str(b.t, 80), body = str(b.b, 2000);
    if (!d || !t) return fail(res, 400, '請填寫日期與標題。');
    const vals = [d, POST_CATS.includes(b.cat) ? b.cat : '其他', t, body, str(b.m, 200), b.pin ? 1 : 0];
    if (b.id) db.prepare('UPDATE posts SET d=?,cat=?,t=?,b=?,m=?,pin=? WHERE id=?').run(...vals, int(b.id, 1, 1e9, 0));
    else db.prepare('INSERT INTO posts(d,cat,t,b,m,pin) VALUES(?,?,?,?,?,?)').run(...vals);
    return send(res, 200, { ok: true });
  }
  if (M === 'DELETE' && (m = /^\/api\/admin\/posts\/(\d+)$/.exec(p))) {
    db.prepare('DELETE FROM posts WHERE id=?').run(+m[1]); return send(res, 200, { ok: true });
  }
  // 各鄰
  if (M === 'PUT' && p === '/api/admin/lins') {
    const b = await readJson(req, 1e5);
    if (!Array.isArray(b)) return fail(res, 400, '格式錯誤');
    const up = db.prepare('UPDATE lins SET leader=?,tel=?,area=? WHERE n=?');
    for (const x of b) up.run(str(x.leader, 30), str(x.tel, 30), str(x.area, 400), int(x.n, 1, 16, 0));
    return send(res, 200, { ok: true });
  }
  // 路段
  if (M === 'PUT' && p === '/api/admin/roads') {
    const b = await readJson(req, 5e4);
    if (!Array.isArray(b)) return fail(res, 400, '格式錯誤');
    const seen = new Set(), list = [];
    for (const x of b.slice(0, 60)) {
      const n = str(x.n, 30); if (!n || seen.has(n)) continue; seen.add(n);
      const a = (Array.isArray(x.a) ? x.a : String(x.a || '').split(/[,，、\s]+/)).map(v => str(v, 30)).filter(Boolean).slice(0, 8);
      list.push({ n, note: str(x.note, 60), a });
    }
    if (!list.length) return fail(res, 400, '至少要有一個路段。');
    putSet('roads', list);
    return send(res, 200, { ok: true });
  }
  // 照片
  if (M === 'POST' && p === '/api/admin/photos') {
    const b = await readJson(req, 9e6);
    const img = decodeImage(b.image, 6e6);
    if (!img) return fail(res, 400, '照片格式不支援，請改用 JPG 或 PNG。');
    db.prepare('INSERT INTO photos(t,d,mime,data,created) VALUES(?,?,?,?,?)').run(str(b.t, 60) || '活動照片', isDate(b.d) ? b.d : '', img.mime, img.buf, now());
    return send(res, 200, { ok: true });
  }
  if (M === 'POST' && (m = /^\/api\/admin\/photos\/(\d+)$/.exec(p))) {
    const b = await readJson(req, 4e3);
    db.prepare('UPDATE photos SET t=?,d=? WHERE id=?').run(str(b.t, 60) || '活動照片', isDate(b.d) ? b.d : '', +m[1]);
    return send(res, 200, { ok: true });
  }
  if (M === 'DELETE' && (m = /^\/api\/admin\/photos\/(\d+)$/.exec(p))) {
    db.prepare('DELETE FROM photos WHERE id=?').run(+m[1]); return send(res, 200, { ok: true });
  }
  // 基本設定
  if (M === 'PUT' && p === '/api/admin/settings') {
    const b = await readJson(req, 2e4), c = b.contact || {}, s = b.stats || {};
    putSet('contact', { office: str(c.office, 40), leader: str(c.leader, 30), leaderTitle: str(c.leaderTitle, 30), addr: str(c.addr, 100),
      addrNote: str(c.addrNote, 100), phone: str(c.phone, 30), email: str(c.email, 80) });
    putSet('stats', { people: int(s.people, 0, 1e6, 0), households: int(s.households, 0, 1e6, 0), area: int(s.area, 0, 1e4, 0) });
    return send(res, 200, { ok: true });
  }
  return fail(res, 404, '找不到');
}

http.createServer((req, res) => {
  handle(req, res).catch(e => { if (!res.headersSent) fail(res, e.status || 500, e.status ? e.message : '系統錯誤'); if (!e.status) console.error(e); });
}).listen(PORT, () => console.log(`大業里便民服務網 http://localhost:${PORT}  後台 /admin${ADMIN_PASSWORD ? '' : '（尚未設定 ADMIN_PASSWORD，後台無法登入）'}`));
