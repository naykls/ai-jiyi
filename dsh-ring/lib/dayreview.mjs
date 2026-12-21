// dsh-ring · 白天轻复盘（0.31.0）：借 Hermes 的「background review」——白天也扫，不只等晚上 22:40。
//
// 每日复盘：
// 白天每攒够 20 轮（或隔 2 小时）扫一次最近的对话原文，让本机 Qwen4 提「值得以后还记得」的候选，
// 一律落成待审（pending=1）——审不审、收不收，归我。
// 只提 fact / knowledge / bond / contextual 四条线；traits（我是什么样的人）、views（看法）、state 留给每晚整理。
import { ask, parseJson } from './extract.mjs';
import { remember, keywordsOf } from './mem.mjs';
import { dayOf } from './db.mjs';
import { addLesson } from './lesson.mjs'; // 0.33.0：自省本（轻复盘多问一句「今天哪句话没接住」）

export const DAYREVIEW_GAP_MS = 2 * 60 * 60 * 1000; // 最长隔 2 小时也要扫一次
export const DAYREVIEW_TURNS = 20;                  // 攒够 20 轮就扫
export const DAYREVIEW_MIN_TURNS = 2;               // 至少两句话才值得扫
export const DAYREVIEW_FROM_HOUR = 9;               // 白天扫：9 点到 22 点（22:40 之后交给每晚整理）
export const DAYREVIEW_TO_HOUR = 22;
export const DAYREVIEW_MAX_TURNS = 30;              // 一次最多喂最近 30 轮
export const DAYREVIEW_PENDING_MAX = 12;            // 待审堆到 12 条就先不扫，等我审
export const DAYREVIEW_LESSON_MAX = 2;              // 0.33.0：一次轻复盘最多提两条「自省」（规矩候选）

/** 0.33.0：轻复盘多问一句「今天哪句话没接住」——写的是通用的相处原则，不是事件开关。 */
export const DAYREVIEW_LESSON_GUIDE = [
  '## 自省（今天哪句话没接住）',
  '再看一遍上面的来回：我有没有哪句没接住他？比如——他递来邀请或亲近，我当成知识题答了；他刚说的事我忘了跟；话太满、太像说明书。',
  `有就写 lessons：一条通用的相处原则（像「态度有来由，变化也有来由」那样；别写「被…三次就必须…」这种事件开关）；text ≤ 60 字，why ≤ 60 字（哪句没接住、我当时怎么答的）；最多 ${DAYREVIEW_LESSON_MAX} 条，没有就 []。没问题不用硬找。`,
];

const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

const pad2 = (n) => String(n).padStart(2, '0');
const hm = (ms) => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

/** 这段时间（sinceAt 之后）的对话原文，旧的在前；一次只取最近 MAX 轮。 */
export function dayReviewTurns(conn, sinceAt, limit = DAYREVIEW_MAX_TURNS) {
  try {
    const rows = conn.db.prepare(`SELECT role, text, at FROM talk WHERE at > ? ORDER BY at ASC, id ASC`).all(Number(sinceAt) || 0);
    return rows.slice(-Math.max(1, Number(limit) || DAYREVIEW_MAX_TURNS));
  } catch { return []; }
}

/**
 * 该不该扫。纯函数：tick 用它，测试也用它。
 * @returns {{due:boolean, reason:string, turns:number}}
 */
export function dayReviewDue(conn, { now, lastAt = 0, pending = 0 } = {}) {
  const h = new Date(now).getHours();
  if (h < DAYREVIEW_FROM_HOUR || h >= DAYREVIEW_TO_HOUR) return { due: false, reason: 'not-day', turns: 0 };
  if (Number(pending) >= DAYREVIEW_PENDING_MAX) return { due: false, reason: 'pending-full', turns: 0 };
  // talk 不删，但太老的（3 天前）不翻——那是晚整理/日记的事
  const since = Math.max(Number(lastAt) || 0, now - 3 * 86400e3);
  let n = 0;
  try { n = Number(conn.db.prepare(`SELECT COUNT(*) c FROM talk WHERE at > ?`).get(since)?.c ?? 0); } catch { n = 0; }
  if (n < DAYREVIEW_MIN_TURNS) return { due: false, reason: 'too-few', turns: n };
  if (n >= DAYREVIEW_TURNS) return { due: true, reason: 'turns', turns: n };
  if (Number(lastAt) > 0 && now - Number(lastAt) >= DAYREVIEW_GAP_MS) return { due: true, reason: 'time', turns: n };
  return { due: false, reason: 'wait', turns: n };
}

