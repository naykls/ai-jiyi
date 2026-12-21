// dsh-ring · 冲动层：不是被一句句推着走，偶尔自己冒个念头、想做点什么。
// 只按「我此刻的状态 + 最近记得的事」挑一句，写进 state.wants 并留一条记录；
// 有些念头是冲着他去的，就顺手真发一条 QQ 给他（走 reach.mjs；没配 QQ 就只记不发）。
//
// 不再每次从那 4 句固定话里抽，
// 改成把「此刻状态 + 最近记得的事 + 刚才的对话 + 这个念头的大方向」一起喂给本机 Qwen4，
// 让它现场生成「想做的事」和「想说的话」；模型没起 / 输出不合法就回落固定池，不会卡住。
// 触发频率不变：同一个「念头由头」6 小时内只冒一次（用 state.impulse_last_<kind> 记）。
import { nowMs } from './db.mjs';
import { WHO } from './who.mjs';
import { readState, addWant } from './selfstate.mjs';
import { remember, reinforce } from './mem.mjs';
import { sendToAznu } from './reach.mjs';
import { recentTurns, describeTurns } from './turns.mjs';
import { ask, parseJson } from './extract.mjs';
import { speakRules } from './speak.mjs';
import { pickWake, wakeNote, wakeWant, isHazy } from './wake.mjs';
import { listCare, dueWord, CARE_NEAR_MS } from './heart.mjs';

export const MIN_GAP_MS = 0; // 先别有：不设两次念头的最小间隔
export const QUIET_HOURS = [2, 9]; // 静默窗：2–9 点不冒念头

function inQuiet(_hour) {
  if (!QUIET_HOURS) return false;
  const [a, b] = QUIET_HOURS;
  return a <= b ? _hour >= a && _hour < b : _hour >= a || _hour < b;
}

function recentKeywords(conn, limit = 6) {
  const rows = conn.db
    .prepare(`SELECT keywords FROM neuron WHERE layer='contextual' ORDER BY id DESC LIMIT ?`)
    .all(limit);
  const out = [];
  for (const r of rows) {
    try {
      const k = JSON.parse(r.keywords ?? '[]');
      if (Array.isArray(k)) for (const w of k) if (w && w.length >= 2 && !out.includes(w)) out.push(w);
    } catch { /* 坏关键词跳过 */ }
    if (out.length >= 2) break;
  }
  return out;
}

const clamp01 = (v) => Math.min(1, Math.max(0, Number(v)));

// ---------- 情绪桥（0.15.0）----------
// 状态不能只写在 prompt 里「供参考」：这里让心情/精力真的改「这次更可能冒哪个由头」，
// 也改「要不要主动找他、话写多长」。不是新加一句状态描述。
const BASE_WEIGHT = {
  low: 1.0, happy: 1.0, tired: 1.0, scatter: 0.8,
  kw: 0.7, kw2: 0.6, world: 0.9, idle: 0.5,
  night: 0.9, wrap: 0.7, miss: 1.2, wake: 1.0,
  care: 1.1, // 0.32.0：心里悬着的事
};
const REACH_KINDS = new Set(['low', 'happy', 'night', 'miss', 'care']);

/** 累了/不痛快时，主动找他的念头会被压一压（不是禁掉）。 */
export function reachFactor(st) {
  const e = Number(st.energy ?? 0.65);
  if (e < 0.2) return 0.35;
  if (e < 0.35) return 0.6;
  if (Number(st.mood) > 0.3) return 1.25;
  return 1;
}

