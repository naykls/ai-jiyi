// Ring · 自我故事（每月一期，脱敏，标里程碑）
// 图里底部第二行「自我故事：周(月)…约 1 月 1 期 · 脱敏 · mark milestone」。
// 让「我」有一个连贯的、能复述的自己是谁，而不是一堆散记忆。
// 脱敏 = 不抄原话、不写隐私，只写自己的判断与走过的点。
import { nowMs, dayOf, DAY } from './db.mjs';
import { remember } from './mem.mjs';

const clean = (s, n = 240) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const brief = (text, n = 30) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
};
const periodOf = (ms) => String(dayOf(ms)).slice(0, 7); // YYYY-MM

/** 最近一期自我故事。 */
export function latestStory(conn) {
  try {
    return conn.db.prepare(`SELECT id,period,milestone,text,created_at FROM story ORDER BY id DESC LIMIT 1`).get() ?? null;
  } catch { return null; }
}

/** 距上一期是否超过 30 天（约一个月一期）。 */
export function storyDue(conn, now = nowMs()) {
  const last = latestStory(conn);
  if (!last) return true;
  return now - Number(last.created_at) > 30 * DAY;
}

/** 写一期自我故事：milestone 必填（一句里程碑），text 是脱敏正文；另留一条 self 神经元。 */
export function writeStory(conn, { milestone, text, now = nowMs() } = {}) {
  const ms = clean(milestone, 90);
  if (!ms) return { ok: false, reason: 'milestone 不能为空——先给这一期定一句里程碑。' };
  const body = clean(text, 2000) || ms;
  const period = periodOf(now);
  const id = Number(
    conn.db
      .prepare(`INSERT INTO story (period,milestone,text,created_at) VALUES (?,?,?,?)`)
      .run(period, ms, body, now).lastInsertRowid,
  );
  let neuronId = null;
  try {
    neuronId = remember(conn, {
      layer: 'self',
      source: 'self',
      title: ms,
      text: `自我故事（${period}）：${body}`,
      importance: 0.7,
      stability: 120,
    });
  } catch { neuronId = null; }
  return { ok: true, id, neuronId, period, milestone: ms };
}

export function listStories(conn, limit = 6) {
  try {
    return conn.db
      .prepare(`SELECT id,period,milestone,text,created_at FROM story ORDER BY id DESC LIMIT ?`)
      .all(Number(limit) || 6);
  } catch { return []; }
}

/** 每轮注入用的一行：只带最近一期里程碑；到期没写才提醒（避免每月只写一次却天天烦）。 */
export function storyLine(conn, now = nowMs()) {
  try {
    const last = latestStory(conn);
    if (last) return `- 我的故事（${last.period}）：${brief(last.milestone, 24)}`;
    if (storyDue(conn, now)) return '- 这个月还没写自我故事（selfmem_story 写一期，脱敏、标里程碑）';
    return '';
  } catch { return ''; }
}
