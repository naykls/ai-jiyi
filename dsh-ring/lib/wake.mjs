// dsh-ring · 神经元唤醒（0.16.0）：不用人叫，哪条旧记忆会自己浮上来
//
// 以前「想起什么」要么是别人问、要么是我自己去检索；冲动层只从固定由头里挑。
// 这里加一条：每 10 分钟冲动层要冒念头时，先从活着的记忆里按「唤醒分」抽一条，
// 当作这次念头的由头（kind='wake'）。想起来之后走 reinforce，记这次回想。
//
// 唤醒分怎么算（都在明面上，不玄）：
//   ① 权重：常被想起的（weight 1.0）比边缘的（0.1）更容易冒出来
//   ② 多久没想起：刚被想过的先歇着（×0.6），两三天没动静的最容易（×1.6~2.6）
//   ③ 此刻心情：心里亮时更想起暖的（affect>0），低落时更想起沉的；对不上的打 0.65 折
//   ④ 分层：bond（关系）与 contextual（经历）最容易，knowledge 次之，fact/self 更沉
//   ⑤ 自动写下的「冒出来一个念头」不算——不然就只剩反刍自己了
import { nowMs } from './db.mjs';
import { readState } from './selfstate.mjs';

const DAY = 86400e3;
const LAYER_FACTOR = { contextual: 1.15, bond: 1.2, knowledge: 0.7, fact: 0.5, self: 0.6 };

// 0.19.0 半忘：清晰度跟「多久没想起 / 稳不稳」走，糊了就把字确定性打成 █（留标点）
export const HAZY_CLEAR = 0.6;   // ≥0.6 还清楚，原样给看
export const HAZY_FAINT = 0.25;  // <0.25 只剩个影子，只给标题

/** 这条记忆此刻还清楚多少（0~1）：半年没想起的 fact 也还清，一个月没动的 contextual 就糊了。 */
export function clarityOf(n, now = nowMs()) {
  const at = Number(n.last_recall ?? n.created_at ?? now);
  const stab = Math.max(1, Number(n.stability ?? 30));
  const days = Math.max(0, (now - at) / DAY);
  return Math.exp(-days / stab);
}

/** 确定性哈希 → 0~1：同一条记忆每次糊在同一个字上，不会今天缺这个明天缺那个。 */
function hash01(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 4294967296;
}

/** 把文字按清晰度打码：越糊 █ 越多；空白、标点、符号留着，读得出原来的句子形状。 */
export function garbleText(text, clarity, seed = '') {
  const s = String(text ?? '');
  const c = Math.max(0, Math.min(1, Number(clarity) || 0));
  if (c >= 0.999 || !s) return s;
  const p = 1 - c;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (/[\s\p{P}\p{S}]/u.test(ch)) { out += ch; continue; }
    out += hash01(`${seed}|${i}|${ch}`) < p ? '█' : ch;
  }
  return out;
}

/** 这条旧事现在算不算「记不清了」（给 prompt 提示用）。 */
export function isHazy(n, now = nowMs()) {
  return clarityOf(n, now) < HAZY_CLEAR;
}

/** 这条记忆此刻有多容易被想起（>0）。 */
export function wakeScore(n, st = {}, now = nowMs()) {
  const w = Number(n.weight ?? 0.7);
  const imp = Number(n.importance ?? 0.5);
  const at = Number(n.last_recall ?? n.created_at ?? now);
  const days = Math.max(0, (now - at) / DAY);
  const staleness = 0.6 + Math.min(2, days / 2); // 刚想起→0.6；两天前→1.6；四天以上→2.6
  const mood = Number(st.mood ?? 0);
  const affect = Number(n.affect ?? 0);
  let moodPart = 1;
  if (mood >= 0.15 && affect > 0.05) moodPart = 1.35;
  else if (mood <= -0.15 && affect < -0.05) moodPart = 1.35;
  else if (mood >= 0.15 && affect < -0.05) moodPart = 0.65;
  else if (mood <= -0.15 && affect > 0.05) moodPart = 0.65;
  const layerPart = LAYER_FACTOR[n.layer] ?? 0.8;
  return (0.35 + w) * staleness * (0.6 + imp) * layerPart * moodPart;
}

/** 可以自己冒上来的记忆：活着的、有标题的、不是冲动层自己写的念头。 */
export function wakeCandidates(conn, now = nowMs(), st = readState(conn, now)) {
  const rows = conn.db
    .prepare(
      `SELECT id, layer, title, text, keywords, importance, stability, weight, affect,
              last_recall, recalls, created_at, times
         FROM neuron
        WHERE archived = 0 AND dormant = 0
          AND COALESCE(title, '') <> ''
          AND COALESCE(text, '') NOT LIKE '冒出来一个念头%'
        ORDER BY id DESC`,
    )
    .all();
  return rows
    .map((n) => ({ ...n, score: wakeScore(n, st, now) }))
    .filter((n) => n.score > 0)
    .sort((a, b) => b.score - a.score);
}

/** 按唤醒分加权挑一条（只看前 12 名，免得长尾噪声）。rnd 传 0~1 方便测试。 */
export function pickWake(conn, now = nowMs(), rnd = Math.random(), st = readState(conn, now)) {
  const cands = wakeCandidates(conn, now, st).slice(0, 12);
  if (!cands.length) return null;
  const total = cands.reduce((a, b) => a + b.score, 0);
  let x = Math.min(0.999999, Math.max(0, Number(rnd) || 0)) * total;
  for (const c of cands) {
    x -= c.score;
    if (x < 0) return c;
  }
  return cands[cands.length - 1];
}

/** 给 prompt 用的一句旧事（截断，别把整段搬进去；记不清了就带 █）。 */
export function wakeNote(n, now = nowMs()) {
  const t = String(n.title ?? '').replace(/[「」\n\r]/g, '').trim();
  const x = String(n.text ?? '').replace(/[「」\n\r]/g, ' ').trim();
  if (!x || x === t) return `#${n.id}「${t}」`;
  const c = clarityOf(n, now);
  if (c < HAZY_FAINT) return `#${n.id}「${t}」：（这件事只剩个影子了，具体想不起来了）`;
  const raw = x.slice(0, 110);
  const body = c < HAZY_CLEAR ? garbleText(raw, c, `${n.id}|${n.last_recall ?? n.created_at ?? ''}`) : raw;
  return `#${n.id}「${t}」：${body}${x.length > 110 ? '…' : ''}`;
}

/** 给固定池兜底用的短念头。 */
export function wakeWant(n) {
  const t = String(n.title ?? '').replace(/[「」\n\r]/g, '').trim().slice(0, 16);
  return `忽然想起以前的「${t}」`;
}
