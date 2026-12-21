// dsh-ring · 睡前抽取：一个 OpenAI 兼容的本地接口（SELFMEM_LLM，默认 127.0.0.1:8100）把当天经历整理成候选条目
// 写入一律 pending=1（照灵枢：先落纸、再审），审完才转正。
import { consolidateDraft, remember, upsertImpression, keywordsOf } from './mem.mjs';
import { dayOf } from './db.mjs';
import { setState } from './selfstate.mjs';
import { addView } from './view.mjs';

const ENDPOINT = process.env.SELFMEM_LLM ?? 'http://127.0.0.1:8100/v1/chat/completions';
const MODEL = process.env.SELFMEM_MODEL ?? 'Qwen4-35B-A3B-STQ-3.000bpw-16GB';

export async function ask(prompt, opt = {}) {
  const body = {
    model: MODEL,
    messages: [{ role: 'user', content: prompt }],
    temperature: opt.temperature ?? 0.2,
    max_tokens: opt.maxTokens ?? 1500,
    stream: false,
  };
  const r = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(opt.timeoutMs ?? 180000),
  });
  if (!r.ok) throw new Error(`LLM ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  return j.choices?.[0]?.message?.content ?? '';
}

/** 从模型输出里抠出第一个完整 JSON 对象（容忍 ```json 包裹、前后废话）。 */
export function parseJson(s) {
  const t = String(s).replace(/```(?:json)?/gi, '');
  const i = t.indexOf('{');
  if (i < 0) throw new Error('没有 JSON');
  let depth = 0, inStr = false, esc = false;
  for (let k = i; k < t.length; k++) {
    const ch = t[k];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (!depth) return JSON.parse(t.slice(i, k + 1)); }
  }
  throw new Error('JSON 不完整');
}

/**
 * 跑一轮睡前抽取。
 * @returns {Promise<{day:string,prompt:string,raw:string,inserted:number[],impressions:number[],skipped:boolean}>}
 */
export async function consolidate(conn, opt = {}) {
  const day = opt.day ?? dayOf(Date.now());
  const draft = consolidateDraft(conn, day);
  if (!draft.episodes.length && !draft.fresh.length && !draft.impressions.length) {
    return { day, skipped: true, reason: '今天没有可整理的内容', inserted: [], impressions: [] };
  }
  // 2026-12-15 晚整理 #2 实测：默认 3000 会被思考预算吃掉（thinking 2234/4484），JSON 截断；
  // 提到 6000 后第一轮虽截断、收窄重试能 end=stop 正常解析（29.7 秒，5 条待审）。
  const maxTokens = opt.maxTokens ?? 6000;
  let raw = await ask(draft.prompt, { maxTokens });
  let parsed;
  try {
    parsed = parseJson(raw);
  } catch (e) {
    // 本机 Qwen4 有时会把 JSON 说到一半停住（2026-12-14 实测 length=1071 被截断）。
    // 收窄一次再要：只要 JSON、条数少、每条短。
    const shorter = `${draft.prompt}\n\n再强调：只输出一个 JSON 对象，不要代码块以外的话；neurons 最多 5 条，每条 text 不超过 80 字。`;
    raw = await ask(shorter, { maxTokens, temperature: 0.1 });
    try { parsed = parseJson(raw); } catch (e2) { return { day, prompt: draft.prompt, raw, error: `${e.message} / 重试：${e2.message}`, inserted: [], impressions: [] }; }
  }

  const { db } = conn;
  const inserted = [];
  for (const n of parsed.neurons ?? []) {
    if (!n?.text || !n?.title) continue;
    const dup = db
      .prepare(`SELECT id FROM neuron WHERE title=? AND text=?`)
      .get(String(n.title).slice(0, 120), String(n.text));
    if (dup) continue;
    const id = remember(conn, {
      layer: ['fact', 'knowledge', 'bond', 'contextual', 'episode'].includes(n.layer) ? n.layer : 'contextual',
      title: String(n.title).slice(0, 120),
      text: String(n.text),
      source: 'self',
      importance: Math.min(1, Math.max(0.1, Number(n.importance) || 0.5)),
      keywords: keywordsOf(`${n.title} ${n.text}`),
      affect: Number.isFinite(Number(n.affect)) ? Math.max(-1, Math.min(1, Number(n.affect))) : null,
    });
    db.prepare(`UPDATE neuron SET pending=1 WHERE id=?`).run(id);
    inserted.push(id);
  }
  // 自我层（特质）只由晚上提案、先落「待审」：自动抽出来的不能直接算我对我自己的判断。
  const traits = [];
  for (const t of parsed.traits ?? []) {
    const stmt = String(t?.statement ?? '').trim().slice(0, 120);
    if (!stmt) continue;
    const dup = db.prepare(`SELECT id FROM neuron WHERE layer='self' AND title=?`).get(stmt);
    if (dup) continue;
    const ev = String(t?.evidence ?? '').trim().slice(0, 300);
    const id = remember(conn, {
      layer: 'self',
      title: stmt,
      text: ev ? `我自己的判断：${stmt}。由来：${ev}` : `我自己的判断：${stmt}`,
      source: 'self',
      importance: 0.85,
      stability: 90,
    });
    db.prepare(`UPDATE neuron SET pending=1 WHERE id=?`).run(id);
    traits.push(id);
  }
  const imps = [];
  // 0.27.0：每晚整理也把「今天表过态的看法」提出来——先落成候选（pending=1），审过才算。
  const views = [];
  for (const v of parsed.views ?? []) {
    const claim = String(v?.claim ?? '').trim();
    if (!claim) continue;
    try {
      const r = addView(conn, {
        topic: v.topic,
        claim,
        stand: v.stand === 'guess' ? 'guess' : 'think',
        why: v.why,
        pending: true,
      });
      if (r.ok && !r.dup) views.push(r.id);
    } catch { /* 老库没有候选列就跳过 */ }
  }
  for (const im of parsed.impressions ?? []) {
    if (!im?.subject || !im?.judgment) continue;
    imps.push(upsertImpression(conn, { subject: im.subject, kind: im.kind ?? 'impression', judgment: im.judgment, evidence: im.evidence ?? null }));
  }
  const threads = [];
  for (const th of parsed.threads ?? []) {
    const topic = String(th?.topic ?? '').trim();
    if (!topic) continue;
    const why = String(th?.why ?? '').trim();
    const judgment = why ? `${topic.slice(0, 60)}：${why.slice(0, 80)}` : topic.slice(0, 120);
    threads.push(upsertImpression(conn, { subject: '话头', kind: 'thread', judgment, evidence: 'nightly', open: 1 }));
  }
  // 状态层：今晚整理完，把「我现在什么状态」落下来（缺项就保持原值）
  let state = null;
  if (parsed.state && typeof parsed.state === 'object') {
    const wants = Array.isArray(parsed.state.wants) ? parsed.state.wants.map((w) => String(w).slice(0, 80)).filter(Boolean).slice(0, 5) : undefined;
    state = setState(conn, {
      mood: Number.isFinite(Number(parsed.state.mood)) ? Number(parsed.state.mood) : undefined,
      energy: Number.isFinite(Number(parsed.state.energy)) ? Number(parsed.state.energy) : undefined,
      focus: Number.isFinite(Number(parsed.state.focus)) ? Number(parsed.state.focus) : undefined,
      wants,
    });
  }
  return { day, prompt: draft.prompt, raw, parsed, inserted, traits, views, impressions: imps, threads, state };
}

/** 审查一条待定条目：accept 转正 / reject 归档 / edit 改字后转正。 */
export function review(conn, id, action, patch = {}) {
  const { db } = conn;
  const n = db.prepare(`SELECT * FROM neuron WHERE id=?`).get(id);
  if (!n) return { ok: false, reason: '没有这条' };
  const at = Date.now(); // 0.27.1：审过就记一笔——轻巩固看见 reviewed_at 就不会再把它标回待审
  if (action === 'accept') {
    db.prepare(`UPDATE neuron SET pending=0, reviewed_at=? WHERE id=?`).run(at, id);
    return { ok: true, id, action };
  }
  if (action === 'reject') {
    db.prepare(`UPDATE neuron SET archived=1,pending=0, reviewed_at=? WHERE id=?`).run(at, id);
    return { ok: true, id, action };
  }
  if (action === 'edit') {
    db.prepare(`UPDATE neuron SET title=?,text=?,pending=0, reviewed_at=? WHERE id=?`).run(patch.title ?? n.title, patch.text ?? n.text, at, id);
    return { ok: true, id, action, title: patch.title ?? n.title };
  }
  return { ok: false, reason: `不认识的审查动作：${action}` };
}

export function pendingList(conn) {
  return conn.db.prepare(`SELECT id,layer,title,text,importance,created_at FROM neuron WHERE pending=1 ORDER BY created_at`).all();
}
