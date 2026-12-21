// 该查了（0.34.0）· 测试：撞字、口气、去重、取走、过期
import { existsSync, unlinkSync } from 'node:fs';
import { tmpDb } from './_tmpdb.mjs';
import { openDb } from '../lib/db.mjs';
import { remember } from '../lib/mem.mjs';
import { textChars, scanCollide, takeCollide, collideLine, collideCount } from '../lib/collide.mjs';

const file = process.argv[2] || tmpDb('test-collide');
if (file !== ':memory:' && existsSync(file)) unlinkSync(file);
const conn = openDb(file);
const now = new Date(2026, 11, 18, 15, 30).getTime();
const HOUR = 3600e3;

let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };

// ---------- 1. 取字：去常见字、去代码链接、留英文词 ----------
const cs = textChars('今天上午已经开完庭了，DSH 的事回头说');
ok(cs.has('开') && cs.has('庭') && cs.has('完'), '要留下 开/庭/完 这种可撞的字');
ok(!cs.has('今') && !cs.has('天') && !cs.has('已') && !cs.has('经') && !cs.has('了'), '常见字不该留');
ok(cs.has('dsh'), '英文词留下（小写）');
ok(textChars('看 `2026-01-01` https://example.com/a').size === 0, '代码/链接不算');

// ---------- 2. 造底：两条旧记录 ----------
const f1 = remember(conn, { layer: 'fact', source: 'user', title: 'TA12-18开庭', text: 'TA 12-18 9:30 在鹤壁市山城区法院开庭（售假案，判二缓三）。开完庭他说要回家。', created_at: now - 20 * HOUR });
const f3 = remember(conn, { layer: 'knowledge', source: 'self', title: '年轮 0.21.0 心愿本', text: '开完会就去做，已经记下的事到点自己去做。', created_at: now - 30 * HOUR });
const f2 = remember(conn, { layer: 'fact', source: 'user', title: 'TA家判决结果', text: 'TA判二缓三罚十万；父亲三年实刑、罚三十三万。', created_at: now - 2 * HOUR });
const id1 = Number(f1?.id ?? f1);
const id2 = Number(f2?.id ?? f2);
ok(id1 > 0 && id2 > 0, 'remember 要能拿到 id');

// ---------- 3. 没口气（只是提到）——不报 ----------
let h = scanCollide(conn, '开庭前我想先问问律师', { now });
ok(h.length === 0 && collideCount(conn) === 0, '只是提到、没有「新进展」口气，不算撞');
// 太短、方括号开头的提醒——不报
ok(scanCollide(conn, '完了', { now }).length === 0, '太短不报');
ok(scanCollide(conn, '[SCHEDULE REMINDER] 已经完了', { now }).length === 0, '方括号提醒不报');

// ---------- 4. 撞上了：有新进展口气 + 撞字 ≥2 ----------
h = scanCollide(conn, '今天上午已经开完庭了', { now });
ok(h.length >= 1 && h.some((x) => x.id === id1), `开庭那句应该撞上 #${id1}：${JSON.stringify(h)}`);
ok(collideCount(conn) === h.length, '撞上的要挂在 state 里等下一轮取走');
const line = collideLine(conn, now + 1000);
ok(line.startsWith('- 该查了：') && line.includes(`#${id1}`) && line.includes('先翻一翻'), `注入行要短而像话：${line}`);
ok(line.length <= 130, `该查了 行别太长：${line.length}`);
ok(collideCount(conn) === 0 && collideLine(conn, now + 2000) === '', '取一次就删');

// ---------- 5. 同一张旧记录 12 小时内不再报 ----------
ok(scanCollide(conn, '今天上午已经开完庭了', { now: now + 5000 }).length === 0, '同一张旧记录 12 小时内只提醒一次');
ok(scanCollide(conn, '判决下来了，判二缓三罚十万', { now: now + 5000 }).some((x) => x.id === id2), '另一张旧记录（判决结果）没报过，应该撞上');
// 上面这次已挂上，先取走
takeCollide(conn, now + 6000);

// ---------- 6. 旧记录撞光了就不报；不相关的也不报 ----------
ok(scanCollide(conn, '今天天气真不错，我去河边走走了', { now }).length === 0, '不相干的话不该乱报');

// ---------- 7. 12 小时后可以再报 ----------
ok(scanCollide(conn, '今天上午已经开完庭了', { now: now + 13 * HOUR }).some((x) => x.id === id1), '过了 12 小时可以再提醒');

// ---------- 8. 过期作废（6 小时没取走） ----------
takeCollide(conn, now + 13 * HOUR + 10);
const h3 = scanCollide(conn, '今天上午已经开完庭了', { now: now + 26 * HOUR });
ok(h3.length >= 1, '26 小时后又可以撞上');
ok(takeCollide(conn, now + 26 * HOUR + 7 * HOUR).length === 0, '超过 6 小时没取走就作废');

// ---------- 9. 没撞上就什么都不挂 ----------
ok(scanCollide(conn, '我把钱还了', { now: now + 30 * HOUR }).length === 0, '没撞字不报');
ok(collideCount(conn) === 0, 'state 干净');

console.log(`OK 该查了测试通过（${n} 条断言）`);


