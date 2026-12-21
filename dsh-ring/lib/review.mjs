// dsh-ring · 回归五步（每天自己复盘）
// 图里 ⑥ 反馈 的「回归五步」：每天收工前自己复盘一次——
// 今天判断了什么 / 哪一件做对了 / 哪里没做好 / 明天第一件事 / 有没有话要对他说。
// 写进 episode（scene=回归五步），同时留一条 contextual 神经元，明天还能顺回忆被想起。
import { nowMs, dayOf, DAY } from './db.mjs';
import { recentTurns } from './turns.mjs';
import { remember } from './mem.mjs';

export const STEPS = [
  { key: 'judge', label: '今天最关键的一个判断', ask: '不是做了什么，是我想清楚了什么、定了什么' },
  { key: 'right', label: '哪一件做对了', ask: '被验证、被夸，或自己站得住的' },
  { key: 'wrong', label: '哪里没做好', ask: '被纠正、差点犯的错、卡住的地方（反馈优先）' },
  { key: 'tomorrow', label: '明天第一件事', ask: '从哪一步接，说具体一点' },
  { key: 'words', label: '有没有话要对他说', ask: '想留下的、想当面说的' },
];

const clean = (s, n = 160) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const brief = (text, n = 36) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

/** 某天有没有做过回归五步；有就返回那一行。 */
export function getReview(conn, day) {
  try {
    return conn.db
      .prepare(`SELECT id,day,scene,what,thought,verdict FROM episode WHERE scene='回归五步' AND day=? ORDER BY id DESC LIMIT 1`)
      .get(String(day)) ?? null;
  } catch { return null; }
}

export function parseReview(row) {
  if (!row) return null;
  let steps = {};
  try { steps = JSON.parse(row.thought || '{}') || {}; } catch { steps = {}; }
  return { id: row.id, day: row.day, what: row.what, ...steps };
}

/** 到点了（默认 21:30）但今天还没复盘。 */
export function reviewDue(conn, now = nowMs(), { hour = 21, minute = 30 } = {}) {
  const d = new Date(now);
  const past = d.getHours() > hour || (d.getHours() === hour && d.getMinutes() >= minute);
  return past && !getReview(conn, dayOf(now));
}

/** 给回归五步备料：今天记了多少、说了多少、最要紧的几条、最后几句原话。 */
export function draftReview(conn, now = nowMs()) {
  const day = dayOf(now);
  const start = new Date(`${day}T00:00:00`).getTime();
  const c = (sql) => Number(conn.db.prepare(sql).get()?.c ?? 0);
  const counts = {
    neurons: c(`SELECT COUNT(*) c FROM neuron WHERE created_at>=${Number(start)} AND archived=0`),
    turns: c(`SELECT COUNT(*) c FROM turn WHERE at>=${Number(start)}`),
    pending: c(`SELECT COUNT(*) c FROM neuron WHERE pending=1`),
  };
  const tops = conn.db
    .prepare(`SELECT title FROM neuron WHERE created_at>=? AND archived=0 AND layer!='contextual' ORDER BY importance DESC LIMIT 3`)
    .all(start)
    .map((r) => brief(r.title, 30));
  let tail = '';
  try {
    const turns = recentTurns(conn, { limit: 5 }) || [];
    tail = turns.map((t) => `${t.role === 'user' ? '他' : '我'}：${brief(t.text, 44)}`).join(' / ');
  } catch { tail = ''; }
  const lines = [
    `今天是 ${day}：记下 ${counts.neurons} 条、说了 ${counts.turns} 轮，待审 ${counts.pending} 条${tops.length ? `；最要紧的是「${tops.join('」「')}」` : ''}。`,
  ];
  if (tail) lines.push(`最近说的：${tail}`);
  lines.push('回归五步（用 selfmem_retro action=write 填，每项一句就够）：');
  for (const s of STEPS) lines.push(`- ${s.key}（${s.label}）：${s.ask}`);
  return { day, counts, tops, tail, text: lines.join('\n') };
}

/**
 * 写下今天的回归五步。
 * judge 必填；写进 episode（scene=回归五步），再留一条 contextual 神经元让明天能顺路想起。
 */
export function writeReview(conn, { judge, right, wrong, tomorrow, words, now = nowMs() } = {}) {
  const day = dayOf(now);
  const steps = {
    judge: clean(judge, 180),
    right: clean(right, 160),
    wrong: clean(wrong, 160),
    tomorrow: clean(tomorrow, 160),
    words: clean(words, 160),
  };
  if (!steps.judge) return { ok: false, reason: 'judge 不能为空——回归五步第一句就是今天最关键的那个判断。' };
  const what = `回归五步：${steps.judge}`;
  const id = Number(
    conn.db
      .prepare(`INSERT INTO episode (neuron_id,day,scene,what,thought,verdict,level) VALUES (NULL,?,?,?,?,?,?)`)
      .run(day, '回归五步', what, JSON.stringify(steps), null, 'session').lastInsertRowid,
  );
  let neuronId = null;
  try {
    const body = [
      steps.judge ? `今天最关键的一个判断：${steps.judge}` : '',
      steps.right ? `做对的：${steps.right}` : '',
      steps.wrong ? `没做好的：${steps.wrong}` : '',
      steps.tomorrow ? `明天第一件事：${steps.tomorrow}` : '',
      steps.words ? `想对他说：${steps.words}` : '',
    ].filter(Boolean).join('；');
    neuronId = remember(conn, {
      layer: 'contextual',
      source: 'self',
      title: `复盘 ${day}：${steps.judge}`.slice(0, 100),
      text: body,
      importance: 0.55,
      stability: 14,
    });
  } catch { neuronId = null; }
  return { ok: true, id, neuronId, day, steps, what };
}

export function listReviews(conn, limit = 7) {
  let rows = [];
  try {
    rows = conn.db
      .prepare(`SELECT id,day,scene,what,thought,verdict FROM episode WHERE scene='回归五步' ORDER BY id DESC LIMIT ?`)
      .all(Number(limit) || 7);
  } catch { rows = []; }
  return rows.map(parseReview);
}

/**
 * 每轮注入用的「回归」行：
 * - 晚上到点还没写：提醒一句；
 * - 昨天复盘留了「明天第一件事」：把那一句带上来。
 */
export function reviewLine(conn, now = nowMs()) {
  try {
    const day = dayOf(now);
    const today = parseReview(getReview(conn, day));
    if (today) return today.tomorrow ? `- 今天复盘过了，明天先：${brief(today.tomorrow, 28)}` : '';
    const y = parseReview(getReview(conn, dayOf(now - DAY)));
    const plan = y?.tomorrow ? `昨天复盘定的第一步：${brief(y.tomorrow, 28)}` : '';
    if (reviewDue(conn, now)) {
      return plan ? `- ${plan}；今晚还没做回归五步（收工前 selfmem_retro 写一条）` : '- 今晚还没做回归五步（收工前 selfmem_retro 写一条）';
    }
    return plan ? `- ${plan}` : '';
  } catch { return ''; }
}
