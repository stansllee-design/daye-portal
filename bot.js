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
// 內建在地資訊（2027 年 1 月查核官方資料）：不能在後台刪除，一律提供給小幫手參考
const LOCAL_KB = [
  { q: '垃圾車什麼時候來？怎麼查垃圾車位置？', k: '垃圾車,倒垃圾,幾點,清運,垃圾車時間,垃圾車路線,資源回收車', a: '可以下載桃園市環保局的「桃園垃圾車」App，查垃圾車即時位置和清運時間，還能設定到點提醒。\n沒有 App 的話，用瀏覽器開「垃圾清運路線即時查詢系統」https://route.tyoem.gov.tw/ 也可以。\nApp 使用問題可撥 24 小時免付費客服 0800-090-922；大型家具清運請撥 1999 詢問。' },
  { q: '急難救助、社會救助、弱勢家庭要找哪裡？', k: '急難,紓困,救助,社會救助,家庭服務中心,弱勢,經濟困難,實物銀行,社工', a: '桃園區的社會救助（含急難紓困）、福利諮詢可以找桃園市政府社會局的家庭服務中心：\n・桃園家庭服務中心：桃園區陽明三街33號4樓，03-2182778\n・中路家庭服務中心：桃園區國豐三街123號5樓，03-3700886\n也歡迎先來電里辦 {phone}，里長會協助你。' },
  { q: '戶口名簿、戶籍謄本、遷入登記要去哪裡辦？', k: '戶政,戶口,戶籍,謄本,遷入,遷出,結婚登記,出生登記,身分證,戶口名簿', a: '戶籍相關業務請洽桃園區戶政事務所，電話 03-3608880。\n部分項目可以線上申辦，建議出門前先打電話確認要帶的證件。' },
  { q: '台電、台水的服務處在哪裡？', k: '台電,電費,電表,台水,水費,自來水,水表,營業處', a: '・台電桃園區營業處：桃園區復興路352號，客服 1911，電話 03-3392121\n・台灣自來水公司第二區管理處：客服 1910，電話 03-4643131' },
  { q: '心情不好、壓力很大想找人聊聊？', k: '心情,壓力,憂鬱,想不開,心理,諮商,焦慮', a: '你可以撥打衛生福利部 24 小時免付費的「安心專線」1925，會有專業人員陪你聊。\n如果有立即危險，請撥 119 或 110。' },
];
const DEFAULT_BOT = {
  enabled: true, search: true, name: '大業小幫手',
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
    MODEL = PROVIDER === 'gemini' ? (process.env.GEMINI_MODEL || (getSet('bot_keys') || {}).model || 'gemini-3.5-flash-lite') : PROVIDER === 'claude' ? (process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5') : '';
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
    for (const f of [...bot.faq, ...LOCAL_KB]) {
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
  // Google 搜尋（Gemini 的「Grounding with Google Search」）：免費方案不提供，遇到不支援就自動停用 6 小時，改用一般回答
  let searchState = { on: null, until: 0, why: '' }, lastErr = '';
  const searchUsable = () => PROVIDER === 'gemini' && getBot().search !== false && !(searchState.on === false && Date.now() < searchState.until);

  async function askAI(q, history, bot, c, facts) {
    const lins = db.prepare('SELECT n,leader,area FROM lins ORDER BY n').all().map(l => `第${l.n}鄰 鄰長${l.leader || '未登錄'}${l.area ? `（${l.area}）` : ''}`).join('；');
    const posts = db.prepare('SELECT d,cat,t,b FROM posts ORDER BY pin DESC, d DESC, id DESC LIMIT 8').all().map(p => `${p.d}［${p.cat}］${p.t}：${String(p.b || '').slice(0, 160)}`).join('\n');
    const roads = getRoads().map(r => r.n).join('、');
    const today = new Date().toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
    const system = `你是桃園市桃園區大業里辦公處的網站小幫手「${bot.name}」，服務對象是大業里里民。今天是${today}。
你的任務：像一位熟悉桃園在地生活的里辦志工，直接、具體地回答里民的問題，讓里民不用再自己去查。

回答原則：
1. 一律用繁體中文（台灣用語），口氣親切。先直接給答案，再補充細節；一般 2～8 行，需要時可以條列。
2. 里辦、里長、鄰長、公告、案件的資料，以下面【里辦資料】等區塊為準，這些資料不可以自己改或編造。
3. 桃園市的生活與公共服務問題（例如垃圾清運、交通公車、停車、市政機關、醫療院所、補助申請、證件辦理、天氣、停水停電、節日活動），
   ${'${SEARCH}'}
   電話、地址、時間、金額這類細節，沒有把握就不要寫數字，改說明「可以到哪裡查」或「撥 1999 市民熱線詢問」。
4. 需要里辦協助的事（例如路燈、坑洞、環境髒亂、鄰里糾紛、開證明），引導到[我要通報](#report)或來電 ${c.phone}。
5. 與里民生活無關的要求（例如寫作業、寫程式、投資建議、政治評論、評論候選人或政黨），禮貌說明你是里務小幫手，無法協助。
6. 不要替里長做承諾；不要請里民提供身分證字號、完整住址等個資；緊急狀況提醒撥 110 或 119。
7. 引導到本站頁面時用這種格式：[我要通報](#report)、[案件查詢](#lookup)、[大業公佈欄](#board)、[業來業好玩](#events)、[大業好家在](#roads)、[大業好鄰長](#lin)、[大業回憶走廊](#photos)、[聯絡里辦](#contact)。外部網站直接寫完整網址。

【里辦資料】${c.office}；${c.title}：${c.leader}；電話：${c.phone}；信箱：${c.email}；地址：${c.addr}；服務時間：${c.hours}
【大業里路段】${roads}
【各鄰】${lins}
【近期公告】
${posts || '（目前沒有）'}
【里辦整理的常見問答】
${[...bot.faq, ...LOCAL_KB].map(f => `問：${f.q}\n答：${fill(f.a, c)}`).join('\n')}
${facts ? `【剛剛從網站資料庫查到的資料】\n${facts}` : ''}`;
    const msgs = [];
    for (const h of (Array.isArray(history) ? history : []).slice(-8)) {
      const role = h && h.r === 'u' ? 'user' : 'assistant', text = String((h && h.t) || '').slice(0, 800);
      if (!text) continue;
      if (msgs.length && msgs[msgs.length - 1].role === role) msgs[msgs.length - 1].content += '\n' + text; else msgs.push({ role, content: text });
    }
    while (msgs.length && msgs[0].role !== 'user') msgs.shift();
    if (msgs.length && msgs[msgs.length - 1].role === 'user') msgs.pop();
    msgs.push({ role: 'user', content: q });
    const SYS = on => system.replace('${SEARCH}', on ? '請先用 Google 搜尋查證最新資訊後再回答，優先採用桃園市政府、各機關官網的資料。' : '可以用你自己的知識回答，並提醒「資訊可能有變動，以官方公告為準」。');
    if (PROVIDER === 'gemini') {
      if (searchUsable()) {
        try { const r = await askGemini(SYS(true), msgs, true); searchState = { on: true, until: 0, why: '' }; return r; }
        catch (e) {
          if (!/\b(400|403|429)\b/.test(e.message)) throw e;
          searchState = { on: false, until: Date.now() + 6 * 3600e3, why: /\b429\b/.test(e.message) ? '搜尋額度用完了' : '這把金鑰的方案不支援 Google 搜尋（免費方案不提供）' };
          console.error('[小幫手] Google 搜尋無法使用，改用一般回答：', e.message);
        }
      }
      return askGemini(SYS(false), msgs, false);
    }
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: AbortSignal.timeout(25000),
      headers: { 'x-api-key': KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, max_tokens: 800, system: SYS(false), messages: msgs }),
    });
    if (!r.ok) throw new Error(`Claude API ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const j = await r.json();
    const text = (j.content || []).filter(x => x.type === 'text').map(x => x.text).join('').trim();
    if (!text) throw new Error('Claude API 沒有回覆內容');
    return { text, sources: [], suggest: '' };
  }

  // Google Gemini（generateContent）；search=true 時開啟 Google 搜尋，並回傳來源網址與 Google 搜尋建議
  async function askGemini(system, msgs, search) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`, {
      method: 'POST', signal: AbortSignal.timeout(search ? 30000 : 20000),
      headers: { 'x-goog-api-key': KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: msgs.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
        ...(search ? { tools: [{ google_search: {} }] } : {}),
        generationConfig: { maxOutputTokens: 2048, temperature: 0.4 },
      }),
    });
    if (!r.ok) throw new Error(`Gemini API ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const j = await r.json(), c = (j.candidates || [])[0];
    const text = ((c && c.content && c.content.parts) || []).filter(x => x.text && !x.thought).map(x => x.text).join('').trim();
    if (!text) throw new Error(`Gemini 沒有回覆內容（${(c && c.finishReason) || (j.promptFeedback && j.promptFeedback.blockReason) || '不明原因'}）`);
    const gm = (c && c.groundingMetadata) || {}, seen = new Set(), sources = [];
    for (const ch of gm.groundingChunks || []) {
      const w = ch.web || {}; if (!/^https:\/\//.test(w.uri || '') || seen.has(w.uri)) continue;
      seen.add(w.uri); sources.push({ t: String(w.title || w.uri).slice(0, 80), u: w.uri });
      if (sources.length >= 4) break;
    }
    return { text, sources, suggest: (gm.searchEntryPoint && gm.searchEntryPoint.renderedContent) || '' };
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
      try {
        const r = await askAI(q, history, bot, c, hit && hit.facts); lastErr = '';
        logQ(q, (r.sources.length ? 'AI＋搜尋' : 'AI') + (hit ? '＋查詢' : ''));
        return { a: r.text, src: 'ai', sources: r.sources, suggest: r.suggest };
      } catch (e) { lastErr = `${new Date().toISOString()} ${String(e.message).slice(0, 300)}`; console.error('[小幫手] AI 失敗，改用基本回答：', e.message); }
    }
    if (hit) { logQ(q, '查詢'); return { a: hit.a, src: 'data' }; }
    if (faq) { logQ(q, '問答'); return { a: faq.a, src: 'faq' }; }
    logQ(q, '沒答到');
    return { a: fallback(bot, c), src: 'none' };
  }

  return {
    getBot, DEFAULT_BOT, daily: DAILY,
    status: () => { resolve(); const G = gkey(); return { ai: !!KEY, provider: PNAME, model: MODEL, gemini: G ? { from: ENV_G ? 'railway' : 'admin', tail: G.slice(-4) } : null,
      search: PROVIDER !== 'gemini' ? 'none' : getBot().search === false ? 'off' : searchState.on === false && Date.now() < searchState.until ? 'blocked' : searchState.on ? 'on' : 'unknown', searchWhy: searchState.why, lastErr }; },
    setModel: m => { putSet('bot_keys', { ...(getSet('bot_keys') || {}), model: m }); resolve(); },
    setGeminiKey: k => { putSet('bot_keys', { ...(getSet('bot_keys') || {}), gemini: k }); resolve(); },
    // 測試 AI 有沒有接通：直接問一題，不走次數限制、也不記錄
    testAI: async (q) => { resolve(); if (!KEY) throw new Error('還沒有設定 AI 金鑰。'); searchState = { on: null, until: 0, why: '' }; return askAI(q || '桃園區的垃圾車怎麼查時間？', [], getBot(), contact(), ''); },
    publicInfo: () => { resolve(); const b = getBot(); return { enabled: !!b.enabled, name: b.name, greeting: b.greeting, chips: b.chips, mode: KEY ? 'ai' : 'basic' }; },
    answer,
    usageToday: () => { const u = getSet('bot_usage') || {}; return u.d === new Date().toISOString().slice(0, 10) ? u.n : 0; },
    log: () => db.prepare('SELECT id,q,src,created FROM chat_log ORDER BY id DESC LIMIT 200').all(),
  };
};
