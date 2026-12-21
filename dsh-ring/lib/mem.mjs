// dsh-ring · 记忆操作：写、读、巩固、老化、巩固草稿
import { nowMs, dayOf, DAY } from './db.mjs';
import { tierForImportance, bumpWeight, enforceQuietFloor } from './weight.mjs';
import { embedOne, toBlob, fromBlob, cosine, embedDisabled } from './embed.mjs';
import { bump } from './selfstate.mjs';
import { ttlFor } from './mood.mjs';
import { WHO } from './who.mjs';
import { guessLayer, LAYERS } from './layer.mjs';
import { careTerms } from './heart.mjs';

const CJK = /[\u4e00-\u9fff]/;

/** 中文按二字滑窗切，英文/数字按词切，最多 12 个，去重。 */
export function keywordsOf(s) {
  const out = new Set();
  const text = String(s || '');
  for (const m of text.match(/[A-Za-z0-9_]+/g) || []) if (m.length > 1) out.add(m.toLowerCase());
  const han = text.replace(/[^\u4e00-\u9fff]/g, '');
  for (let i = 0; i + 1 < han.length; i++) out.add(han.slice(i, i + 2));
  return [...out].slice(0, 24);
}

/** 只保留可读的中文二字词，用于 LIKE 检索条件。 */
function likeTerms(query) {
  const han = String(query || '').replace(/[^\u4e00-\u9fff]/g, '');
  const bigrams = [];
  for (let i = 0; i + 1 < han.length; i++) bigrams.push(han.slice(i, i + 2));
  const words = (String(query || '').match(/[A-Za-z0-9_]{2,}/g) || []).map((w) => w.toLowerCase());
  return [...new Set([...bigrams, ...words])].slice(0, 6);
}

const keep = (n, at = nowMs()) => {
  const base = n.last_recall ?? n.created_at;
  const stab = Math.max(1, Number(n.stability) || 30);
  return Math.exp(-(at - base) / (stab * DAY));
};

// ---- 写前查重（惊讶度）：太像的旧记忆并进旧的，不新开一条。 ----
// 照「惊讶度」的意思：新事跟旧记忆越不像才越值得单独记。
// 但字面相似会被「想接着他刚说的…往下想」这种模板句带高，
// 所以门槛卡得很高：光像不够，得整段几乎一样（或标题一字不差）才并，
// 宁可漏并，也不把「被说」和「想接」并成一条。
const MERGE_BIGRAM_MIN = 0.6; // 字面二字滑窗 Jaccard
const MERGE_LCS_MIN = 0.9;    // 顺序相似度（LCS 比）
const MERGE_MIN_LEN = 12;     // 太短的话（「事1 普通一条」）字面像纯属巧合，不并

