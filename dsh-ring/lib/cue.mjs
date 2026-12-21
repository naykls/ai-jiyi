/**
 * 翻到（年轮 0.37.0）——我自己想的。
 *
 * 他这句话翻到的旧事，先摆在最前。
 * 星幻Annie 的 18 层里有一层叫「碰一碰」，拿本机小模型另起一趟去翻旧事。我没照抄：
 * 我这里本就有 recall 的现成打分（词面 + 语义向量 + 权重），缺的只是有人把它叫醒。
 *
 * 所以这个模块只做一件事：
 * 他每说一句话，拿这句话当问句去 recall 翻一遍；分数够的（真沾边，不是碰巧同一个字）留最多三条；
 * 下一轮开场最前面多一行「翻到」，让我先看见它们，再决定要不要用。
 * 不是「查到就贴上去」，标题只是门牌——要提就先去 selfmem_recall 翻原文。
 *
 * 阈值是拿我自己库里的实测分数定的（test-cue.mjs 里也用真样例钉着）：
 *  - 张嘴问旧事（18 层、开庭、罚金延期、上诉期）：最高分都在 0.72 以上；
 *  - 随口一句（今天天气怎么样、哈哈哈）：0.62 以下，而且 cos 也低（<0.5）；
 *  - 弱一点的（「我想把年轮做的更好」最高 0.6155 / cos 0.536）：宁可不报，也别乱报。
 *
 * 只读库、只写 state（k='cue'）。0.37.1：开场（buildOpening）一轮会被调两回——
 * 头一回取走就删，第二回就只剩空的了（线上「开庭」没冒出来就是这么回事）。
 * 改成：cue 留着反复读，等他说下一句时由新的 scanCue 换掉；30 分钟没换就作废。
 */
import { nowMs } from './db.mjs';
import { recall } from './mem.mjs';

const CUE_KEY = 'cue';
const MAX_AGE_MS = 30 * 60e3; // 半小时没取走，就不算「刚才」了
const MAX_N = 3;
const STRONG = 0.72; // 实测：真问旧事的都在这儿以上
const SOFT = 0.6; // 分低一点但意思确实近（cos 要高）
const SOFT_COS = 0.6;

const clip = (s, n = 24) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/** 这条命中够不够格被「翻到」。分够；或者分略低但语义真近。 */
export function cueQualifies(hit) {
  const score = Number(hit?.score ?? 0);
  const cos = Number(hit?.cos ?? 0);
  return score >= STRONG || (score >= SOFT && cos >= SOFT_COS);
}

/**
 * 他说了一句话：拿这句话去旧账里翻一翻。
 * 不 await 的调用方不用管结果——命中的已经写进 state，下一轮 buildOpening 自己会取。
 * @returns {Promise<Array<{id:number,title:string,score:number,cos:number,layer:string}>>}
 */
export async function scanCue(conn, text, opt = {}) {
  const now = Number(opt.now ?? nowMs());
  try {
    const src = String(text ?? '').trim();
    // 0.37.1：他说了新的一句，上一句翻到的旧账就不算「刚才」了——先清掉，翻到新的再挂上
    try { conn.db.prepare(`DELETE FROM state WHERE k=?`).run(CUE_KEY); } catch { /* 清了再说 */ }
    if (src.length < 2 || src.length > 500 || /^\s*\[/.test(src)) return [];
    if (/^<(system|untrusted|selfmem)/i.test(src)) return []; // 提醒/记忆块不是他说的
    const q = src
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    if (q.length < 2) return []; // 「开庭」两个字也要能翻
    const hits = await recall(conn, q, { limit: 10, rekindle: false, spread: false, care: false });
    const skip = new Set((opt.skip ?? []).map(Number));
    const picked = [];
    for (const h of hits) {
      if (skip.has(Number(h.id))) continue; // 已在常驻行里，别重复占字
      if (!cueQualifies(h)) continue; // 分不够就不报——宁缺勿滥
      picked.push({
        id: Number(h.id),
        title: clip(h.title, 24),
        score: Number(h.score),
        cos: Number(h.cos ?? 0),
        layer: String(h.layer ?? ''),
      });
      if (picked.length >= MAX_N) break;
    }
    if (!picked.length) return [];
    const kept = picked.slice(0, MAX_N);
    const payload = JSON.stringify({ at: now, said: clip(src, 36), items: kept });
    conn.db.prepare(`INSERT INTO state (k,v,at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(CUE_KEY, payload, now);
    return picked;
  } catch (error) {
    // 翻不动不该影响对话
    void error;
    return [];
  }
}

/** 清掉现在这条「翻到」（测试/自检用）。 */
export function clearCue(conn) {
  try { conn.db.prepare(`DELETE FROM state WHERE k=?`).run(CUE_KEY); } catch { /* 没有就算了 */ }
}

/**
 * buildOpening 用：读「翻到」的那些旧事，拼一行。没有就返回 ''。
 * 0.37.1：只读不删——同一轮开场会被调不止一次，删了第二次就空了。
 */
export function cueLine(conn, opt = {}) {
  const now = opt.now ?? nowMs();
  let row;
  try { row = conn.db.prepare(`SELECT v, at FROM state WHERE k=?`).get(CUE_KEY); } catch { return ''; }
  if (!row) return '';
  if (now - Number(row.at ?? 0) > MAX_AGE_MS) {
    clearCue(conn);
    return '';
  }
  let j;
  try { j = JSON.parse(row.v); } catch { return ''; }
  if (!Array.isArray(j.items) || !j.items.length) return '';
  const skip = new Set((opt.skip ?? []).map(Number));
  const items = j.items.filter((i) => !skip.has(Number(i.id))).slice(0, MAX_N);
  if (!items.length) return '';
  const parts = items.map((i) => `#${i.id}「${clip(i.title, 20)}」`).join('｜');
  const said = j.said ? `他刚才说「${clip(j.said, 18)}」，` : '';
  return `- 翻到：${said}旧账里翻出 ${parts} → 要提先 selfmem_recall 翻原文（标题只是门牌）。`;
}

/** 给测试/自检：现在挂着几条没取走的。 */
export function cueCount(conn) {
  try {
    const row = conn.db.prepare(`SELECT v FROM state WHERE k=?`).get(CUE_KEY);
    if (!row) return 0;
    const j = JSON.parse(row.v);
    return Array.isArray(j.items) ? j.items.length : 0;
  } catch {
    return 0;
  }
}
