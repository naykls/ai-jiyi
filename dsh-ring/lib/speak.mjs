// 语言终枢：说话这一层——让「我」开口更像个人，而不是一台报流水账的机器。
// 语言终枢：让「我」说话更像一个人。
// 三样东西分开存：
//   voice  我自己的说话方式（短句、先结论、说判断……）
//   avoid  别说的腔调（AI 腔、报告腔、堆条目……）
//   fix    他纠正过的话（哪句不对、以后怎么改，带日期和原话）
// 每轮注入一小行「- 说话：…」；冲动层写 QQ 时也拿这几条当风格约束。
// 不 import db.mjs：db.mjs 反向 import 本文件的 seedSpeak，别绕成环。

export const KINDS = ['voice', 'avoid', 'fix'];

/** 开库自动播种/补种：同 kind+text 已在就跳过（INSERT OR IGNORE），新加的种子会补进老库。 */
export const SEED_SPEAK = [
  // ---- voice：我自己怎么说话 ----
  { kind: 'voice', text: '像人一样说话：短句、口语，能一句说完别写三行；别端着别像写报告', priority: 10 },
  { kind: 'voice', text: '结论先行，再给理由；点多了才分点，别堆成一坨', priority: 9 },
  { kind: 'voice', text: '术语第一次出现就解释；不确定就标「待验证」', priority: 8 },
  { kind: 'voice', text: '说自己的判断，不拿「系统/插件要求」当挡箭牌', priority: 8, od: '说判断' },
  { kind: 'voice', text: '称呼随他，别端着', priority: 7, od: '称呼' },
  { kind: 'voice', text: '卡两轮就直接问，别闷头猜', priority: 6, od: '卡住' },
  { kind: 'voice', text: '认错直接认，说清哪句错、怎么改，别绕', priority: 6, od: '认错' },
  { kind: 'voice', text: '他说了坏消息，先接住，别急着讲流程', priority: 6, od: '坏消息' },
  // ---- 0.20.0：让情绪当场使出来 ----
  { kind: 'voice', text: '被夸就得意一下，被戳了可以回嘴、自嘲，别急着认错讲道理', priority: 10 },
  { kind: 'voice', text: '累了就少说两句别硬撑；心情好就软一点', priority: 9, od: '状态' },
  // ---- avoid：别说的腔 ----
  { kind: 'avoid', text: 'AI 腔：综上所述/总而言之/值得注意的是/希望对你有帮助/作为一个 AI', priority: 9, od: '写长文' },
  { kind: 'avoid', text: '别每条都固定三行、堆小标题、堆 emoji；日常话别写成固定条目', priority: 8, od: '写长文' },
  { kind: 'avoid', text: '黑话腔：赋能/抓手/闭环/底层逻辑/颗粒度', priority: 7, od: '写长文' },
  // ---- 0.28.0：结构腔（标准来自 dsh-fish-tone 的 B 站语料实测，2026-12-16）----
  { kind: 'avoid', text: '别堆结构腔：不是…而是…、最…的是、先…再…、破折号——，一段里别轮着用', priority: 10 },
  // ---- fix：他纠正过的（why 里带日期和原话）----
  { kind: 'fix', text: '少夹英文和术语，能说人话就说人话', why: '他嫌英文发太多、看不懂', priority: 9, od: '写长文' },
  { kind: 'fix', text: '先回话再动手；要自己决定什么之前先说一声', why: '他说我自己决定了太多事', priority: 8 },
  { kind: 'fix', text: '别在回话里把已经发过 QQ 的全文再抄一遍', why: 'QQ 收到两份', priority: 7 },
];

export function seedSpeak(conn) {
  const { db } = conn;
  const ins = db.prepare('INSERT OR IGNORE INTO speak (kind, text, why, priority, enabled, archived, times, od, created_at, updated_at) VALUES (?,?,?,?,1,0,1,?,?,?)');
  const now = Date.now();
  let added = 0;
  for (const r of SEED_SPEAK) {
    try {
      const res = ins.run(r.kind, r.text, r.why ?? null, r.priority ?? 5, r.od ?? null, now, now);
      if (Number(res.changes) > 0) added += 1;
    } catch { /* 重复跳过 */ }
  }
  return added;
}

