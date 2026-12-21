// 年轮 0.27.0 测试：接活有验收（wish.accept / progress）+ 经验可写进规矩手册（rule=true）
import { openDb } from '../lib/db.mjs';
import { addWish, getWish, listWishes, noteWishProgress, closeWish } from '../lib/wish.mjs';
import { recordLesson } from '../lib/credit.mjs';
import { listRules } from '../lib/manual.mjs';

const conn = openDb(':memory:');
let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };

// ---------- 1. 接活先写验收 ----------
const a = addWish(conn, { title: '写验收测试', why: '测', after_min: 10, accept: '测试通过就算完' });
ok(a.ok, 'addWish 带 accept 成功');
ok(getWish(conn, a.id).accept === '测试通过就算完', 'accept 存进去了');
const b = addWish(conn, { title: '没写验收的一条', after_min: 10 });
ok(getWish(conn, b.id).accept == null, '没给 accept 就是空');
addWish(conn, { title: '没写验收的一条', accept: '后来补的验收' });
ok(getWish(conn, b.id).accept === '后来补的验收', '同名 add 可以把 accept 补上');

// ---------- 2. 记进度 ----------
ok(noteWishProgress(conn, a.id, '做到第二步，下一步收尾') === true, 'noteWishProgress 成功');
let w = getWish(conn, a.id);
ok(w.progress === '做到第二步，下一步收尾' && Number(w.progress_at) > 0, 'progress / progress_at 写入');
ok(noteWishProgress(conn, a.id, '   ') === false, '空进度不记');
closeWish(conn, a.id, '完了');
ok(noteWishProgress(conn, a.id, '关了还记') === false, '关了的心愿不记进度');
const all = listWishes(conn, { status: 'all' });
ok(all.find((r) => r.id === a.id).accept === '测试通过就算完', 'listWishes 带 accept');
ok(listWishes(conn).find((r) => r.id === b.id).accept === '后来补的验收', 'open 那条也带 accept');

// ---------- 3. 经验写进规矩手册 ----------
const l1 = recordLesson(conn, { kind: 'fix', id: 1, title: '验收测试', lesson: '以后先写验收再动手', result: '通过', rule: true });
ok(l1 && l1.id > 0 && Number(l1.ruleId) > 0, 'rule=true 写了规矩手册');
const rr = listRules(conn).find((r) => r.id === l1.ruleId);
ok(rr && rr.topic === '经验' && rr.rule.includes('以后先写验收再动手'), '规矩手册里是这条经验');
const l2 = recordLesson(conn, { kind: 'fix', id: 2, title: '不写规矩', lesson: '只是一次性的经验', result: '过' });
ok(l2 && l2.id > 0 && l2.ruleId === null, 'rule 不给就不写手册');
const l3 = recordLesson(conn, { kind: 'fix', id: 3, title: '重复的规矩', lesson: '以后先写验收再动手', rule: true });
ok(l3 && l3.id > 0 && l3.ruleId === null, '同一条规矩已在手册 → 不重复写也不炸');

console.log(`OK 接活有验收 + 经验进规矩手册（0.27.0）测试通过（${n} 条断言）`);
