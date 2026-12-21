// 评价层（0.38.0）· 测试：同一句夸，掂出真夸/客气/哄/反讽/逗；被说里分出真说/玩闹
import { existsSync, unlinkSync } from 'node:fs';
import { tmpDb } from './_tmpdb.mjs';
import { openDb } from '../lib/db.mjs';
import { judge, react } from '../lib/react.mjs';
import { appraise, kindOfTitle, titleOf } from '../lib/appraise.mjs';
import { nowLine, lastReact, toneOf } from '../lib/present.mjs';
import { setState, readState } from '../lib/selfstate.mjs';

const file = process.argv[2] || tmpDb('test-appraise');
if (file !== ':memory:' && existsSync(file)) unlinkSync(file);
const conn = openDb(file);

let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };
const ap = (txt) => {
  const h = judge(txt);
  if (!h) throw new Error('judge 没认出来: ' + txt);
  return appraise(txt, h);
};

// ---------- 1. 夸：字眼一样，口气不一样 ----------
ok(ap('我爱你').kind === '真夸', '爱你 → 真夸');
ok(ap('你真可爱').kind === '真夸', '你真可爱 → 真夸');
ok(ap('这次做得不错').kind === '真夸', '这次做得不错 → 真夸');
ok(ap('说真的，你真厉害').kind === '真夸', '说真的 → 还是真夸（不是反讽）');
ok(ap('谢谢你').kind === '客气', '谢谢你 → 客气');
ok(ap('谢谢你').light === true && ap('谢谢你').affect === null, '客气是轻的');
ok(ap('辛苦了').kind === '客气', '辛苦了 → 客气');
ok(ap('你是天下第一聪明').kind === '哄', '天下第一 → 哄');
ok(ap('你真棒，能不能帮我看看这个').kind === '哄', '夸完派活 → 哄');
ok(ap('你真棒真棒真棒').kind === '哄', '同一个夸词三遍 → 哄');
ok(ap('呵呵，你真厉害').kind === '反讽', '呵呵 → 反讽');
ok(ap('你可真厉害啊').kind === '反讽', '你可真… → 反讽');
ok(ap('你真棒😅').kind === '反讽', '😅 → 反讽');
ok(ap('你「可爱」').kind === '反讽', '给夸词打引号 → 反讽');
ok(ap('你厉害？').kind === '反讽', '句尾问号 → 反讽');
ok(ap('哈哈你真可爱').kind === '逗', '哈哈 → 逗');

// ---------- 2. 说：真说 / 玩闹 ----------
ok(ap('你错了').kind === '真说', '你错了 → 真说');
ok(ap('你烦死了').kind === '真说', '你烦死了 → 真说');
ok(ap('小笨蛋').kind === '玩闹', '小笨蛋 → 玩闹');
ok(ap('哈哈小笨蛋').kind === '玩闹', '哈哈小笨蛋 → 玩闹');

// ---------- 3. 标题 ----------
ok(titleOf('真夸', '可爱') === '被夸：可爱', '真夸标题');
ok(titleOf('客气', '谢谢') === '被夸（轻）：谢谢', '客气标题');
ok(titleOf('哄', '聪明') === '被夸（哄）：聪明', '哄标题');
ok(titleOf('反讽', '厉害') === '被说（反着夸）：厉害', '反讽标题');
ok(titleOf('逗', '可爱') === '被逗：可爱', '逗标题');
ok(titleOf('玩闹', '笨') === '被逗（闹）：笨', '玩闹标题');
ok(kindOfTitle('被夸：可爱') === '真夸' && kindOfTitle('被说（反着夸）：厉害') === '反讽' && kindOfTitle('被逗：可爱') === '逗' && kindOfTitle('被逗（闹）：笨') === '玩闹', 'kindOfTitle 认得出六种');

// ---------- 4. react：按评价各记各的账 ----------
const rowOf = (id) => conn.db.prepare('SELECT title,affect,importance,weight FROM neuron WHERE id=?').get(id);