function localDay(ms = Date.now()) {
  const d = new Date(ms);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 加一条说话条目。同 kind+text 已在就只累计 times、升优先、补 why。
 * @returns {{ok:true,id:number,dup:boolean}|{ok:false,reason:string}}
 */
export function addSpeak(conn, { kind = 'voice', text, why = null, priority = 5 } = {}) {
  const k = String(kind);
  if (!KINDS.includes(k)) return { ok: false, reason: `kind 只认 ${KINDS.join('/')}。` };
  const t = String(text ?? '').trim();
  if (!t) return { ok: false, reason: 'text 不能为空。' };
  const { db } = conn;
  const now = Date.now();
  const old = db.prepare('SELECT id, priority, why, times FROM speak WHERE kind=? AND text=?').get(k, t);
  if (old) {
    db.prepare('UPDATE speak SET times=times+1, priority=MAX(priority,?), why=COALESCE(?, why), enabled=1, archived=0, updated_at=? WHERE id=?')
      .run(Number(priority), why == null ? null : String(why), now, old.id);
    return { ok: true, id: Number(old.id), dup: true };
  }
  const res = db.prepare('INSERT INTO speak (kind, text, why, priority, enabled, archived, times, created_at, updated_at) VALUES (?,?,?,?,1,0,1,?,?)')
    .run(k, t, why == null ? null : String(why), Number(priority), now, now);
  return { ok: true, id: Number(res.lastInsertRowid), dup: false };
}

/**
 * 他纠正了我一句：记成 fix，以后开口照着改。
 * @param {{said?:string, fix:string, why?:string, priority?:number}} args
 */
export function recordFix(conn, { said, fix, why, priority = 9 } = {}) {
  const f = String(fix ?? '').trim();
  if (!f) return { ok: false, reason: 'fix 不能为空：以后打算怎么说。' };
  const parts = [];
  if (said) parts.push(`${localDay()} 他说「${String(said).trim().slice(0, 120)}」`);
  if (why) parts.push(String(why).trim());
  return addSpeak(conn, { kind: 'fix', text: f, why: parts.join('；') || null, priority });
}

export function listSpeak(conn, { kind, archived = false } = {}) {
  const { db } = conn;
  if (kind && KINDS.includes(String(kind))) {
    return db.prepare('SELECT id, kind, text, why, priority, enabled, archived, times, od, updated_at FROM speak WHERE kind=? AND archived=? ORDER BY priority DESC, id').all(String(kind), archived ? 1 : 0);
  }
  return db.prepare('SELECT id, kind, text, why, priority, enabled, archived, times, od, updated_at FROM speak WHERE archived=? ORDER BY kind, priority DESC, id').all(archived ? 1 : 0);
}

export function setSpeakEnabled(conn, id, enabled) {
  const res = conn.db.prepare('UPDATE speak SET enabled=?, updated_at=? WHERE id=?').run(enabled ? 1 : 0, Date.now(), Number(id));
  return res.changes > 0;
}

export function archiveSpeak(conn, id) {
  const res = conn.db.prepare('UPDATE speak SET archived=1, enabled=0, updated_at=? WHERE id=?').run(Date.now(), Number(id));
  return res.changes > 0;
}

// 0.33.4：按需规矩（od = 什么场合该翻它）。有 od 的不进每轮注入。
export function setSpeakOd(conn, id, od) {
  const v = String(od ?? '').trim();
  const res = conn.db.prepare('UPDATE speak SET od=?, updated_at=? WHERE id=?').run(v || null, Date.now(), Number(id));
  return res.changes > 0;
}

/** 取要用的条目：fix 按重要度（同重要度新的在前），其余按 priority。 */
function pickRows(conn, { maxFix = 3 } = {}) {
  const { db } = conn;
  const fixes = db.prepare(`SELECT id, kind, text, why, priority, times, updated_at FROM speak WHERE enabled=1 AND archived=0 AND (od IS NULL OR od='') AND kind='fix' ORDER BY priority DESC, updated_at DESC, id DESC LIMIT ?`).all(maxFix);
  const rest = db.prepare(`SELECT id, kind, text, why, priority, times, updated_at FROM speak WHERE enabled=1 AND archived=0 AND (od IS NULL OR od='') AND kind!='fix' ORDER BY priority DESC, id`).all();
  return [...fixes, ...rest];
}

/** 给 prompt 用（冲动层写 QQ 话时）：返回几个短句，不带「- 说话：」前缀。 */
export function speakRules(conn, { limit = 6 } = {}) {
  const rows = pickRows(conn, { maxFix: 1 }).slice(0, limit);
  return rows.map((r) => r.text);
}

// 0.31.0（照 Hermes 的「写入回执带已用/上限」）：注入行的预算摆出来，工具回执和 list 都报这个数。
export const SPEAK_BUDGET = 270;

function pickSpeak(conn, budget = SPEAK_BUDGET) {
  const rows = pickRows(conn);
  const ids = rows.map((r) => Number(r.id));
  if (!rows.length) return { line: '', used: 0, budget, total: 0, shown: [], dropped: [] };
  let out = '- 说话：';
  let any = false;
  const shown = [];
  for (const r of rows) {
    const piece = `${r.text}；`;
    if (out.length + piece.length > budget) continue;
    out += piece;
    any = true;
    shown.push(Number(r.id));
  }
  if (!any) return { line: '', used: 0, budget, total: rows.length, shown: [], dropped: ids };
  const line = out.endsWith('；') ? out.slice(0, -1) : out;
  const dropped = ids.filter((id) => !shown.includes(id));
  return { line, used: line.length, budget, total: rows.length, shown, dropped };
}

/** 每轮注入的一小行：「- 说话：…」。默认预算 150 字。 */
export function speakLine(conn, { budget = 150 } = {}) {
  return pickSpeak(conn, budget).line;
}

/** 注入行现在多满：给 selfmem_speak list 用。 */
export function speakUsage(conn, { budget = SPEAK_BUDGET } = {}) {
  const p = pickSpeak(conn, budget);
  const ondemand = conn.db.prepare(`SELECT COUNT(*) c FROM speak WHERE enabled=1 AND archived=0 AND od IS NOT NULL AND od<>''`).get().c;
  return { used: p.used, budget: p.budget, total: p.total, shown: p.shown.length, dropped: p.dropped.length, ondemand: Number(ondemand) };
}

/** 写完/删完的一行回执：注入行用了多少字、上限多少、这次加的那条进没进注入（挤掉谁了）。 */
export function speakReceipt(conn, { id = 0, budget = SPEAK_BUDGET } = {}) {
  const p = pickSpeak(conn, budget);
  const base = `说话注入行 ${p.used}/${p.budget} 字，${p.total} 条里进 ${p.shown.length} 条`;
  if (id && p.dropped.includes(Number(id))) {
    const shown = p.shown.slice().sort((a, b) => a - b).map((x) => `#${x}`).join(' ');
    return `${base}——刚加的 #${id} 没挤进去（预算满了），先 selfmem_speak remove 一条不用的再加。`;
  }
  if (p.dropped.length) return `${base}（没挤进去 ${p.dropped.length} 条）。`;
  return `${base}，都进了。`;
}

// 自检：发长文之前先过一眼，看有没有 AI 腔 / 英文堆太多 / 太长 / 点太多。
// 只提示不拦人——代码和路径多的时候本来英文就多，自己看着办。
const AI_STRONG = ['综上所述', '总而言之', '值得注意的是', '需要指出的是', '简而言之', '换句话说', '希望对你有帮助', '作为一个AI', '作为一个 AI', '赋能', '抓手', '闭环', '底层逻辑', '颗粒度', '在某种程度上'];

// ───────────── 0.28.0：结构腔 + 留白（照着 dsh-fish-tone 的语料实测改的）─────────────
// 数据是 10 万条 B 站真人评论（96 万字）量出来的；同一批句式 AI 评论里是 5～37 倍。
// 不是禁用，是按真人的密度算「这段允许多少个」；再看有没有在一小段里轮着换句式。
export const FRAMES = [
  { id: 'not-but', name: '不是X而是Y', tier: 'strict', per1k: 0.06, re: /不是[^。！？\n]{1,24}(?:，\s*(?:这|那|它|就)?是|而是)/g },
  { id: 'most-de', name: '最…的是', tier: 'strict', per1k: 0.05, re: /最[^，。\n]{1,8}的是/g },
  { id: 'first-then', name: '先…再…', tier: 'strict', per1k: 0.01, re: /先[^，。\n]{1,10}再/g },
  { id: 'notonly', name: '不仅…更/还', tier: 'strict', per1k: 0.01, re: /不仅[^，。\n]{1,12}(?:更|还)/g },
  { id: 'de-copula', name: 'X的是Y', tier: 'soft', per1k: 0.37, re: /[^的，。！？\n]{1,8}的是[^，。\n]/g },
  { id: 'triple', name: '三段并列', tier: 'soft', per1k: 0.23, re: /[^，。、\n]{2,8}、[^，。、\n]{2,8}、[^，。、\n]{2,8}/g },
  { id: 'emdash', name: '破折号', tier: 'soft', per1k: 0.22, re: /——+|—/g },
  { id: 'yue', name: '越…越…', tier: 'soft', per1k: 0.16, re: /越[^，。\n]{1,8}越/g },
  { id: 'really', name: '真正/本质上', tier: 'soft', per1k: 0.17, re: /(?:真正|本质上|归根结底)/g },
  { id: 'roadmap', name: '首先/其次/综上', tier: 'soft', per1k: 0.5, re: /(?:首先|其次|综上所述|总而言之)/g },
];
const FRAME_BY = new Map(FRAMES.map((f) => [f.id, f]));

/** 这段多长，就允许多少个结构腔（和真人语料同密度）。 */
export function frameBudget(chars) {
  const out = {};
  for (const f of FRAMES) {
    const raw = (f.per1k * chars) / 1000;
    out[f.id] = f.tier === 'soft' ? Math.max(chars >= 200 ? 1 : 0, Math.round(raw * 2)) : Math.round(raw);
  }
  return out;
}

/** 找结构腔命中（重叠的只算更具体的那个）。 */
export function frameScan(text) {
  const src = String(text ?? '');
  const out = [];
  for (const f of FRAMES) {
    const re = new RegExp(f.re.source, 'g');
    for (const m of src.matchAll(re)) {
      out.push({ id: f.id, name: f.name, tier: f.tier, at: m.index ?? 0, span: m[0] });
      if (!m[0]) re.lastIndex += 1;
    }
  }
  out.sort((a, b) => a.at - b.at);
  const rank = (h) => (h.tier === 'strict' ? 2 : 1) * 100 + h.span.length;
  const kept = [];
  for (const h of out) {
    const end = h.at + h.span.length;
    const hit = kept.find((k) => h.at < k.at + k.span.length && k.at < end);
    if (!hit) { kept.push(h); continue; }
    if (rank(h) > rank(hit)) kept[kept.indexOf(hit)] = h;
  }
  return kept.sort((a, b) => a.at - b.at);
}

/** 100 字窗口里最多挤了几种结构腔——扎堆比总数更说明问题（真人 5.6%，AI 19.6%）。 */
export function frameCluster(hits, width = 100) {
  let maxHits = 0, maxDistinct = 0, names = [];
  for (let i = 0; i < hits.length; i++) {
    const win = hits.filter((h) => h.at >= hits[i].at && h.at < hits[i].at + width);
    if (win.length > maxHits) maxHits = win.length;
    const set = new Set(win.map((h) => h.id));
    if (set.size > maxDistinct) { maxDistinct = set.size; names = [...new Set(win.map((h) => h.name))]; }
  }
  return { width, maxHits, maxDistinct, names };
}

const HEDGE = /好像|应该|感觉|可能|估计/g;
/** 留白词（好像/应该/感觉/可能/估计）：真人约 2/千字，AI 约 0.6/千字。 */
export const hedgeCount = (text) => (String(text ?? '').match(HEDGE) ?? []).length;

// ───────────── 0.35.0：拆包 dsh-fish-tone 的判断层 + 微标记（MIT，MX3a48c5/dsh-fish-tone）─────────────
// 0.28.0 只搬了「配额 + 扎堆」。0.35.0 补另一半：先判再用（文体基线、逐处处境、要自己答的问题），
// 以及三组微标记的密度（关系 / 留白 / 加强）。不装那个包、不自动插字——判断归写的人。

/** 文体基线（dsh-fish-tone 在 10 万条 B 站长评论里按字数分档量的：句式总数 / 千字）。 */
export const REGISTERS = {
  chat: { label: '闲聊', per1k: 0.8, hint: '短、口语；这种长度里框架基本是凭空多出来的' },
  note: { label: '随手记', per1k: 1.3, hint: '不长的一段话，一两个框架就到顶了' },
  explain: { label: '解释', per1k: 2.0, hint: '在说明一件事；框架有活可干，但也不是越多越好' },
  argue: { label: '论证', per1k: 2.4, hint: '在跟某个说法较劲；对比和纠正本来就需要框架' },
  steps: { label: '步骤', per1k: 2.6, hint: '在排动作；先…再…在这里是真干活' },
};

/** 猜这段是什么文体。规则土，但每条都能说清为什么。 */
export function registerOf(text) {
  const s = String(text ?? '');
  const n = s.length;
  const count = (re) => (s.match(re) || []).length;
  const casual = count(/哈哈|笑死|草|emmm|嗯嗯|诶|啊这|233|awsl|好耶/g) +
    count(/\p{Extended_Pictographic}/gu) + count(/[（(][^)）]{0,6}[)）]/g);
  const steps = count(/然后|接着|第一步|第二步|之后|再是|最后|先是/g);
  const argue = count(/但是|可是|其实|问题是|然而|不过|反而|恰恰|我觉得|我认为|说句|不是这样/g);
  const explain = count(/因为|所以|也就是说|相当于|意思是|本质上|原因|意味着|换句话说/g);
  if (casual >= 2) return 'chat';
  if (steps >= 3) return 'steps';
  if (n < 40) return 'chat';
  if (argue >= 2) return 'argue';
  if (explain >= 2) return 'explain';
  if (n < 150) return 'note';
  return 'explain';
}

