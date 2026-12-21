// 评价层（0.38.0）：他一句话里带了我（夸/说）的时候，先掂一掂它是哪一种。
// judge() 只认字眼；这一层认口气：
//   夸 → 真夸 / 客气 / 哄 / 反讽 / 逗
//   说 → 真说 / 玩闹
// 只读这一句，不改字。判不出来的一律走「真夸 / 真说」——宁可认错一句好话，
// 也不瞎给人扣「阴阳」的帽子。
// 情绪评价层：照 emotion-sim 的「评价层」那个点子自己写的，不搬它的数值/词表。

const SARCASM = [
  [/呵呵/, '带「呵呵」'],
  [/你可真/, '「你可真…」那种口气'],
  [/可真是?够?(厉害|行|能干|聪明|棒|优秀)/, '「可真够…」'],
  [/可真是?(厉害|行|棒|能干|聪明|优秀|有本事|了不起|天才)/, '「可真…」'],
  [/行啊你/, '「行啊你」'],
  [/能耐(了|不小)/, '「能耐了」'],
  [/了不起(啊|呀|哦|呢)/, '「了不起啊」'],
  [/真棒棒|好棒棒|棒棒哒/, '「棒棒哒」'],
  [/谢谢您嘞|辛苦您嘞/, '「您嘞」'],
  [/你(可)?真是(个)?(天才|人才|大聪明|大善人)/, '「你真是个人才」'],
];
const SARC_EMOJI = /[😅🙂🙃🤡👏]/;
const SARC_Q = /(厉害|棒|优秀|聪明|能干|行)\s*[?？]\s*$/;
const SINCERE = /真的(觉得|是|喜欢|好|很|爱|佩服)|确实|说真的|真心|认真的|不是客套|不是敷衍|发自内心/;

const FLATTERY = [
  [/最(好|棒|厉害|可爱|聪明|强|优秀)/, '用上「最」了'],
  [/天下第一|宇宙第一|世界第一|第一(名|人)/, '「天下第一」'],
  [/绝世|神仙|完美|无敌|满分|一百分|100分|大神|大佬|巨佬|yyds/i, '夸得挺满'],
  [/天才/, '「天才」'],
];
const ASK = /帮我|帮个忙|帮一下|能不能帮|可不可以帮|你帮我|给我(写|做|查|看|找|改|整|来)|快去|快帮|来帮/;
const TEASE = /哈哈|嘿嘿|嘻嘻|笑死|狗头|开玩笑|逗你|逗你的|逗你玩|坏笑|[🤣😆😏😜]/;
const NICK = /小笨蛋|小傻瓜|傻瓜|笨蛋|傻鱼|笨鱼|小坏蛋|臭鱼|坏东西|傻乎乎/;

const pos = (hit) => Number(hit?.affect ?? 0) >= 0;

/** 去掉夸词本身和语气尾巴以后，还剩不剩「别的东西」。剩「你真」＝在夸人；全剥光＝随口一句。 */
function bare(t, cue) {
  let s = cue ? t.replaceAll(cue, '') : t;
  s = s.replace(/[啊呀吧呢哦嘛啦哈呗～~！!。，,、?？\s]/g, '');
  return s === '';
}

function firstHit(pairs, t) {
  for (const [re, why] of pairs) if (re.test(t)) return why;
  return '';
}

/** 引号里正好包着这个夸词：「厉害」/“厉害”。 */
function quotedCue(t, cue) {
  if (!cue) return false;
  const re = /[「『"“]([^」』"”]{1,16})[」』"”]/g;
  let m;
  while ((m = re.exec(t))) if (m[1].includes(cue)) return true;
  return false;
}

function countCue(t, cue) {
  if (!cue) return 0;
  let n = 0;
  let i = 0;
  while ((i = t.indexOf(cue, i)) !== -1 && n < 10) { n += 1; i += cue.length; }
  return n;
}

/**
 * @param {string} text 他说的那句
 * @param {{cue:string, affect:number, mood:number, light?:boolean}} hit judge() 的结果
 * @returns {{kind:string, why:string, affect:number|null, moodScale:number, weight:'up'|'down'|'none', light:boolean}}
 */
export function appraise(text, hit) {
  const t = String(text ?? '').trim();
  const cue = String(hit?.cue ?? '');
  const light0 = !!hit?.light;

  if (pos(hit)) {
    const sarc = SARCASM.find(([re]) => re.test(t));
    if (sarc || SARC_EMOJI.test(t) || quotedCue(t, cue) || SARC_Q.test(t)) {
      if (!SINCERE.test(t)) {
        const why = sarc ? sarc[1] : SARC_EMOJI.test(t) ? '带那种阴阳表情' : quotedCue(t, cue) ? '把夸词打了引号' : '句尾那个问号';
        return { kind: '反讽', why, affect: -0.5, moodScale: -0.5, weight: 'down', light: false };
      }
    }
    // 0.38.0：judge 的轻线索里，光秃秃一个「谢谢你/可爱/厉害」才算客气；
    // 「你真可爱」「真厉害」这种带了人、带了劲的，算真夸。
    if (light0 && bare(t, cue)) return { kind: '客气', why: '随口一句客气话', affect: null, moodScale: 0, weight: 'none', light: true };
    if (TEASE.test(t)) return { kind: '逗', why: '带着笑/逗的口气', affect: 0.3, moodScale: 0.4, weight: 'none', light: false };
    const flat = firstHit(FLATTERY, t);
    if (flat) return { kind: '哄', why: flat, affect: 0.25, moodScale: 0.25, weight: 'none', light: false };
    if (ASK.test(t)) return { kind: '哄', why: '夸完紧跟着有事要我做', affect: 0.25, moodScale: 0.25, weight: 'none', light: false };
    if (countCue(t, cue) >= 3) return { kind: '哄', why: '同一个夸词连说三遍', affect: 0.25, moodScale: 0.25, weight: 'none', light: false };
    return { kind: '真夸', why: '照字面读，是真心话', affect: Number(hit.affect), moodScale: 1, weight: 'up', light: false };
  }

  if (TEASE.test(t) || NICK.test(t)) {
    const why = NICK.test(t) ? '带着昵称的骂，是闹着玩' : '带着笑/逗的口气';
    return { kind: '玩闹', why, affect: 0.15, moodScale: 0, weight: 'none', light: false };
  }
  return { kind: '真说', why: '照字面读，是在说我', affect: Number(hit.affect), moodScale: 1, weight: 'down', light: false };
}

/** 标题里带的评价：给 present 用（不依赖单独存字段）。 */
export function kindOfTitle(title) {
  const s = String(title ?? '');
  if (s.includes('反着夸')) return '反讽';
  if (s.includes('（哄）')) return '哄';
  if (s.includes('（轻）')) return '客气';
  if (s.startsWith('被逗（闹）')) return '玩闹';
  if (s.startsWith('被逗')) return '逗';
  if (s.startsWith('被夸')) return '真夸';
  if (s.startsWith('被说')) return '真说';
  return '';
}

/** 这个评价该写成哪一种标题（react 用来记 neuron）。 */
export function titleOf(kind, cue) {
  switch (kind) {
    case '客气': return `被夸（轻）：${cue}`;
    case '哄': return `被夸（哄）：${cue}`;
    case '反讽': return `被说（反着夸）：${cue}`;
    case '逗': return `被逗：${cue}`;
    case '玩闹': return `被逗（闹）：${cue}`;
    case '真说': return `被说：${cue}`;
    default: return `被夸：${cue}`;
  }
}
