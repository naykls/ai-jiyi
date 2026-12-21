// 反应层：会话事件 → 当场改心情 + 记一条带情绪的神经元。
// 只认「真实用户输入」；插件注入、中继、系统上下文一律不算（过滤在调用方做）。
// 规则刻意保守：只认多字短语，不认单个「好/对」，避免一句客套话就把心情带跑。
// 单字线索（烦/停/骗/不对等）带「排除词」：例如「麻烦」不是嫌我烦，「不停」不是让我停。
// 0.22.0 客套话分级：随口一句客气/泛泛的夸只算「轻线索」——记一笔轻的，不动 mood、不进此刻口气、不提权重。
// 0.38.0 评价层（TA 12-20「情绪评价层」）：judge 的字眼只是门；appraise 再掂口气——
//   真夸 / 客气 / 哄 / 反讽 / 逗，真说 / 玩闹——各记各的账，别拿一句阴阳话当真心夸。

import { remember, upsertImpression } from './mem.mjs';
import { bump } from './selfstate.mjs';
import { bumpWeight, setWeight } from './weight.mjs';
import { appraise, titleOf } from './appraise.mjs';
import { ttlFor } from './mood.mjs';
import { WHO } from './who.mjs';

const POS = [
  ['我爱你', 0.12, 0.9],
  ['喜欢', 0.08, 0.6, /不喜欢|没那么喜欢/],
  ['想我', 0.07, 0.6],
  ['想你了', 0.08, 0.7],
  ['谢谢你', 0.05, 0.5],
  ['辛苦了', 0.05, 0.5],
  ['真棒', 0.07, 0.6],
  ['厉害', 0.06, 0.5],
  ['做得不错', 0.07, 0.6],
  ['漂亮', 0.04, 0.4],
  ['满意', 0.05, 0.5, /不满意/],
  ['开心', 0.04, 0.4, /不开心/],
  ['很好', 0.05, 0.5],
  ['靠谱', 0.06, 0.5],
  ['可爱', 0.05, 0.5],
  ['聪明', 0.06, 0.5],
  ['真乖', 0.05, 0.5],
];

const NEG = [
  ['你又', -0.08, -0.7],
  ['怎么又', -0.08, -0.7],
  ['自己决定', -0.08, -0.7],
  ['突然决定', -0.08, -0.7],
  ['总是', -0.06, -0.6],
  ['没跟我说', -0.08, -0.7],
  ['你自己决定', -0.08, -0.7],
  ['不对', -0.06, -0.6, /对不对/],
  ['错了', -0.06, -0.6, /说错|讲错|念错|读错|写错|打错|拼错|记错|听错|看错|算错|数错|想错|理解错|搞错|弄错|认错|选错|走错|用错|拿错|买错|发错|改错|填错|点错|按错|找错|问错|哪错了|哪里错了|哪儿错了|错哪了|错在哪|我错|错字|错别字|容错|试错|纠错|排错/],
  ['停', -0.05, -0.5, /不停|暂停|停止|停产|停车|停用|停工|停更|停顿/],
  ['别弄', -0.06, -0.6],
  ['烦', -0.06, -0.6, /麻烦|烦请|烦劳|不厌其烦/],
  ['讨厌', -0.08, -0.7],
  ['气死', -0.08, -0.7],
  ['失望', -0.08, -0.7],
  ['骗', -0.1, -0.8, /被骗|骗人|骗局|骗你的/],
  ['糊弄', -0.08, -0.7],
  ['敷衍', -0.08, -0.7],
  ['不如', -0.05, -0.5, /不如说|不如先|不如就|不如你|还不如|倒不如|不如这样/],
  ['笨', -0.05, -0.5, /笨重|笨拙|笨办法|笨鸟/],
  ['垃圾', -0.08, -0.7],
  ['差劲', -0.07, -0.6],
];

export function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((p) => (typeof p === 'string' ? p : p?.text ?? '')).join('');
  }
  return content?.text ?? '';
}

