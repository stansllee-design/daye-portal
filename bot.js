// 大業小幫手：回答里民基本里務問題
// 第一層（免費、一定有）：查案件進度、查鄰長、最新公告、後台設定的常見問答
// 第二層（選用）：Railway 設了 GEMINI_API_KEY（Google Gemini）或 ANTHROPIC_API_KEY（Claude）才會用 AI 理解里民的問法；
//               兩把都設時用 BOT_AI 指定（gemini 或 claude，預設 gemini）。AI 失敗時自動退回第一層
'use strict';

const DEFAULT_FAQ = [
  { q: '里長是誰？怎麼聯絡里長？', k: '里長,聯絡,電話,信箱,email,找里長', a: '{title}是{leader}。\n電話：{phone}\n信箱：{email}\n也可以直接到[聯絡里辦](#contact)頁面。' },
  { q: '里辦公處在哪裡？服務時間？', k: '里辦,辦公處,地址,在哪,位置,服務時間,幾點,上班', a: '{office}在{addr}。\n服務時間：{hours}\n可以在[首頁地圖](#home)按「Google 地圖導航」前往。' },
  { q: '路燈壞了、路面坑洞要怎麼通報？', k: '通報,報修,路燈,坑洞,壞了,反映,檢舉,水溝,樹,垃圾堆積', a: '請到[我要通報](#report)填寫地點、說明，可以附最多 5 張照片。送出後會拿到一組案件編號，可以隨時查詢處理進度。\n緊急狀況請直接撥 110 或 119。' },
  { q: '怎麼查詢我通報的案件進度？', k: '進度,查詢,案件,處理到哪,編號,結案', a: '直接把案件編號傳給我（例如 DY-261231-001），我就能幫你查；也可以到[案件查詢](#lookup)輸入編號。' },
  { q: '我是第幾鄰？鄰長是誰？', k: '鄰長,第幾鄰,哪一鄰,鄰', a: '可以問我「第 5 鄰鄰長是誰」，或告訴我你住的路名；全部名單在[大業好鄰長](#lin)。' },
  { q: '停水、停電要找誰？', k: '停水,停電,沒水,沒電,跳電,水壓,自來水,台電,水公司', a: '停水請洽台灣自來水公司客服 1910；停電請洽台電客服 1911。\n里內的停水停電通知也會公布在[大業公佈欄](#board)。' },
  { q: '緊急狀況要打幾號？', k: '緊急,救命,火災,車禍,受傷,小偷,打架,報警,救護車', a: '緊急狀況請立刻撥打：報案 110、火災或救護 119。\n本網站不是緊急救援管道。' },
  { q: '市政問題要找哪裡？', k: '市政府,市府,1999,陳情,公所,區公所', a: '桃園市的市政問題可以撥 1999 市民服務熱線。\n里內的問題也歡迎到[我要通報](#report)反映，里辦公處會協助轉交相關單位。' },
  { q: '垃圾車、資源回收、大型家具怎麼處理？', k: '垃圾,垃圾車,回收,資源回收,大型家具,廢棄物,清潔隊', a: '垃圾車時間與大型家具清運，請洽桃園市環境保護局或撥 1999 詢問。\n如果是路邊垃圾堆積，可以到[我要通報](#report)反映。' },
  { q: '要申請清寒證明或社會補助？', k: '清寒,證明,補助,低收入,中低收入,急難,救助,弱勢,獨居', a: '部分證明可以洽里辦公處協助，各項社會補助由桃園區公所辦理。\n所需文件各有不同，請先來電 {phone} 詢問，里辦會協助你。' },
  { q: '里內有什麼活動？', k: '活動,報名,課程,旅遊,晚會,業來業好玩', a: '里內活動都會公告在[業來業好玩](#events)，活動照片可以看[大業回憶走廊](#photos)。' },
  { q: '我的個人資料會公開嗎？', k: '個資,隱私,公開,姓名,電話會不會', a: '不會。通報時填的姓名、電話與照片只用來處理你的案件，一律不公開。詳細說明請看[隱私權說明](#privacy)。' },
];
const DEFAULT_BOT = {
  enabled: true, name: '大業小幫手',
  greeting: '你好！我是大業小幫手，可以回答里辦地址電話、怎麼通報、查案件進度、鄰長是誰等問題。\n請不要在這裡輸入身分證字號等個人資料。',
  chips: ['里辦在哪裡？', '怎麼通報問題？', '查案件進度', '我的鄰長是誰？', '停水停電找誰？'],
  faq: DEFAULT_FAQ,
};

