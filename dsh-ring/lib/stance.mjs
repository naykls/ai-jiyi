// Ring · 立场清单（0.25.0）：看法攒到够硬，才配写进「我站哪边」。
// 门槛（满足一条）：同一 topic 同向 ≥2 条 / 被检验 ≥2 次 / 有疤（栽过一次）。
// 尾巴：栽过、说过不止一次、改过口。两句对不上 → 「这两句对不上——你还没定」。
// 只从 view 派生，不另存——改了看法，立场跟着变。
import { nowMs, DAY } from './db.mjs';

export const STANCE_MAX = 12;
export const STANCE_PROMPT_MAX = 8;
export const CONFLICT_QUIET_DAYS = 14;

const clip = (text, n = 30) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

// 很粗的「同向」判断：一条带否定词、另一条不带 → 当两句对不上。
const NEG_RE = /(不|别|没|莫|勿|拒绝|禁止|绝不|不要|不能|不该|不会|不愿)/;
function polarity(claim) {
  return NEG_RE.test(String(claim ?? '')) ? -1 : 1;
}

/**
 * 从 view 派生立场清单 + 对不上的题。
 * 返回 { stances: [{id,topic,claim,tails,checks,scars,multiple,revised,since,score}], conflicts: [{topic,claims,since,days}] }
 */
export function buildStances(conn, { limit = STANCE_MAX, now } = {}) {
  const at = Number.isFinite(Number(now)) ? Number(now) : nowMs();
  const rows = conn.db.prepare(`SELECT * FROM view ORDER BY id ASC`).all();
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.topic)) groups.set(r.topic, []);
    groups.get(r.topic).push(r);
  }
  const stances = [];
  const conflicts = [];
  for (const [topic, rs] of groups) {
    const active = rs.filter((r) => r.status === 'active' && !r.pending); // 0.27.0：候选（pending）不算看法，更不长立场
    if (!active.length) continue;
    const checks = Math.max(...active.map((r) => Number(r.checks) || 0));
    const scars = rs.reduce((n, r) => n + (Number(r.scars) || 0), 0);
    const revised = rs.some((r) => r.status === 'revised');
    const pols = new Set(active.map((r) => polarity(r.claim)));
    const sinceAll = Math.min(...active.map((r) => Number(r.created_at) || 0));
    if (pols.size > 1 && active.length >= 2) {
      conflicts.push({
        topic,
        claims: active.map((r) => r.claim),
        since: sinceAll,
        days: Math.floor(Math.max(0, at - sinceAll) / DAY),
      });
      continue;
    }
    const multiple = active.length >= 2;
    if (!(multiple || checks >= 2 || scars >= 1)) continue;
    const latest = active.reduce((best, r) => (Number(r.id) > Number(best.id) ? r : best));
    const tails = [];
    if (scars > 0) tails.push('这件事我栽过一次，没忘');
    if (multiple) tails.push('这句话我说过不止一次');
    if (revised) tails.push('这件事我改过口，以前不是这么说的');
    if (checks >= 2) tails.push(`被检验过 ${checks} 次`);
    const score = (scars > 0 ? 6 : 0) + Math.min(checks, 5) * 2 + (multiple ? 3 : 0) + (revised ? 2 : 0) + Math.min(active.length, 4);
    stances.push({
      id: Number(latest.id), topic, claim: latest.claim, tails, checks, scars, multiple, revised,
      since: sinceAll, score,
    });
  }
  stances.sort((a, b) => (b.score - a.score) || (b.since - a.since));
  conflicts.sort((a, b) => b.days - a.days);
  return { stances: stances.slice(0, Math.max(1, Number(limit) || STANCE_MAX)), conflicts: conflicts.slice(0, 3) };
}

/** 每轮注入用的「我站哪边」+「还没定」；没有就返回空串。 */
export function stanceLine(conn, { limit = STANCE_PROMPT_MAX, budget = 320, now } = {}) {
  const at = Number.isFinite(Number(now)) ? Number(now) : nowMs();
  const { stances, conflicts } = buildStances(conn, { limit, now: at });
  const out = [];
  if (stances.length) {
    const one = (w) => stances.map((s) => `${clip(s.claim, w)}（${s.tails.join('，')}）`).join('｜');
    let main = '';
    for (const w of [24, 18, 12, 8]) {
      main = `- 我站哪边：${one(w)}`;
      if (main.length <= budget) break;
    }
    if (main.length > budget) main = `${main.slice(0, budget - 1)}…`;
    out.push(main);
  }
  for (const c of conflicts.slice(0, 1)) {
    const a = clip(c.claims[0], 22);
    const b = clip(c.claims[1], 22);
    if (c.days >= CONFLICT_QUIET_DAYS) out.push(`- 有件事你一直没定：${c.topic}——「${a}」还是「${b}」？`);
    else out.push(`- 这两句对不上——你还没定：「${a}」还是「${b}」？`);
  }
  return out.join('\n');
}

export function stanceStats(conn, now) {
  const { stances, conflicts } = buildStances(conn, { limit: STANCE_MAX, now });
  return { count: stances.length, conflicts: conflicts.length };
}