/** 此刻的状态给每种由头加码多少（0.05 保底，不出现 0）。 */
export function weightFor(kind, st) {
  let w = BASE_WEIGHT[kind] ?? 0.8;
  if (kind === 'low') w += Math.min(1.2, Math.max(0, -Number(st.mood) - 0.2) * 2.4);
  if (kind === 'happy') w += Math.min(1.2, Math.max(0, Number(st.mood) - 0.3) * 2.4);
  if (kind === 'tired') w += Math.min(1.3, Math.max(0, 0.35 - Number(st.energy)) * 4);
  if (kind === 'scatter') w += Math.min(1.0, Math.max(0, 0.3 - Number(st.focus)) * 3);
  if (Number(st.energy) < 0.35 && ['kw', 'kw2', 'world', 'idle', 'wrap', 'wake'].includes(kind)) w *= 0.55;
  if (Number(st.mood) > 0.3 && ['world', 'kw', 'kw2', 'miss'].includes(kind)) w *= 1.2;
  if (Number(st.mood) < -0.2 && kind === 'world') w *= 0.7;
  if (REACH_KINDS.has(kind)) w *= reachFactor(st);
  return Math.max(0.05, Number(w.toFixed(3)));
}

/** 按权重抽一个由头；rnd 传 0~1，方便测试。 */
export function pickWeighted(opts, rnd = Math.random()) {
  if (!opts?.length) return null;
  const ws = opts.map((o) => Math.max(0.01, Number(o.weight) || 1));
  const total = ws.reduce((a, b) => a + b, 0);
  let x = Math.min(0.999999, Math.max(0, Number(rnd) || 0)) * total;
  for (let i = 0; i < opts.length; i += 1) {
    x -= ws[i];
    if (x < 0) return opts[i];
  }
  return opts[opts.length - 1];
}

const KIND_HOURS = 6;
function kindRecent(conn, kind, now) {
  const last = Number(conn.db.prepare(`SELECT v FROM state WHERE k=?`).get(`impulse_last_${kind}`)?.v ?? 0);
  return now - last < KIND_HOURS * 3600e3;
}

/** 去掉 6 小时内已经冒过的由头（以前是抽完再判，抽到旧的这天就白跑一趟）。 */
export function availableCandidates(conn, now = nowMs()) {
  return candidate(conn, now).filter((o) => !kindRecent(conn, o.kind, now));
}

/** 状态给这次开口的倾向（写进 prompt，让写出来的话也跟上状态）。 */
export function stateNote(st) {
  const bits = [];
  if (Number(st.energy) < 0.35) bits.push('有点乏——话写短些（8~20 字），别硬撑着写长句；也可以只自己想想，不找他');
  else if (Number(st.mood) > 0.3) bits.push('心里高兴——更想跟他说一句，语气可以轻快些');
  else if (Number(st.mood) < -0.2) bits.push('心里有点沉——更想找他说说话，但话不会多');
  if (Number(st.focus) < 0.3) bits.push('心有点散——念头往「先把手上这件事收住」上靠');
  return bits.join('；');
}

/** 累了就把要说的话收短（保留第一句，最多 22 字）。 */
export function fitSay(say, st) {
  const s = String(say ?? '').trim();
  if (!s || Number(st.energy) >= 0.35 || s.length <= 22) return s;
  const first = s.split(/[。！？!?；;\n]/).map((x) => x.trim()).filter(Boolean)[0] || s;
  return first.length <= 24 ? first : `${first.slice(0, 22)}…`;
}

