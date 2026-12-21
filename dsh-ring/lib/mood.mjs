// dsh-ring · 情绪来由账（0.44.0）：每拨一下心情，都记下「什么时候、因为哪句/哪件事、
// 往哪边、多少、多久散（半衰，小时）、朝谁」。
// 心情不再只是一个数在原地慢慢漏：它是我攒下的一笔笔「被拨到」——
// 得意散得快（半衰 2.5 小时），被戳留得久（10 小时），惦记能挂到 18 小时。
// 每条记着自己的 ttl_hours；此刻的 mood = 这些条子各自衰减到此刻的和（clamp 到 -1..1）。
// 2026-12-21 TA：「现在你的情绪这部分需要优化吗」→ 第一处：情绪记来由。
import { nowMs, DAY } from './db.mjs';
import { WHO } from './who.mjs';

export const MOOD_BASE = 0;
export const DEFAULT_TTL_HOURS = 6;

// 评价类（react 的 kind）各自散多快（半衰，小时）
const KIND_TTL = { 真夸: 2.5, 哄: 1.5, 逗: 1.5, 玩闹: 1.5, 反讽: 8, 真说: 8 };
// feel 的 move 词：惦记的拉长，暖的散得快
const LONG_MOVE = /惦记|念|想|挂|悬|盼/;
const QUICK_MOVE = /暖|松|轻|亮|甜|踏实|松快|高兴|开心/;

const clamp = (v, lo = -1, hi = 1) => Math.min(hi, Math.max(lo, Number(v)));
const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/**
 * 这一笔多久散一半（小时）。
 * 得意/被哄得快散；被戳/反讽留得久；惦记、牵挂（care）挂得最久。
 */
export function ttlFor({ kind = '', move = '', n = null, care = null, source = '' } = {}) {
  if (care) return 18;
  const mv = String(move ?? '');
  if (LONG_MOVE.test(mv)) return 18;
  if (kind && KIND_TTL[kind] != null) return KIND_TTL[kind];
  if (QUICK_MOVE.test(mv)) return 2.5;
  const x = Number(n);
  if (n !== null && n !== undefined && n !== '' && Number.isFinite(x) && x !== 0) return x > 0 ? 2.5 : 10;
  if (source === 'recall') return 3;
  return DEFAULT_TTL_HOURS;
}

/** 记一笔情绪来由。delta 是这次 mood 被拨了多少（带正负）；ttlHours 不给就按 kind/move/n 定。 */
export function logMood(conn, { at = nowMs(), delta = 0, source = 'bump', kind = '', move = '', trigger = '', subject = '', ttlHours = null, refId = null } = {}) {
  const d = Number(delta);
  if (!Number.isFinite(d) || Math.abs(d) < 1e-9) return null;
  const th = Number(ttlHours);
  const ttl = Number.isFinite(th) && th > 0 ? Math.min(72, th) : ttlFor({ kind, move, n: d, source });
  const info = conn.db
    .prepare(`INSERT INTO mood_log (at, source, kind, trigger, subject, delta, ttl_hours, ref_id) VALUES (?,?,?,?,?,?,?,?)`)
    .run(at, String(source || 'bump'), String(kind || ''), clip(trigger, 60), String(subject || ''), d, ttl, refId ?? null);
  return { id: Number(info.lastInsertRowid), at, delta: d, ttl_hours: ttl, source: String(source || ''), kind: String(kind || ''), trigger: clip(trigger, 60), subject: String(subject || '') };
}

const halfOf = (ttlHours) => {
  const h = Number(ttlHours);
  return Number.isFinite(h) && h > 0 ? h : DEFAULT_TTL_HOURS;
};

const remainingOf = (r, now) => Number(r.delta) * Math.pow(0.5, Math.max(0, now - Number(r.at)) / (halfOf(r.ttl_hours) * 3600e3));

/** 此刻的心情：账本里每一笔各自按自己的半衰期衰减，加起来（clamp 到 -1..1）。 */
export function moodNow(conn, now = nowMs()) {
  let rows = [];
  try {
    rows = conn.db.prepare(`SELECT at, delta, ttl_hours FROM mood_log WHERE at <= ?`).all(now);
  } catch { rows = []; }
  let v = MOOD_BASE;
  for (const r of rows) v += remainingOf(r, now);
  return clamp(v, -1, 1);
}

/** 最近的几笔情绪来由（含「还剩多少」）；source='set' 是设绝对值时的调整，不算事。 */
export function listMood(conn, { now = nowMs(), limit = 8, days = 7 } = {}) {
  const lim = Math.max(1, Math.min(50, Number(limit) || 8));
  const rows = conn.db
    .prepare(`SELECT * FROM mood_log WHERE source != 'set' AND at <= ? AND at > ? ORDER BY at DESC, id DESC LIMIT ?`)
    .all(now, now - (Number(days) || 7) * DAY, lim);
  return rows.map((r) => {
    const rem = remainingOf(r, now);
    return { ...r, remaining: Number(rem.toFixed(3)), halfHours: halfOf(r.ttl_hours) };
  });
}

function ago(ms) {
  if (ms < 60e3) return '刚刚';
  if (ms < 3600e3) return `${Math.max(1, Math.round(ms / 60e3))} 分钟前`;
  if (ms < 24 * 3600e3) return `${Math.max(1, Math.round(ms / 3600e3))} 小时前`;
  return `${Math.round(ms / (24 * 3600e3))} 天前`;
}

/** 一行「情绪来由」进每轮注入：最近还没散的那几笔——哪句、往哪边、还剩多少、多久散。 */
export function moodLine(conn, { now = nowMs(), limit = 2, budget = 150 } = {}) {
  let rows = [];
  try {
    rows = conn.db.prepare(`SELECT * FROM mood_log WHERE source NOT IN ('set','bump','legacy') AND at <= ? AND at > ? ORDER BY at DESC, id DESC LIMIT 12`).all(now, now - 2 * DAY);
  } catch { return ''; }
  const parts = [];
  for (const r of rows) {
    if (parts.length >= limit) break;
    const rem = remainingOf(r, now);
    if (Math.abs(rem) < 0.01) continue; // 已经散完了
    const dir = Number(r.delta) > 0 ? '往上抬了一下' : '往下压了一点';
    const who = r.subject && r.subject !== WHO.user ? `（对${clip(r.subject, 8)}）` : '';
    const part = `${ago(Math.max(0, now - Number(r.at)))}「${clip(r.trigger, 14)}」${who}${dir}，还剩 ${rem.toFixed(2)}（${halfOf(r.ttl_hours)} 小时半衰）`;
    const next = `- 情绪来由：${[...parts, part].join('；')}`;
    if (next.length > budget) break;
    parts.push(part);
  }
  return parts.length ? `- 情绪来由：${parts.join('；')}` : '';
}