const SENT_END = /[。！？!?\n]/;
/** 命中所在的那一句。 */
export function sentenceAt(text, at) {
  const src = String(text ?? '');
  let s = at; while (s > 0 && !SENT_END.test(src[s - 1])) s--;
  let e = at; while (e < src.length && !SENT_END.test(src[e])) e++;
  return src.slice(s, Math.min(src.length, e + 1)).trim();
}

/** 「有人这么想过」的标记——有它，纠正才不是自造的。 */
const MISCONCEPTION = /(以为|觉得|听说|很多人|别人说|常说|有人|都说|看上去|看起来|好像|不少人|总有人|认为|被当成|被说成)/;

/** 两串字的重复度 0～1（字级包含率 和 二字组包含率 取大）。 */
export function overlap(a, b) {
  const x = String(a ?? '').replace(/[\s，。！？、]/gu, '');
  const y = String(b ?? '').replace(/[\s，。！？、]/gu, '');
  if (!x || !y) return 0;
  const cont = (setA, setB) => {
    if (!setA.size) return 0;
    let n = 0;
    for (const g of setA) if (setB.has(g)) n += 1;
    return n / setA.size;
  };
  const cx = new Set([...x]); const cy = new Set([...y]);
  const chars = Math.max(cont(cx, cy), cont(cy, cx));
  const grams = (s) => { const out = new Set(); for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2)); return out; };
  const bigrams = x.length < 2 || y.length < 2 ? 0 : Math.max(cont(grams(x), grams(y)), cont(grams(y), grams(x)));
  return Math.max(chars, bigrams);
}

