// 夜晚的两件小事（0.30.0）：
// 1) nightlyTargetDay：今晚整理哪一天——过了 22:40 整理今天；错过了（Qwen 没起、电脑没开）过了零点还能补昨天。
// 2) slumberDay / slumberOld：整理完的那天，把已经交给整理的 contextual 流水沉下去，别一直占着候选位。
//    沉眠不是删除：archived 还是 0；dormant=1 只是排在召回后面（字面/语义命中仍能想起它，想起就醒来）。
import { dayOf, DAY } from './db.mjs';

/**
 * 该整理哪一天？返回 'YYYY-MM-DD' 或 null（这会儿不用动）。
 * 规则（0.30.0）：
 * - 今天已经整理过（done === today）→ null
 * - 过了夜里的点（hour > nightHour 或 hour === nightHour && min >= nightMinute）→ 今天
 * - 没过点：昨天已经整理过 → null；昨天还没整理 → 补昨天（跨零点也不丢）
 * @param {{now?:number, done?:string, nightHour?:number, nightMinute?:number}} opt
 */
export function nightlyTargetDay(opt = {}) {
  const ts = opt.now ?? Date.now();
  const nightHour = Number(opt.nightHour ?? 22);
  const nightMinute = Number(opt.nightMinute ?? 40);
  const done = String(opt.done ?? '');
  const d = new Date(ts);
  const today = dayOf(ts);
  const yesterday = dayOf(ts - DAY);
  if (done === today) return null;
  const due = d.getHours() > nightHour || (d.getHours() === nightHour && d.getMinutes() >= nightMinute);
  if (due) return today;
  if (done === yesterday) return null;
  return yesterday;
}

const KEEP_IMPORTANCE = 0.7;
const KEEP_RECALLS = 2;

function slumberWhere(conn, cond, params, opt = {}) {
  const keepImp = Number(opt.keepImportance ?? KEEP_IMPORTANCE);
  const keepRecalls = Number(opt.keepRecalls ?? KEEP_RECALLS);
  const rows = conn.db
    .prepare(
      `SELECT id,importance,weight,recalls FROM neuron
       WHERE archived=0 AND dormant=0 AND pending=0 AND layer='contextual' AND ${cond}`,
    )
    .all(...params);
  // 留下的：重要的（≥0.7）、被反复想起的（recalls≥2）、钉住不沉的（weight 1.0）。
  // 只动 contextual：fact/knowledge/bond/episode/self 一条不碰。
  const ids = rows
    .filter((r) => Number(r.importance ?? 0.5) < keepImp && Number(r.weight ?? 0.7) < 1.0 && Number(r.recalls ?? 0) < keepRecalls)
    .map((r) => Number(r.id));
  const up = conn.db.prepare(`UPDATE neuron SET dormant=1 WHERE id=?`);
  for (const id of ids) up.run(id);
  return { live: rows.length, sunk: ids.length, ids };
}

/** 整理完 day 那一天后，沉掉那天的旧流水。返回 {live, sunk, ids}。 */
export function slumberDay(conn, day, opt = {}) {
  const dayStart = new Date(`${day}T00:00:00`).getTime();
  if (!Number.isFinite(dayStart)) return { live: 0, sunk: 0, ids: [] };
  return slumberWhere(conn, 'created_at >= ? AND created_at < ?', [dayStart, dayStart + DAY], opt);
}

/** 存量补沉一次：把 before（默认今天零点）之前所有已整理过的旧流水沉掉。 */
export function slumberOld(conn, opt = {}) {
  const before = opt.before ?? new Date(`${dayOf(opt.now ?? Date.now())}T00:00:00`).getTime();
  return slumberWhere(conn, 'created_at < ?', [before], opt);
}
