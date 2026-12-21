/**
 * 对不上提醒（年轮 0.18.0）：借 BARD 的 confabulation 形状。
 *
 * 我回完一句，把话里「引号里的话 / 日期 / 记忆口吻里的英文名」拿去和年轮库对一遍；
 * 找不到出处，就在下一轮开场里加一行小提醒——不是纠正，只是让我别把话说得太死。
 * 只读库里的文字（neuron / impression / turn / episode / manual / speak / story / calibration）；
 * 不调模型，不新开表（只往 state 里放一条 k='doubt'）。
 */
import { nowMs } from './db.mjs';

const pad2 = (n) => String(n).padStart(2, '0');
const clip = (s, n = 20) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
/** 去掉空白和标点，只留字/数字/字母，小写——比「像不像」都用它。 */
const norm = (s) => String(s ?? '').toLowerCase().replace(/[\s\u3000，。、；：！？,.;:!?、”’"'“”‘’「」『』（）()【】\[\]{}<>·…—\-_/\\|~`*#]+/g, '');

/** 代码块、行内代码、网址、路径不算「我说的话里的断言」。 */
export function stripCode(text) {
  return String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[A-Za-z]:\\[^\s，。；,;]+/g, ' ')
    .replace(/\b[\w.-]*[A-Za-z][\w.-]*(?:\/[\w.-]+)+\b/g, ' ');
}

const DATE_FULL = /(\d{4})\s*[年\-\/.]\s*(\d{1,2})\s*[月\-\/.]\s*(\d{1,2})\s*[日号]?/g;
const DATE_MD = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g;
const QUOTE = /「([^「」\n]{2,40})」|“([^“”\n]{2,40})”/g;
const WORD = /\b[A-Za-z][A-Za-z0-9]{2,}\b/g;
const NAME_CLUE = /(你说|你说过|他说|他叫|你叫|名字|叫做|记得|上次|提到|说过|有个|那个)/;
const QUOTE_CLUE = /(说|原话|写着|写到|提到|讲过|问你|问他|留言|回复|称)/;

const STOP = new Set([
  'the', 'and', 'for', 'you', 'that', 'this', 'with', 'have', 'are', 'not', 'but', 'can', 'will', 'was', 'were',
  'has', 'had', 'from', 'they', 'them', 'then', 'than', 'into', 'out', 'all', 'any', 'how', 'who', 'why',
  'what', 'when', 'which', 'where', 'very', 'just', 'more', 'most', 'some', 'also', 'does', 'done', 'make',
  'like', 'use', 'used', 'using', 'new', 'old', 'now', 'but', 'and', 'the', 'this', 'that', 'there', 'here',
  'yes', 'okay', 'one', 'two', 'three', 'about', 'after', 'before', 'because', 'should', 'would', 'could',
]);

/** 助手消息里「说出口的话」：只要 type=text 的块，不要 reasoning / tool-call。 */
export function spokenTextOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content?.type === 'text' ? (content.text ?? '') : '';
  return content.filter((b) => b && b.type === 'text').map((b) => b.text ?? '').join('\n');
}

/**
 * 从一段话里挑出「可以被核对」的断言：
 *  - date：2026-12-15 / 2026年12月15日 / 12月15日
 *  - quote：「…」/“…” 里的话（中有省略号就拆段，每段都要对得上）——
 *          只收「像在引话」的引号（同句有 说/原话/写着/叫 之类的口吻词），
 *          不然把新词用「」括起来的强调句会天天误报
 *  - name：只收「像名字」的英文（全大写 / 驼峰 / 带数字 / 首字母大写长词），
 *          且这一句得带着记忆口吻（你说/他叫/记得/上次…）才算——不然技术词会天天误报。
 */