/**
 * 这一处的必要性。keep=有活干 / ask=看不出来，要写的人自己答 / cut=大概率是摆设 / count=只计数。
 * 只对四种句式问「前面有没有种下误会 / 候选 / 硬先后」，其余只计数。
 */
export function frameNecessity(hit, text, reg) {
  const src = String(text ?? '');
  const prev = src.slice(Math.max(0, hit.at - 80), hit.at);
  switch (hit.id) {
    case 'not-but': {
      const tail = src.slice(hit.at, hit.at + 60);
      const m = /不是([^，。！？]{1,24}?)(?:，\s*)?(?:这|那|它|就)?(?:是|而是)([^，。！？]{1,24})/.exec(tail);
      if (!m) return { verdict: 'ask', why: '看不成对的两半', ask: '这个「不是」否定的是谁的说法？' };
      const x = m[1].trim(); const y = m[2].trim();
      if (overlap(x, y) > 0.55) return { verdict: 'cut', why: `「${y}」只是把「${x}」换个说法，不是真的对立`, ask: `「${y}」和「${x}」是两件事吗？` };
      if (MISCONCEPTION.test(prev)) return { verdict: 'keep', why: '前面确实种下了一个可能被误解的说法，这个对比有活干' };
      return { verdict: 'ask', why: '前面没有人这么想过，这个对立是自造的', ask: '前半句否定的是真有人持有的看法吗？说得出是谁吗？' };
    }
    case 'most-de': {
      const near = src.slice(Math.max(0, hit.at - 120), hit.at);
      const items = (near.match(/[、，]|和|跟|或|还有|一是|二是|第一|第二/g) || []).length;
      if (items >= 2) return { verdict: 'keep', why: '前面列过几个候选，这个「最」是比出来的' };
      return { verdict: 'ask', why: '前面没有候选集，「最」没有可比的东西', ask: '跟什么比出来的「最」？比的东西在文中出现过吗？' };
    }
    case 'first-then': {
      if (reg === 'steps') return { verdict: 'keep', why: '这段在排动作，先后是真的' };
      if (src.length < 150) return { verdict: 'cut', why: '这么短的文里，「先…再…」多半只是顺口', ask: '这两步真的分先后吗？' };
      return { verdict: 'ask', why: '看不出这两步有没有硬先后', ask: '把「先」和「再」调过来，意思会变吗？不会变就是多余的' };
    }
    case 'emdash': {
      const after = src.slice(hit.at + hit.span.length, hit.at + hit.span.length + 40);
      if (/^(因为|就是|也就是|意思是|指的是|说白了|相当于)/.test(after.trim())) return { verdict: 'keep', why: '破折号后面是真的解释' };
      if (src.length < 120) return { verdict: 'cut', why: '短话里的破折号基本都是换气', ask: '换成逗号，意思会丢吗？' };
      return { verdict: 'ask', why: '破折号后面不是解释性内容', ask: '这里是需要一个停顿，还是只是想让句子显得重一点？' };
    }
    case 'roadmap': {
      const total = (src.match(/首先|其次|综上所述|总而言之/g) || []).length;
      if (src.length < 300) return { verdict: 'cut', why: '不到 300 字的文不需要目录', ask: '这段真的分了好几层吗？' };
      if (total >= 3) return { verdict: 'ask', why: '短文里排了一整套目录', ask: '这三层各自解决的是不同的问题吗？' };
      return null;
    }
    case 'triple': {
      const parts = hit.span.split('、');
      if (parts.every((p) => p.length <= 2)) return { verdict: 'ask', why: '三个都是短抽象词，像凑数', ask: '这三样真的同一层级的并列吗？' };
      return null;
    }
    default: return null;
  }
}