const CN = { 零: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const cnNum = t => { if (/^\d+$/.test(t)) return +t; if (t === '十') return 10; const m = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/.exec(t); if (m) return (m[1] ? CN[m[1]] : 1) * 10 + (m[2] ? CN[m[2]] : 0); return CN[t] ?? NaN; };
const norm = t => String(t || '').toLowerCase().replace(/[\s,.!?;:，。！？；：、「」『』（）()【】~～"'`]/g, '');
const grams = t => { const s = norm(t), g = new Set(); for (let i = 0; i < s.length - 1; i++) g.add(s.slice(i, i + 2)); return g; };
// 存紀錄前先遮掉像身分證字號、電話、帳號的內容
const mask = t => {  // 案件編號保留，其他長串數字遮掉
  const ids = []; let s = String(t || '').replace(/DY-?\d{6}-?\d{3}/gi, m => `\u0000${ids.push(m) - 1}\u0000`);
  s = s.replace(/[A-Za-z][12]\d{8}/g, '＊＊＊').replace(/\d[\d\s-]{6,}\d/g, '＊＊＊');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => ids[+i]);
};
const fmtDate = iso => { try { return new Date(iso).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }); } catch { return ''; } };

module.exports = function makeBot({ db, getSet, putSet, getRoads, statusList, publicCase, roadOf }) {
  db.exec('CREATE TABLE IF NOT EXISTS chat_log(id INTEGER PRIMARY KEY, q TEXT, src TEXT, created TEXT)');
  // 金鑰可以放在 Railway 的 Variables，也可以在後台「大業小幫手」貼上（存在資料庫的 bot_keys，畫面上只顯示最後 4 碼）
  const ENV_G = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '', CKEY = process.env.ANTHROPIC_API_KEY || '';
  const gkey = () => ENV_G || ((getSet('bot_keys') || {}).gemini || '');
  let PROVIDER = '', KEY = '', MODEL = '', PNAME = '';
  const resolve = () => {
    const G = gkey();
    PROVIDER = G && CKEY ? (/^claude$/i.test(process.env.BOT_AI || '') ? 'claude' : 'gemini') : G ? 'gemini' : CKEY ? 'claude' : '';
    KEY = PROVIDER === 'gemini' ? G : PROVIDER === 'claude' ? CKEY : '';
    MODEL = PROVIDER === 'gemini' ? (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite') : PROVIDER === 'claude' ? (process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5') : '';
    PNAME = PROVIDER === 'gemini' ? 'Google Gemini' : PROVIDER === 'claude' ? 'Claude' : '';
  };
  resolve();
  const DAILY = Math.max(0, +process.env.BOT_DAILY_LIMIT || 300);

  const getBot = () => {
    const b = { ...DEFAULT_BOT, ...(getSet('bot') || {}) };
    if (!Array.isArray(b.faq)) b.faq = DEFAULT_FAQ;
    if (!Array.isArray(b.chips)) b.chips = DEFAULT_BOT.chips;
    return b;
  };
  const contact = () => {
    const c = getSet('contact') || {};
    return { leader: c.leader || '', title: c.leaderTitle || '里長', office: c.office || '里辦公處', phone: c.phone || '', email: c.email || '', addr: c.addr || '', hours: c.hours || '請先來電確認' };
  };
  const fill = (a, c) => String(a).replace(/\{(leader|title|office|phone|email|addr|hours)\}/g, (_, k) => c[k] || '');

  // ---- 第一層：看得懂的固定問題 ----
  function caseAnswer(q) {
    const m = /DY-?(\d{6})-?(\d{3})/i.exec(q);
    if (!m) return null;
    const id = `DY-${m[1]}-${m[2]}`, r = db.prepare('SELECT * FROM reports WHERE id=?').get(id);
    if (!r) return { a: `查不到案件編號 ${id}，請確認編號是否正確，或到[案件查詢](#lookup)再試一次。`, facts: `案件 ${id}：查無此編號` };
    const pc = publicCase(r, getRoads(), statusList());
    const last = db.prepare("SELECT note FROM report_updates WHERE report_id=? AND note<>'' ORDER BY id DESC LIMIT 1").get(id);
    const a = `案件 ${id}（${pc.cat}，${pc.loc}）\n目前狀態：${pc.statusName}，進度 ${pc.pct}%\n最後更新：${fmtDate(pc.updated)}${last ? `\n里辦回覆：${last.note}` : ''}\n完整紀錄請看[案件查詢](#lookup)。`;
    return { a, facts: a };
  }
  function linAnswer(q) {
    const lins = db.prepare('SELECT n,leader,tel,area FROM lins ORDER BY n').all();
    const m = /第?\s*(\d{1,2}|[一二兩三四五六七八九十]{1,3})\s*鄰/.exec(q);
    const show = l => `第 ${l.n} 鄰：鄰長 ${l.leader || '（尚未登錄）'}${l.tel ? `，電話 ${l.tel}` : ''}${l.area ? `\n範圍：${l.area}` : ''}`;
    if (m) {
      const n = cnNum(m[1]), l = lins.find(x => x.n === n);
      if (!Number.isNaN(n)) { const a = l ? `${show(l)}\n全部名單請看[大業好鄰長](#lin)。` : `大業里沒有第 ${n} 鄰的資料，全部名單請看[大業好鄰長](#lin)。`; return { a, facts: a }; }
    }
    if (!/鄰/.test(q)) return null;
    // 用路名找：鄰的範圍有寫到這條路
    const nq = norm(q), hit = lins.filter(l => l.area && norm(l.area).split(/[、,，/]/).some(part => part.length >= 3 && (nq.includes(part.slice(0, 4)))));
    if (hit.length) { const a = hit.slice(0, 4).map(show).join('\n\n') + '\n以上依路名比對，實際門牌請以[大業好鄰長](#lin)為準。'; return { a, facts: a }; }
    return null;
  }
  function postAnswer(q) {
    if (!/(最新|最近|近期|有什麼|有哪些).{0,4}(公告|消息|活動|通知)|^(公告|活動)$/.test(norm(q))) return null;
    const act = /活動/.test(q);
    const ps = db.prepare(`SELECT d,cat,t FROM posts ${act ? "WHERE cat='活動'" : ''} ORDER BY pin DESC, d DESC, id DESC LIMIT 3`).all();
    const page = act ? '[業來業好玩](#events)' : '[大業公佈欄](#board)';
    const a = ps.length ? `最近的${act ? '活動' : '公告'}：\n${ps.map(p => `・${p.d.replace(/-/g, '/')} ${p.t}`).join('\n')}\n詳細內容請看${page}。` : `目前還沒有${act ? '活動' : '公告'}，之後會公布在${page}。`;
    return { a, facts: a };
  }
  function faqAnswer(q, bot, c) {
    const nq = norm(q), gq = grams(q); let best = null, bs = 0;
    for (const f of bot.faq) {
      let sc = 0;
      for (const k of String(f.k || '').split(/[,，、\s]+/).filter(Boolean)) if (nq.includes(norm(k))) sc += 2 + Math.min(norm(k).length, 4) * 0.5;
      const gf = grams(f.q); let inter = 0; gq.forEach(g => { if (gf.has(g)) inter++; });
      if (gq.size) sc += (inter / Math.max(gq.size, 1)) * 4;
      if (sc > bs) { bs = sc; best = f; }
    }
    return bs >= 2.5 ? { a: fill(best.a, c), q: best.q } : null;
  }
  const fallback = (bot, c) => `這個問題我還不太會回答，已經記下來讓里辦參考。\n你可以：\n・到[我要通報](#report)留下問題，里辦會聯絡你\n・直接來電 ${c.phone}\n或試試這些問題：${bot.chips.slice(0, 3).join('、')}`;

  // ---- 第二層：Claude AI ----
  function usageOk() {
    const d = new Date().toISOString().slice(0, 10), u = getSet('bot_usage') || {};
    const n = u.d === d ? u.n : 0;
    if (n >= DAILY) return false;
    putSet('bot_usage', { d, n: n + 1 });
    return true;
  }
  async function askAI(q, history, bot, c, facts) {
    const lins = db.prepare('SELECT n,leader,area FROM lins ORDER BY n').all().map(l => `第${l.n}鄰 鄰長${l.leader || '未登錄'}${l.area ? `（${l.area}）` : ''}`).join('；');
    const posts = db.prepare('SELECT d,cat,t,b FROM posts ORDER BY pin DESC, d DESC, id DESC LIMIT 8').all().map(p => `${p.d}［${p.cat}］${p.t}：${String(p.b || '').slice(0, 120)}`).join('\n');
    const roads = getRoads().map(r => r.n).join('、');
    const system = `你是桃園市桃園區大業里的網站客服「${bot.name}」，只回答大業里里民的基本里務問題。
規則：
- 一律用繁體中文（台灣用語），親切、簡短，3～6 行以內。
- 只能根據下面提供的資料回答。資料沒有的事情不要猜、不要編造電話或時間，請里民來電 ${c.phone} 或到[我要通報](#report)留言。
- 與大業里里務無關的問題（例如寫作業、聊天、政治評論、投資），禮貌說明你只協助里務問題。
- 不要替里長做承諾，不要評論候選人或政黨。
- 緊急狀況提醒撥 110 或 119。
- 需要引導到網站頁面時，用這種格式：[我要通報](#report)、[案件查詢](#lookup)、[大業公佈欄](#board)、[業來業好玩](#events)、[大業好家在](#roads)、[大業好鄰長](#lin)、[大業回憶走廊](#photos)、[聯絡里辦](#contact)、[隱私權說明](#privacy)。
- 不要請里民在這裡提供身分證字號、完整住址等個人資料。

【里辦資料】${c.office}；${c.title}：${c.leader}；電話：${c.phone}；信箱：${c.email}；地址：${c.addr}；服務時間：${c.hours}
【大業里路段】${roads}
【各鄰】${lins}
【近期公告】
${posts || '（目前沒有）'}
【常見問答】
${bot.faq.map(f => `問：${f.q}\n答：${fill(f.a, c)}`).join('\n')}
${facts ? `【剛剛查到的資料】\n${facts}` : ''}`;
    const msgs = [];
    for (const h of (Array.isArray(history) ? history : []).slice(-6)) {
      const role = h && h.r === 'u' ? 'user' : 'assistant', text = String((h && h.t) || '').slice(0, 800);
      if (!text) continue;
      if (msgs.length && msgs[msgs.length - 1].role === role) msgs[msgs.length - 1].content += '\n' + text; else msgs.push({ role, content: text });
    }
    while (msgs.length && msgs[0].role !== 'user') msgs.shift();
    if (msgs.length && msgs[msgs.length - 1].role === 'user') msgs.pop();
    msgs.push({ role: 'user', content: q });
    if (PROVIDER === 'gemini') return askGemini(system, msgs);
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: AbortSignal.timeout(20000),
      headers: { 'x-api-key': KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, max_tokens: 600, system, messages: msgs }),
    });
    if (!r.ok) throw new Error(`Claude API ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const j = await r.json();
    const text = (j.content || []).filter(x => x.type === 'text').map(x => x.text).join('').trim();
    if (!text) throw new Error('Claude API 沒有回覆內容');
    return text;
  }

  // Google Gemini（generateContent）
  async function askGemini(system, msgs) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`, {
      method: 'POST', signal: AbortSignal.timeout(20000),
      headers: { 'x-goog-api-key': KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: msgs.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
        generationConfig: { maxOutputTokens: 2048, temperature: 0.3 },
      }),
    });
    if (!r.ok) throw new Error(`Gemini API ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const j = await r.json(), c = (j.candidates || [])[0];
    const text = ((c && c.content && c.content.parts) || []).filter(x => x.text && !x.thought).map(x => x.text).join('').trim();
    if (!text) throw new Error(`Gemini 沒有回覆內容（${(c && c.finishReason) || (j.promptFeedback && j.promptFeedback.blockReason) || '不明原因'}）`);
    return text;
  }

  function logQ(q, src) {
    db.prepare('INSERT INTO chat_log(q,src,created) VALUES(?,?,?)').run(mask(q).slice(0, 300), src, new Date().toISOString());
    db.prepare('DELETE FROM chat_log WHERE id NOT IN (SELECT id FROM chat_log ORDER BY id DESC LIMIT 500)').run();
  }

  async function answer(q, history) {
    resolve();
    const bot = getBot(), c = contact();
    const hit = caseAnswer(q) || linAnswer(q) || postAnswer(q);
    const faq = hit ? null : faqAnswer(q, bot, c);
    if (KEY && usageOk()) {
      try { const a = await askAI(q, history, bot, c, hit && hit.facts); logQ(q, hit ? 'ai+查詢' : faq ? 'ai+問答' : 'ai'); return { a, src: 'ai' }; }
      catch (e) { console.error('[小幫手] AI 失敗，改用基本回答：', e.message); }
    }
    if (hit) { logQ(q, '查詢'); return { a: hit.a, src: 'data' }; }
    if (faq) { logQ(q, '問答'); return { a: faq.a, src: 'faq' }; }
    logQ(q, '沒答到');
    return { a: fallback(bot, c), src: 'none' };
  }

  return {
    getBot, DEFAULT_BOT, daily: DAILY,
    status: () => { resolve(); const G = gkey(); return { ai: !!KEY, provider: PNAME, model: MODEL, gemini: G ? { from: ENV_G ? 'railway' : 'admin', tail: G.slice(-4) } : null }; },
    setGeminiKey: k => { putSet('bot_keys', { ...(getSet('bot_keys') || {}), gemini: k }); resolve(); },
    // 測試 AI 有沒有接通：直接問一題，不走次數限制、也不記錄
    testAI: async () => { resolve(); if (!KEY) throw new Error('還沒有設定 AI 金鑰。'); const bot = getBot(), c = contact(); return askAI('里辦公處在哪裡？電話幾號？', [], bot, c, ''); },
    publicInfo: () => { const b = getBot(); return { enabled: !!b.enabled, name: b.name, greeting: b.greeting, chips: b.chips }; },
    answer,
    usageToday: () => { const u = getSet('bot_usage') || {}; return u.d === new Date().toISOString().slice(0, 10) ? u.n : 0; },
    log: () => db.prepare('SELECT id,q,src,created FROM chat_log ORDER BY id DESC LIMIT 200').all(),
  };
};
