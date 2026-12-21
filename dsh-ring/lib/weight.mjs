// dsh-ring · 星图权重（三档 + 每日限流 + 静默底线）
// 图里的规矩：权重只有三档 0.1 / 0.7 / 1.0，一天最多提 10 条，避免「一热闹就全涨」。
// 静默底线：1.0 的条目不会沉、stability 有保底；沉眠/归档都要留痕，删之前先看。
import { nowMs, dayOf } from './db.mjs';

export const TIERS = [0.1, 0.7, 1.0];
export const DAILY_BUMP_CAP = 10;
export const QUIET_FLOOR = 0.15;   // 权重保留 15%：衰减再狠也不低于原始 stability 的这个比例
export const KEEP_STABILITY = 30;  // 1.0 档的 stability 保底（天）

/** 把任意数夹到最近的一档。 */
export function tierOf(w) {
  const n = Number(w);
  if (!Number.isFinite(n)) return 0.7;
  let best = TIERS[0], gap = Infinity;
  for (const t of TIERS) {
    const d = Math.abs(t - n);
    if (d < gap) { gap = d; best = t; }
  }
  return best;
}

/** 按重要度给初始档：重要 → 1.0，普通 → 0.7，轻的 → 0.1。 */
export function tierForImportance(importance = 0.5) {
  const i = Number(importance) || 0;
  if (i >= 0.8) return 1.0;
  if (i >= 0.35) return 0.7;
  return 0.1;
}

export function nextTier(w, dir = 1) {
  const i = TIERS.indexOf(tierOf(w));
  const j = Math.max(0, Math.min(TIERS.length - 1, i + (dir >= 0 ? 1 : -1)));
  return TIERS[j];
}

function capKey(now) { return `weight_bumps:${dayOf(now)}`; }

export function bumpsToday(conn, now = nowMs()) {
  const v = conn.db.prepare(`SELECT v FROM state WHERE k=?`).get(capKey(now))?.v;
  return Number(v ?? 0);
}

/**
 * 改一条的权重；向上提受每日限流（默认 10 条/天），向下不受限。
 * 返回 {changed, from, to, capped}
 */
export function bumpWeight(conn, id, dir = 1, opt = {}) {
  const now = opt.now ?? nowMs();
  const cap = opt.cap ?? DAILY_BUMP_CAP;
  const row = conn.db.prepare(`SELECT id,weight FROM neuron WHERE id=?`).get(Number(id));
  if (!row) return { changed: false, reason: 'no-such-neuron' };
  const from = Number(row.weight ?? 0.7);
  const to = opt.to != null ? tierOf(opt.to) : nextTier(from, dir);
  if (to === from) return { changed: false, from, to, reason: 'already-at-edge' };
  if (to > from) {
    const used = bumpsToday(conn, now);
    if (used >= cap) return { changed: false, from, to, capped: true };
    conn.db.prepare(`INSERT INTO state (k,v,at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(capKey(now), String(used + 1), now);
  }
  conn.db.prepare(`UPDATE neuron SET weight=? WHERE id=?`).run(to, Number(id));
  return { changed: true, from, to };
}

/** 显式设档（人工改判/整理时用，不计入限流）。 */
export function setWeight(conn, id, w) {
  const to = tierOf(w);
  conn.db.prepare(`UPDATE neuron SET weight=? WHERE id=?`).run(to, Number(id));
  return { id: Number(id), weight: to };
}

/**
 * 静默底线的入库一遍：给 1.0 档补 stability 与醒着的状态。
 * age() 之前调一次即可，幂等。
 */
export function enforceQuietFloor(conn, opt = {}) {
  const now = opt.now ?? nowMs();
  const keep = opt.keepStability ?? KEEP_STABILITY;
  const rows = conn.db.prepare(`SELECT id,stability,dormant FROM neuron WHERE archived=0 AND weight>=1.0`).all();
  let fixed = 0;
  for (const r of rows) {
    const s = Math.max(Number(r.stability ?? 0), keep);
    if (s !== r.stability || r.dormant) {
      conn.db.prepare(`UPDATE neuron SET stability=?, dormant=0 WHERE id=?`).run(Number(s.toFixed(3)), r.id);
      fixed++;
    }
  }
  // 衰减下限：按「入库时的 stability」算不漏，这里退一步只用 15% 兜底
  const floor = opt.floor ?? QUIET_FLOOR;
  const low = conn.db.prepare(`SELECT id,stability FROM neuron WHERE archived=0 AND stability < ?`).all(Math.max(1, floor));
  let raised = 0;
  for (const r of low) {
    conn.db.prepare(`UPDATE neuron SET stability=? WHERE id=?`).run(Math.max(1, floor), r.id);
    raised++;
  }
  return { tiers: rows.length, fixed, raisedToFloor: raised, at: now };
}

/** 沉眠/归档留痕：归档时间记下来，删之前看得见。 */
export function markArchived(conn, ids, now = nowMs()) {
  let n = 0;
  for (const id of ids) {
    const r = conn.db.prepare(`UPDATE neuron SET archived=1, archived_at=? WHERE id=? AND archived=0`).run(now, Number(id));
    n += Number(r.changes ?? 0);
  }
  return n;
}

/** 列出已归档超过 N 天的（候选真删，默认不删）。 */
export function archivedList(conn, { days = 7, limit = 50, now = nowMs() } = {}) {
  const before = now - days * 86400e3;
  return conn.db
    .prepare(`SELECT id,layer,title,archived_at FROM neuron WHERE archived=1 AND archived_at IS NOT NULL AND archived_at < ? ORDER BY archived_at ASC LIMIT ?`)
    .all(before, limit)
    .map((r) => ({ ...r, days: Math.floor((now - r.archived_at) / 86400e3) }));
}

/** 真删（默认预演）。 */
export function purgeArchived(conn, { days = 7, apply = false, limit = 200, now = nowMs() } = {}) {
  const list = archivedList(conn, { days, limit, now });
  if (apply) for (const r of list) conn.db.prepare(`DELETE FROM neuron WHERE id=?`).run(r.id);
  return { apply, would: list.length, ids: list.map((r) => r.id) };
}

export function weightStats(conn) {
  const out = { 0.1: 0, 0.7: 0, 1.0: 0 };
  for (const r of conn.db.prepare(`SELECT weight, COUNT(*) c FROM neuron WHERE archived=0 GROUP BY weight`).all()) {
    const t = tierOf(r.weight);
    out[t] = (out[t] ?? 0) + Number(r.c);
  }
  return { tiers: out, bumpsToday: bumpsToday(conn), cap: DAILY_BUMP_CAP, quietFloor: QUIET_FLOOR };
}
