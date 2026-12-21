// 回归五步 · 冒烟测试
import { openDb, dayOf, DAY } from '../lib/db.mjs';
import { tmpDb } from './_tmpdb.mjs';
import { remember } from '../lib/mem.mjs';
import { recordTurn } from '../lib/turns.mjs';
import { STEPS, reviewDue, draftReview, writeReview, listReviews, reviewLine, getReview } from '../lib/review.mjs';

const file = process.argv[2] || tmpDb('test-review');
const conn = openDb(file);

const base = new Date();
const y = base.getFullYear(), m = String(base.getMonth() + 1).padStart(2, '0'), d = String(base.getDate()).padStart(2, '0');
const today = `${y}-${m}-${d}`;
const at = (hh, mm = 0) => new Date(`${today}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00`).getTime();

// 1. 白天不提醒、21:30 后没写才提醒
const r1 = reviewDue(conn, at(10, 0));
const r2 = reviewDue(conn, at(22, 0));
console.log('due 10:00?', r1, '| due 22:00?', r2);
if (r1) throw new Error('白天不该提醒');
if (!r2) throw new Error('22:00 应该提醒');

// 2. 备料：今天记了几条、说了几轮、五个问题都在
recordTurn(conn, { session_id: 's1', role: 'user', text: '今天把回归五步补上' });
recordTurn(conn, { session_id: 's1', role: 'assistant', text: '好，先看年轮里日记和定时任务怎么写的' });
remember(conn, { layer: 'fact', source: 'user', title: '回归五步每天收工前做', text: '回归五步每天收工前做', importance: 0.7 });
const draft = draftReview(conn, at(22, 10));
console.log('备料:\n' + draft.text);
for (const s of STEPS) {
  if (!draft.text.includes(`${s.key}（${s.label}）`)) throw new Error('备料缺一步: ' + s.key);
}

// 3. 不写判断不认
const bad = writeReview(conn, { judge: '  ', now: at(22, 20) });
console.log('空 judge:', JSON.stringify(bad));
if (bad.ok) throw new Error('空 judge 不该通过');

// 4. 写下五步
const w = writeReview(conn, {
  judge: '回归五步该由我自己每天写，不是让模型替我写',
  right: '把 QQ 断线和说明书的缺口当正事修了',
  wrong: '几条候选命令没先验证就当成品给人',
  tomorrow: '先把回归五步跑一遍，再动规则手册',
  words: '晚上别熬太晚',
  now: at(22, 30),
});
console.log('写:', JSON.stringify(w));
if (!w.ok || !w.id) throw new Error('没写进去');
const row = getReview(conn, today);
if (!row) throw new Error('查不到今天的回归');
const parsed = JSON.parse(row.thought);
if (parsed.judge !== '回归五步该由我自己每天写，不是让模型替我写') throw new Error('judge 不对');
if (!w.neuronId) throw new Error('没留记忆神经元');
const n = conn.db.prepare('SELECT layer,title FROM neuron WHERE id=?').get(w.neuronId);
console.log('留的记忆:', n.layer, n.title);
if (n.layer !== 'contextual' || !n.title.startsWith(`复盘 ${today}`)) throw new Error('神经元不对');

// 5. 写完不再提醒，注入行换成「明天先」
console.log('写完 due?', reviewDue(conn, at(22, 40)));
console.log('注入行(写后):', reviewLine(conn, at(22, 40)));
const after = reviewLine(conn, at(22, 40));
if (after.includes('还没做')) throw new Error('写完还提醒');
if (!after.includes('先把回归五步跑一遍')) throw new Error('注入行没带明天第一件事');

// 6. 第二天：带出昨天定的第一步
const next = reviewLine(conn, at(9, 0) + DAY);
console.log('注入行(明天上午):', next);
if (!next.includes('昨天复盘定的第一步') || !next.includes('先把回归五步跑一遍')) throw new Error('第二天没带出昨天计划');

// 7. list
const list = listReviews(conn, 5);
console.log('列表:', list.map((r) => `${r.day} ${r.judge}`).join(' | '));
if (!list.length || list[0].day !== today) throw new Error('list 不对');

console.log('OK 回归五步测试通过');
conn.db.close();