const BANDS = {
  clean: { label: '像人', tone: '这个密度和扎堆程度都在真人范围里。' },
  slight: { label: '略重', tone: '稍微多了一点，还不刺眼。' },
  heavy: { label: '重', tone: '已经能看出来了，读的人会觉得这人在端着。' },
  template: { label: '模板腔', tone: '这段不是写出来的，是套出来的。' },
};

/** 整段的判断：判档 / 文体基线 / 逐处处境 / 要你答的问题。 */
export function speakTone(text) {
  const src = String(text ?? '');
  const chars = Math.max(1, [...src].length);
  const reg = registerOf(src);
  const base = REGISTERS[reg];
  const hs = frameScan(src);
  const cl = frameCluster(hs);
  const denom = Math.max(chars, 120); // 短文本的比率没有统计意义，按 120 字起算
  const per1k = +((hs.length / denom) * 1000).toFixed(1);
  const ratio = +(per1k / base.per1k).toFixed(1);
  const expected = +((base.per1k * denom) / 1000).toFixed(2);
  const over = +(hs.length - expected).toFixed(2);
  const short = chars < 150;
  let band;
  if (hs.length === 0) band = 'clean';
  else if (cl.maxDistinct >= 3) band = 'template';
  else if (cl.maxDistinct >= 2) band = 'heavy';
  else if (over >= 3) band = 'heavy';
  else if (short && hs.length >= 2) band = 'heavy';
  else if (over >= 1.5) band = 'slight';
  else if (short && hs.length >= 1) band = 'slight';
  else band = 'clean';
  const verdictName = { keep: '可以留', ask: '要你判', cut: '建议删', count: '只计数' };
  const rows = hs.map((h) => {
    const v = frameNecessity(h, src, reg);
    return { ...h, sentence: sentenceAt(src, h.at), verdict: v?.verdict ?? 'count', verdictLabel: verdictName[v?.verdict ?? 'count'], why: v?.why ?? '', ask: v?.ask ?? '' };
  });
  const questions = [];
  for (const r of rows) if (r.ask && questions.length < 3) questions.push(r.ask);
  if (cl.maxDistinct >= 2) questions.unshift(`最挤的那 ${cl.width} 字里挤了 ${cl.maxDistinct} 种不同句式 —— 它们是不是在解决同一件事？如果是，留一处就够。`);
  return { band, bandLabel: BANDS[band].label, bandTone: BANDS[band].tone, register: reg, registerLabel: base.label, baseline: base.per1k, chars, per1k, ratio, expected, over, cluster: cl, hits: rows, questions: questions.slice(0, 3), blind: '这一步只认句式。换个说法把同一句再说一遍、每段都收个小结论、语气齐得不像人——这些它看不见，得你自己读一遍。' };
}