function flatText(s) {
  return String(s ?? '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}

function bigramSet(s) {
  const set = new Set();
  for (let i = 0; i + 1 < s.length; i++) set.add(s.slice(i, i + 2));
  if (!set.size && s.length) set.add(s);
  return set;
}

function bigramJaccard(a, b) {
  const A = bigramSet(a);
  const B = bigramSet(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const x of A) if (B.has(x)) hit++;
  return hit / (A.size + B.size - hit);
}

function lcsRatio(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m || !n) return 0;
  let prev = new Array(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    const cur = new Array(n + 1).fill(0);
    for (let j = 1; j <= n; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return (2 * prev[n]) / (m + n);
}

/** 两条记忆像不像到该并成一条：同层，且标题（去标点）一样，或整段字面几乎一样。 */
export function looksLikeSameMemory(a, b) {
  if (!a || !b) return false;
  if (a.layer !== b.layer) return false;
  const ta = flatText(a.title);
  const tb = flatText(b.title);
  if (ta && ta === tb) return true;
  const xa = flatText(`${a.title} ${a.text ?? ''}`);
  const xb = flatText(`${b.title} ${b.text ?? ''}`);
  if (xa.length < MERGE_MIN_LEN || xb.length < MERGE_MIN_LEN) return false;
  return bigramJaccard(xa, xb) >= MERGE_BIGRAM_MIN && lcsRatio(xa, xb) >= MERGE_LCS_MIN;
}

/** 在同层的活记忆里找最像的一条（没有就 null）。 */
function findSameMemory(conn, probe) {
  const rows = conn.db.prepare(`SELECT id,layer,title,text FROM neuron WHERE archived=0 AND layer=?`).all(probe.layer);
  for (const r of rows) if (looksLikeSameMemory(probe, r)) return r;
  return null;
}

/**
 * 情绪复燃：想起带情绪的记忆时，当下的心情被带动一点。
 * 只取排前面的几条、只认 |affect| >= 0.2 的条目，避免一条旧事把心情带跑。
 */
export function rekindle(conn, hits, opt = {}) {
  if (opt.rekindle === false) return 0;
  const gain = opt.gain ?? 0.15;
  // 只认排最前的那一条带情绪的：想起一件事，情绪由那件事决定，不取平均
  const best = hits.slice(0, 5).find((h) => {
    const v = Number(h.affect);
    return Number.isFinite(v) && Math.abs(v) >= 0.2;
  });
  if (!best) return 0;
  const weight = Math.min(1, Math.max(0.2, Number(best.score) || 0.5));
  const delta = Number(best.affect) * gain * weight;
  try {
    // 0.44.0：想起旧事把心情带起来，也记一笔来由（想起的是哪条、多久散：3 小时）
    bump(conn, { mood: delta }, opt.at ?? nowMs(), {
      source: 'recall', kind: '回忆', trigger: String(best.title ?? '').slice(0, 60), subject: WHO.user,
      ttlHours: ttlFor({ source: 'recall' }), refId: best.id ?? best.neuronId ?? null,
    });
  } catch { /* 状态层坏了不影响召回 */ }
  return Number(delta.toFixed(3));
}

/** 写一条神经元。layer: fact|episode|knowledge|bond|contextual */
export function remember(conn, n) {
  const { db, fts } = conn;
  const at = n.created_at ?? nowMs();
  // 没给层就自己判：全塞流水层会让晚上的整理没东西可用
  const layer = LAYERS.includes(n.layer) ? n.layer : guessLayer(n).layer;
  // 自我层（特质）：同一句判断再被看见一次，不新建神经元——次数 +1、更牢、关键词并进去，
  // 「我是什么样的人」是一条会变长的线，不是一堆重复。
  if (layer === 'self') {
    const ex = db.prepare(`SELECT id,keywords,stability,importance FROM neuron WHERE layer='self' AND title=? AND archived=0`).get(n.title);
    if (ex) {
      let oldKw = [];
      try { oldKw = JSON.parse(ex.keywords ?? '[]'); } catch { oldKw = []; }
      const kwNew = n.keywords ?? keywordsOf(`${n.title} ${n.text}`);
      const merged = [...new Set([...(Array.isArray(oldKw) ? oldKw : []), ...kwNew])].slice(0, 24);
      db.prepare(`UPDATE neuron SET times=times+1, stability=?, importance=?, keywords=?, last_recall=?, recalls=recalls+1 WHERE id=?`)
        .run(Math.max(Number(ex.stability) || 0, Number(n.stability ?? 90)), Math.max(Number(ex.importance) || 0, Number(n.importance ?? 0.85)), JSON.stringify(merged), at, ex.id);
      autoLink(conn, Number(ex.id), merged);
      return Number(ex.id);
    }
  }
  // 惊讶度（写前查重）：跟旧记忆太像 → 并进旧的：次数 +1、稳定度/重要度取大、关键词并集。
  // 不新开一条，也不改旧条目的正文（旧的那条才是先来的）。
  const same = findSameMemory(conn, { layer, title: n.title ?? '', text: n.text ?? '' });
  if (same) {
    const old = db.prepare(`SELECT * FROM neuron WHERE id=?`).get(same.id);
    let oldKw = [];
    try { oldKw = JSON.parse(old.keywords ?? '[]'); } catch { oldKw = []; }
    const kwNew = n.keywords ?? keywordsOf(`${n.title} ${n.text}`);
    const merged = [...new Set([...(Array.isArray(oldKw) ? oldKw : []), ...kwNew])].slice(0, 24);
    db.prepare(`UPDATE neuron SET times=times+1, stability=?, importance=?, keywords=?, last_recall=?, recalls=recalls+1, dormant=0 WHERE id=?`)
      .run(
        Math.max(Number(old.stability) || 0, Number(n.stability ?? 0)),
        Math.max(Number(old.importance) || 0, Number(n.importance ?? 0)),
        JSON.stringify(merged),
        at,
        same.id,
      );
    autoLink(conn, Number(same.id), merged);
    return Number(same.id);
  }
  const info = db
    .prepare(
      `INSERT INTO neuron (layer,title,text,gist,keywords,source,session_id,created_at,importance,stability,affect,weight,why,conf,times)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      layer,
      n.title,
      n.text,
      n.gist ?? null,
      JSON.stringify(n.keywords ? n.keywords : keywordsOf(`${n.title} ${n.text}`)),
      n.source ?? 'self',
      n.session_id ?? null,
      at,
      n.importance ?? 0.5,
      n.stability ?? (layer === 'fact' || layer === 'knowledge' ? 365 : 30),
      Number.isFinite(n.affect) ? Math.max(-1, Math.min(1, Number(n.affect))) : null,
      n.weight != null ? Number(n.weight) : tierForImportance(n.importance ?? 0.5),
      n.why ?? null,
      Number.isFinite(Number(n.conf)) ? Number(n.conf) : null,
      n.times ?? 1,
    );
  const id = Number(info.lastInsertRowid);
  const kw = n.keywords ?? keywordsOf(`${n.title} ${n.text}`);
  autoLink(conn, id, kw);
  if (fts) {
    try {
      db.prepare('INSERT INTO neuron_fts (rowid,title,text,keywords) VALUES (?,?,?,?)').run(id, n.title, n.text, n.keywords ? JSON.stringify(n.keywords) : '');
    } catch { /* 索引失败不影响主表 */ }
  }
  if (n.episode) episode(conn, id, n.episode);
  if (n.link_to?.length) for (const other of n.link_to) link(conn, id, other, { tentative: true });
  if (n.impression) upsertImpression(conn, n.impression);
  // 语义向量：后台补，不阻塞写入；写歪了也不影响主表
  if (!embedDisabled()) {
    embedOne(`${n.title}\n${n.text}`, 'doc')
      .then((vec) => {
        if (vec) conn.db.prepare(`UPDATE neuron SET embed=? WHERE id=?`).run(toBlob(vec), id);
      })
      .catch(() => {});
  }
  return id;
}

/** 收一段经历：五段式（时间由库补，场景/发生了什么/我当时怎么想/事后判断）。 */
export function episode(conn, neuronId, e) {
  return Number(
    conn.db
      .prepare(`INSERT INTO episode (neuron_id,day,scene,what,thought,verdict) VALUES (?,?,?,?,?,?)`)
      .run(neuronId, e.day ?? dayOf(nowMs()), e.scene ?? null, e.what, e.thought ?? null, e.verdict ?? null).lastInsertRowid,
  );
}

/** 印象 / 关系 / 挂念：同主体同判断只累加次数，不新建行。 */
export function upsertImpression(conn, im) {
  const { db } = conn;
  const at = dayOf(nowMs());
  const row = db.prepare(`SELECT id,times FROM impression WHERE subject=? AND kind=? AND judgment=?`).get(im.subject, im.kind ?? 'impression', im.judgment);
  if (row) {
    db.prepare(`UPDATE impression SET times=times+1, last_seen=?, open=? WHERE id=?`).run(at, im.open ?? 1, row.id);
    return row.id;
  }
  return Number(
    db
      .prepare(`INSERT INTO impression (subject,kind,judgment,times,first_seen,last_seen,evidence,open) VALUES (?,?,?,?,?,?,?,?)`)
      .run(im.subject, im.kind ?? 'impression', im.judgment, 1, at, at, im.evidence ?? null, im.open ?? 1).lastInsertRowid,
  );
}

/** 修一条隧道：越用越宽越短，接近上限收益递减。 */
export function link(conn, a, b, opt = {}) {
  const [x, y] = a < b ? [a, b] : [b, a];
  if (x === y) return null;
  const { db } = conn;
  const at = nowMs();
  const row = db.prepare(`SELECT width,length,uses FROM tunnel WHERE a=? AND b=?`).get(x, y);
  if (row) {
    const uses = row.uses + 1;
    const width = Math.min(10, row.width + 0.6 * (1 - row.width / 10));
    const length = Math.max(1, row.length - 0.5 * (1 - row.length / 1) * 0.4);
    db.prepare(`UPDATE tunnel SET width=?,length=?,uses=?,last_used=?,dormant=0 WHERE a=? AND b=?`).run(width, length, uses, at, x, y);
    return { a: x, b: y, width, length, uses };
  }
  db.prepare(`INSERT INTO tunnel (a,b,width,length,uses,born_at,last_used,tentative) VALUES (?,?,?,?,?,?,?,?)`).run(
    x, y, opt.width ?? 1, opt.length ?? 6, 1, at, at, opt.tentative ? 1 : 0,
  );
  return { a: x, b: y, width: opt.width ?? 1, length: opt.length ?? 6, uses: 1 };
}

/**
 * 自动长出隧道：新神经元与库里共享关键词的老神经元连线（照虚穹枢「相似的聚成一团」）。
 * 重叠越多，隧道越宽；只连最像的几条，避免一写入就连成毛球。
 */
export function autoLink(conn, id, keywords, opt = {}) {
  const { db } = conn;
  const kw = (keywords ?? []).filter((k) => typeof k === 'string' && k.length >= 2);
  if (!kw.length) return [];
  const max = opt.max ?? 3;
  const where = kw.map(() => `keywords LIKE ?`).join(' OR ');
  const rows = db
    .prepare(`SELECT id,keywords FROM neuron WHERE id<>? AND archived=0 AND dormant=0 AND (${where}) LIMIT 60`)
    .all(id, ...kw.map((k) => `%${k}%`));
  const scored = [];
  for (const r of rows) {
    let theirs = [];
    try { theirs = JSON.parse(r.keywords ?? '[]'); } catch { theirs = []; }
    const set = new Set(theirs);
    const overlap = kw.filter((k) => set.has(k)).length;
    if (overlap >= 2) scored.push({ id: Number(r.id), overlap });
  }
  scored.sort((a, b) => b.overlap - a.overlap);
  const made = [];
  for (const s of scored.slice(0, max)) {
    const width = Math.min(6, 1 + s.overlap);
    const t = link(conn, id, s.id, { tentative: true, width, length: Math.max(2, 8 - s.overlap) });
    if (t) made.push({ ...t, overlap: s.overlap });
  }
  return made;
}

/**
 * 激活扩散：拿命中的神经元，沿隧道再想起一层邻居（人想起一件事会顺带想起相关的）。
 * 只读，不改库；被真正用到的强化由 reinforce 负责。
 */
export function spread(conn, seeds, opt = {}) {
  const { db } = conn;
  if (!seeds?.length) return [];
  const ids = seeds.map((s) => s.id);
  const ph = ids.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT a,b,width,length,tentative,dormant FROM tunnel WHERE dormant=0 AND (a IN (${ph}) OR b IN (${ph}))`)
    .all(...ids, ...ids);
  const bySeed = new Map();
  for (const t of rows) {
    const a = Number(t.a), b = Number(t.b);
    if (ids.includes(a)) bySeed.set(a, [...(bySeed.get(a) ?? []), { other: b, t }]);
    if (ids.includes(b)) bySeed.set(b, [...(bySeed.get(b) ?? []), { other: a, t }]);
  }
  const seedScore = new Map(seeds.map((s) => [s.id, s.score]));
  const gain = new Map();
  for (const [sid, list] of bySeed) {
    const base = seedScore.get(sid) ?? 0;
    for (const { other, t } of list) {
      if (seedScore.has(other)) continue;
      const width = Math.max(0.5, Number(t.width) || 1);
      const length = Math.max(1, Number(t.length) || 6);
      const damp = opt.damp ?? 0.35;
      const add = base * damp * (width / 10) * (3 / (3 + length)) * (t.tentative ? 0.7 : 1);
      gain.set(other, (gain.get(other) ?? 0) + add);
    }
  }
  if (!gain.size) return [];
  const want = [...gain.keys()];
  const ph2 = want.map(() => '?').join(',');
  const found = db.prepare(`SELECT * FROM neuron WHERE archived=0 AND id IN (${ph2})`).all(...want);
  return found.map((n) => {
    const s = gain.get(Number(n.id)) ?? 0;
    return { ...n, score: Number(s.toFixed(4)), keep: Number(keep(n).toFixed(4)), via: 'tunnel' };
  });
}

/**
 * 读记忆：返回带分数的候选（不写库）。
 * 有向量时：关联*0.45 + 保持度*0.18 + 重要度*0.07 + 语义*0.30；没向量时退回
 * 关联*0.6 + 保持度*0.3 + 重要度*0.1。
 * 语义是「按意思找」：词面不重合但意思近的也能捞出来（bge-small-zh-v1.5，本机 8098）。
 */
export async function recall(conn, query, opt = {}) {
  const { db, fts } = conn;
  const limit = opt.limit ?? 8;
  const layers = opt.layers?.length ? opt.layers : null;
  const rows = [];
  const terms = likeTerms(query);
  // 0.32.0：心里悬着的事会带着想起什么——把跟牵挂沾边的记忆也拉进候选，打分时再偏一点
  const ct = opt.care === false ? [] : careTerms(conn);

  if (ct.length) {
    const cond = ct.map(() => '(title LIKE ? OR text LIKE ? OR keywords LIKE ?)').join(' OR ');
    const args = []; for (const t of ct) args.push(`%${t}%`, `%${t}%`, `%${t}%`);
    try { rows.push(...db.prepare(`SELECT * FROM neuron WHERE archived=0 AND (${cond}) LIMIT 40`).all(...args)); } catch { /* 牵挂偏置坏了不影响检索 */ }
  }
  if (terms.length) {
    const where = layers ? `AND layer IN (${layers.map(() => '?').join(',')})` : '';
    const cond = terms.map(() => '(title LIKE ? OR text LIKE ? OR keywords LIKE ?)').join(' OR ');
    const args = []; for (const t of terms) args.push(`%${t}%`, `%${t}%`, `%${t}%`);
    if (layers) args.push(...layers);
    const sql = `SELECT * FROM neuron WHERE archived=0 ${where} AND (${cond}) LIMIT 80`;
    rows.push(...db.prepare(sql).all(...args));
  }
  if (fts && opt.fts !== false) {
    try {
      const q = String(query).replace(/["*]/g, ' ').trim();
      const hit = db.prepare(`SELECT n.* FROM neuron_fts f JOIN neuron n ON n.id=f.rowid WHERE neuron_fts MATCH ? LIMIT 40`).all(q.split(/\s+/).filter(Boolean).map((w) => `"${w}"`).join(' OR '));
      rows.push(...hit);
    } catch { /* 查询语法不合法时忽略 */ }
  }
  if (!rows.length) {
    const sql = layers
      ? `SELECT * FROM neuron WHERE archived=0 AND dormant=0 AND layer IN (${layers.map(() => '?').join(',')}) ORDER BY importance DESC, created_at DESC LIMIT 40`
      : `SELECT * FROM neuron WHERE archived=0 AND dormant=0 ORDER BY importance DESC, created_at DESC LIMIT 40`;
    rows.push(...(layers ? db.prepare(sql).all(...layers) : db.prepare(sql).all()));
  }

  // ---- 语义层：把「意思近、字面不重合」的也捞进候选 ----
  const qvec = opt.embed === false || embedDisabled() ? null : await embedOne(String(query || ''), 'query');
  const vecOf = new Map();
  if (qvec) {
    try {
      const pool = db.prepare(`SELECT id,embed FROM neuron WHERE archived=0 AND embed IS NOT NULL LIMIT 4000`).all();
      const have = new Set(rows.map((r) => Number(r.id)));
      const sims = [];
      for (const p of pool) {
        const v = fromBlob(p.embed);
        if (!v || v.length !== qvec.length) continue;
        const c = cosine(qvec, v);
        vecOf.set(Number(p.id), c);
        if (!have.has(Number(p.id)) && c >= 0.35) sims.push({ id: Number(p.id), cos: c });
      }
      sims.sort((a, b) => b.cos - a.cos);
      const ids = sims.slice(0, 12).map((s) => s.id);
      if (ids.length) {
        const ph = ids.map(() => '?').join(',');
        rows.push(...db.prepare(`SELECT * FROM neuron WHERE archived=0 AND id IN (${ph})`).all(...ids));
      }
    } catch { /* 向量层坏了不影响词面检索 */ }
  }

  const seen = new Map();
  for (const n of rows) {
    if (seen.has(n.id)) continue;
    const text = `${n.title} ${n.text}`.toLowerCase();
    const hits = terms.filter((t) => text.includes(t.toLowerCase())).length;
    const related = terms.length ? hits / terms.length : 0;
    const kp = keep(n);
    const imp = n.importance ?? 0.5;
    // 星图权重：三档 0.1/0.7/1.0，只影响「多容易被想起」，不做硬门槛
    const wt = Number(n.weight ?? 0.7);
    const careHits = ct.length ? ct.filter((t) => text.includes(t)).length : 0;
    const careB = careHits ? Math.min(0.12, 0.04 * careHits) : 0;
    let score;
    if (qvec) {
      const c = vecOf.get(Number(n.id)) ?? 0;
      const semN = Math.min(1, Math.max(0, (c - 0.25) / 0.5));
      score = related * 0.45 + kp * 0.18 + imp * 0.07 + semN * 0.3 + wt * 0.06 + careB;
    } else {
      score = related * 0.6 + kp * 0.3 + imp * 0.1 + wt * 0.06 + careB;
    }
    seen.set(n.id, { ...n, score: Number(score.toFixed(4)), keep: Number(kp.toFixed(4)), weight: wt, cos: Number((vecOf.get(Number(n.id)) ?? 0).toFixed(3)), care: Number(careB.toFixed(3)) });
  }
  const ranked = [...seen.values()].sort((p, q) => q.score - p.score);
  const delta = rekindle(conn, ranked, { rekindle: opt.rekindle, gain: opt.rekindleGain });
  const spreadOn = opt.spread !== false && (opt.spreadLimit ?? 3) > 0;
  if (spreadOn && ranked.length) {
    const seeds = ranked.slice(0, Math.min(6, ranked.length));
    for (const n of spread(conn, seeds, { damp: opt.damp })) {
      if (seen.has(n.id)) continue;
      seen.set(n.id, n);
    }
  }
  const out = [...seen.values()].sort((p, q) => q.score - p.score).slice(0, limit);
  out.rekindle = delta;
  return out;
}

/** 给缺向量的老记忆补向量（一次一片，失败静默）。返回补上的条数。 */
export async function backfillEmbeds(conn, opt = {}) {
  if (embedDisabled()) return 0;
  const batch = opt.batch ?? 20;
  const rows = conn.db.prepare(`SELECT id,title,text FROM neuron WHERE embed IS NULL LIMIT ?`).all(batch);
  if (!rows.length) return 0;
  let done = 0;
  for (const r of rows) {
    const vec = await embedOne(`${r.title}\n${r.text}`, 'doc');
    if (!vec) break;
    conn.db.prepare(`UPDATE neuron SET embed=? WHERE id=?`).run(toBlob(vec), r.id);
    done++;
  }
  return done;
}

/** 被想起一次：间隔重复——间隔越长，记得越牢；上限 365 天。 */
export function reinforce(conn, id) {
  const { db } = conn;
  const n = db.prepare(`SELECT * FROM neuron WHERE id=?`).get(id);
  if (!n) return null;
  const at = nowMs();
  const gap = Math.max(1, (at - (n.last_recall ?? n.created_at)) / DAY);
  const stability = Math.min(365, Math.max(1, n.stability) * (1 + Math.min(1.5, gap / 10)));
  db.prepare(`UPDATE neuron SET recalls=recalls+1,last_recall=?,stability=?,dormant=0 WHERE id=?`).run(at, Number(stability.toFixed(2)), id);
  const tunnel = db.prepare(`SELECT b AS other FROM tunnel WHERE a=? UNION SELECT a AS other FROM tunnel WHERE b=?`).all(id, id);
  for (const t of tunnel) db.prepare(`UPDATE tunnel SET uses=uses+1,last_used=?,dormant=0 WHERE (a=? AND b=?) OR (a=? AND b=?)`).run(at, id, t.other, t.other, id);
  // 升档要「隔天再想起」：第一次想起只记下不升；同一天再想起也不升；
  // 上次想起是另一天，才往上提一档（受每天 10 条的限流，避免一热闹全涨）。
  const canPromote = n.last_recall != null && dayOf(n.last_recall) !== dayOf(at);
  const w = canPromote ? bumpWeight(conn, id, +1, { now: at }) : { changed: false };
  return {
    id,
    stability: Number(stability.toFixed(2)),
    recalls: n.recalls + 1,
    weight: w.changed ? w.to : Number(n.weight ?? 0.7),
    weightCapped: !!w.capped,
    promoted: !!w.changed,
  };
}

/**
 * 老化：按小时推进一次（幂等：以 state.last_age_at 为界，重复调用不会重复扣）。
 * 规则（照虚穹枢）：隧道久不用变窄；神经元久不想变模糊（降阶）；模糊到底但仍重要的沉到归档。
 */
export function age(conn, opt = {}) {
  const { db } = conn;
  const at = opt.now ?? nowMs();
  const last = Number(db.prepare(`SELECT v FROM state WHERE k='last_age_at'`).get()?.v ?? 0);
  if (!last) {
    // 第一次跑只记时间，不扣任何东西
    db.prepare(`INSERT INTO state (k,v,at) VALUES ('last_age_at',?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(String(at), at);
    return { firstRun: true, at };
  }
  const hours = opt.hours ?? Math.max(1, (at - last) / 3600e3);
  if (hours < (opt.minHours ?? 1)) return { skipped: true, hours: Number(hours.toFixed(2)) };

  // 隧道：闲置越久越窄；窄到 <0.3 沉眠
  const tunnels = db.prepare(`SELECT a,b,width,last_used FROM tunnel WHERE dormant=0`).all();
  let narrowed = 0, tunnelDormant = 0;
  for (const t of tunnels) {
    const idleH = (at - (t.last_used ?? at)) / 3600e3;
    const width = t.width * Math.exp(-(hours / 24) / Math.max(2, 6 + t.width));
    const d = width < 0.3 ? 1 : 0;
    db.prepare(`UPDATE tunnel SET width=?, dormant=? WHERE a=? AND b=?`).run(Number(width.toFixed(3)), d, t.a, t.b);
    narrowed++; if (d) tunnelDormant++;
  }

  // 静默底线：1.0 档先补保底（stability ≥30、不沉）；衰减再狠也不低于 15%
  const floor = enforceQuietFloor(conn, { now: at });

  // 神经元：久不想 → 降阶（stability 收缩），stability<1 且重要度<0.6 且 30 天没想起 → 沉眠
  // 静默底线：权重 1.0 的条目永不自动沉眠、也不按指数掉
  const neurons = db.prepare(`SELECT id,stability,importance,weight,last_recall,created_at,dormant FROM neuron WHERE archived=0`).all();
  let dimmed = 0, dormant = 0, pinned = 0;
  for (const n of neurons) {
    if (n.dormant) continue;
    if (Number(n.weight ?? 0.7) >= 1.0) { pinned++; continue; }
    const stability = Math.max(0.5, n.stability * Math.exp(-(hours / 24) / (n.stability * 30)));
    const idleD = (at - (n.last_recall ?? n.created_at)) / DAY;
    const goDormant = stability < 1 && n.importance < 0.6 && idleD > 30 ? 1 : 0;
    db.prepare(`UPDATE neuron SET stability=?, dormant=? WHERE id=?`).run(Number(stability.toFixed(3)), goDormant, n.id);
    if (goDormant) dormant++; else dimmed++;
  }

  db.prepare(`INSERT INTO state (k,v,at) VALUES ('last_age_at',?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(String(at), at);
  return { hours: Number(hours.toFixed(2)), tunnels: tunnels.length, narrowed, tunnelDormant, neurons: neurons.length, dimmed, dormant, pinned, floor };
}

/** 睡前巩固草稿：把某天未整理的经历/情境整理成候选（M1 只出结构，判断留给人写）。 */
export function consolidateDraft(conn, day = dayOf(nowMs())) {
  const { db } = conn;
  // 按本地日算边界：以前用 T00:00:00Z，东八区凌晨 0-8 点会算到前一天。
  const dayStart = new Date(`${day}T00:00:00`).getTime();
  const dayEnd = dayStart + DAY;
  const eps = db
    .prepare(
      `SELECT n.id,n.title,n.text,n.layer,n.importance,e.scene,e.what,e.thought,e.verdict
       FROM episode e JOIN neuron n ON n.id=e.neuron_id WHERE e.day=? ORDER BY n.created_at`,
    )
    .all(day);
  // 以前只收 fact/knowledge/bond，结果我日常全写成 contextual，每晚整理永远是 0 条（2026-12-14 实测）。
  // 现在把 contextual 也收进来：待审( pending=1 )的不重复喂，按重要度取前 80 条，免得一天流水淹掉。
  const fresh = db
    .prepare(
      `SELECT MIN(id) id, layer, title, MIN(text) text, MAX(importance) importance, MAX(affect) affect, COUNT(*) n
       FROM neuron
       WHERE archived=0 AND pending=0 AND created_at BETWEEN ? AND ?
         AND layer IN ('fact','knowledge','bond','contextual')
       GROUP BY layer, title
       ORDER BY importance DESC, MIN(created_at) ASC LIMIT 80`,
    )
    .all(dayStart, dayEnd);
  const imps = db.prepare(`SELECT subject,kind,judgment,times FROM impression WHERE last_seen=?`).all(day);
  return { day, episodes: eps, fresh, impressions: imps, prompt: draftPrompt(eps, fresh, imps) };
}

function draftPrompt(episodes, fresh, impressions) {
  const lines = ['你是记忆编辑。下面是今天发生的事。请只做整理，不评价人，不编造。', ''];
  if (episodes.length) {
    lines.push('## 今天的经历（五段式）');
    for (const e of episodes) lines.push(`- 场景：${e.scene ?? '—'}｜发生：${e.what}｜我当时想：${e.thought ?? '—'}｜判断：${e.verdict ?? '—'}`);
    lines.push('');
  }
  if (fresh.length) {
    lines.push('## 今天记下的事实/知识');
    for (const f of fresh) lines.push(`- [${f.layer}] ${f.title}${f.n > 1 ? `（×${f.n}）` : ''}: ${f.text}`);
    lines.push('');
  }
  if (impressions.length) {
    lines.push('## 今天形成的印象');
    for (const i of impressions) lines.push(`- ${i.subject}（${i.kind}）：${i.judgment}（${i.times} 次）`);
    lines.push('');
  }
  lines.push('输出 JSON：{"neurons":[{"layer":"fact|knowledge|bond|contextual","title":"","text":"","importance":0.5,"affect":0}],"traits":[{"statement":"","evidence":""}],"views":[{"topic":"","claim":"","stand":"guess|think","why":""}],"impressions":[{"subject":"","kind":"impression|bond|thread","judgment":""}],"threads":[{"topic":"","why":""}],"state":{"mood":0,"energy":0.6,"focus":0.6,"wants":[""]}}');
  lines.push('要求：一条只讲一件事；不写形容词堆砌；没有内容就返回空数组。');
  lines.push('最多 8 条 neurons，每条 text 不超过 120 字；宁可少写，不要截断。');
  lines.push('neurons 的 affect 是这条记忆带的那点情绪：-1 很难受，0 中性，1 很高兴；大多数该是 0，只给真有情绪的那几条标。');
  lines.push('traits 只写「我这个人是什么样的」那种多次出现的判断（例如我遇事先算成本、我答应的事会做完），最多 2 条，statement 一句、evidence 一次具体来源；没有就空数组。它们先落成待审，我审过才算，不要写情绪词。');
  lines.push('views 只写「今天我自己表过态的那句看法」——我对他或对事怎么看，第一人称一句话（claim≤60 字，topic 短题）；stand 只能 guess 或 think（不能替我认下）；why 写一句依据或来由；最多 2 条，没有就空数组。它们先当候选，我审过才算看法。');
  lines.push('state 是「今晚过后我的状态」：mood 情绪 -1~1（低落→高兴）、energy 精力 0~1、focus 专注 0~1、wants 是接下来想做的 1~2 件事（没有就空数组）；判断克制，别把一天的事都算成情绪波动。');
  return lines.join('\n');
}

export function stats(conn) {
  const { db } = conn;
  const q = (sql, ...a) => Number(db.prepare(sql).get(...a)?.c ?? 0);
  return {
    neurons: q(`SELECT COUNT(*) c FROM neuron`),
    lively: q(`SELECT COUNT(*) c FROM neuron WHERE archived=0 AND pending=0`),
    byLayer: Object.fromEntries(
      db.prepare(`SELECT layer,COUNT(*) c FROM neuron WHERE archived=0 GROUP BY layer`).all().map((r) => [r.layer, Number(r.c)]),
    ),
    dormant: q(`SELECT COUNT(*) c FROM neuron WHERE dormant=1`),
    archived: q(`SELECT COUNT(*) c FROM neuron WHERE archived=1`),
    tunnels: q(`SELECT COUNT(*) c FROM tunnel`),
    tunnelsDormant: q(`SELECT COUNT(*) c FROM tunnel WHERE dormant=1`),
    episodes: q(`SELECT COUNT(*) c FROM episode`),
    impressions: q(`SELECT COUNT(*) c FROM impression`),
    pending: q(`SELECT COUNT(*) c FROM neuron WHERE pending=1`),
  };
}

/**
 * 把「同一个念头重复写了很多条」的情况收掉：同题目只留最早那条，其余归档。
 * 冲动层原来每十分钟会写一条，一天能攒出十几条一模一样的（2026-12-14 实测 22 条）。
 * @returns {{groups:number, archived:Array<{title:string, keep:number, drop:number[]}>}}
 */
export function collapseDuplicates(conn, opt = {}) {
  const apply = opt.apply === true;
  const minGroup = Number(opt.minGroup ?? 2);
  const rows = conn.db
    .prepare(`SELECT id,title,layer,created_at FROM neuron WHERE archived=0 AND title IS NOT NULL AND title<>'' ORDER BY created_at ASC, id ASC`)
    .all();
  const byTitle = new Map();
  for (const r of rows) {
    const key = `${r.layer}\u0000${r.title}`;
    if (!byTitle.has(key)) byTitle.set(key, []);
    byTitle.get(key).push(r);
  }
  const groups = [];
  const archived = [];
  for (const list of byTitle.values()) {
    if (list.length < minGroup) continue;
    const [keep, ...drop] = list;
    groups.push({ title: keep.title, keep: keep.id, drop: drop.map((d) => d.id) });
    archived.push(...drop.map((d) => d.id));
  }
  if (apply && archived.length) {
    const up = conn.db.prepare(`UPDATE neuron SET archived=1, dormant=1 WHERE id=?`);
    for (const id of archived) up.run(id);
  }
  return { groups: groups.length, archived };
}

export function statsSummary(conn) {
  return stats(conn);
}

/**
 * 沉眠清单：以前想起来过、现在快要想不起来的那些（stability 掉到 1 以下、很久没被想起）。
 * 不是删除——只是排在召回后面；想留的话用 reinforce() 拨回来。
 */
export function dormantList(conn, opt = {}) {
  const limit = Number(opt.limit ?? 20);
  const minDays = Number(opt.minDays ?? 30);
  const now = Date.now();
  const rows = conn.db
    .prepare(
      `SELECT id,layer,title,stability,importance,last_recall,created_at FROM neuron
       WHERE archived=0 AND dormant=1 ORDER BY stability ASC, importance DESC LIMIT ?`,
    )
    .all(limit);
  return rows.map((r) => {
    const last = Number(r.last_recall ?? r.created_at ?? now);
    const days = Math.max(0, Math.round((now - last) / DAY));
    return { id: r.id, layer: r.layer, title: r.title, stability: Number(r.stability), days, stale: days >= minDays };
  });
}
