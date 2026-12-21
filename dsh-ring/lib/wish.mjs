/**
 * 心愿本（年轮 0.21.0）：心里挂着的事，得能落地。
 *
 * 形状借「待修本」：一条想去做的事 = 一条 wish。
 * 先跟他说一声，再记下来（addWish 的 told_at = 记下的时刻）；
 * 到点 wishTick（index.js）借 DSH 的 schedule 给自己排一轮，自己开回合去做；
 * 做完写一句交代（closeWish），不做了 dropWish，想缓缓 snoozeWish。
 *
 * 不删库、不动别的表；所有写入都带 updated_at。
 */
import { nowMs } from './db.mjs';

/** 一天最多自己叫醒几次（每次都是一整轮，省着用） */
export const WISH_DAILY_MAX = 2;
/** 两次心愿叫醒至少隔多久 */
export const WISH_MIN_GAP_MS = 20 * 60_000;
/** 同一条心愿刚被叫过，多久才再叫（没做完的话） */
export const WISH_RETRY_MS = 45 * 60_000;
/** 没说 after_min 时，默认多久后去做 */
export const WISH_DEFAULT_AFTER_MIN = 30;
/** after_min 的上限（一天） */
export const WISH_MAX_AFTER_MIN = 24 * 60;

const clip = (s, n = 40) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

const afterMs = (after_min) => {
  const m = Number(after_min);
  const n = Number.isFinite(m) && m > 0 ? Math.min(WISH_MAX_AFTER_MIN, Math.max(1, m)) : WISH_DEFAULT_AFTER_MIN;
  return Math.round(n * 60_000);
};

const pad2 = (n) => String(n).padStart(2, '0');

/** 到点那一下，给人看的时间：今天 HH:MM / 明天 HH:MM / M-D HH:MM */
export function dueLabel(ts, now = nowMs()) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n);
  const hh = pad2(d.getHours());
  const mm = pad2(d.getMinutes());
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(d, new Date(now))) return `${hh}:${mm}`;
  if (sameDay(d, new Date(now + 86400e3))) return `明天${hh}:${mm}`;
  return `${d.getMonth() + 1}-${d.getDate()} ${hh}:${mm}`;
}

const cols = 'id, title, why, status, due_at, told_at, tries, last_try_at, result, accept, progress, progress_at, created_at, updated_at, closed_at';

export function getWish(conn, id) {
  return conn.db.prepare(`SELECT ${cols} FROM wish WHERE id=?`).get(Number(id)) ?? null;
}

/**
 * 记一条心愿。同标题（只比 open 的）不新开，改期并更新 why。
 * @returns {{ok:boolean, id?:number, dup?:boolean, due_at?:number, reason?:string}}
 */
