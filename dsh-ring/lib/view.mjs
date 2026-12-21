// Ring · 看法本（0.24.0）：我对某件事的一句话看法。
// 借 dsh-fish 的「判断」：能标站得多稳（我猜的 / 我的看法 / 我认下），
// 能被后来的事改口、推翻；改口不删旧的——旧条留档，新条 revised_from 指回它。
// 跟 self（我是什么样的人）、impression（对他人的印象）、manual（规矩）不是一回事。
import { nowMs, DAY } from './db.mjs';

export const VIEW_CLAIM_MAX = 60;
export const VIEW_TOPIC_MAX = 24;
export const VIEW_WHY_MAX = 300;
export const STAND_LABEL = { guess: '我猜的', think: '我的看法', hold: '我认下' };

const clip = (text, n = 30) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

/** 把「我的看法 / 我认下 / 我猜的」或 guess|think|hold 归一成三种站法之一；认不出就按「我的看法」。 */
export function standOf(value) {
  const s = String(value ?? '').trim().toLowerCase();
  if (['guess', '我猜的', '猜的', '猜'].includes(s)) return 'guess';
  if (['hold', '我认下', '认下'].includes(s)) return 'hold';
  return 'think';
}

/** refs 可能是 JSON 字符串、数组、或「12,15」这种；都归成去重的正整数数组。 */
export function parseRefs(refs) {
  let arr = refs;
  if (typeof refs === 'string') {
    try { arr = JSON.parse(refs); } catch { arr = refs.split(/[,\s，、]+/); }
  }
  if (!Array.isArray(arr)) arr = arr == null ? [] : [arr];
  return [...new Set(arr.map(Number).filter((n) => Number.isFinite(n) && n > 0))];
}

/** 只认还活着的 neuron（归档/不存在的 id 丢掉）。 */
function cleanRefs(conn, refs) {
  const ids = parseRefs(refs);
  if (!ids.length) return [];
  const q = conn.db.prepare(`SELECT id FROM neuron WHERE id=? AND archived=0`);
  return ids.filter((id) => q.get(id));
}

/** 取一条看法（refs 已解析）。 */
export function getView(conn, id) {
  const r = conn.db.prepare(`SELECT * FROM view WHERE id=?`).get(Number(id));
  return r ? { ...r, refs: parseRefs(r.refs) } : null;
}

/**
 * 记一条看法。stand='hold'（我认下）必须给 refs，指不回具体的事就自动降成「我猜的」。
 * 同一条 claim 已经 active 的：不新开，返回 dup。
 */
export function addView(conn, { topic, claim, stand, why, refs, now, pending = false } = {}) {
  const cl = clip(claim, VIEW_CLAIM_MAX);
  if (!cl) return { ok: false, reason: 'claim 不能为空——写一句「我怎么看这件事」，60 字以内。' };
  let sd = standOf(stand);
  const rr = cleanRefs(conn, refs);
  let downgraded = false;
  if (sd === 'hold' && !rr.length) { sd = 'guess'; downgraded = true; }
  const tp = clip(topic, VIEW_TOPIC_MAX) || clip(cl, 12);
  const at = Number.isFinite(Number(now)) ? Number(now) : nowMs();
  const dup = conn.db.prepare(`SELECT * FROM view WHERE status='active' AND claim=?`).get(cl);
  if (dup) {
    conn.db.prepare(`UPDATE view SET last_used=? WHERE id=?`).run(at, dup.id);
    return { ok: true, id: Number(dup.id), dup: true, topic: dup.topic, claim: dup.claim, stand: dup.stand, downgraded, pending: Boolean(dup.pending) };
  }
  const pd = pending ? 1 : 0;
  const r = conn.db.prepare(
    `INSERT INTO view (topic,claim,stand,why,refs,status,created_at,pending) VALUES (?,?,?,?,?, 'active', ?, ?)`,
  ).run(tp, cl, sd, clip(why, VIEW_WHY_MAX), JSON.stringify(rr), at, pd);
  return { ok: true, id: Number(r.lastInsertRowid), topic: tp, claim: cl, stand: sd, refs: rr, downgraded, pending: Boolean(pd) };
}

