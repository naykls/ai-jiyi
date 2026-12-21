// 对不上提醒（0.18.0）· 测试：抽断言、跟库对、存一次给下一轮、过期作废
import { existsSync, unlinkSync } from 'node:fs';
import { tmpDb } from './_tmpdb.mjs';
import { openDb } from '../lib/db.mjs';
import { remember } from '../lib/mem.mjs';
import { recordTurn } from '../lib/turns.mjs';
import {
  stripCode, extractAssertions, loadCorpus, findMismatches, saveDoubt, takeDoubt, doubtLine, spokenTextOf,
  recordSuspects, suspectCount, listSuspects, clearSuspects,
} from '../lib/mismatch.mjs';

const file = process.argv[2] || tmpDb('test-mismatch');
if (file !== ':memory:' && existsSync(file)) unlinkSync(file);
const conn = openDb(file);
const now = new Date(2026, 11, 15, 10, 0).getTime();
const HOUR = 3600e3;

let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };

// ---------- 1. 去代码：代码块/行内/网址/路径里的不算 ----------
const code = '看这个 `2026-01-01` 和 https://example.com/2025/03/04 还有 D:\\temp\\2024-05-06.txt\n```\n2023-02-02 「假的」\n```\n真的：12 月 15 日';
const stripped = stripCode(code);
ok(!stripped.includes('2026-01-01') && !stripped.includes('2025/03/04') && !stripped.includes('2023-02-02'), '代码/网址/路径应被剥掉');
ok(stripped.includes('12 月 15 日'), '正文里的日期要留下');

// ---------- 2. 抽断言 ----------
let a = extractAssertions('12 月 13 日那天你说过「我明天再来」');
ok(a.some((x) => x.kind === 'date' && x.md === '1213'), '应抽出 12 月 13 日');
ok(a.some((x) => x.kind === 'quote' && x.raw === '我明天再来'), '应抽出引号里的话');
a = extractAssertions('2026-12-15 下午做的');
ok(a.filter((x) => x.kind === 'date').length === 1 && a.find((x) => x.kind === 'date').key === '20261215', '完整日期只算一条，key=20261215');
a = extractAssertions('你说你叫 Basalt');
ok(a.some((x) => x.kind === 'name' && x.raw === 'Basalt'), '带「你叫」口吻的英文名应抽出');
a = extractAssertions('DSH 的插件机制挺绕的');
ok(!a.some((x) => x.kind === 'name'), '没有记忆口吻的技术词不算');
a = extractAssertions('去年我们说过「前面……后面」');
ok(a.find((x) => x.kind === 'quote')?.parts.length === 2, '引号里的省略号要拆成两段');
a = extractAssertions('他说“不带书名号的引语”');
ok(a.some((x) => x.kind === 'quote' && x.raw === '不带书名号的引语'), '中文双引号也算');
a = extractAssertions('我想借「对不上」提醒这一样');
ok(!a.some((x) => x.kind === 'quote'), '没有引话口吻的「」只是强调，不算引语');
ok(spokenTextOf([{ type: 'reasoning', text: '想想想' }, { type: 'text', text: '说出口' }]) === '说出口', 'spokenTextOf 只要 text 块');

// ---------- 3. 造底：记忆、对话、日期时间戳 ----------
remember(conn, { layer: 'contextual', source: 'self', title: '他答应过的事', text: '他说「我明天再来」，约的 2026-12-14。', created_at: now - 26 * HOUR });
remember(conn, { layer: 'contextual', source: 'self', title: '聊聊 BARD', text: '他说 BARD 那个仓库先别装，只说说能借啥。', created_at: now - 26 * HOUR });
recordTurn(conn, { session_id: 's1', role: 'user', text: '我们 12 月 13 日晚上聊过那个仓库。' }, now);
const fakeAssist = '今天 12 月 21 日我瞎说的，还有「没有谁说过这句」。';
recordTurn(conn, { session_id: 's1', role: 'assistant', text: fakeAssist }, now);
const EX = { excludeTurn: fakeAssist };