export function addWish(conn, { title, why = '', after_min, accept = '' } = {}) {
  const t = clip(title, 90);
  if (!t) return { ok: false, reason: 'title 不能为空' };
  const a = String(accept ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const now = nowMs();
  const due = now + afterMs(after_min);
  const row = conn.db.prepare(`SELECT id FROM wish WHERE status='open' AND title=?`).get(t);
  if (row) {
    conn.db.prepare(`UPDATE wish SET why=COALESCE(NULLIF(?, ''), why), accept=COALESCE(NULLIF(?, ''), accept), due_at=?, updated_at=? WHERE id=?`)
      .run(String(why ?? '').slice(0, 400), a, due, now, Number(row.id));
    return { ok: true, id: Number(row.id), dup: true, due_at: due };
  }
  const r = conn.db.prepare(
    `INSERT INTO wish (title, why, status, due_at, told_at, tries, accept, created_at, updated_at) VALUES (?,?, 'open', ?, ?, 0, ?, ?, ?)`,
  ).run(t, String(why ?? '').slice(0, 400), due, now, a || null, now, now);
  return { ok: true, id: Number(r.lastInsertRowid), dup: false, due_at: due };
}

/** 列：status = open（默认）/ done / dropped / all。到点的排前面。 */
export function listWishes(conn, { status = 'open', limit = 20 } = {}) {
  const n = Math.max(1, Math.min(100, Number(limit) || 20));
  if (status === 'all' || !status) {
    return conn.db.prepare(
      `SELECT ${cols} FROM wish ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, COALESCE(due_at,0) ASC, updated_at DESC LIMIT ?`,
    ).all(n);
  }
  return conn.db.prepare(`SELECT ${cols} FROM wish WHERE status=? ORDER BY COALESCE(due_at,0) ASC, updated_at DESC LIMIT ?`).all(String(status), n);
}

/** 做完了：写一句交代。只认 open 的。 */
export function closeWish(conn, id, result = '') {
  const now = nowMs();
  const r = conn.db.prepare(
    `UPDATE wish SET status='done', result=?, closed_at=?, updated_at=? WHERE id=? AND status='open'`,
  ).run(String(result ?? ''), now, now, Number(id));
  return Number(r.changes) > 0;
}

/** 不做了 / 做不了：写一句为什么。 */
export function dropWish(conn, id, reason = '') {
  const now = nowMs();
  const r = conn.db.prepare(
    `UPDATE wish SET status='dropped', result=?, closed_at=?, updated_at=? WHERE id=? AND status='open'`,
  ).run(String(reason ?? ''), now, now, Number(id));
  return Number(r.changes) > 0;
}

/** 再等等：把到点往后推（清掉 last_try_at，到点就能再叫）。 */
export function snoozeWish(conn, id, after_min) {
  const now = nowMs();
  const due = now + afterMs(after_min);
  const r = conn.db.prepare(
    `UPDATE wish SET due_at=?, last_try_at=NULL, updated_at=? WHERE id=? AND status='open'`,
  ).run(due, now, Number(id));
  return Number(r.changes) > 0 ? due : 0;
}

/** 叫醒了一次：tries+1、last_try_at=now。 */
export function noteWishTry(conn, id) {
  const now = nowMs();
  const r = conn.db.prepare(`UPDATE wish SET tries=tries+1, last_try_at=?, updated_at=? WHERE id=?`).run(now, now, Number(id));
  return Number(r.changes) > 0;
}

/** 0.27.0：记一句「做到哪了」——下一轮叫醒能接着做，不用从头来。 */
export function noteWishProgress(conn, id, progress = '') {
  const p = String(progress ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!p) return false;
  const now = nowMs();
  const r = conn.db.prepare(`UPDATE wish SET progress=?, progress_at=?, updated_at=? WHERE id=? AND status='open'`).run(p, now, now, Number(id));
  return Number(r.changes) > 0;
}

/** 到点该去做的心愿：open、due_at <= now、且不是刚叫过还没到重试间隔。 */
export function dueWishes(conn, now = nowMs()) {
  const rows = conn.db.prepare(
    `SELECT ${cols} FROM wish WHERE status='open' AND due_at IS NOT NULL AND due_at <= ? ORDER BY due_at ASC, created_at ASC`,
  ).all(now);
  return rows.filter((r) => !r.last_try_at || now - Number(r.last_try_at) >= WISH_RETRY_MS);
}

/** 注入块里的那一行（没心愿就返回空串）。≤ budget 字。 */
export function wishLine(conn, { budget = 150, now = nowMs() } = {}) {
  const open = conn.db.prepare(`SELECT id, title, due_at, tries FROM wish WHERE status='open' ORDER BY COALESCE(due_at,0) ASC, created_at ASC LIMIT 20`).all();
  if (!open.length) return '';
  const head = `- 心愿：${open.length} 条 — `;
  const tail = '（到点我自己去做；做完 selfmem_wish done 关）';
  let s = '';
  for (const w of open) {
    const when = dueLabel(w.due_at, now);
    const piece = `#${w.id} ${clip(w.title, 16)}${when ? ` ${when}` : ''}${Number(w.tries) > 0 ? `（试过${w.tries}次）` : ''}`;
    const next = s ? `${s}；${piece}` : piece;
    if (head.length + next.length + tail.length > budget) break;
    s = next;
  }
  if (!s) return '';
  return `${head}${s}${tail}`;
}

/** 心愿本概况。 */
export function wishStats(conn) {
  const rows = conn.db.prepare(`SELECT status, COUNT(*) c FROM wish GROUP BY status`).all();
  const out = { open: 0, done: 0, dropped: 0 };
  for (const r of rows) out[r.status] = Number(r.c);
  out.tries = Number(conn.db.prepare(`SELECT COALESCE(SUM(tries),0) s FROM wish`).get()?.s ?? 0);
  return out;
}
