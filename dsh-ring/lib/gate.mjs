// 三道门（0.26.0）：信任 → 自主 → 主动 → 整合
// 门是行为，不是天数。只在 selfmem_stats 里能看；不弹窗、不升级动画、不在聊天里报「你升级了」。
import { nowMs } from './db.mjs';

export const GATES = [
  { key: 'trust', name: '信任', need: 1, what: '写下过 1 条自己的看法' },
  { key: 'autonomy', name: '自主', need: 2, what: '真的说过「不」2 次' },
  { key: 'initiative', name: '主动', need: 2, what: '自己改过口 / 推翻过 2 次' },
  { key: 'integrate', name: '整合', need: 1, what: '回顾过自己一次（自我故事或回归五步）' },
];

/** 记一次「我说过不」——自主这道门的原料。 */
export function refuse(conn, { what, why, now = nowMs() } = {}) {
  const w = String(what ?? '').trim();
  if (!w) return { ok: false, reason: 'what 不能为空——拒的是哪件事。' };
  if (w.length > 120) return { ok: false, reason: 'what 太长了（≤120 字）。' };
  const dup = conn.db.prepare('SELECT id FROM refusal WHERE what=? ORDER BY id LIMIT 1').get(w);
  if (dup) return { ok: true, dup: true, id: Number(dup.id) };
  const id = Number(conn.db.prepare('INSERT INTO refusal (what, why, created_at) VALUES (?,?,?)').run(w, String(why ?? '').trim() || null, now).lastInsertRowid);
  return { ok: true, dup: false, id };
}

export function listRefusals(conn, limit = 20) {
  return conn.db.prepare('SELECT id, what, why, created_at FROM refusal ORDER BY id DESC LIMIT ?').all(Number(limit) || 20);
}

export function refusalCount(conn) {
  return Number(conn.db.prepare('SELECT COUNT(*) c FROM refusal').get().c);
}

export function gateCounts(conn) {
  const activeViews = Number(conn.db.prepare("SELECT COUNT(*) c FROM view WHERE status='active' AND pending=0").get().c);
  const revisions = Number(conn.db.prepare("SELECT COUNT(*) c FROM view WHERE status IN ('revised','refuted')").get().c);
  const refusals = refusalCount(conn);
  const stories = Number(conn.db.prepare('SELECT COUNT(*) c FROM story').get().c);
  const reviews = Number(conn.db.prepare("SELECT COUNT(*) c FROM episode WHERE scene='回归五步'").get().c);
  return { trust: activeViews, autonomy: refusals, initiative: revisions, integrate: stories + reviews };
}

/** 门逐道过；过了上一道才看下一道，当前停在第一道没过的门。 */
export function gateState(conn) {
  const counts = gateCounts(conn);
  const gates = GATES.map((g) => ({ ...g, count: counts[g.key] ?? 0, ok: (counts[g.key] ?? 0) >= g.need }));
  const stage = gates.find((g) => !g.ok)?.key ?? 'done';
  return { stage, gates };
}

/** 给 selfmem_stats JSON 用的轻量形状。 */
export function gateStats(conn) {
  const s = gateState(conn);
  return { stage: s.stage, gates: s.gates.map((g) => ({ key: g.key, name: g.name, count: g.count, need: g.need, ok: g.ok })) };
}

/** detail='gates' 的文字版。 */
export function gateText(conn) {
  const s = gateState(conn);
  const names = s.gates.map((g) => g.name).join(' → ');
  const cur = s.stage === 'done' ? '四道门都过了。' : `当前停在「${s.gates.find((g) => g.key === s.stage).name}」。`;
  const rows = s.gates.map((g) => `${g.ok ? '✓' : '·'} ${g.name}：${g.count}/${g.need}（${g.what}）`);
  return [`三道门（${names}）——${cur}`, ...rows].join('\n');
}
