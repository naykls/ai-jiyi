// dsh-ring · 三星日记（session / daily / weekly / monthly）
// 图里的「会话历史 24 轮 + 三星日记 + 23:58 收工日记」：
// 原文留 turn 表；日记负责把一段时间的记忆压成一条 episode（level 区分档）。
import { nowMs, dayOf, DAY } from './db.mjs';
import { recentTurns } from './turns.mjs';

export const LEVELS = ['session', 'daily', 'weekly', 'monthly'];

function dayStart(day) { return new Date(`${day}T00:00:00`).getTime(); }

function topTitles(conn, from, to, n = 3) {
  return conn.db
    .prepare(`SELECT title FROM neuron WHERE archived=0 AND created_at>=? AND created_at<? ORDER BY importance DESC, weight DESC LIMIT ?`)
    .all(from, to, n)
    .map((r) => String(r.title).slice(0, 24));
}

function stats(conn, from, to) {
  const g = (sql) => Number(conn.db.prepare(sql).get()?.c ?? 0);
  return {
    neurons: g(`SELECT COUNT(*) c FROM neuron WHERE created_at>=${Number(from)} AND created_at<${Number(to)}`),
    turns: g(`SELECT COUNT(*) c FROM turn WHERE at>=${Number(from)} AND at<${Number(to)}`),
    recalls: g(`SELECT COALESCE(SUM(recalls),0) c FROM neuron WHERE last_recall>=${Number(from)} AND last_recall<${Number(to)}`),
  };
}

/** 某一天/周/月的边界。 */
export function rangeOf(level, now = nowMs()) {
  const day = dayOf(now);
  const startToday = dayStart(day);
  if (level === 'daily') return { from: startToday, to: startToday + DAY, day };
  if (level === 'session') return { from: startToday, to: now, day };
  if (level === 'weekly') {
    const dow = new Date(startToday).getDay(); // 0=周日
    const from = startToday - dow * DAY;
    return { from, to: from + 7 * DAY, day };
  }
  const d = new Date(startToday);
  const from = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const to = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
  return { from, to, day };
}

/** 生成一条日记（不判断该不该写，只写）。 */
export function writeDigest(conn, { level = 'daily', now = nowMs(), apply = false } = {}) {
  const lv = LEVELS.includes(level) ? level : 'daily';
  const { from, to, day } = rangeOf(lv, now);
  const s = stats(conn, from, to);
  const tops = topTitles(conn, from, to);
  const label = { session: '这一段', daily: '今天', weekly: '这周', monthly: '这个月' }[lv];
  const what = `${label}：记下 ${s.neurons} 条、说了 ${s.turns} 轮，被想起 ${s.recalls} 次${tops.length ? `；最要紧的是「${tops.join('」「')}」` : ''}`;
  if (!apply) return { apply: false, level: lv, day, what, stats: s, tops };
  const id = Number(
    conn.db
      .prepare(`INSERT INTO episode (neuron_id,day,scene,what,thought,verdict,level) VALUES (NULL,?,?,?,?,?,?)`)
      .run(day, `日记-${lv}`, what, null, null, lv).lastInsertRowid,
  );
  return { apply: true, id, level: lv, day, what, stats: s, tops };
}

function done(conn, key) {
  return conn.db.prepare(`SELECT v FROM state WHERE k=?`).get(key)?.v ?? null;
}
function markDone(conn, key, now) {
  conn.db.prepare(`INSERT INTO state (k,v,at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(key, '1', now);
}

/**
 * 到点该写哪些日记。图里的钟点：每日摘要 21:05、收工日记 23:58、周日 23:58 周记、每月 1 号月记。
 * 返回待写清单（不写库），index.js 的 tick 拿着它调 writeDigest({apply:true})。
 */
export function digestDue(conn, now = nowMs()) {
  const d = new Date(now);
  const day = dayOf(now);
  const h = d.getHours(), m = d.getMinutes();
  const out = [];
  const at = (hh, mm) => h > hh || (h === hh && m >= mm);
  if (at(21, 5) && done(conn, `digest_daily:${day}`) == null) out.push('daily');
  if (d.getDay() === 0 && at(23, 58) && done(conn, `digest_weekly:${day}`) == null) out.push('weekly');
  if (d.getDate() === 1 && at(0, 10) && done(conn, `digest_monthly:${day}`) == null) out.push('monthly');
  return out;
}

export function markDigestDone(conn, level, now = nowMs()) {
  const day = dayOf(now);
  markDone(conn, `digest_${level}:${day}`, now);
}

/** 收工日记：把当天最后一轮对话 + 当天要点压成一条 session 日记（23:58 或用户说晚安时调）。 */
export function writeSessionDigest(conn, { session_id = null, now = nowMs(), apply = false } = {}) {
  const d = writeDigest(conn, { level: 'session', now, apply: false });
  const turns = recentTurns(conn, { session_id, limit: 4 });
  const tail = turns.length ? `；最后说的是「${turns[turns.length - 1].text.slice(0, 40)}」` : '';
  const what = `${d.what}${tail}`;
  if (!apply) return { ...d, what };
  const id = Number(
    conn.db
      .prepare(`INSERT INTO episode (neuron_id,day,scene,what,thought,verdict,level) VALUES (NULL,?,?,?,?,?,?)`)
      .run(d.day, '收工日记', what, null, null, 'session').lastInsertRowid,
  );
  return { ...d, id, what };
}

export function listDigests(conn, { level = null, limit = 10 } = {}) {
  const sql = level
    ? `SELECT id,day,scene,what,level FROM episode WHERE level=? ORDER BY id DESC LIMIT ?`
    : `SELECT id,day,scene,what,level FROM episode WHERE level!='session' OR scene='收工日记' ORDER BY id DESC LIMIT ?`;
  return level ? conn.db.prepare(sql).all(level, limit) : conn.db.prepare(sql).all(limit);
}
