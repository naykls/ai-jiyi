// Ring · 自我层（特质）与意图来由
// 借肥鱼的「人设 + 意图（想做什么/为什么/多大把握）」，但不照搬它的数值漂移：
// 特质由我自己写、按次累计、挂进神经网；念头带理由，留在神经网里可以顺隧道被想起。
import { nowMs } from './db.mjs';
import { remember } from './mem.mjs';

const brief = (text, n = 30) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

/**
 * 写/加深一条「我是什么样的人」的判断。
 * 同一句再写一次不会多一条：remember 在 self 层里把次数 +1、更牢、并进新关键词。
 */
export function writeTrait(conn, { statement, evidence, why, affect, importance } = {}) {
  const stmt = String(statement ?? '').trim().slice(0, 120);
  if (!stmt) return null;
  const ev = String(evidence ?? why ?? '').trim().slice(0, 300);
  const text = ev ? `我自己的判断：${stmt}。由来：${ev}` : `我自己的判断：${stmt}`;
  const id = remember(conn, {
    layer: 'self',
    source: 'self',
    title: stmt,
    text,
    importance: importance ?? 0.85,
    stability: 90,
    affect: Number.isFinite(Number(affect)) ? Number(affect) : null,
  });
  return { id, statement: stmt, text };
}

/** 看我现在立着哪些特质（按权重、次数排）。 */
export function listTraits(conn, limit = 8) {
  return conn.db
    .prepare(`SELECT id,title,text,times,weight,affect,stability,created_at,last_recall FROM neuron WHERE layer='self' AND archived=0 AND pending=0 ORDER BY weight DESC, times DESC, importance DESC, created_at DESC LIMIT ?`)
    .all(Number(limit) || 8);
}

/** 每轮注入用的一行「我自己」；一条都没有就返回空串。 */
export function traitLine(conn, limit = 2) {
  const rows = listTraits(conn, limit);
  if (!rows.length) return '';
  const parts = rows.map((r) => {
    const t = Number(r.times) > 1 ? `（看见 ${r.times} 次）` : '';
    return `${brief(r.title, 26)}${t}`;
  });
  return `- 我自己：${parts.join('；')}`;
}

/** 最近一次自己冒出来的念头（冲动层留下的那条，带理由与把握）。 */
export function latestIntent(conn, sinceMs = 12 * 3600e3) {
  try {
    return conn.db
      .prepare(`SELECT id,title,why,conf,created_at FROM neuron WHERE layer='contextual' AND why IS NOT NULL AND archived=0 AND created_at > ? ORDER BY id DESC LIMIT 1`)
      .get(nowMs() - Number(sinceMs)) ?? null;
  } catch { return null; }
}

/** 每轮注入用的一行「念头的来由」：想做什么、为什么、多大把握。 */
export function intentLine(conn) {
  const it = latestIntent(conn);
  if (!it) return '';
  const conf = Number.isFinite(Number(it.conf)) ? Math.round(Number(it.conf) * 10) : null;
  const why = it.why ? `，因为${brief(it.why, 28)}` : '';
  const p = conf != null ? `，把握 ${Math.max(0, Math.min(10, conf))} 成` : '';
  return `- 念头：${brief(it.title, 26)}${why}${p}`;
}