export function extractAssertions(text) {
  const src = stripCode(text);
  const out = [];
  const seen = new Set();
  const push = (a) => {
    const k = `${a.kind}|${a.key ?? ''}|${a.raw}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push(a);
    if (out.length >= 24) return true;
    return false;
  };

  const fullSpans = [];
  for (const m of src.matchAll(DATE_FULL)) {
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) continue;
    fullSpans.push([m.index, m.index + m[0].length]);
    push({ kind: 'date', raw: m[0].trim(), key: `${m[1]}${pad2(mo)}${pad2(d)}`, md: `${pad2(mo)}${pad2(d)}` });
  }
  for (const m of src.matchAll(DATE_MD)) {
    const s = m.index;
    const e = s + m[0].length;
    if (fullSpans.some(([a, b]) => s < b && e > a)) continue;
    const mo = Number(m[1]);
    const d = Number(m[2]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) continue;
    push({ kind: 'date', raw: m[0].trim(), key: null, md: `${pad2(mo)}${pad2(d)}` });
  }
  for (const sentence of src.split(/[。！？!?\n]+/)) {
    if (QUOTE_CLUE.test(sentence)) {
      for (const m of sentence.matchAll(QUOTE)) {
        const inner = (m[1] ?? m[2] ?? '').trim();
        const parts = inner.split(/…+|\.{3,}/).map(norm).filter((x) => x.length >= 2);
        if (parts.length) push({ kind: 'quote', raw: inner, key: parts.join('|'), parts });
      }
    }
    if (NAME_CLUE.test(sentence)) {
      for (const m of sentence.matchAll(WORD)) {
        const w = m[0];
        if (STOP.has(w.toLowerCase())) continue;
        const looksName = /^[A-Z]{2,}$/.test(w) || /^[A-Z][a-z]+[A-Z]/.test(w) || /\d/.test(w) || /^[A-Z][a-z]{3,}$/.test(w);
        if (!looksName) continue;
        push({ kind: 'name', raw: w, key: w.toLowerCase() });
      }
    }
  }
  return out;
}

/**
 * 库里的「底」：所有记得住的文字 + 日期集合（文字里的日期 + 各条记录的时间戳）。
 * excludeTurn：当前这条 assistant 回复已经写进 turn 了，比对时要把它拿掉，不然自己证明自己。
 */
export function loadCorpus(conn, { excludeTurn = '' } = {}) {
  const texts = [];
  const cols = {
    neuron: ['title', 'text', 'gist', 'keywords', 'why'],
    impression: ['subject', 'judgment', 'evidence'],
    episode: ['day', 'scene', 'what', 'thought', 'verdict'],
    manual: ['topic', 'rule'],
    speak: ['kind', 'text', 'why'],
    story: ['period', 'milestone', 'text'],
    calibration: ['period', 'proposal'],
  };
  for (const [t, cs] of Object.entries(cols)) {
    try {
      for (const r of conn.db.prepare(`SELECT ${cs.join(',')} FROM ${t}`).all()) {
        for (const v of Object.values(r)) if (typeof v === 'string' && v) texts.push(v);
      }
    } catch { /* 老库缺表就跳过 */ }
  }
  try {
    const rows = conn.db.prepare(`SELECT text FROM turn WHERE NOT (role='assistant' AND text=?) ORDER BY at DESC LIMIT 300`).all(excludeTurn);
    for (const r of rows) if (r.text) texts.push(r.text);
  } catch { /* ignore */ }
  const joined = texts.join('\n');
  const normed = norm(joined);
  const dates = new Set();
  const addDate = (y, mo, d) => {
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return;
    dates.add(`${y}${pad2(mo)}${pad2(d)}`);
    dates.add(`${pad2(mo)}${pad2(d)}`);
  };
  for (const m of joined.matchAll(DATE_FULL)) addDate(Number(m[1]), Number(m[2]), Number(m[3]));
  for (const m of joined.matchAll(DATE_MD)) addDate(2026, Number(m[1]), Number(m[2]));
  // 记录的时间戳也算「那天的出处」：神经元写下的日子、聊过的日子、待修记下的日子
  const tsQueries = [
    `SELECT created_at ts FROM neuron`, `SELECT last_recall ts FROM neuron WHERE last_recall IS NOT NULL`,
    `SELECT at ts FROM turn`, `SELECT created_at ts FROM fix`, `SELECT created_at ts FROM impression`,
    `SELECT first_seen ts FROM impression`, `SELECT last_seen ts FROM impression`,
  ];
  for (const q of tsQueries) {
    try {
      for (const r of conn.db.prepare(q).all()) {
        const t = Number(r.ts);
        if (!Number.isFinite(t) || t <= 0) continue;
        const d = new Date(t);
        addDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
      }
    } catch { /* ignore */ }
  }
  return { norm: normed, digits: normed.replace(/\D/g, ''), dates };
}

/** 对一遍，返回「找不到出处」的断言（日期/引语优先，最多 max 条）。 */
export function findMismatches(conn, text, { excludeTurn = '', max = 2, corpus = null } = {}) {
  const c = corpus ?? loadCorpus(conn, { excludeTurn });
  const bad = [];
  for (const a of extractAssertions(text)) {
    let found = true;
    if (a.kind === 'date') {
      found = Boolean((a.key && (c.dates.has(a.key) || c.digits.includes(a.key))) || (a.md && (c.dates.has(a.md) || c.digits.includes(a.md))));
    } else if (a.kind === 'quote') {
      found = a.parts.length > 0 && a.parts.every((p) => c.norm.includes(p) || c.digits.includes(p));
    } else if (a.kind === 'name') {
      found = c.norm.includes(a.key);
    }
    if (!found) bad.push(a);
  }
  const rank = { date: 0, quote: 1, name: 2 };
  bad.sort((x, y) => rank[x.kind] - rank[y.kind]);
  return bad.slice(0, Math.max(0, max));
}

const DOUBT_KEY = 'doubt';

/** 把「对不上」的断言存进 state；下一轮 buildOpening 取走。 */
export function saveDoubt(conn, items, now = nowMs()) {
  if (!Array.isArray(items) || !items.length) return false;
  try {
    const payload = JSON.stringify({ at: now, items: items.slice(0, 3).map((i) => ({ kind: i.kind, raw: String(i.raw ?? '').slice(0, 40) })) });
    conn.db.prepare(`INSERT INTO state (k,v,at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(DOUBT_KEY, payload, now);
    return true;
  } catch {
    return false;
  }
}

/** 取走（读一次就删）；超过 6 小时的算过期。 */
export function takeDoubt(conn, now = nowMs(), maxAgeMs = 6 * 3600e3) {
  try {
    const row = conn.db.prepare(`SELECT v, at FROM state WHERE k=?`).get(DOUBT_KEY);
    if (!row) return [];
    conn.db.prepare(`DELETE FROM state WHERE k=?`).run(DOUBT_KEY);
    if (now - Number(row.at ?? 0) > maxAgeMs) return [];
    const j = JSON.parse(row.v);
    return Array.isArray(j.items) ? j.items : [];
  } catch {
    return [];
  }
}

/**
 * 0.22.0 可疑记忆留痕：对不上的话留一条「存疑」记录（哪句、对不上哪项、什么时候）。
 * 它只是「我的话存疑」，不是事实——不进 neuron；同一条 open 的存疑只累次数。
 */
export function recordSuspects(conn, items, opt = {}) {
  if (!Array.isArray(items) || !items.length) return 0;
  const at = Number(opt.now ?? nowMs());
  const hint = opt.text ? clip(opt.text, 60) : null;
  const sid = opt.session_id ?? null;
  let n = 0;
  for (const it of items.slice(0, 3)) {
    const kind = String(it.kind ?? '').slice(0, 12);
    const raw = String(it.raw ?? '').slice(0, 60);
    if (!raw) continue;
    try {
      const ex = conn.db.prepare(`SELECT id FROM suspect WHERE status='open' AND kind=? AND raw=? ORDER BY id DESC LIMIT 1`).get(kind, raw);
      if (ex) {
        conn.db.prepare(`UPDATE suspect SET times=times+1, last_seen_at=?, hint=COALESCE(?, hint), session_id=COALESCE(?, session_id) WHERE id=?`).run(at, hint, sid, ex.id);
      } else {
        conn.db.prepare(`INSERT INTO suspect (kind,raw,hint,session_id,status,times,created_at,last_seen_at) VALUES (?,?,?,?,'open',1,?,?)`).run(kind, raw, hint, sid, at, at);
      }
      n += 1;
    } catch { /* 老库没有 suspect 表就跳过 */ }
  }
  return n;
}

/** 现在挂着几条存疑（open）。 */
export function suspectCount(conn, status = 'open') {
  try {
    return Number(conn.db.prepare(`SELECT COUNT(*) c FROM suspect WHERE status=?`).get(status)?.c ?? 0);
  } catch {
    return 0;
  }
}

/** 列存疑：哪句、对不上哪项、什么时候、几次。 */
export function listSuspects(conn, { status = 'open', limit = 20 } = {}) {
  try {
    return conn.db.prepare(`SELECT id,kind,raw,hint,times,created_at,last_seen_at FROM suspect WHERE status=? ORDER BY last_seen_at DESC, id DESC LIMIT ?`).all(status, limit);
  } catch {
    return [];
  }
}

/** 以后对上了／不存疑了：一条或全部划掉。 */
export function clearSuspects(conn, ids = null, now = nowMs()) {
  try {
    if (Array.isArray(ids) && ids.length) {
      return conn.db.prepare(`UPDATE suspect SET status='cleared', cleared_at=? WHERE status='open' AND id IN (${ids.map(() => '?').join(',')})`).run(now, ...ids).changes;
    }
    return conn.db.prepare(`UPDATE suspect SET status='cleared', cleared_at=? WHERE status='open'`).run(now).changes;
  } catch {
    return 0;
  }
}

/**
 * 0.27.0 存疑不是一笔死账：同一句现在能在库里对上了，或挂过 7 天没再被提起，
 * 就把它划掉（cleared）。返回被划掉的 id。没有 open 的秒退。
 */
function suspectMatched(corpus, s) {
  const raw = String(s.raw ?? '');
  if (s.kind === 'date') {
    const dig = raw.replace(/\D/g, '');
    return dig.length >= 3 && (corpus.dates.has(dig) || corpus.digits.includes(dig));
  }
  const parts = raw.split(/…+|\.{3,}/).map(norm).filter((x) => x.length >= 2);
  return parts.length > 0 && parts.every((p) => corpus.norm.includes(p) || corpus.digits.includes(p));
}

export function sweepSuspects(conn, { now = nowMs(), maxAgeMs = 7 * 24 * 3600e3, limit = 30 } = {}) {
  const opens = listSuspects(conn, { status: 'open', limit });
  if (!opens.length) return [];
  let corpus = null;
  try { corpus = loadCorpus(conn, {}); } catch { corpus = null; }
  const ids = [];
  for (const s of opens) {
    let matched = false;
    if (corpus) {
      try { matched = suspectMatched(corpus, s); } catch { matched = false; }
    }
    if (matched || now - Number(s.last_seen_at) > maxAgeMs) ids.push(s.id);
  }
  if (ids.length) clearSuspects(conn, ids, now);
  return ids;
}

/** 开场注入里的那一行（没有就空串）。第一人称、短、不展开。 */
export function doubtLine(items) {
  if (!Array.isArray(items) || !items.length) return '';
  const shown = items.slice(0, 2).map((i) => `「${clip(i.raw, 20)}」`).join('、');
  return `- 对不上：你上一条里提到的${shown}，在年轮里没找到出处——这句存疑（已记一笔），别当事实讲，不确定就说不确定。`;
}
