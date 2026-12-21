// dsh-ring · 对话历史层
// 图里的「会话历史 24 轮 / 只存关键句」：不写进神经元，单独一张表，
// 只做两件事——让注入知道「刚才是怎么说的」，让每周整理有原文可回看。
// 0.31.0（照 Hermes 的 session_search）：turn 只留最近 24 轮 / 3 天；
// 另有一份不删的原文档 talk + FTS5（trigram），给 selfmem_search 翻旧话——零常驻。
import { nowMs, dayOf } from './db.mjs';

const KEEP_PER_SESSION = 24;   // 每个会话留最近 24 轮
const KEEP_DAYS = 3;           // 超过 3 天的老话清掉（摘要进日记，原文不无限堆）
const MAX_LEN = 400;           // 一条最多存 400 字，太长截断

// 注入块/系统提示/内部旁白不该进对话历史：它们不是「他说的话」，也不是「我说的给他听的话」。
// 2026-12-14 13:10 实测踩过：<system-reminder> 被当成 user 轮、我的英文旁白被当成 assistant 轮，
// 注入块于是出现「刚才：他说「<system-reminder>…」」，把自己写的系统提示当成了他的原话。
const NOISE_MARKERS = [
  '<system-reminder>', 'system-reminder',
  '<memory-recall>', 'memory-recall',
  '<untrusted-memory>', 'untrusted-memory',
  '<selfmem>', '【灵枢', '【本会话近期对话',
];

function cjkCount(s) {
  const m = String(s ?? '').match(/[\u4e00-\u9fff]/g);
  return m ? m.length : 0;
}

/** 这句该不该记：滤掉系统注入、代码块、纯英文内部旁白。 */
export function looksLikeNoise(role, text) {
  const t = String(text ?? '').trim();
  if (!t) return true;
  if (t.startsWith('<') || t.startsWith('【')) return true;
  if (NOISE_MARKERS.some((m) => t.includes(m))) return true;
  if (t.includes('```')) return true;                     // 代码/命令不是对话
  if (role === 'assistant') {
    const letters = (t.match(/[A-Za-z]/g) ?? []).length;
    if (cjkCount(t) < 6) return true;                     // 我对他说话是中文；英文多是给自己看的旁白
    if (letters > t.length * 0.5) return true;
  }
  return false;
}

function cut(s) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > MAX_LEN ? `${t.slice(0, MAX_LEN)}…` : t;
}

/** 记一句。role: 'user' | 'assistant'。 */
export function recordTurn(conn, { session_id, role, text }, now = nowMs()) {
  const body = cut(text);
  if (!body) return null;
  if (looksLikeNoise(role, body)) return null;
  const info = conn.db
    .prepare(`INSERT INTO turn (session_id,role,text,at) VALUES (?,?,?,?)`)
    .run(session_id ?? null, role === 'assistant' ? 'assistant' : 'user', body, now);
  // 0.31.0：同一句话再进一份不删的原文档（给 selfmem_search 用；老库没这张表也不挡记话）
  try {
    conn.db
      .prepare(`INSERT INTO talk (session_id,role,text,at) VALUES (?,?,?,?)`)
      .run(session_id ?? null, role === 'assistant' ? 'assistant' : 'user', body, now);
  } catch { /* 没 talk 表就只写 turn */ }
  trim(conn, now);
  return Number(info.lastInsertRowid);
}

/** 只留每个会话最近 N 条 + 最近几天。 */
export function trim(conn, now = nowMs()) {
  const { db } = conn;
  const old = db.prepare(`DELETE FROM turn WHERE at < ?`).run(now - KEEP_DAYS * 86400e3);
  let perSession = 0;
  for (const s of db.prepare(`SELECT DISTINCT session_id FROM turn`).all()) {
    if (s.session_id == null) continue;
    const ids = db
      .prepare(`SELECT id FROM turn WHERE session_id=? ORDER BY at DESC LIMIT -1 OFFSET ?`)
      .all(s.session_id, KEEP_PER_SESSION);
    for (const r of ids) db.prepare(`DELETE FROM turn WHERE id=?`).run(r.id);
    perSession += ids.length;
  }
  return { old: Number(old.changes ?? 0), perSession };
}

