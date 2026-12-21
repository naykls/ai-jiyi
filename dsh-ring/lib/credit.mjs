// dsh-ring · 经验回收 + 干成的事算成长（0.23.0）
// ① 经验回收：修完/做完时多问一句「下次遇到这个，先做什么？」——一句话存成 knowledge（「经验：…」）。
// ② 做成算成长：待修 done / 心愿 done 不只关账——落一条 episode（「做成：…」）并提一档权重，
//    让修好的 bug、做完的心愿也能被想起、被自我故事和 self 特质引用。
import { nowMs } from './db.mjs';
import { remember } from './mem.mjs';
import { bumpWeight } from './weight.mjs';
import { addRule } from './manual.mjs';

const clean = (s, n = 240) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

export const LESSON_PREFIX = '经验：';
export const DONE_PREFIX = '做成：';

/** 把「下次遇到这个先做什么」记成一条知识。空的不记。rule=true 时也写进规矩手册（0.27.0）。 */
export function recordLesson(conn, { kind = 'fix', id = null, title = '', lesson = '', result = '', now = nowMs(), rule = false } = {}) {
  const body = clean(lesson, 300);
  if (!body) return null;
  const t = clean(title, 30) || '一条经验';
  const src = kind === 'wish' ? '心愿' : '待修';
  const tail = result ? `——当时${kind === 'wish' ? '做的是' : '修的是'}「${t}」：${clean(result, 120)}` : `——来自${src} #${id ?? '?'}「${t}」`;
  const nid = remember(conn, {
    layer: 'knowledge',
    source: 'self',
    title: `${LESSON_PREFIX}${t}`,
    text: `${body}\n${tail}`,
    importance: 0.62,
    stability: 180,
    created_at: now,
  });
  let ruleId = null;
  if (rule) {
    try {
      const r = addRule(conn, { topic: '经验', rule: body, priority: 5 });
      if (r.ok) ruleId = r.id;
    } catch { /* 规矩手册写不进也不挡经验 */ }
  }
  return { id: Number(nid), title: `${LESSON_PREFIX}${t}`, ruleId };
}

/** 干成的事也算成长：写一条「做成：…」的经历，并往上提一档权重（受每日限流）。 */
export function creditDone(conn, { kind = 'fix', id = null, title = '', result = '', now = nowMs() } = {}) {
  const t = clean(title, 30) || '一件事';
  const verb = kind === 'wish' ? '做完了' : '修好了';
  const body = clean(result, 200);
  const nid = Number(remember(conn, {
    layer: 'episode',
    source: 'self',
    title: `${DONE_PREFIX}${t}`,
    text: `我把「${t}」${verb}${body ? `：${body}` : '。'}`,
    importance: 0.68,
    stability: 60,
    created_at: now,
  }));
  let weight = null;
  try { weight = bumpWeight(conn, nid, 1, { now }); } catch { weight = null; }
  return { id: nid, weight };
}

/** 一小把数：做成几条、经验几条（给 stats 看）。 */
export function creditStats(conn) {
  const one = (sql) => Number(conn.db.prepare(sql).get()?.c ?? 0);
  return {
    done: one(`SELECT COUNT(*) c FROM neuron WHERE archived=0 AND layer='episode' AND title LIKE '做成：%'`),
    lessons: one(`SELECT COUNT(*) c FROM neuron WHERE archived=0 AND layer='knowledge' AND title LIKE '经验：%'`),
  };
}
