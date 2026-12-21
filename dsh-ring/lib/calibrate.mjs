// Ring · 影子与标定（每月一次自我校准，先落影子待审，确认了才 apply）
// 图里底部第二行「影子与标定：需觉/提示/知识/人设 · 检索案例→ref 回例 · 参数参考定(每月)」。
// 影子层 = 只写审计、不动本体（借 feiyu 的 shadow 模式）；标定 = 回看最近案例，看参数偏没偏。
import { nowMs, dayOf, DAY } from './db.mjs';
import { recentTurns } from './turns.mjs';

const clean = (s, n = 300) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const brief = (text, n = 34) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
};
const periodOf = (ms) => String(dayOf(ms)).slice(0, 7);

/** 最近一次标定。 */
export function latestCalibration(conn) {
  try {
    return conn.db.prepare(`SELECT id,period,proposal,applied,created_at FROM calibration ORDER BY id DESC LIMIT 1`).get() ?? null;
  } catch { return null; }
}

/** 到点了（每月 1 号）但本月还没标定。 */
export function calibrateDue(conn, now = nowMs()) {
  const d = new Date(now);
  if (d.getDate() !== 1) return false;
  const last = latestCalibration(conn);
  if (!last) return true;
  return String(last.period) !== periodOf(now);
}

/** 备料：最近被想起/被改过的判断 + 我的特质 + 最近说的话，交给模型（或我自己）出标定建议。 */
export function draftCalibrate(conn, now = nowMs()) {
  const period = periodOf(now);
  const c = (sql) => Number(conn.db.prepare(sql).get()?.c ?? 0);
  const counts = {
    neurons: c(`SELECT COUNT(*) c FROM neuron WHERE archived=0`),
    recalled: c(`SELECT COUNT(*) c FROM neuron WHERE recalls>0 AND archived=0`),
    pending: c(`SELECT COUNT(*) c FROM neuron WHERE pending=1`),
  };
  const traits = conn.db
    .prepare(`SELECT title FROM neuron WHERE layer='self' AND archived=0 AND pending=0 ORDER BY weight DESC, times DESC LIMIT 3`)
    .all()
    .map((r) => brief(r.title, 24));
  const hot = conn.db
    .prepare(`SELECT title FROM neuron WHERE recalls>0 AND archived=0 AND layer!='contextual' ORDER BY recalls DESC LIMIT 3`)
    .all()
    .map((r) => brief(r.title, 24));
  let tail = '';
  try {
    tail = (recentTurns(conn, { limit: 4 }) || [])
      .map((t) => `${t.role === 'user' ? '他' : '我'}：${brief(t.text, 40)}`)
      .join(' / ');
  } catch { tail = ''; }
  const lines = [
    `${period} 的标定备料：库里 ${counts.neurons} 条、被想起过 ${counts.recalled} 条、待审 ${counts.pending} 条${traits.length ? `；我立着「${traits.join('」「')}」` : ''}${hot.length ? `；最常被想起「${hot.join('」「')}」` : ''}。`,
  ];
  if (tail) lines.push(`最近说的：${tail}`);
  lines.push('标定四问（用 selfmem_calibrate action=write 填 proposal，一句就够）：');
  lines.push('- 觉察：我最近有没有把「记得」当「懂」，把「说过」当「做了」？');
  lines.push('- 提示：我给的判断里，哪条被现实打脸或应验了？');
  lines.push('- 知识/人设：我立着的特质，有没有哪条已经不像我了，要改？');
  lines.push('- 参数：召回阈值 / 权重 / 静默底线，有没有该调的地方（只建议，不直接改）？');
  return { period, counts, traits, hot, tail, text: lines.join('\n') };
}

/** 写一条标定建议（落影子层，applied=0 待审）。 */
export function writeCalibrate(conn, { proposal, now = nowMs() } = {}) {
  const p = clean(proposal, 2000);
  if (!p) return { ok: false, reason: 'proposal 不能为空——先写一句这个月的标定建议。' };
  const period = periodOf(now);
  const id = Number(
    conn.db.prepare(`INSERT INTO calibration (period,proposal,applied,created_at) VALUES (?,?,0,?)`)
      .run(period, p, now).lastInsertRowid,
  );
  return { ok: true, id, period, proposal: p, applied: false };
}

/** 确认并应用一条标定（把影子层那条转正）。 */
export function applyCalibrate(conn, id) {
  const n = Number(id);
  const row = conn.db.prepare(`SELECT id FROM calibration WHERE id=?`).get(n);
  if (!row) return false;
  conn.db.prepare(`UPDATE calibration SET applied=1 WHERE id=?`).run(n);
  return true;
}

export function listCalibrations(conn, limit = 6) {
  try {
    return conn.db
      .prepare(`SELECT id,period,proposal,applied,created_at FROM calibration ORDER BY id DESC LIMIT ?`)
      .all(Number(limit) || 6);
  } catch { return []; }
}

/** 每轮注入用的一行：只在每月 1 号、本月还没标定时才提醒，平时不占。 */
export function calibrateLine(conn, now = nowMs()) {
  try {
    if (!calibrateDue(conn, now)) return '';
    return '- 到本月标定日了（selfmem_calibrate 写一条，先落影子，确认再 apply）';
  } catch { return ''; }
}