// ---------- 4. 对得上就不报 ----------
let m = findMismatches(conn, '你说过「我明天再来」，12 月 15 日还提过，12 月 13 日也聊过。', EX);
ok(m.length === 0, `对得上的不该报：${JSON.stringify(m.map((x) => x.raw))}`);
m = findMismatches(conn, '你说过「我明天再来」，就是 2026-12-14 那天说的。', EX);
ok(m.length === 0, '完整日期也应命中（neuron 文本里）');
m = findMismatches(conn, '你说你叫 Basalt 来着。', EX);
ok(m.length === 1 && m[0].kind === 'name', '库里没有的名字应报一条');

// ---------- 5. 对不上就报；且当前 assistant 自己写的不能算底 ----------
m = findMismatches(conn, '你 12 月 20 日说过「我明天再来」。', EX);
ok(m.length === 1 && m[0].kind === 'date' && m[0].raw.includes('20'), '没发生过的日期应报');
m = findMismatches(conn, '你说过「没有谁说过这句」。', EX);
ok(m.length === 1 && m[0].kind === 'quote', '库里没有的引语应报');
m = findMismatches(conn, '就是 12 月 21 日那天。', { excludeTurn: '今天 12 月 21 日我瞎说的，还有「没有谁说过这句」。' });
ok(m.length === 1 && m[0].kind === 'date', '要排除当前这条 assistant 回复，不然自己证明自己');
m = findMismatches(conn, '你 12 月 20 日说 Basalt 走了，还说「没这句」。', EX);
ok(m.length <= 2, '最多只报 2 条');
ok(m[0].kind !== 'name', '日期/引语优先于英文名');
ok(m.some((x) => x.kind === 'date' || x.kind === 'quote'), '前两条里应有日期或引语');

// ---------- 6. 存一次给下一轮，取一次就删；过期作废 ----------
ok(doubtLine([]) === '' && doubtLine(null) === '', '没东西就空串');
const items = findMismatches(conn, '你 12 月 20 日说过「我明天再来」。', EX);
const dl = doubtLine(items);
ok(dl.startsWith('- 对不上：') && dl.includes('12 月 20 日') && dl.includes('存疑') && dl.length <= 120, `注入行要短而像话：${dl.length}`);
ok(saveDoubt(conn, items, now) === true, 'saveDoubt 成功');
let got = takeDoubt(conn, now + 1000);
ok(got.length === 1 && got[0].raw.includes('20'), 'takeDoubt 取回存的那条');
ok(takeDoubt(conn, now + 2000).length === 0, '取一次就该删掉');
saveDoubt(conn, items, now - 7 * HOUR);
ok(takeDoubt(conn, now).length === 0, '超过 6 小时应过期');
saveDoubt(conn, []);
ok(takeDoubt(conn, now).length === 0, '空数组不存');

// ---------- 7. 可疑记忆留痕（0.22.0）：哪句、对不上哪项、时间；不进 neuron ----------
ok(suspectCount(conn) === 0, '一开始没有存疑');
const nBefore = conn.db.prepare('SELECT COUNT(*) c FROM neuron').get().c;
const sItems = findMismatches(conn, '你 12 月 20 日说过「我明天再来」。', EX);
ok(sItems.length >= 1, '造一条对不上的');
const rn = recordSuspects(conn, sItems, { session_id: 's1', text: '你 12 月 20 日说过「我明天再来」。', now });
ok(rn === sItems.length && suspectCount(conn) === sItems.length, '每条对不上留一笔存疑');
const sl = listSuspects(conn);
ok(sl.length === sItems.length && sl.every((r) => r.raw && r.kind && r.created_at === now), '存疑要记：哪句(kind/raw)、对不上哪项、什么时候');
ok(sl.some((r) => r.hint && r.hint.includes('12 月 20 日')), '还要带当时那段原话');
ok(conn.db.prepare('SELECT COUNT(*) c FROM neuron').get().c === nBefore, '存疑不进 neuron，不当事实');
ok(recordSuspects(conn, sItems, { now: now + 5 }) === sItems.length && suspectCount(conn) === sItems.length, '同一条再对不上只累次数');
ok(listSuspects(conn)[0].times >= 2, '次数要加');
ok(clearSuspects(conn, null, now + 10) === sItems.length && suspectCount(conn) === 0, 'clearSuspects 能划掉');
ok(listSuspects(conn, { status: 'cleared' }).length === sItems.length, '划掉的还能查到');

console.log(`OK 对不上提醒测试通过（${n} 条断言）`);