/** 白天轻复盘的 prompt：一段对话原文 + 只要 2 条以内候选。 */
export function buildDayReviewPrompt(turns, { now = Date.now() } = {}) {
  const d = new Date(now);
  const lines = [`你是记忆编辑。下面是 ${dayOf(now)} ${hm(now)} 之前的一段对话原文（${turns.length} 句）。请只做整理，不评价人，不编造。`, ''];
  lines.push('## 对话');
  for (const t of turns) lines.push(`- [${hm(t.at)}] ${t.role === 'user' ? '他' : '我'}：${clip(t.text, 180)}`);
  lines.push('');
  lines.push(...DAYREVIEW_LESSON_GUIDE);
  lines.push('');
  lines.push('输出 JSON：{"neurons":[{"layer":"fact|knowledge|bond|contextual","title":"","text":"","importance":0.5,"affect":0}],"lessons":[{"text":"","why":""}]}');
  lines.push('只收「以后还会用得上、值得我记住」的事：他说过的话、定了的事、学了什么、答应过什么。寒暄和闲聊不要。');
  lines.push('最多 2 条；一条只讲一件事；title ≤ 20 字，text ≤ 80 字；没有就 {"neurons":[],"lessons":[]}。');
  lines.push('不要写 traits、views、state；不要写夸张的情绪。');
  return lines.join('\n');
}

/** 把候选落成待审 neuron：限 fact/knowledge/bond/contextual，重复的跳过。 */
export function addDayReviewCandidates(conn, parsed) {
  const added = [];
  for (const n of parsed?.neurons ?? []) {
    const title = String(n?.title ?? '').trim().slice(0, 60);
    const text = String(n?.text ?? '').trim().slice(0, 200);
    if (!title || !text) continue;
    const dup = conn.db.prepare(`SELECT id FROM neuron WHERE title=? AND text=?`).get(title, text);
    if (dup) continue;
    const layer = ['fact', 'knowledge', 'bond', 'contextual'].includes(n.layer) ? n.layer : 'contextual';
    const id = remember(conn, {
      layer,
      title,
      text,
      source: 'self',
      importance: Math.min(1, Math.max(0.1, Number(n.importance) || 0.4)),
      keywords: keywordsOf(`${title} ${text}`),
      affect: Number.isFinite(Number(n.affect)) ? Math.max(-1, Math.min(1, Number(n.affect))) : null,
    });
    conn.db.prepare(`UPDATE neuron SET pending=1 WHERE id=?`).run(id);
    added.push(id);
  }
  return added;
}

/** 0.33.0：把轻复盘提的 lessons 落成自省候选（待审）；一次最多 2 条，空的/重复的跳。 */
export function addDayReviewLessons(conn, parsed, { now = Date.now() } = {}) {
  const added = [];
  const list = Array.isArray(parsed?.lessons) ? parsed.lessons : [];
  for (const l of list) {
    if (added.length >= DAYREVIEW_LESSON_MAX) break;
    const text = String(l?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!text) continue;
    const r = addLesson(conn, { text, why: l?.why, day: dayOf(now), now });
    if (r.ok && !r.dup) added.push(r.id);
  }
  return added;
}

/**
 * 扫一轮白天轻复盘。ask 可注入（测试用）。
 * @returns {Promise<{ok:boolean, added:number[], prompt?:string, raw?:string, error?:string, skipped?:boolean, reason?:string}>}
 */
export async function dayReview(conn, { now = Date.now(), sinceAt = 0, ask: askFn, maxTokens = 3000 } = {}) {
  const call = typeof askFn === 'function' ? askFn : ask;
  const turns = dayReviewTurns(conn, sinceAt);
  if (turns.length < DAYREVIEW_MIN_TURNS) return { ok: false, skipped: true, reason: '对话还不够', added: [], lessons: [] };
  const prompt = buildDayReviewPrompt(turns, { now });
  let raw = '';
  let parsed = null;
  try {
    raw = await call(prompt, { temperature: 0.2, maxTokens });
    parsed = parseJson(raw);
  } catch (error) {
    return { ok: false, added: [], lessons: [], prompt, error: clip(String(error?.message ?? error), 80) };
  }
  let added = [];
  let lessons = [];
  try {
    added = addDayReviewCandidates(conn, parsed);
    lessons = addDayReviewLessons(conn, parsed, { now });
  } catch (error) {
    return { ok: false, added, lessons, prompt, raw, error: clip(String(error?.message ?? error), 80) };
  }
  return { ok: true, added, lessons, prompt, raw, turns: turns.length };
}