/** 改口：新起一行指回旧条；旧条 status='revised'、superseded_by=新 id（不删）。 */
export function reviseView(conn, { id, claim, stand, why, refs, now } = {}) {
  const old = getView(conn, id);
  if (!old) return { ok: false, reason: `没找到看法 #${id}。` };
  if (old.status !== 'active') return { ok: false, reason: `#${id} 已经把话收回去了（${old.status}），改口只能改还 active 的看法。` };
  if (old.pending) return { ok: false, reason: `#${id} 还是每晚提上来的候选——先 confirm 再改口（或 deny 不要它）。` };
  const cl = clip(claim, VIEW_CLAIM_MAX);
  if (!cl) return { ok: false, reason: 'claim 不能为空——写新的那句话。' };
  if (cl === old.claim) return { ok: true, same: true, id: old.id, claim: old.claim, stand: old.stand };
  let sd = stand === undefined || stand === '' ? old.stand : standOf(stand);
  const rr = refs === undefined ? old.refs : cleanRefs(conn, refs);
  let downgraded = false;
  if (sd === 'hold' && !rr.length) { sd = 'guess'; downgraded = true; }
  const at = Number.isFinite(Number(now)) ? Number(now) : nowMs();
  const wy = why === undefined ? old.why ?? '' : clip(why, VIEW_WHY_MAX);
  const r = conn.db.prepare(
    `INSERT INTO view (topic,claim,stand,why,refs,status,revised_from,created_at) VALUES (?,?,?,?,?, 'active', ?, ?)`,
  ).run(old.topic, cl, sd, wy, JSON.stringify(rr), old.id, at);
  const nid = Number(r.lastInsertRowid);
  conn.db.prepare(`UPDATE view SET status='revised', superseded_by=? WHERE id=?`).run(nid, old.id);
  return { ok: true, id: nid, from: old.id, topic: old.topic, claim: cl, stand: sd, refs: rr, downgraded };
}

/** 推翻：这条看法被后来的事顶回去了。scars（疤）+1，旧条留着。 */
export function refuteView(conn, { id, why, now } = {}) {
  const old = getView(conn, id);
  if (!old) return { ok: false, reason: `没找到看法 #${id}。` };
  if (old.status !== 'active') return { ok: false, reason: `#${id} 已经不在 active（${old.status}）。` };
  if (old.pending) return { ok: false, reason: `#${id} 还是每晚提上来的候选——先 confirm 才算看法，或 deny 不要它。` };
  const at = Number.isFinite(Number(now)) ? Number(now) : nowMs();
  const w = clip(why, 200);
  const wy = w ? (old.why ? `${old.why}｜被推翻：${w}` : `被推翻：${w}`) : old.why;
  conn.db.prepare(`UPDATE view SET status='refuted', scars=scars+1, why=?, last_checked=? WHERE id=?`).run(wy, at, old.id);
  return { ok: true, id: old.id, claim: old.claim, scars: Number(old.scars) + 1 };
}

/** 记一次检验：这条看法又被拿出来对过、还站得住。checks +1。 */
export function checkView(conn, { id, now } = {}) {
  const old = getView(conn, id);
  if (!old) return { ok: false, reason: `没找到看法 #${id}。` };
  if (old.status !== 'active') return { ok: false, reason: `#${id} 已经不在 active（${old.status}）。` };
  if (old.pending) return { ok: false, reason: `#${id} 还是候选，不是看法——先 confirm。` };
  const at = Number.isFinite(Number(now)) ? Number(now) : nowMs();
  conn.db.prepare(`UPDATE view SET checks=checks+1, last_checked=? WHERE id=?`).run(at, old.id);
  return { ok: true, id: old.id, claim: old.claim, checks: Number(old.checks) + 1 };
}

