// dsh-ring · 自省本（0.33.0）：借破晓手记「吾日三省吾身」那条路——
// 白天轻复盘多问一句：今天跟他来回里，我哪句没接住？有就写一条「通用的规矩候选」进待审（lesson 表），
// 我 accept 了才进手册（manual，topic=自省），drop 就丢；没问题就空着，不硬找。
// 写的要是「态度有来由」这样的通用原则，不是「被 rua 三次就必须生气」这种事件开关。
import { addRule } from './manual.mjs';

export const LESSON_TOPIC = '自省';
export const LESSON_MAX_PER_REVIEW = 2; // 一次轻复盘最多收两条
export const LESSON_TEXT_MAX = 120;
export const LESSON_WHY_MAX = 200;

const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) : t;
};

/** 落一条自省候选；同 text 已有的不重复。 */
export function addLesson(conn, { text, why = '', day = '', now = Date.now() } = {}) {
  const t = clip(text, LESSON_TEXT_MAX);
  if (!t) return { ok: false, reason: '自省不能空。' };
  const w = clip(why, LESSON_WHY_MAX);
  const d = clip(day, 10);
  const dup = conn.db.prepare(`SELECT id, status FROM lesson WHERE text=?`).get(t);
  if (dup) return { ok: true, dup: true, id: Number(dup.id), status: dup.status };
  try {
    const res = conn.db.prepare(`INSERT INTO lesson (text, why, day, status, created_at, updated_at) VALUES (?,?,?,'pending',?,?)`).run(t, w, d, now, now);
    return { ok: true, dup: false, id: Number(res.lastInsertRowid) };
  } catch (error) {
    return { ok: false, reason: String(error?.message ?? error) };
  }
}

export function listLessons(conn, { status = 'pending', limit = 30 } = {}) {
  const lim = Math.max(1, Math.min(100, Number(limit) || 30));
  try {
    if (status === 'all') return conn.db.prepare(`SELECT id, text, why, day, status, created_at, updated_at, reviewed_at FROM lesson ORDER BY id DESC LIMIT ?`).all(lim);
    return conn.db.prepare(`SELECT id, text, why, day, status, created_at, updated_at, reviewed_at FROM lesson WHERE status=? ORDER BY id DESC LIMIT ?`).all(String(status), lim);
  } catch { return []; }
}

export function pendingLessons(conn) {
  try { return conn.db.prepare(`SELECT id, text, why, day, created_at FROM lesson WHERE status='pending' ORDER BY id`).all(); } catch { return []; }
}

/** 点头：转正成手册里一条（topic=自省，priority 6）；已存在同 topic+rule 也算转正。 */
export function acceptLesson(conn, id, { text } = {}) {
  const n = Number(id);
  const row = conn.db.prepare(`SELECT * FROM lesson WHERE id=?`).get(n);
  if (!row) return { ok: false, reason: `没有这条自省（#${id}）。` };
  if (row.status !== 'pending') return { ok: false, reason: `#${id} 已经处理过了（${row.status}）。` };
  const rule = clip(text ?? row.text, LESSON_TEXT_MAX);
  if (!rule) return { ok: false, reason: '规矩不能空。' };
  const r = addRule(conn, { topic: LESSON_TOPIC, rule, priority: 6 });
  conn.db.prepare(`UPDATE lesson SET status='accepted', text=?, reviewed_at=?, updated_at=? WHERE id=?`).run(rule, Date.now(), Date.now(), n);
  return { ok: true, id: n, manualId: r.ok ? r.id : null, inManual: !!r.ok };
}

export function dropLesson(conn, id) {
  const n = Number(id);
  const row = conn.db.prepare(`SELECT * FROM lesson WHERE id=?`).get(n);
  if (!row) return { ok: false, reason: `没有这条自省（#${id}）。` };
  if (row.status !== 'pending') return { ok: false, reason: `#${id} 已经处理过了（${row.status}）。` };
  conn.db.prepare(`UPDATE lesson SET status='dropped', reviewed_at=?, updated_at=? WHERE id=?`).run(Date.now(), Date.now(), n);
  return { ok: true, id: n };
}

export function lessonStats(conn) {
  const c = (s) => { try { return Number(conn.db.prepare(`SELECT COUNT(*) c FROM lesson WHERE status=?`).get(s)?.c ?? 0); } catch { return 0; } };
  return { pending: c('pending'), accepted: c('accepted'), dropped: c('dropped') };
}

/** 注入一行：待审的自省挂出来（带一句「accept 才进手册」）；没有就空。 */
export function lessonLine(conn, { max = 2, budget = 120 } = {}) {
  const rows = pendingLessons(conn);
  if (!rows.length) return '';
  const tail = '（selfmem_lesson accept/drop）';
  let out = '- 自省（待审）：';
  let any = false;
  for (const r of rows.slice(0, max)) {
    const piece = `#${r.id}「${clip(r.text, 44)}」`;
    if (out.length + piece.length + 1 + tail.length > budget) break;
    out += `${any ? '；' : ''}${piece}`;
    any = true;
  }
  if (!any) return '';
  return `${out}${tail}`;
}
