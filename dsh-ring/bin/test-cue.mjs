// 翻到（0.37.0 / 0.37.1）· 测试：拿一句话去旧账里翻；分数够的留到下一轮；开场调两回都在
import { existsSync, unlinkSync } from 'node:fs';
import { tmpDb } from './_tmpdb.mjs';
import { openDb } from '../lib/db.mjs';
import { remember } from '../lib/mem.mjs';
import { scanCue, cueLine, cueCount, cueQualifies } from '../lib/cue.mjs';

const file = process.argv[2] || tmpDb('test-cue');
if (file !== ':memory:' && existsSync(file)) unlinkSync(file);
const conn = openDb(file);
const now = new Date(2026, 11, 19, 15, 40).getTime();
const H = 3600e3;

let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };

// ---------- 1. 判据：分够，或分略低但语义确实近 ----------
ok(cueQualifies({ score: 0.8, cos: 0.4 }) === true, '0.8 分算够');
ok(cueQualifies({ score: 0.65, cos: 0.7 }) === true, '0.65 分 + cos 0.7 算够');
ok(cueQualifies({ score: 0.65, cos: 0.3 }) === false, '0.65 但 cos 低不算');
ok(cueQualifies({ score: 0.55, cos: 0.9 }) === false, '分不到 0.6 不算');
ok(cueQualifies({ score: 0.6176, cos: 0.457 }) === false, '实测噪音（今天天气）不该过');

// ---------- 2. 造底：几条真样子的旧事 ----------
const a1 = remember(conn, { layer: 'knowledge', source: 'self', title: '星幻Annie 18层记忆架构要点', text: '18 层记忆架构：地基 12 层，升级 6 层；第 9 层叫「碰一碰」，用本机小模型翻旧事，一次给 3 条。', created_at: now - 30 * H });
const a2 = remember(conn, { layer: 'fact', source: 'user', title: 'TA 12-18 在鹤壁开庭', text: 'TA 12-18 9:30 在鹤壁市山城区法院开庭，售假案。', created_at: now - 26 * H });
const a3 = remember(conn, { layer: 'fact', source: 'user', title: 'TA家判决结果', text: '判决：判二缓三，罚金十万；父亲三年实刑，罚三十三万。', created_at: now - 20 * H });
const id1 = Number(a1?.id ?? a1);
const id2 = Number(a2?.id ?? a2);
const id3 = Number(a3?.id ?? a3);
ok(id1 > 0 && id2 > 0 && id3 > 0, 'remember 要能拿到 id');
await new Promise((r) => setTimeout(r, 1500)); // 等 remember 的向量异步落库（8098 语义服务）

// ---------- 3. 一句真问旧事 → 翻得到 ----------
let h = await scanCue(conn, '开庭', { now });
ok(h.length >= 1 && h.some((x) => x.id === id2), `「开庭」该翻到 #${id2}：${JSON.stringify(h)}`);
ok(h.every((x) => x.score >= 0.72), '翻到的分都在 0.72 以上');
ok(cueCount(conn) === h.length, '翻到的要挂在 state 里等下一轮取走');
let line = cueLine(conn, { now: now + 1000 });
ok(line.startsWith('- 翻到：') && line.includes(`#${id2}`) && line.includes('selfmem_recall'), `注入行要像话：${line}`);
ok(line.length <= 160, `翻到 行别太长：${line.length}`);
ok(cueLine(conn, { now: now + 1200 }) === line, '0.37.1：开场调两回，两回都得拿到同一行（只读不删）');
ok(cueCount(conn) === h.length, '读完还在 state 里，没被吞掉');

// ---------- 4. 字面不重、意思近的也翻得到（语义层） ----------
h = await scanCue(conn, '十八层记忆架构是怎么分的', { now: now + 10 * 60e3 });
ok(h.some((x) => x.id === id1), `换个说法也该翻到 #${id1}：${JSON.stringify(h)}`);
cueLine(conn, { now: now + 10 * 60e3 + 1 });

// ---------- 5. 噪音不报 ----------
h = await scanCue(conn, '今天天气真不错，哈哈哈', { now: now + 20 * 60e3 });
ok(h.length === 0 && cueCount(conn) === 0, `噪音不该翻出东西：${JSON.stringify(h)}`);
ok((await scanCue(conn, '好', { now })).length === 0, '太短不翻');
ok((await scanCue(conn, '[SCHEDULE REMINDER] 开庭', { now })).length === 0, '方括号提醒不翻');
ok((await scanCue(conn, '<selfmem>开庭</selfmem>', { now })).length === 0, '记忆块不翻');

// ---------- 6. 已经在常驻行里的（skip）不重复占字 ----------
h = await scanCue(conn, '开庭', { now: now + 21 * 60e3 });
ok(h.length >= 1, '再问一次开庭还能翻到');
line = cueLine(conn, { now: now + 21 * 60e3 + 1, skip: h.map((x) => x.id) });
ok(line === '', 'skip 掉的条目不该再出现在行里');

// ---------- 7. 说下一句：上一句的翻到换掉，只挂新的 ----------
await scanCue(conn, '开庭', { now: now + 22 * 60e3 });
await scanCue(conn, '十八层记忆架构是怎么分的', { now: now + 22 * 60e3 + 1000 });
line = cueLine(conn, { now: now + 22 * 60e3 + 2000 });
ok(line.includes(`#${id1}`) && !line.includes(`#${id2}`), `说下一句就换新的，旧的别赖着：${line}`);

// ---------- 8. 半小时没取走就作废 ----------
await scanCue(conn, '开庭', { now: now + 23 * 60e3 });
ok(cueCount(conn) >= 1, '挂上了');
ok(cueLine(conn, { now: now + 23 * 60e3 + 31 * 60e3 }) === '', '超过 30 分钟没取走就作废');
ok(cueCount(conn) === 0, '作废的也删干净');

// ---------- 9. 一最多三条 ----------
const many = remember(conn, { layer: 'knowledge', source: 'self', title: '开庭台账第二条', text: '开庭那天要带身份证、判决书、罚金票据。', created_at: now - 3 * H });
void many;
await scanCue(conn, '开庭', { now: now + 30 * 60e3 });
line = cueLine(conn, { now: now + 30 * 60e3 + 1 });
ok((line.match(/#\d+/g) || []).length <= 3, `最多三条：${line}`);

console.log(`OK 翻到测试通过（${n} 条断言）`);
