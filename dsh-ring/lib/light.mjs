// 白天的低成本巩固：不叫模型，只在库里收拾三件事，让晚上的整理有干净料可用。
// 每小时跑一次，函数本身幂等（同一小时重复跑不会重复动手）。
import { dayOf } from './db.mjs';
import { collapseDuplicates } from './mem.mjs';

/** 本地零点（毫秒）。 */
function midnight(day) {
  const d = new Date(`${day}T00:00:00`);
  const t = d.getTime();
  return Number.isFinite(t) ? t : Date.now() - 86400e3;
}

/**
 * @param {object} conn
 * @param {{apply?:boolean, promoteAt?:number}} opt apply=false 只预演
 * @returns {{day:string, collapsed:number, promoted:number, tunnels:number, candidates:Array<{id:number,title:string}>}}
 */
export function lightConsolidate(conn, opt = {}) {
  const apply = opt.apply !== false; // 这个函数本来就是干活用的，默认真做
  const promoteAt = Number(opt.promoteAt ?? 3);
  const day = dayOf(Date.now());
  const since = midnight(day);

  // 1) 当天重复的念头收掉（同层同题目只留最早一条）
  const dup = collapseDuplicates(conn, { apply, minGroup: 2 });

  // 2) 今天被反复想起的流水，标成待审：它们可能值得转成事实/知识
  //    0.27.1：审过的（reviewed_at 有值）不再推——否则 accept 完下一小时又被推回来（#68 循环）。
  const rows = conn.db
    .prepare(
      `SELECT id,title FROM neuron
       WHERE archived=0 AND pending=0 AND layer='contextual' AND COALESCE(reviewed_at,0)=0
         AND recalls>=? AND COALESCE(last_recall,0)>=?
       ORDER BY recalls DESC, last_recall DESC LIMIT 10`,
    )
    .all(promoteAt, since);
  if (apply && rows.length) {
    const up = conn.db.prepare(`UPDATE neuron SET pending=1, importance=MAX(importance,0.6) WHERE id=?`);
    for (const r of rows) up.run(r.id);
  }

  // 3) 今天用过的隧道加一点强度（用过的比没用的更容易再被走）
  const boost = conn.db.prepare(`UPDATE tunnel SET strength=MIN(1.0, strength+0.1) WHERE COALESCE(last_used,0)>=?`).run(since);

  conn.db
    .prepare(`INSERT INTO state (k,v,at) VALUES ('last_light_at',?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`)
    .run(String(Date.now()), Date.now());

  return { day, collapsed: dup.archived.length, promoted: apply ? rows.length : 0, tunnels: Number(boost.changes ?? 0), candidates: rows };
}