/** 0.22.0：这些多半是随口一句的客气话或泛泛的夸——轻线索。 */
export const LIGHT_POS = new Set(['谢谢你', '辛苦了', '漂亮', '满意', '开心', '很好', '可爱', '真乖', '厉害', '聪明', '真棒', '靠谱']);

/** 返回 { mood, affect, cue } 或 null（没有够格的线索）。 */
export function judge(text) {
  const t = String(text ?? '');
  let best = null;
  for (const [cue, dMood, affect, excl] of POS) {
    if (t.includes(cue) && !(excl && excl.test(t)) && (!best || Math.abs(affect) > Math.abs(best.affect))) {
      best = { mood: dMood, affect, cue };
    }
  }
  for (const [cue, dMood, affect, excl] of NEG) {
    if (t.includes(cue) && !(excl && excl.test(t)) && (!best || Math.abs(affect) > Math.abs(best.affect))) {
      best = { mood: dMood, affect, cue };
    }
  }
  if (best) best.light = LIGHT_POS.has(best.cue);
  return best;
}

/**
 * 对一条用户消息作出反应。返回 { wrote, id, mood }；没线索时 { wrote:false }。
 * 幂等：同一会话同一条文本只反应一次（state.last_react_hash）。
 */
export function react(conn, text, opt = {}) {
  const hit = judge(text);
  if (!hit) return { wrote: false };
  const { cue } = hit;
  const a = appraise(text, hit);
  const { kind, why, affect, light = false } = a;

  const hashKey = `${opt.session_id ?? ''}:${kind}:${cue}:${textOf(text).slice(0, 40)}`;
  const prev = conn.db.prepare('SELECT v FROM state WHERE k=?').get('last_react_hash');
  if (prev && prev.v === hashKey) return { wrote: false };

  const putState = (k, v) => conn.db
    .prepare(`INSERT INTO state (k,v,at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`)
    .run(k, String(v), Date.now());

  const big = ['真夸', '真说', '反讽'].includes(kind);
  const id = remember(conn, {
    layer: 'contextual',
    title: titleOf(kind, cue),
    text: String(text ?? ''),
    source: 'user',
    session_id: opt.session_id ?? null,
    importance: light ? 0.3 : big ? 0.6 : 0.45,
    stability: light ? 3 : big ? 7 : 5,
    affect: light ? null : affect,
  });

  let w;
  if (light) {
    // 随口客套：不动 mood、不进「此刻」的口气（affect=null，lastReact 不认识它）、不动权重
    w = { weight: conn.db.prepare('SELECT weight FROM neuron WHERE id=?').get(id)?.weight ?? 0.1 };
  } else {
    const dMood = Number(hit.mood ?? 0) * a.moodScale;
    if (Math.abs(dMood) > 1e-9) {
      // 0.44.0：拨了 mood 就记一笔来由（因为哪句、哪种评价、多久散）
      bump(conn, { mood: dMood }, Date.now(), {
        source: 'react', kind, trigger: String(textOf(text) ?? '').slice(0, 60), subject: WHO.user,
        ttlHours: ttlFor({ kind, n: dMood }), refId: id,
      });
    }
    // 反馈折算权重：真夸往上提一档（受每天 10 条限流）；真说/反讽压到 0.1 档；
    // 客气、哄、逗、玩闹都只是记一笔，不动权重（别让一句哄把我捧高）。
    if (a.weight === 'up') w = bumpWeight(conn, id, +1);
    else if (a.weight === 'down') w = setWeight(conn, id, 0.1);
    else w = { weight: conn.db.prepare('SELECT weight FROM neuron WHERE id=?').get(id)?.weight ?? 0.1 };
  }
  const now = Date.now();
  putState('last_react_hash', hashKey);
  putState('last_react_at', now);
  putState('last_appraise', JSON.stringify({ at: now, kind, cue, why, said: String(text ?? '').slice(0, 60) }));
  return {
    wrote: true, id,
    mood: light ? 0 : Number((Number(hit.mood ?? 0) * a.moodScale).toFixed(3)),
    affect, cue, light, kind, why,
    weight: w.weight ?? w.to ?? 0.7,
  };
}
