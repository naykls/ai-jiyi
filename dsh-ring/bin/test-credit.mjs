// 经验回收 + 做成算成长（0.23.0）· 测试：done 后落「做成：…」并提权重；lesson 存成 knowledge「经验：…」
import { existsSync, unlinkSync } from 'node:fs';
import { openDb } from '../lib/db.mjs';
import { addFix, closeFix, getFix } from '../lib/fix.mjs';
import { addWish, closeWish, getWish } from '../lib/wish.mjs';
import { recordLesson, creditDone, creditStats } from '../lib/credit.mjs';

const file = process.argv[2] || ':memory:';
if (file !== ':memory:' && existsSync(file)) unlinkSync(file);
const conn = openDb(file);
const now = new Date(2026, 11, 16, 1, 50).getTime();

let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };
const neuron = (id) => conn.db.prepare('SELECT * FROM neuron WHERE id=?').get(Number(id));
const count = () => conn.db.prepare('SELECT COUNT(*) c FROM neuron').get().c;

// ---------- 1. 空 lesson 不记 ----------
ok(recordLesson(conn, { kind: 'fix', id: 1, title: 'x', lesson: '   ' }) === null, '空 lesson 返回 null');
ok(count() === 0, '空 lesson 不多写 neuron');

// ---------- 2. 待修 done → 记成「做成」+ 提权重 ----------
let r = addFix(conn, { title: '晚整理失败：fetch failed', detail: 'TypeError: fetch failed', source: '晚整理' });
ok(r.ok && r.id > 0, 'addFix ok');
const fid = r.id;
ok(closeFix(conn, fid, { resolution: '重启 Basalt，6000 maxTokens 重跑成功' }) === true, 'closeFix ok');
ok(creditStats(conn).done === 0 && creditStats(conn).lessons === 0, '一开始没有做成/经验');
const c1 = creditDone(conn, { kind: 'fix', id: fid, title: getFix(conn, fid).title, result: '重启 Basalt，6000 maxTokens 重跑成功', now });
ok(c1.id > 0, 'creditDone 返回新 id');
let row = neuron(c1.id);
ok(row.layer === 'episode' && row.title === '做成：晚整理失败：fetch failed', `做成标题：${row.title}`);
ok(row.text.includes('修好了') && row.text.includes('重启 Basalt'), '正文要写「把什么修好了」');
ok(Number(row.importance) >= 0.68 && Number(row.stability) >= 60, '做成的事有分量');
ok(Number(row.weight) === 1.0, `做成的事提权重到 1.0（实际 ${row.weight}）`);
ok(row.source === 'self', 'source 只能 user/self/tool——用 self，靠标题前缀区分');

// ---------- 3. 经验回收：一句话成 knowledge ----------
const l1 = recordLesson(conn, { kind: 'fix', id: fid, title: getFix(conn, fid).title, lesson: '晚整理先看 8100 健康，三分钟能重跑就重跑', result: '重启 Basalt', now });
ok(l1 && l1.id > 0 && l1.title.startsWith('经验：'), '经验条目标题带前缀');
row = neuron(l1.id);
ok(row.layer === 'knowledge' && row.title === '经验：晚整理失败：fetch failed', '经验是 knowledge 层');
ok(row.text.includes('晚整理先看 8100 健康'), '经验正文要含那句话');
ok(row.text.includes('重启 Basalt'), '经验正文带当时怎么修的');
ok(row.source === 'self', 'source=self');
ok(Number(row.importance) === 0.62 && Number(row.stability) === 180, '经验条目分量');

// ---------- 4. 心愿 done 同理 ----------
const w = addWish(conn, { title: '把年轮 0.20.0 和 0.21.0 自己验收一遍', why: '说过的版本要自己验收', after_min: 30 });
ok(w.ok, 'addWish ok');
ok(closeWish(conn, w.id, '自己验收一遍：全过') === true, 'closeWish ok');
const c2 = creditDone(conn, { kind: 'wish', id: w.id, title: getWish(conn, w.id).title, result: '自己验收一遍：全过', now });
row = neuron(c2.id);
ok(row.layer === 'episode' && row.title.startsWith('做成：'), '心愿做完也记成做成');
ok(row.text.includes('做完了'), 'wish 的动词是 做完了');
const l2 = recordLesson(conn, { kind: 'wish', id: w.id, title: getWish(conn, w.id).title, lesson: '验收先说清验收哪几样，再逐条打勾', result: '自己验收一遍：全过', now });
row = neuron(l2.id);
ok(row.layer === 'knowledge' && row.title.startsWith('经验：') && row.text.includes('验收先说清'), '心愿也长经验');

// ---------- 5. 统计 ----------
const st = creditStats(conn);
ok(st.done === 2 && st.lessons === 2, `creditStats：${JSON.stringify(st)}`);

// ---------- 6. 没有 result 的 lesson 也写得成 ----------
const l3 = recordLesson(conn, { kind: 'fix', id: 999, title: '没写交代的一条', lesson: '先复现', result: '', now });
row = neuron(l3.id);
ok(row && row.text.includes('来自待修 #999'), '没有 result 时回落到 来自待修 #id');

console.log(`OK 经验回收 + 做成算成长测试通过（${n} 条断言）`);