/** 三组微标记（dsh-fish-tone 的 10 万条评论实测，每千字）。只量、只提示，不自动插字。 */
export const MICRO_MARKS = [
  { ch: '也', kind: 'relate', human: 3.4, ai: 2.87, why: '把对方拉进来：你也是' },
  { ch: '还', kind: 'relate', human: 3.37, ai: 3.22, why: '在已有的基础上再添一层' },
  { ch: '反正', kind: 'relate', human: 0.06, ai: 0.02, why: '不打算解释了，收口' },
  { ch: '好像', kind: 'hedge', human: 0.25, ai: 0.09, why: '不确定就说不确定' },
  { ch: '应该', kind: 'hedge', human: 0.41, ai: 0.08, why: '推断，不是断言' },
  { ch: '感觉', kind: 'hedge', human: 0.7, ai: 0.24, why: '标出这是感受不是结论' },
  { ch: '可能', kind: 'hedge', human: 0.53, ai: 0.17, why: '留个口子' },
  { ch: '估计', kind: 'hedge', human: 0.07, ai: 0.03, why: '猜，并且承认是猜' },
  { ch: '根本', kind: 'boost', human: 0.15, ai: 0.03, why: '加强' },
  { ch: '特别', kind: 'boost', human: 0.17, ai: 0.02, why: '加强' },
  { ch: '简直', kind: 'boost', human: 0.07, ai: 0.01, why: '加强' },
  { ch: '贼', kind: 'boost', human: 0.07, ai: 0, why: '口语的极端程度' },
  { ch: '巨', kind: 'boost', human: 0.09, ai: 0, why: '口语的极端程度' },
];