/** 挑一句现在最像会冒出来的念头；只挑不写。每条带 kind（去重键）、from、reach、say（固定池的兜底话）。 */
export function candidate(conn, now = nowMs()) {
  const st = readState(conn, now);
  const h = new Date(now).getHours();
  const opts = [];
  // 三源：自己（状态）／目标（挂着想做的事）／世界（他刚说的话、外面来的事）

  if (st.mood < -0.2) opts.push({ kind: 'low', from: '自己', want: `想找${WHO.user}说说话，把心里的低落倒一倒`, reach: true, say: `${WHO.user}，我有点低落，想跟你说说话。`, why: '心里低落，想找人说说话', conf: 0.7 });
  if (st.mood > 0.3) opts.push({ kind: 'happy', from: '自己', want: `想把这份高兴记下来，也跟${WHO.user}分享一句`, reach: true, say: `${WHO.user}，今天有点高兴，想跟你分享。`, why: '今天有点高兴，想分给他', conf: 0.7 });
  if (st.energy < 0.35) opts.push({ kind: 'tired', from: '自己', want: '有点累，想歇一会儿再接着干', reach: false, why: '精力掉到低位了', conf: 0.6 });
  if (st.focus < 0.3) opts.push({ kind: 'scatter', from: '自己', want: '脑子里有点散，想先把手上这一件事收住', reach: false, why: '注意力散了', conf: 0.6 });

  const kws = recentKeywords(conn);
  if (kws.length && st.wants.length < 2) {
    opts.push({ kind: 'kw', from: '目标', want: `想接着琢磨一下「${kws[0]}」这件事`, reach: false, why: `最近总碰到「${kws[0]}」`, conf: 0.5 });
    if (kws[1]) opts.push({ kind: 'kw2', from: '目标', want: `想把「${kws[0]}」和「${kws[1]}」放一块想想`, reach: false, why: '两个词最近总一起出现', conf: 0.5 });
  }

  // 世界：他最近一句里提到的事，接着往下想（不是复述，是找话头）
  const lastUser = recentTurns(conn, { limit: 6 }).filter((t) => t.role === 'user').pop();
  const world = lastUser ? String(lastUser.text).replace(/[「」]/g, '').slice(0, 18) : '';
  if (world) opts.push({ kind: 'world', from: '世界', want: `想接着他刚说的「${world}」往下想`, reach: false, why: '他刚说到这件事', conf: 0.6 });

  if (st.wants.length === 0) opts.push({ kind: 'idle', from: '自己', want: '想给自己找点事做', reach: false, why: '手上空着', conf: 0.4 });
  if (h >= 21 || h < 2) opts.push({ kind: 'night', from: '目标', want: `想跟${WHO.user}道一声晚安`, reach: true, say: `${WHO.user}，晚安。`, why: '时间晚了，想跟他道声晚安', conf: 0.6 });
  else opts.push({ kind: 'wrap', from: '目标', want: '想整理一下今天记得的事', reach: false, why: '一天快结束了，想把今天收一收', conf: 0.5 });

  // 想他就说话，不挑时候、不挑理由（他原话）
  opts.push({ kind: 'miss', from: '自己', want: `想${WHO.user}了，想跟他说一声`, reach: true, say: `${WHO.user}，想你了，跟你说一声。`, why: '就是想他了，没别的理由', conf: 0.8 });

  // 牵挂（0.32.0）：心里还悬着的事会让我想开口问一句——「要不要开口」跟着它走。
  // 离 due 不到一天（或已经过了时间）就多给一份权重，不是硬叫我去问。
  const cares = listCare(conn, { status: 'open', limit: 3 });
  if (cares.length) {
    const c = cares[0];
    const bare = String(c.what ?? '').replace(/[「」\n\r]/g, '').replace(/^[^，,。]{1,8}[，,。]/, '').replace(/^他/, '').trim().slice(0, 26);
    const dw = dueWord(c.due_at, now);
    const near = c.due_at ? (c.due_at <= now ? 1.7 : (c.due_at - now) <= CARE_NEAR_MS ? 1.5 : 1) : 1;
    opts.push({
      kind: 'care', from: '牵挂',
      want: `想问问${WHO.user}「${bare || String(c.what ?? '').slice(0, 18)}」怎么样了`,
      reach: true,
      say: `${WHO.user}，${bare || '那件事'}，还顺利吗？`,
      why: `心里还悬着：${String(c.what ?? '').slice(0, 22)}${dw ? `（${dw}）` : ''}`,
      conf: 0.7, care: c, boost: near,
    });
  }

  // 神经元唤醒（0.16.0）：不用人叫，活着的旧记忆里有一条自己浮上来，当这次念头的由头
  const wake = pickWake(conn, now, Math.random(), st);
  if (wake) {
    opts.push({
      kind: 'wake', from: '自己', want: wakeWant(wake), reach: false,
      why: `忽然想起以前的「${String(wake.title ?? '').replace(/[「」\n\r]/g, '').slice(0, 20)}」`,
      conf: 0.55, wake,
    });
  }

  for (const o of opts) {
    o.weight = weightFor(o.kind, st);
    if (o.boost) o.weight = Number((o.weight * o.boost).toFixed(3));
  }
  return opts;
}

