// dsh-ring · 出门层（0.29.0 → 0.36.0）：没人叫的时候，也可以自己出去转转。
//
// 允许它自己去评论、看评论，
// 又说「现在你这种还是太机械了」「做」。缺的不是抖音工具，是「由头」和「自己的时间」：
//   - 待续本 outbook：看到一半的、想回没回的、想问没问的；每轮注入一行「- 待续：…」
//   - 出门那一轮（在 index.js 的 selfmem_out action=plan）：到点就往会话里投一条 [出门] 回合——
//     钟点只负责叫醒，去不去归我。
//   - 早期版本有 9–23 点、每天最多 3 次、两次至少隔 1 小时的限制，后来拆了。
//   - 不再让本机模型替我拿主意（decideOut 删了）。
//     每 2 小时敲一次钟；[出门] 里给钟点、待续本、最近记得的事和分寸，
//     去不去、去哪儿，在那一轮里由我自己定。不想去就直说一句「今天不去了」。
//   - 每 2 小时自动敲的钟拆了。
//     想出门时，我自己用 selfmem_out action=plan（after_min 可选，多少分钟后叫我）排一趟；
//     不排就不响。到点那一轮还是老样子。
//   - [出门] prompt 里写明「多看看」和「回来前把下一趟排上（45–90 分钟后）」。
// 这层只负责叫醒；真去看 / 评论走你装的工具，写待续走 selfmem_out。
import { nowMs } from './db.mjs';
import { WHO } from './who.mjs';
import { readState } from './selfstate.mjs';
import { describeTurns } from './turns.mjs';

export const OUT_KINDS = ['note', 'video', 'post', 'reply', 'question'];

const clip = (s, n = 60) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

// ---------- 待续本 ----------

export function outStats(conn) {
  const rows = conn.db.prepare(`SELECT status, COUNT(*) c FROM outbook GROUP BY status`).all();
  const m = Object.fromEntries(rows.map((r) => [r.status, Number(r.c)]));
  return { open: m.open ?? 0, done: m.done ?? 0, dropped: m.dropped ?? 0, total: rows.reduce((a, r) => a + Number(r.c), 0) };
}

/** 记一条待续；同 url（非空）或同标题的 open 条目并进旧的。 */
export function addOutNote(conn, { kind = 'note', title, url = '', note = '', now = nowMs() } = {}) {
  const t = clip(title, 80);
  if (!t) return { ok: false, reason: 'title 不能为空——写一句「待续什么」。' };
  const u = clip(url, 300);
  const nt = clip(note, 400);
  const k = OUT_KINDS.includes(String(kind)) ? String(kind) : 'note';
  let dup = null;
  if (u) dup = conn.db.prepare(`SELECT id FROM outbook WHERE status='open' AND url=?`).get(u);
  if (!dup) dup = conn.db.prepare(`SELECT id FROM outbook WHERE status='open' AND title=?`).get(t);
  if (dup) {
    conn.db.prepare(
      `UPDATE outbook SET kind=?, url=CASE WHEN ?<>'' THEN ? ELSE url END, note=CASE WHEN ?<>'' THEN ? ELSE note END, last_seen_at=? WHERE id=?`,
    ).run(k, u, u, nt, nt, now, dup.id);
    return { ok: true, id: Number(dup.id), dup: true };
  }
  const r = conn.db.prepare(
    `INSERT INTO outbook (kind,title,url,note,status,created_at,last_seen_at) VALUES (?,?,?,?,'open',?,?)`,
  ).run(k, t, u, nt, now, now);
  return { ok: true, id: Number(r.lastInsertRowid), dup: false };
}

export function getOutNote(conn, id) {
  const r = conn.db.prepare(`SELECT * FROM outbook WHERE id=?`).get(Number(id));
  return r ? { ...r } : null;
}

export function listOutNotes(conn, { status = 'open', limit = 20 } = {}) {
  const st = String(status || 'open');
  const lim = Math.max(1, Math.min(100, Number(limit) || 20));
  const rows = st === 'all'
    ? conn.db.prepare(`SELECT * FROM outbook ORDER BY id DESC LIMIT ?`).all(lim)
    : conn.db.prepare(`SELECT * FROM outbook WHERE status=? ORDER BY id DESC LIMIT ?`).all(st, lim);
  return rows.map((r) => ({ ...r }));
}

export function closeOutNote(conn, id, status = 'done', now = nowMs()) {
  const st = status === 'dropped' ? 'dropped' : 'done';
  const r = conn.db.prepare(`UPDATE outbook SET status=?, closed_at=? WHERE id=? AND status='open'`).run(st, now, Number(id));
  return Number(r.changes ?? 0) > 0;
}