/** 最近几轮（新的在后）。 */
export function recentTurns(conn, { session_id = null, limit = 6 } = {}) {
  const sql = session_id
    ? `SELECT id,role,text,at FROM turn WHERE session_id=? ORDER BY at DESC, id DESC LIMIT ?`
    : `SELECT id,role,text,at FROM turn ORDER BY at DESC, id DESC LIMIT ?`;
  const rows = session_id
    ? conn.db.prepare(sql).all(session_id, limit)
    : conn.db.prepare(sql).all(limit);
  return rows.reverse().map((r) => ({ ...r, day: dayOf(r.at) }));
}

/**
 * 给注入块用的一句话：只取最后两三轮，压到 limit 字以内。
 * 形如：- 刚才：他说「…」／我说「…」
 */
export function describeTurns(conn, { session_id = null, limit = 110 } = {}) {
  const rows = recentTurns(conn, { session_id, limit: 6 }).filter((r) => !looksLikeNoise(r.role, r.text)).slice(-3);
  if (!rows.length) return '';
  const parts = rows.map((r) => `${r.role === 'user' ? '他说' : '我说'}「${cut(r.text).slice(0, 48)}」`);
  let s = `- 刚才：${parts.join('；')}`;
  return s.length > limit ? `${s.slice(0, limit - 1)}…` : s;
}

// ---------- 0.31.0：原话检索（照 Hermes 的 session_search）----------

const pad2 = (n) => String(n).padStart(2, '0');

/** 「12-16 17:58」这种短时间，给搜索结果用。 */
export function fmtTalkTime(ms) {
  const d = new Date(Number(ms) || 0);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function talkStats(conn) {
  try {
    const r = conn.db.prepare(`SELECT COUNT(*) c, MIN(at) a, MAX(at) b FROM talk`).get();
    return { count: Number(r?.c ?? 0), from: r?.a ?? null, to: r?.b ?? null };
  } catch {
    return { count: 0, from: null, to: null };
  }
}

function likeEsc(s) {
  return String(s).replace(/[\\%_]/g, (m) => `\\${m}`);
}

/**
 * 翻旧话：在 talk（全部对话原文）里搜。
 * 3 字以上走 FTS5 trigram（短语），短词 / 没 FTS5 / FTS 没命中就退 LIKE。
 * @returns {{id:number,session_id:string|null,role:string,text:string,at:number,time:string}[]}
 */
export function searchTalk(conn, { q, limit = 8, role = '', days = 0, now = nowMs() } = {}) {
  const query = String(q ?? '').trim();
  if (!query) return [];
  const lim = Math.max(1, Math.min(20, Number(limit) || 8));
  const roleFilter = role === 'user' || role === 'assistant' ? role : '';
  const since = Number(days) > 0 ? now - Number(days) * 86400e3 : 0;
  let rows = [];
  const useFts = Boolean(conn.ftsTalk) && query.length >= 3 && !/["*]/.test(query);
  if (useFts) {
    const phrase = `"${query.replace(/"/g, '""')}"`;
    let sql = `SELECT t.id, t.session_id, t.role, t.text, t.at FROM talk_fts f JOIN talk t ON t.id = f.rowid WHERE talk_fts MATCH ? AND t.at >= ?`;
    const params = [phrase, since];
    if (roleFilter) { sql += ` AND t.role = ?`; params.push(roleFilter); }
    sql += ` ORDER BY t.at DESC, t.id DESC LIMIT ?`;
    params.push(lim);
    try { rows = conn.db.prepare(sql).all(...params); } catch { rows = []; }
  }
  if (!rows.length) {
    const terms = query.split(/\s+/).filter(Boolean).slice(0, 4);
    let sql = `SELECT id, session_id, role, text, at FROM talk WHERE 1=1`;
    const params = [];
    for (const t of terms) { sql += ` AND text LIKE ? ESCAPE '\\'`; params.push(`%${likeEsc(t)}%`); }
    sql += ` AND at >= ?`;
    params.push(since);
    if (roleFilter) { sql += ` AND role = ?`; params.push(roleFilter); }
    sql += ` ORDER BY at DESC, id DESC LIMIT ?`;
    params.push(lim);
    try { rows = conn.db.prepare(sql).all(...params); } catch { rows = []; }
  }
  return rows.map((r) => ({ id: Number(r.id), session_id: r.session_id, role: r.role, text: r.text, at: Number(r.at), time: fmtTalkTime(r.at) }));
}
