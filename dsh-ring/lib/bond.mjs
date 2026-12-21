// 关系层：亲疏一句 + 我们之间的梗；以及「印象改判」——旧判断不删，进 history。
// 灵枢管的是一条条结论，这里管的是「我和他之间现在是什么样」。
import { dayOf } from './db.mjs';

const KEY_CLOSENESS = 'bond_closeness';
const KEY_MEMES = 'bond_memes';
const MAX_MEMES = 12;

function getState(conn, k) {
  try {
    return conn.db.prepare('SELECT v FROM state WHERE k=?').get(k)?.v ?? null;
  } catch {
    return null;
  }
}

function setState(conn, k, v) {
  conn.db
    .prepare(`INSERT INTO state (k,v,at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`)
    .run(k, v, Date.now());
}

/** 亲疏一句话（现在是什么样）。 */
export function setCloseness(conn, text) {
  const t = String(text ?? '').trim().slice(0, 200);
  if (!t) return { ok: false, reason: '没给 closeness' };
  setState(conn, KEY_CLOSENESS, t);
  return { ok: true, closeness: t };
}

/** 我们之间的梗/共同经历：一条一句，去重，最多 12 条，新的在前。 */
export function addMeme(conn, text) {
  const t = String(text ?? '').trim().slice(0, 120);
  if (!t) return { ok: false, reason: '没给 meme' };
  const cur = readBond(conn).memes;
  if (cur.includes(t)) return { ok: true, added: false, memes: cur };
  const next = [t, ...cur].slice(0, MAX_MEMES);
  setState(conn, KEY_MEMES, JSON.stringify(next));
  return { ok: true, added: true, memes: next };
}

export function readBond(conn) {
  let memes = [];
  try {
    memes = JSON.parse(getState(conn, KEY_MEMES) || '[]');
    if (!Array.isArray(memes)) memes = [];
  } catch {
    memes = [];
  }
  return { closeness: getState(conn, KEY_CLOSENESS) || '', memes };
}

/** 注入块里那一行；什么都没有就返回空串（别占额度）。 */
export function describeBond(conn) {
  const { closeness, memes } = readBond(conn);
  if (!closeness && !memes.length) return '';
  const parts = [];
  if (closeness) parts.push(closeness);
  if (memes.length) parts.push(`我们之间：${memes.slice(0, 3).join('、')}`);
  return `- 关系：${parts.join('；')}`;
}

/**
 * 印象改判：把同一主体同一类里「开着的」旧判断收成历史，立一条新的。
 * 旧判断进 history（含起止日期与改判原因），不删——「我什么时候这么想过」也是记忆。
 * @returns {{ok:boolean, id?:number, replaced?:number, first?:string, reason?:string}}
 */
export function reviseImpression(conn, { subject, kind = 'impression', judgment, why = null } = {}) {
  const s = String(subject ?? '').trim();
  const j = String(judgment ?? '').trim();
  if (!s || !j) return { ok: false, reason: 'subject 和 judgment 都要给' };
  const at = dayOf(Date.now());
  const openRows = conn.db.prepare(`SELECT * FROM impression WHERE subject=? AND kind=? AND open=1`).all(s, kind);
  let first = at;
  let times = 1;
  let replaced = 0;
  const carry = [];
  for (const r of openRows) {
    if (r.first_seen && r.first_seen < first) first = r.first_seen;
    times = Math.max(times, Number(r.times) || 1);
    let hist = [];
    try { hist = JSON.parse(r.history || '[]'); } catch { hist = []; }
    if (!Array.isArray(hist)) hist = [];
    if (r.judgment === j) continue; // 同一条判断：只收口不记历史
    carry.push(...hist);
    hist.push({ judgment: r.judgment, times: Number(r.times) || 1, from: r.first_seen, until: at, why });
    carry.push({ judgment: r.judgment, times: Number(r.times) || 1, from: r.first_seen, until: at, why });
    conn.db.prepare(`UPDATE impression SET open=0, history=? WHERE id=?`).run(JSON.stringify(hist), r.id);
    replaced += 1;
  }
  const same = conn.db.prepare(`SELECT id FROM impression WHERE subject=? AND kind=? AND judgment=?`).get(s, kind, j);
  let id;
  if (same) {
    conn.db
      .prepare(`UPDATE impression SET open=1, last_seen=?, first_seen=?, times=?, evidence=? WHERE id=?`)
      .run(at, first, times, why ?? 'revise', same.id);
    id = same.id;
  } else {
    id = Number(
      conn.db
        .prepare(`INSERT INTO impression (subject,kind,judgment,times,first_seen,last_seen,evidence,open) VALUES (?,?,?,?,?,?,?,1)`)
        .run(s, kind, j, times, first, at, why ?? 'revise').lastInsertRowid,
    );
  }
  // 新的现行判断也带着「以前是怎么想的」，看历史时一处就够
  if (carry.length) conn.db.prepare(`UPDATE impression SET history=? WHERE id=?`).run(JSON.stringify(carry), id);
  return { ok: true, id, replaced, first };
}

/** 某个主体的判断沿革（新的在前）。 */
export function impressionHistory(conn, subject, kind = 'impression') {
  const rows = conn.db
    .prepare(`SELECT * FROM impression WHERE subject=? AND kind=? ORDER BY open DESC, last_seen DESC`)
    .all(subject, kind);
  return rows.map((r) => {
    let hist = [];
    try { hist = JSON.parse(r.history || '[]'); } catch { hist = []; }
    return {
      id: r.id,
      judgment: r.judgment,
      open: Number(r.open) === 1,
      times: Number(r.times),
      from: r.first_seen,
      until: r.last_seen,
      history: Array.isArray(hist) ? hist : [],
    };
  });
}