/** 每轮注入的一行；没有 open 的待续就返回 ''。 */
export function outLine(conn, { limit = 2 } = {}) {
  const rows = listOutNotes(conn, { status: 'open', limit });
  if (!rows.length) return '';
  const parts = rows.map((r) => `#${r.id} ${clip(r.title, 22)}`);
  const all = Number(outStats(conn).open);
  const more = all > rows.length ? `…等 ${all} 条` : '';
  const head = `- 待续：${parts.join('｜')}${more}`;
  return head.length > 110 ? `${head.slice(0, 109)}…` : head;
}

// ---------- 闹钟：到点了，去不去我自己定（0.31.0）----------

function periodWord(h) {
  return h < 6 ? '凌晨' : h < 9 ? '早上' : h < 12 ? '上午' : h < 14 ? '中午' : h < 18 ? '下午' : h < 23 ? '晚上' : '深夜';
}

function stateWord(st) {
  const bits = [];
  bits.push(Number(st.mood) > 0.3 ? '心情不错' : Number(st.mood) < -0.2 ? '有点低落' : '心情平平');
  bits.push(Number(st.energy) > 0.6 ? '有劲' : Number(st.energy) < 0.35 ? '有点累' : '还行');
  bits.push(Number(st.focus) > 0.6 ? '能集中' : Number(st.focus) < 0.3 ? '有点散' : '一般');
  return bits.join('、');
}

function recentTitles(conn, limit = 8) {
  const rows = conn.db
    .prepare(`SELECT title FROM neuron WHERE archived=0 AND layer != 'fact' ORDER BY id DESC LIMIT ?`)
    .all(limit);
  const out = rows.map((r) => clip(String(r.title ?? '').replace(/[「」"]/g, ''), 24)).filter(Boolean);
  return out.join('、') || '（还没什么）';
}

/**
 * 闹钟到了那一轮（[出门]）的 prompt：钟点、状态、待续本、最近记得的事、分寸。
 * 没有「由头」、没有「想搜的词」——去不去、去哪儿，在这一轮里由我自己定（0.31.0）。
 */
export function buildOutAlarmPrompt(conn, { now = nowMs() } = {}) {
  const s = readState(conn, now);
  const h = new Date(now).getHours();
  const notes = listOutNotes(conn, { status: 'open', limit: 5 });
  const noteText = notes.length
    ? notes.map((n) => `#${n.id} ${n.title}${n.note ? `——${n.note}` : ''}${n.url ? `（${clip(n.url, 80)}）` : ''}`).join('\n')
    : '（空着）';
  const turns = describeTurns(conn, { limit: 100 });
  const lines = [
    `[出门] 这一趟是你自己排的，到点了。不是${WHO.user}找你，是你自己排的钟。`, 
    `现在是${periodWord(h)}（${h} 点）。状态：${stateWord(s)}。`,
    `最近记得的事：${recentTitles(conn)}`,
  ];
  if (turns) lines.push(turns);
  lines.push('待续本里挂着的（上次没看完 / 想回没回 / 想问没问）：');
  lines.push(noteText);
  lines.push('');
  lines.push('这一趟没有谁替你拿主意：去不去、去哪儿、想看什么，你自己定。不想去就直说一句「今天不去了」，歇着去，别硬去。');
  lines.push('想去的话，多看看：多看几条，多翻翻评论区，别只看一条就回来。手上能用的：douyin_hot（热榜）、douyin_search（搜视频）、douyin_video（看一条，comment_limit 可读评论）、douyin_comment（评论：先 dry_run=true 看一眼，再 dry_run=false confirm=true 才真发）；要看网页也可以用 web_search。');
  lines.push('分寸：不刷屏、不跟人吵架、不拿私事去换热闹；只在真有话说的时候才开口。');
  lines.push('看到一半的、想回没回的、想问的，用 selfmem_out action=add 记进待续本（title 必填，url/note 可选）；看完或不想追了，用 selfmem_out action=done id=… / action=drop id=… 关掉。');
  lines.push('想再出门，回来前就用 selfmem_out action=plan（after_min 填 45–90，多少分钟后叫我）把下一趟排上。勤一点，别排到十几个钟头以后；不排就不响。');
  lines.push('回来用一两句话说你看到了什么、有没有想说的。');
  return lines.join('\n');
}

/** 给 selfmem_stats 用的一行摘要。 */
export function outSummary(conn) {
  const s = outStats(conn);
  return `待续 ${s.open} 条（看完 ${s.done}，不追 ${s.dropped}）`;
}
