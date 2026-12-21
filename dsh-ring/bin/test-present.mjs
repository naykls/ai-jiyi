// 此刻层 · 冒烟测试
import { existsSync, unlinkSync } from 'node:fs';
import { tmpDb } from './_tmpdb.mjs';
import { openDb } from '../lib/db.mjs';
import { setState, addWant } from '../lib/selfstate.mjs';
import { remember } from '../lib/mem.mjs';
import { nowLine, lastReact, toneOf } from '../lib/present.mjs';

const file = process.argv[2] || tmpDb('test-present');
if (file !== ':memory:' && existsSync(file)) unlinkSync(file);
const conn = openDb(file);

const now = new Date(2026, 11, 15, 9, 20).getTime();

// 1. 默认状态：有「此刻」行、没人夸过、不报数字
let l = nowLine(conn, { now });
console.log('1|', l);
if (!l.startsWith('- 此刻：')) throw new Error('没以「- 此刻：」开头');
if (!l.includes('上午')) throw new Error('时段不对: ' + l);
if (!l.includes('心里平平的') || !l.includes('精神还行')) throw new Error('默认状态词不对: ' + l);
if (/[0-9]/.test(l)) throw new Error('此刻行里不该有数字: ' + l);
if (!l.includes('不必念出来')) throw new Error('缺「不必念出来」提示');
if (l.includes('他刚')) throw new Error('没发生什么，不该有「他刚」');

// 2. 精神好：词变亮、带倾向
setState(conn, { mood: 0.6, energy: 0.85, focus: 0.85 }, now);
l = nowLine(conn, { now });
console.log('2|', l);
if (!l.includes('心里亮堂') || !l.includes('身上有劲')) throw new Error('高兴时的词不对: ' + l);
if (!l.includes('话想多说两句、软一点')) throw new Error('高兴时没带「话想多说」的倾向: ' + l);

// 3. 低落 + 累 + 散：情绪词、精力词、专注词都在，倾向是话短
setState(conn, { mood: -0.5, energy: 0.2, focus: 0.2 }, now);
l = nowLine(conn, { now });
console.log('3|', l);
if (!l.includes('心里堵得慌') || !l.includes('很累') || !l.includes('静不下来')) throw new Error('低落时词不对: ' + l);
if (!l.includes('话会短，不想多讲')) throw new Error('低落时没带倾向: ' + l);
if (/[0-9]/.test(l)) throw new Error('低落时也不能报数字: ' + l);

// 4. 现在想做：带「还惦记着」
addWant(conn, '把此刻层写完', now);
l = nowLine(conn, { now });
console.log('4|', l);
if (!l.includes('还惦记着：把此刻层写完')) throw new Error('没带 wants: ' + l);

// 5. 他刚夸/刚说：最近 6 小时里带 affect 的那条
remember(conn, { layer: 'contextual', title: '被夸：喜欢', text: '他夸了我一句喜欢', affect: 0.6, importance: 0.5, created_at: now - 2000 });
let r = lastReact(conn, now);
console.log('5a|', JSON.stringify(r));
if (!r || r.cue !== '喜欢' || r.affect <= 0) throw new Error('lastReact 没找到夸的那条');
l = nowLine(conn, { now });
if (!l.includes('他刚夸了你一句（「喜欢」），心里还热着')) throw new Error('没带夸的语气: ' + l);
if (!l.includes('这轮就照这个口气来：刚被夸了')) throw new Error('被夸了没给这一轮的口气: ' + l);
if (!l.includes('想得意就得意一下')) throw new Error('被夸的口气不够像人: ' + l);

remember(conn, { layer: 'contextual', title: '被说：你又', text: '他又说我了', affect: -0.6, importance: 0.5, created_at: now - 1000 });
r = lastReact(conn, now);
if (!r || r.cue !== '你又' || r.affect >= 0) throw new Error('lastReact 没找到说我的那条');
l = nowLine(conn, { now });
console.log('5b|', l);
if (!l.includes('他刚说了你一句（「你又」），心里有点梗')) throw new Error('没带被说的语气: ' + l);
if (!l.includes('这轮就照这个口气来：刚被戳了一下')) throw new Error('被说了没给这一轮的口气: ' + l);
if (!l.includes('别急着认错讲道理')) throw new Error('被说的口气不对: ' + l);

// 5c. 没被夸也没被说：不给口气，只有平常的倾向
if (toneOf({}, null) !== '') throw new Error('没被打扰时不该有口气');
if (!toneOf({}, { affect: 0.5 }).includes('得意')) throw new Error('toneOf 正的不对');
if (!toneOf({}, { affect: -0.5 }).includes('回一句嘴')) throw new Error('toneOf 负的不对');

// 6. 更早（>6h）的那下不算数
const later = now + 7 * 3600e3;
const older = lastReact(conn, later);
if (older) throw new Error('7 小时前的旧账不该还算「刚」: ' + JSON.stringify(older));

// 7. 时段词
const h = (hour) => nowLine(conn, { now: new Date(2026, 11, 15, hour, 5).getTime() });
if (!h(6).includes('清早')) throw new Error('6 点该是清早');
if (!h(15).includes('下午')) throw new Error('15 点该是下午');
if (!h(23).includes('深夜')) throw new Error('23 点该是深夜');
if (h(15).includes('\n')) throw new Error('此刻行不该换行');

// 8. 只是累（没人夸也没人说）：倾向里要有「别硬撑」
const t8 = now + 7 * 3600e3;
setState(conn, { mood: 0.05, energy: 0.2, focus: 0.6 }, t8);
l = nowLine(conn, { now: t8 });
console.log('8|', l);
if (!l.includes('提不起劲') || !l.includes('别硬撑')) throw new Error('累了没有让它少说的意思: ' + l);
if (l.includes('这轮就照这个口气来')) throw new Error('没被打扰就不该有「口气」: ' + l);

console.log('test-present: all pass');