setState(conn, { mood: 0 });
let r = react(conn, '呵呵，你真厉害', { session_id: 's1' });
ok(r.wrote && r.kind === '反讽', 'react：呵呵你真厉害 → 反讽');
ok(r.wrote && readState(conn).mood < 0, '反讽要往下压一点，不能当夸往上抬');
let row = rowOf(r.id);
ok(row.title === '被说（反着夸）：厉害', '反讽标题对: ' + row.title);
ok(Number(row.affect) < 0, '反讽的 affect 是负的');
ok(Number(row.weight) === 0.1, '反讽不进权重高档');
let lr = lastReact(conn);
ok(lr && lr.kind === '反讽' && lr.cue === '厉害', 'lastReact 认得出反讽');
let line = nowLine(conn);
ok(line.includes('反着说'), '此刻：反讽要挑明是反着说的 ' + line);
ok(toneOf(readState(conn), lr).includes('别当夸'), '口气：反讽别当夸');

setState(conn, { mood: 0 });
r = react(conn, '你是天下第一聪明', { session_id: 's1' });
ok(r.wrote && r.kind === '哄', 'react：天下第一 → 哄');
ok(readState(conn).mood > 0 && readState(conn).mood < 0.05, '哄只轻轻抬一点');
row = rowOf(r.id);
ok(row.title === '被夸（哄）：聪明', '哄标题对: ' + row.title);
ok(Number(row.weight) === 0.7, '哄不提权重（仍是 0.7 档）');
lr = lastReact(conn);
ok(lr && lr.kind === '哄', 'lastReact 认得出哄');
line = nowLine(conn);
ok(line.includes('听着像哄'), '此刻：哄要提醒先别飘');
ok(toneOf({}, lr).includes('先别飘'), '口气：哄先别飘');

setState(conn, { mood: 0 });
r = react(conn, '哈哈你真可爱', { session_id: 's1' });
ok(r.wrote && r.kind === '逗', 'react：哈哈你真可爱 → 逗');
lr = lastReact(conn);
ok(lr && lr.kind === '逗', 'lastReact 认得出逗');
line = nowLine(conn);
ok(line.includes('他在逗你玩'), '此刻：逗 ' + line);
ok(toneOf({}, lr).includes('回一句嘴'), '口气：逗可以回嘴');

setState(conn, { mood: 0 });
r = react(conn, '你真可爱', { session_id: 's1' });
ok(r.wrote && r.kind === '真夸', 'react：你真可爱 → 真夸');
ok(readState(conn).mood > 0.03, '真夸照旧抬 mood');
row = rowOf(r.id);
ok(row.title === '被夸：可爱', '真夸标题照旧: ' + row.title);
lr = lastReact(conn);
ok(lr && lr.kind === '真夸', 'lastReact 真夸');
line = nowLine(conn);
ok(line.includes('他刚夸了你一句（「可爱」），心里还热着'), '真夸的此刻行照旧');

setState(conn, { mood: 0.2 });
r = react(conn, '你错了', { session_id: 's1' });
ok(r.wrote && r.kind === '真说', 'react：你错了 → 真说');
lr = lastReact(conn);
ok(lr && lr.kind === '真说', 'lastReact 真说');
ok(toneOf({}, lr).includes('刚被戳了'), '口气：真说照旧');
row = rowOf(r.id);
ok(row.title === '被说：错了' && Number(row.weight) === 0.1, '真说标题与权重照旧');

r = react(conn, '哈哈小笨蛋', { session_id: 's1' });
ok(r.wrote && r.kind === '玩闹', 'react：哈哈小笨蛋 → 玩闹');
lr = lastReact(conn);
ok(lr && lr.kind === '玩闹', 'lastReact 认得出玩闹');
line = nowLine(conn);
ok(line.includes('他在笑骂你'), '此刻：玩闹 ' + line);

setState(conn, { mood: 0 });
r = react(conn, '谢谢你', { session_id: 's1' });
ok(r.wrote && r.light === true && r.kind === '客气', 'react：谢谢你 → 客气轻');
ok(Math.abs(readState(conn).mood) < 1e-6, '客气不动 mood');

// ---------- 5. 判不出花样的：照旧 ----------
const plain = appraise('你最好了', judge('你最好了') ?? { cue: '最好', affect: 0.5, mood: 0.05 });
ok(['真夸', '哄'].includes(plain.kind), '没把握的别乱扣帽子');

conn.db.close();
console.log(`OK 评价层测试通过（${n} 条断言）`);