/** 列看法。status: active（默认）/ revised / refuted / all。 */
export function listViews(conn, { status = 'active', limit = 20, topic, includePending = false } = {}) {
  const where = [];
  const params = [];
  const st = String(status ?? 'active');
  if (st && st !== 'all') { where.push('status=?'); params.push(st); }
  if (topic) { where.push('topic=?'); params.push(String(topic)); }
  if (!includePending) where.push('pending=0');
  const sql = `SELECT * FROM view ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY COALESCE(last_used, created_at) DESC, created_at DESC LIMIT ?`;
  return conn.db.prepare(sql).all(...params, Number(limit) || 20).map((r) => ({ ...r, refs: parseRefs(r.refs) }));
}

/** 每晚整理提上来的「看法」候选（pending=1）——还没审过，不进注入、不算数。 */
export function pendingViews(conn, { limit = 8 } = {}) {
  return conn.db.prepare(`SELECT * FROM view WHERE pending=1 ORDER BY created_at DESC, id DESC LIMIT ?`).all(Number(limit) || 8).map((r) => ({ ...r, refs: parseRefs(r.refs) }));
}

/** 审一条候选：confirm → 转正（pending=0）；deny → 删掉（候选没进过注入，不算数）。 */
export function confirmView(conn, id) {
  const r = conn.db.prepare(`UPDATE view SET pending=0 WHERE id=? AND pending=1`).run(Number(id));
  return Number(r.changes) > 0;
}

export function denyView(conn, id) {
  const r = conn.db.prepare(`DELETE FROM view WHERE id=? AND pending=1`).run(Number(id));
  return Number(r.changes) > 0;
}

export function viewStats(conn) {
  const q = (sql) => Number(conn.db.prepare(sql).get()?.c ?? 0);
  return {
    total: q(`SELECT COUNT(*) c FROM view`),
    pending: q(`SELECT COUNT(*) c FROM view WHERE pending=1`),
    active: q(`SELECT COUNT(*) c FROM view WHERE status='active' AND pending=0`),
    revised: q(`SELECT COUNT(*) c FROM view WHERE status='revised'`),
    refuted: q(`SELECT COUNT(*) c FROM view WHERE status='refuted'`),
    checks: q(`SELECT COALESCE(SUM(checks),0) c FROM view`),
    scars: q(`SELECT COALESCE(SUM(scars),0) c FROM view`),
  };
}

/**
 * 每轮注入用的「我的看法」行（＋最近一句改过口）。
 * 一条都没有就返回空串。
 */
export function viewLine(conn, { budget = 260, now } = {}) {
  const at = Number.isFinite(Number(now)) ? Number(now) : nowMs();
  const rows = conn.db.prepare(
    `SELECT id,claim,stand,checks,scars FROM view WHERE status='active' AND pending=0 ORDER BY COALESCE(last_used, created_at) DESC, created_at DESC LIMIT 3`,
  ).all();
  if (!rows.length) return '';
  const tag = { guess: '猜的', think: '看法', hold: '认下' };
  const markOf = (r) => {
    let m = tag[r.stand] ?? '看法';
    if (Number(r.checks) > 0) m += `·验过${r.checks}次`;
    if (Number(r.scars) > 0) m += `·栽过${r.scars}次`;
    return m;
  };
  let main = '';
  for (const width of [28, 20, 14, 10]) {
    main = `- 我的看法：${rows.map((r) => `${clip(r.claim, width)}（${markOf(r)}）`).join('｜')}`;
    if (main.length <= budget) break;
  }
  if (main.length > budget) main = `${main.slice(0, budget - 1)}…`;
  let out = main;
  try {
    const rev = conn.db.prepare(
      `SELECT v.claim AS newer, p.claim AS older FROM view v JOIN view p ON p.id=v.revised_from WHERE v.status='active' AND v.pending=0 AND v.created_at > ? ORDER BY v.created_at DESC LIMIT 1`,
    ).get(at - 14 * DAY);
    if (rev) out += `\n- 改过口：以前「${clip(rev.older, 16)}」→ 现在「${clip(rev.newer, 16)}」`;
  } catch { /* 老库没有 view 表也不该让注入挂掉 */ }
  try {
    const upd = conn.db.prepare(`UPDATE view SET last_used=? WHERE id=?`);
    for (const r of rows) upd.run(at, r.id);
  } catch { /* 只读库也能看 */ }
  return out;
}
