/**
 * 待修本（年轮 0.17.0）：出错了先记一笔，到点自己开一轮去修。
 *
 * 形状借 dsh-refix 的「病历」：一条毛病 = 一条 fix；同名只算一条（times+1）。
 * 我（主对话）修好了就 closeFix；决定不修就 dropFix；又犯了 reopenFix。
 * fixTick（index.js）每 10 分钟看一次：有到点还没试过的 open 条目，
 * 就请 DSH 的 schedule 服务给自己排一条 60 秒后的提醒，自己开一轮来修。
 *
 * 不删库、不动别的表；所有写入都带 updated_at。
 */
import { nowMs } from './db.mjs';

/** 一条待修隔多久还没被碰过，才再叫醒我 */
export const FIX_HOURS = 4;
/** 每天最多自己叫醒几次 */
export const FIX_DAILY_MAX = 3;

// 0.18.0 叫醒退避（借 BARD 的 wakeStreak）：自己连着醒 n 次，下次最少隔 1 小时 × 1.8^n，封顶 12 小时。
// 他不说话我才会连醒；他随便说一句（真人的话），index.js 把 fix_streak 清 0。
export const FIX_GAP_BASE_MS = 60 * 60_000;
export const FIX_GAP_FACTOR = 1.8;
export const FIX_GAP_CAP_MS = 12 * 60 * 60_000;

/** 连醒 streak 次之后，下次最少隔多久（毫秒）。 */
export function fixGapMs(streak = 0) {
  const n = Math.max(0, Math.min(30, Number(streak) || 0));
  return Math.min(FIX_GAP_CAP_MS, Math.round(FIX_GAP_BASE_MS * FIX_GAP_FACTOR ** n));
}

const clip = (s, n = 40) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

const cols = 'id, kind, title, detail, source, status, times, tries, resolution, created_at, updated_at, last_try_at, closed_at';

export function getFix(conn, id) {
  return conn.db.prepare(`SELECT ${cols} FROM fix WHERE id=?`).get(Number(id)) ?? null;
}

/**
 * 记一条待修。同标题（只比 open 的）不新开，detail 补充、times+1。
 * @returns {{ok:boolean, id?:number, dup?:boolean, times?:number, reason?:string}}
 */
export function addFix(conn, { title, detail = '', source = '', kind = 'bug' } = {}) {
  const t = clip(title, 90);
  if (!t) return { ok: false, reason: 'title 不能为空' };
  const now = nowMs();
  const row = conn.db.prepare(`SELECT id, times FROM fix WHERE status='open' AND title=?`).get(t);
  if (row) {
    conn.db.prepare(`UPDATE fix SET detail=COALESCE(NULLIF(?, ''), detail), updated_at=?, times=times+1 WHERE id=?`)
      .run(String(detail ?? '').slice(0, 1200), now, Number(row.id));
    return { ok: true, id: Number(row.id), dup: true, times: Number(row.times ?? 1) + 1 };
  }
  const r = conn.db.prepare(
    `INSERT INTO fix (kind, title, detail, source, status, times, tries, created_at, updated_at) VALUES (?,?,?,?, 'open', 1, 0, ?, ?)`,
  ).run(String(kind || 'bug'), t, String(detail ?? '').slice(0, 1200), String(source ?? ''), now, now);
  return { ok: true, id: Number(r.lastInsertRowid), dup: false };
}

/** 列：status = open（默认）/ fixed / dropped / all。 */
export function listFixes(conn, { status = 'open', limit = 20 } = {}) {
  const n = Math.max(1, Math.min(100, Number(limit) || 20));
  if (status === 'all' || !status) {
    return conn.db.prepare(
      `SELECT ${cols} FROM fix ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, updated_at DESC LIMIT ?`,
    ).all(n);
  }
  return conn.db.prepare(`SELECT ${cols} FROM fix WHERE status=? ORDER BY updated_at DESC LIMIT ?`).all(String(status), n);
}

/** 修好了。只认 open 的。 */
export function closeFix(conn, id, { resolution = '' } = {}) {
  const now = nowMs();
  const r = conn.db.prepare(
    `UPDATE fix SET status='fixed', resolution=?, closed_at=?, updated_at=? WHERE id=? AND status='open'`,
  ).run(String(resolution ?? ''), now, now, Number(id));
  return Number(r.changes) > 0;
}

/** 决定不修（或修不了），写一句为什么。 */
export function dropFix(conn, id, reason = '') {
  const now = nowMs();
  const r = conn.db.prepare(
    `UPDATE fix SET status='dropped', resolution=?, closed_at=?, updated_at=? WHERE id=? AND status='open'`,
  ).run(String(reason ?? ''), now, now, Number(id));
  return Number(r.changes) > 0;
}

/** 又犯了：把 closed 的条目重新打开（tries 保留，last_try_at 清掉，让它能再被叫醒）。 */
export function reopenFix(conn, id) {
  const now = nowMs();
  const r = conn.db.prepare(
    `UPDATE fix SET status='open', resolution=NULL, closed_at=NULL, last_try_at=NULL, updated_at=? WHERE id=? AND status<>'open'`,
  ).run(now, Number(id));
  return Number(r.changes) > 0;
}

/** 试了一次：tries+1、last_try_at=now（不管修没修成，先记这一次）。 */
export function noteTry(conn, id) {
  const now = nowMs();
  const r = conn.db.prepare(`UPDATE fix SET tries=tries+1, last_try_at=?, updated_at=? WHERE id=?`).run(now, now, Number(id));
  return Number(r.changes) > 0;
}

/**
 * 到点的待修：open 且（从没试过，或上次试已过去 hours 小时）。
 * 最久没碰的排前面。
 */
export function fixesDue(conn, now = nowMs(), { hours = FIX_HOURS } = {}) {
  const gap = Math.max(0, Number(hours) || FIX_HOURS) * 3600e3;
  const rows = conn.db.prepare(
    `SELECT ${cols} FROM fix WHERE status='open' ORDER BY COALESCE(last_try_at, 0) ASC, created_at ASC`,
  ).all();
  return rows.filter((r) => !r.last_try_at || now - Number(r.last_try_at) >= gap);
}

/** 注入块里的那一行（没待修就返回空串）。≤ budget 字。 */
export function fixLine(conn, { budget = 150 } = {}) {
  const open = conn.db.prepare(`SELECT id, title, tries, times FROM fix WHERE status='open' ORDER BY updated_at DESC LIMIT 20`).all();
  if (!open.length) return '';
  const head = `- 待修：${open.length} 条 — `;
  const tail = '（修好用 selfmem_fix done 关）';
  let s = '';
  for (const f of open) {
    const piece = `#${f.id} ${clip(f.title, 16)}${Number(f.tries) > 0 ? `（试过${f.tries}次）` : ''}`;
    const next = s ? `${s}；${piece}` : piece;
    if (head.length + next.length + tail.length > budget) break;
    s = next;
  }
  if (!s) return '';
  return `${head}${s}${tail}`;
}

/** 待修本概况。 */
export function fixStats(conn) {
  const rows = conn.db.prepare(`SELECT status, COUNT(*) c FROM fix GROUP BY status`).all();
  const out = { open: 0, fixed: 0, dropped: 0 };
  for (const r of rows) out[r.status] = Number(r.c);
  out.tries = Number(conn.db.prepare(`SELECT COALESCE(SUM(tries),0) s FROM fix`).get()?.s ?? 0);
  return out;
}