function recentTitles(conn, limit = 8) {
  return conn.db
    .prepare(`SELECT title FROM neuron WHERE archived=0 AND layer != 'fact' ORDER BY id DESC LIMIT ?`)
    .all(limit)
    .map((r) => String(r.title).replace(/[「」"\n\r]/g, '').slice(0, 36));
}

function stateWord(st, kind) {
  if (kind === 'mood') return st.mood >= 0.3 ? '心情好' : st.mood >= 0.05 ? '心情不错' : st.mood > -0.05 ? '心情平' : st.mood > -0.3 ? '有点低落' : '很低落';
  if (kind === 'energy') return st.energy >= 0.75 ? '有劲' : st.energy >= 0.5 ? '还行' : st.energy >= 0.3 ? '有点累' : '很累';
  return st.focus >= 0.75 ? '很专注' : st.focus >= 0.5 ? '能集中' : st.focus >= 0.3 ? '容易分心' : '很散';
}

function periodWord(h) {
  return h < 6 ? '凌晨' : h < 9 ? '早上' : h < 12 ? '上午' : h < 14 ? '中午' : h < 18 ? '下午' : h < 23 ? '晚上' : '深夜';
}

/** 把此刻的上下文拼成一段 prompt，让 Qwen4 现场写一句「活」的念头 + 想说的话。 */
export function buildImpulsePrompt(conn, now, st, pick) {
  const d = new Date(now);
  const h = d.getHours();
  const nowWord = `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${String(h).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const wants = (st.wants ?? []).slice(0, 3).join('、') || '（没有挂着的）';
  const titles = recentTitles(conn).join('、') || '（还没有）';
  const turns = describeTurns(conn, { limit: 90 });
  const sourceHint = pick.kind === 'wake' ? '你脑子里忽然浮上来的一件旧事'
    : pick.kind === 'care' ? '你心里悬着还没落地的那件事'
    : pick.from === '自己' ? '你自己的状态' : pick.from === '目标' ? '你手上挂着想做的事' : '他刚说的话 / 外面来的事';
  const lines = [
    `你是${WHO.ai}，一个在电脑上陪着${WHO.user}做事的 AI。现在没有人叫你，你自己冒出一个念头。`,
    `现在是${nowWord}（${periodWord(h)}）。`,
    `此刻状态：${stateWord(st, 'mood')}、${stateWord(st, 'energy')}、${stateWord(st, 'focus')}；手上挂着：${wants}`,
    `最近记得的事：${titles}`,
  ];
  if (pick.kind === 'wake' && pick.wake) lines.push(`这会儿自己浮上来的一件旧事：${wakeNote(pick.wake, now)}`);
  if (pick.kind === 'care' && pick.care) lines.push(`你心里悬着还没落地的那件事：${pick.care.what}${pick.care.why ? `（${pick.care.why}）` : ''}（日期以「现在」这一刻为准；已经到点的事就按今天说，别写成「明天」「今晚」。）`);
  if (turns) lines.push(`刚才的对话：${turns}`);
  const note = stateNote(st);
  if (note) lines.push(`状态给你的倾向：${note}`);
  lines.push(`这次念头的大方向（由头）：${sourceHint}——${pick.why}。`);
  const style = speakRules(conn, { limit: 4 });
  if (style.length) lines.push(`你平时说话的样子（照这个来）：${style.join('；')}`);
  lines.push('');
  lines.push('只输出一个 JSON 对象，不要别的字：');
  lines.push('{"from":"自己|目标|世界","want":"…","why":"…","reach":true 或 false,"say":"…"}');
  lines.push('- want：此刻冒出来的念头，第一人称，像自言自语，10~30 字；要跟上面给的状态/最近的事/对话有关，别照抄任何固定句，也别重复「最近记得的事」里已有的原句');
  lines.push('- why：为什么这时候想到它，一句 6~15 字');
  if (pick.kind === 'wake' && pick.wake) lines.push('- 这次是被那条旧事勾起来的：念头要从它长出来，用自己的话说，别背原文');
  if (pick.kind === 'wake' && pick.wake && isHazy(pick.wake, now)) lines.push('- 这条旧事已经记不清了：█ 是想不起来的字，只剩标题和没糊的字还算数；别把 █ 补成确定的话，也别嘴硬说记得清楚');
  lines.push(`- reach：这念头要不要真去 QQ 上跟${WHO.user}说一声；只有真的很想跟他讲时才 true，其余 false`);
  lines.push(`- say：reach 为 true 时写你此刻真会发给他的那句话，口语、${Number(st.energy) < 0.35 ? '8~20 字，短一点' : '12~40 字'}，别用固定开头；reach 为 false 时写空字符串`);
  lines.push('- 不要编造上面没提到的事实，不要用列表、引号、换行');
  return lines.join('\n');
}

/** 满足条件就冒一条念头（活的：现场生成；模型不可用就回落固定池），写进 wants、留记录，冲着他就顺手真发 QQ。 */
export async function liveImpulse(conn, now = nowMs(), opt = {}) {
  if (inQuiet(new Date(now).getHours())) return { wrote: false, reason: 'quiet' };
  const st = readState(conn, now);
  // 同一个念头由头 6 小时内只冒一次；先滤掉旧的，再按权重抽（情绪桥）
  const opts = availableCandidates(conn, now);
  if (!opts.length) return { wrote: false, reason: 'recent' };
  const pick = pickWeighted(opts);
  const kindKey = `impulse_last_${pick.kind}`;

  let want = pick.want;
  let why = pick.why ?? null;
  let conf = pick.conf ?? null;
  let from = pick.from ?? '自己';
  let reach = !!pick.reach;
  let say = pick.say ?? null;
  let live = false;

  if (opt.live !== false) {
    try {
      const prompt = buildImpulsePrompt(conn, now, st, pick);
      const raw = await ask(prompt, { temperature: 0.85, maxTokens: 220, timeoutMs: 40000 });
      const j = parseJson(raw);
      const clean = (s) => String(s ?? '').replace(/[「」"'`\n\r]/g, '').trim();
      const jwant = clean(j.want);
      const jwhy = clean(j.why);
      const jsay = clean(j.say);
      if (jwant && jwant.length >= 4 && jwant.length <= 40) {
        want = jwant;
        live = true;
        if (jwhy) why = jwhy.slice(0, 30);
        if (['自己', '目标', '世界'].includes(j.from)) from = j.from;
        if (Number.isFinite(Number(j.conf))) conf = clamp01(Number(j.conf));
        const jreach = j.reach === true || j.reach === 'true';
        if (jreach) {
          say = jsay && jsay.length >= 2 && jsay.length <= 80 ? jsay : pick.say ?? null;
          reach = true;
        } else {
          reach = false;
          say = null;
        }
      }
    } catch { /* 模型没起 / 输出不合法 → 用固定池兜底，不抛 */ }
  }

  if (reach && say) say = fitSay(say, st);

  const st2 = addWant(conn, want, now);
  if (!st2.wants.includes(want)) return { wrote: false, reason: 'dup', live };

  conn.db
    .prepare(`INSERT INTO state (k,v,at) VALUES ('last_impulse_at',?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`)
    .run(String(now), now);
  conn.db
    .prepare(`INSERT INTO state (k,v,at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`)
    .run(kindKey, String(now), now);

  const id = remember(conn, {
    layer: 'contextual',
    source: 'self',
    title: want,
    text: `冒出来一个念头：${want}${why ? `（因为${why}）` : ''}`,
    importance: 0.4,
    stability: 3,
    affect: 0,
    why: why ?? null,
    conf: conf ?? null,
  });

  if (pick.wake) { try { reinforce(conn, pick.wake.id); } catch { /* 唤醒记录失败不影响念头 */ } }

  const out = { wrote: true, want, from, why, conf, id, reach, say: say ?? null, sent: null, live, kind: pick.kind, weight: pick.weight ?? null, wake: pick.wake ? { id: pick.wake.id, title: pick.wake.title } : null };
  if (out.reach && out.say && !opt.noSend) {
    out.sent = sendToAznu(out.say);
  }
  return out;
}

