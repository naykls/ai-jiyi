// 待修本（0.17.0）· 测试：记一笔、去重、到点挑出来、注入行、修好/放弃/又犯
import { existsSync, unlinkSync } from 'node:fs';
import { tmpDb } from './_tmpdb.mjs';
import { openDb } from '../lib/db.mjs';
import {
  addFix, listFixes, getFix, closeFix, dropFix, reopenFix, noteTry, fixLine, fixesDue, fixStats, fixGapMs,
} from '../lib/fix.mjs';

const file = process.argv[2] || tmpDb('test-fix');
if (file !== ':memory:' && existsSync(file)) unlinkSync(file);
const conn = openDb(file);
const now = new Date(2026, 11, 15, 10, 0).getTime();
const HOUR = 3600e3;

let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };

// ---------- 1. 空库 ----------
ok(fixLine(conn) === '', '空库不该有「待修」行');
ok(fixesDue(conn, now).length === 0, '空库没有到点的待修');
ok(fixStats(conn).open === 0, '空库 open 应为 0');

// ---------- 1b. 叫醒退避（0.18.0）：连醒 n 次，下次最少隔 1h×1.8^n，封顶 12h ----------
ok(fixGapMs(0) === 60 * 60_000, '没连醒过：1 小时');
ok(fixGapMs(1) === Math.round(60 * 60_000 * 1.8), '连醒 1 次：1.8 小时');
ok(fixGapMs(2) === Math.round(60 * 60_000 * 1.8 ** 2), '连醒 2 次：3.24 小时');
ok(fixGapMs(3) > fixGapMs(2) && fixGapMs(4) > fixGapMs(3), '越连醒越久');
ok(fixGapMs(10) === 12 * 3600e3 && fixGapMs(99) === 12 * 3600e3, '封顶 12 小时');
ok(fixGapMs(-3) === 60 * 60_000 && fixGapMs('x') === 60 * 60_000, '坏值当 0 次');

// ---------- 2. 记一笔 + 同名去重 ----------
const a = addFix(conn, { title: '冲动层失败：fetch failed', detail: 'stack...', source: '冲动层', kind: 'error' });
ok(a.ok && a.dup === false, '第一次记应新建');
const a2 = addFix(conn, { title: '冲动层失败：fetch failed', detail: '', source: '冲动层', kind: 'error' });
ok(a2.ok && a2.dup === true && a2.id === a.id && a2.times === 2, '同名应并进旧条目并计数');
ok(listFixes(conn, { status: 'open' }).length === 1, 'open 只有一条');
ok(getFix(conn, a.id).detail === 'stack...', '重复时不带 detail 应保留旧 detail');
const a3 = addFix(conn, { title: '冲动层失败：fetch failed', detail: '新堆栈' });
ok(getFix(conn, a.id).detail === '新堆栈', '重复时带 detail 应更新');
ok(getFix(conn, a.id).times === 3, '第三次同名 times=3');

// ---------- 3. 注入行 ----------
const line = fixLine(conn);
ok(line.startsWith('- 待修：1 条 — '), '注入行抬头');
ok(line.includes(`#${a.id}`) && line.includes('待修'), '注入行带编号和字');
ok(line.length <= 150, `注入行要短（${line.length}）`);
ok(fixLine(conn, { budget: 10 }) === '', '预算太小时宁可不写');

// ---------- 4. 到点挑 ----------
let due = fixesDue(conn, now);
ok(due.length === 1 && due[0].id === a.id, '新条目没试过，应到点');
ok(noteTry(conn, a.id) === true, 'noteTry 成功');
ok(getFix(conn, a.id).tries === 1 && getFix(conn, a.id).last_try_at > 0, 'tries+1 且记了 last_try_at');
ok(fixesDue(conn, Date.now() + 1 * HOUR).length === 0, '刚试过 1 小时内不再叫');
ok(fixesDue(conn, Date.now() + 5 * HOUR).length === 1, '过 4 小时还没修好应再叫');

// ---------- 5. 修好 / 再犯 / 放弃 ----------
ok(closeFix(conn, a.id, { resolution: '把 fetch 超时改成 10 秒' }) === true, 'closeFix 成功');
ok(getFix(conn, a.id).status === 'fixed' && getFix(conn, a.id).resolution.includes('fetch'), '状态与结论写进去了');
ok(closeFix(conn, a.id) === false, '已关的不能再关');
ok(fixesDue(conn, now + 100 * HOUR).length === 0, '修好了就不再到点');
ok(fixLine(conn) === '', '修好了注入行应消失');
ok(listFixes(conn, { status: 'fixed' }).length === 1, 'fixed 能列出来');
ok(reopenFix(conn, a.id) === true, 'reopen 成功');
ok(getFix(conn, a.id).status === 'open' && getFix(conn, a.id).last_try_at === null, '重新打开要清掉 last_try_at');
ok(fixesDue(conn, now).length === 1, '又犯了应马上到点');
ok(dropFix(conn, a.id, '不值得修') === true, 'drop 成功');
ok(getFix(conn, a.id).status === 'dropped', '标成 dropped');
ok(fixStats(conn).open === 0 && fixStats(conn).fixed === 0 && fixStats(conn).dropped === 1, '统计对得上');

// ---------- 6. 关掉后再冒同样的毛病 = 新条目 ----------
const b = addFix(conn, { title: '冲动层失败：fetch failed', kind: 'error' });
ok(b.ok && b.dup === false && b.id !== a.id, '修好后同样标题应开新条目');
const c = addFix(conn, { title: '晚整理失败：JSON 解析失败' });
ok(c.ok && c.dup === false, '第二条待修');
const line2 = fixLine(conn);
ok(line2.startsWith('- 待修：2 条 — '), '两条都在注入行里');
ok(line2.includes(`#${b.id}`) && line2.includes(`#${c.id}`), '两条编号都在');
ok(line2.length <= 150, `两条也要短（${line2.length}）`);
ok(addFix(conn, { title: '   ' }).ok === false, '空标题应拒绝');

console.log(`OK 待修本测试通过（${n} 条断言）`);