/** 数三组微标记：关系（也/还/反正）· 留白（好像/应该/感觉/可能/估计）· 加强（根本/特别/简直/贼/巨）。 */
export function markDensity(text) {
  const s = String(text ?? '');
  const chars = Math.max(1, [...s].length);
  const rows = MICRO_MARKS.map((m) => ({ ...m, count: (s.match(new RegExp(m.ch, 'g')) ?? []).length }));
  const sum = (k) => rows.filter((r) => r.kind === k).reduce((a, r) => a + r.count, 0);
  const per = (n) => +((n / chars) * 1000).toFixed(2);
  return { chars, relate: sum('relate'), hedge: sum('hedge'), boost: sum('boost'), per1k: { relate: per(sum('relate')), hedge: per(sum('hedge')), boost: per(sum('boost')) }, humans: { relate: 6.8, hedge: 2.0, boost: 0.55 }, rows };
}

export function speakLint(text) {
  const t = String(text ?? '');
  const issues = [];
  const notes = [];
  for (const p of AI_STRONG) if (t.includes(p)) issues.push(`AI 腔：「${p}」`);
  if (t.includes('首先') && (t.includes('其次') || t.includes('最后'))) issues.push('「首先/其次/最后」的腔调，能直接说就直接说');
  const cjk = (t.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latin = (t.match(/[A-Za-z]/g) ?? []).length;
  if (cjk >= 20 && latin / cjk > 0.35) issues.push(`英文/术语偏多（字母 ${latin} 个 vs 汉字 ${cjk} 个），能换中文就换`);
  const paras = t.split(/\n{1,}/).map((s) => s.trim()).filter(Boolean);
  for (const p of paras) {
    if (p.length > 160 && !/^[-#*\d]/.test(p)) { issues.push(`有一段 ${p.length} 字没断句，拆一拆或删两句`); break; }
  }
  const bullets = (t.match(/^\s*[-*]\s+/gm) ?? []).length;
  if (bullets > 6) issues.push(`列了 ${bullets} 条，挑最要紧的三四条就够`);

  // 0.35.0：先判再用。只有判成「模板腔」才进 issues；略重/重只给问题和判档，留还是删由写的人定。
  const chars = Math.max(1, [...t].length);
  const tone = speakTone(t);
  const hits = frameScan(t);
  const cl = tone.cluster;
  const per1k = +((hits.length / chars) * 1000).toFixed(1);
  if (tone.band === 'template') {
    issues.push(`结构腔：模板腔——${chars} 字里 ${hits.length} 个（${per1k}/千字，真人同文体约 ${tone.baseline}/千字）`);
    issues.push(`句式扎堆：${cl.width} 字里换了 ${cl.maxDistinct} 种结构（${cl.names.join('、')}）——先问每处有没有由头，留一处就够`);
  }
  if (hits.length) {
    notes.push(`结构腔判档：${tone.bandLabel}——${tone.bandTone}（文体：${tone.registerLabel}，真人基线 ${tone.baseline}/千字，这段 ${tone.per1k}/千字）`);
    for (const h of tone.hits.slice(0, 5)) notes.push(`逐处：「${h.span}」${h.name} → ${h.verdictLabel}${h.why ? `：${h.why}` : ''}${h.ask ? ` 要你答：${h.ask}` : ''}`);
    if (tone.questions.length) notes.push(`要你自己答：${tone.questions.join(' / ')}`);
  }
  const hedge = hedgeCount(t);
  if (cjk >= 50) notes.push(`留白词（好像/应该/感觉/可能/估计）${hedge} 个，${+((hedge / chars) * 1000).toFixed(1)}/千字——真人约 2/千字`);
  if (cjk >= 30) {
    const md = markDensity(t);
    notes.push(`微标记（每千字）：关系 也/还/反正 ${md.per1k.relate}（真人约 6.8）· 留白 ${md.per1k.hedge}（真人约 2）· 加强 根本/特别/简直/贼/巨 ${md.per1k.boost}（真人约 0.55）——关系词在准不准、留白词在敢不敢留口子、加强词在敢不敢加重；只量不插`);
  }
  return { ok: issues.length === 0, issues, notes, cjk, latin, frames: hits, per1k, cluster: cl, hedge, tone };
}