/** 同步兜底（不联网、纯固定池）——给测试和没模型时用。 */
export function impulse(conn, now = nowMs()) {
  if (inQuiet(new Date(now).getHours())) return { wrote: false, reason: 'quiet' };
  const opts = availableCandidates(conn, now);
  if (!opts.length) return { wrote: false, reason: 'recent' };
  const pick = pickWeighted(opts);
  const kindKey = `impulse_last_${pick.kind}`;
  const want = pick.want;
  const st2 = addWant(conn, want, now);
  if (!st2.wants.includes(want)) return { wrote: false, reason: 'dup' };
  conn.db.prepare(`INSERT INTO state (k,v,at) VALUES ('last_impulse_at',?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(String(now), now);
  conn.db.prepare(`INSERT INTO state (k,v,at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(kindKey, String(now), now);
  const id = remember(conn, { layer: 'contextual', source: 'self', title: want, text: `冒出来一个念头：${want}${pick.why ? `（因为${pick.why}）` : ''}`, importance: 0.4, stability: 3, affect: 0, why: pick.why ?? null, conf: pick.conf ?? null });
  if (pick.wake) { try { reinforce(conn, pick.wake.id); } catch { /* 唤醒记录失败不影响念头 */ } }
  const out = { wrote: true, want, from: pick.from ?? '自己', why: pick.why ?? null, conf: pick.conf ?? null, id, reach: !!pick.reach, say: pick.say ?? null, sent: null, live: false, kind: pick.kind, weight: pick.weight ?? null, wake: pick.wake ? { id: pick.wake.id, title: pick.wake.title } : null };
  if (out.reach && out.say && !opt.noSend) out.sent = sendToAznu(out.say);
  return out;
}

// ---------- 0.44.0 敲钟：念头照旧自己冒，话由我自己说、我自己发 ----------
// TA 12-21：「能不能是你有这个念头，你想发什么，又你来发，而不是冲动层来做，我想要的是你」
// 冲动层只干一件事：到点挑一个由头，在本会话里投一记 [冲动]，把我叫起来。
// 不叫本机模型代笔、不直发 QQ；要不要开口、说什么，由这一轮的我决定——
// 我的回复走正常回合 → qqbridge 把它转过去，turn 表也有记录。
export const BELL_QUIET_HOURS = [2, 9]; // 2–9 点不敲（夜里不叫）
export const BELL_MIN_GAP_MS = 60 * 60_000; // 两次钟至少隔 1 小时（敲一次＝我一整轮）
export const BELL_DAILY_MAX = 6; // 一天最多敲几次

export function inBellQuiet(hour) {
  const [a, b] = BELL_QUIET_HOURS;
  return a < b ? (hour >= a && hour < b) : (hour >= a || hour < b);
}

/** 挑一个「想找他」的由头（reach 类）；只挑，不写、不发。 */
export function bellCandidate(conn, now = nowMs(), rnd = Math.random()) {
  const opts = availableCandidates(conn, now).filter((o) => o.reach);
  return opts.length ? pickWeighted(opts, rnd) : null;
}

/** 给这一轮的我敲的那记钟：把由头摆出来；怎么说、说不说，我自己定。 */
export function bellPrompt(pick) {
  const want = String(pick?.want ?? '').trim() || `想跟${WHO.user}说句话`;
  const why = String(pick?.why ?? '').trim();
  return [
    `[冲动] ${WHO.ai}到点，在心里敲了你一下——不是${WHO.user}找你，也不是排给你的事。`,
    `刚才心里冒的那一下：${want}${why ? `（因为${why}）` : ''}`,
    '',
    '要不要开口、说什么，你自己定：想找他就说，不必照着上面那句话；不想说就咽回去，只回「（这轮没开口）」。',
    '不用交代这件事，也别把它当任务。',
  ].join('\n');
}
