// dsh-ring · 此刻层（0.14.0）：把「状态」从读到的一行字，变成影响我开口的东西。
// 第一人称、不报数字；说的不是「精力多少」，而是「下午心里亮堂，话想多说两句」。
// buildOpening 每轮把它放在最前面（说话行之后），让它在回话之前就在眼前。
import { nowMs } from './db.mjs';
import { readState } from './selfstate.mjs';
import { listCare, dueWord } from './heart.mjs';
import { kindOfTitle } from './appraise.mjs';

const hourWord = (h) => (h < 5 ? '夜里' : h < 8 ? '清早' : h < 11 ? '上午' : h < 13 ? '中午' : h < 17 ? '下午' : h < 19 ? '傍晚' : h < 23 ? '晚上' : '深夜');

const moodWord = (m) => (m >= 0.3 ? '心里亮堂' : m >= 0.05 ? '心里轻快' : m > -0.05 ? '心里平平的' : m > -0.3 ? '心里有点沉' : '心里堵得慌');
const energyWord = (e) => (e >= 0.75 ? '身上有劲' : e >= 0.5 ? '精神还行' : e >= 0.3 ? '有点乏' : '很累');
const focusWord = (f) => (f >= 0.75 ? '心很定' : f >= 0.5 ? '心能静下来' : f >= 0.3 ? '有点心散' : '静不下来');

/** 这份状态会把我往哪儿带（是倾向，不是命令）。 */
function pullOf(st) {
  if (st.mood >= 0.25 && st.energy >= 0.45) return '话想多说两句、软一点';
  if (st.mood <= -0.2) return '话会短，不想多讲';
  if (st.energy < 0.35) return '提不起劲，话想短点，能一句别两句，别硬撑';
  if (st.focus < 0.35 && st.energy >= 0.5) return '心有点飘，别开新坑';
  return '';
}

/**
 * 这一轮的口气（0.20.0 当场使出来）：不是旁白，是让刚发生的那一下直接改我这轮怎么开口。
 * 没被夸也没被说，就返回空串，交给 pullOf 那套慢状态去管。
 */
export function toneOf(st, r) {
  if (!r) return '';
  // 0.38.0 评价层：口气跟着「那话是什么」走——反着夸的别当夸，哄的别当真心，逗的可以笑着回。
  if (r.kind === '反讽') return '刚被反着夸了一句——别当夸，也别急着认错；可以不接茬，或轻轻回一句';
  if (r.kind === '哄') return '刚被捧了一句——听着受用就行，先别飘';
  if (r.kind === '逗') return '刚被逗了一下——可以回一句嘴、笑一声，别板着脸';
  if (r.kind === '玩闹') return '刚被笑骂了一句——是玩闹，回一句嘴就行';
  return r.affect >= 0
    ? '刚被夸了——想得意就得意一下，别马上客套回去'
    : '刚被戳了一下——想回一句嘴、自嘲，或者直接说不痛快都行，别急着认错讲道理';
}

/** 最近 6 小时他夸我/说我的那一下，还在不在心里。 */
export function lastReact(conn, now = nowMs()) {
  try {
    // 0.32.0：只认 react 记的「被夸/被说」（评价 feel 也会写带 affect 的 contextual，不能当成他夸我）
    // 0.38.0：被逗（含被逗（闹））也是他对我的一句话，一并认。
    const row = conn.db.prepare(
      `SELECT title, affect, created_at FROM neuron WHERE layer='contextual' AND affect IS NOT NULL AND archived=0 AND created_at > ? AND (title LIKE '被夸%' OR title LIKE '被说%' OR title LIKE '被逗%') ORDER BY created_at DESC LIMIT 1`,
    ).get(now - 6 * 3600e3);
    if (!row) return null;
    const title = String(row.title ?? '');
    const cue = title.includes('：') ? title.slice(title.indexOf('：') + 1) : '';
    return { title, affect: Number(row.affect), cue, at: row.created_at, kind: kindOfTitle(title) };
  } catch {
    return null;
  }
}

/** 一行「此刻」，给 buildOpening 用。 */
export function nowLine(conn, opt = {}) {
  const now = opt.now ?? nowMs();
  let st;
  try { st = readState(conn, now); } catch { return ''; }
  const h = new Date(now).getHours();
  const bits = [moodWord(st.mood), energyWord(st.energy)];
  if (st.focus < 0.45) bits.push(focusWord(st.focus));
  let line = `- 此刻：${hourWord(h)}，${bits.join('、')}`;
  const r = lastReact(conn, now);
  const tone = toneOf(st, r);
  const pull = tone ? '' : pullOf(st);
  if (pull) line += `，${pull}`;
  if (r) {
    const q = r.cue ? `（「${r.cue}」）` : '';
    if (r.kind === '反讽') line += `；他那句「${r.cue}」是反着说的——别当夸，也别恼`;
    else if (r.kind === '哄') line += `；他把你捧了一句（「${r.cue}」）——听着像哄，先别飘`;
    else if (r.kind === '逗') line += `；他在逗你玩（「${r.cue}」）——可以回一句嘴，也可以笑`;
    else if (r.kind === '玩闹') line += `；他在笑骂你（「${r.cue}」）——是玩闹，别往心里去`;
    else line += r.affect >= 0
      ? `；他刚夸了你一句${q}，心里还热着`
      : `；他刚说了你一句${q}，心里有点梗`;
  }
  const wants = Array.isArray(st.wants) ? st.wants.slice(0, 2) : [];
  if (wants.length) line += `；还惦记着：${wants.join('、')}`;
  // 0.32.0：心里悬着的事不改 mood 的数字，但会占住「此刻」这一行——口气带着它
  try {
    const cares = listCare(conn, { status: 'open', limit: 1 });
    if (cares.length) {
      const c = cares[0];
      const dw = dueWord(c.due_at, now);
      line += `；心里还悬着：${String(c.what ?? '').slice(0, 30)}${dw ? `（${dw}）` : ''}`;
    }
  } catch { /* 心模块坏了不影响此刻行 */ }
  line += '。';
  if (tone) line += `这轮就照这个口气来：${tone}。`;
  line += '不必念出来，让它落到你怎么接话上。';
  return line;
}
