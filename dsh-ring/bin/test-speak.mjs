// 语言终枢 · 冒烟测试
import { openDb } from '../lib/db.mjs';
import { tmpDb } from './_tmpdb.mjs';
import { seedSpeak, addSpeak, recordFix, listSpeak, setSpeakEnabled, archiveSpeak, speakLine, speakRules, speakLint, SEED_SPEAK } from '../lib/speak.mjs';

const file = process.argv[2] || tmpDb('test-speak');
const conn = openDb(file);

// 1. 开库自动播种：voice / avoid / fix 三类都在
const all = listSpeak(conn);
console.log('种子:', all.length, '条（', [...new Set(all.map((r) => r.kind))].join('/'), '）');
if (all.length !== SEED_SPEAK.length) throw new Error(`种子数不对: ${all.length}`);
if (seedSpeak(conn) !== 0) throw new Error('再播种不该再插');

// 2. 注入行：开头「- 说话：」、带语气/纠正两类、不超预算
const line = speakLine(conn, { budget: 150 });
console.log('注入行:', line);
if (!line.startsWith('- 说话：')) throw new Error('注入行开头不对');
if (line.length > 150) throw new Error(`注入行超预算: ${line.length}`);
if (!line.includes('像人一样说话')) throw new Error('注入行没带最高优先级的 voice');
if (!line.includes('别堆结构腔')) throw new Error('注入行没带 avoid（0.33.4 起「少夹英文」等已挪按需）');

// 3. 加一条 + 同 kind 同句去重（次数累计、不新建）
const add = addSpeak(conn, { kind: 'voice', text: '不确定就 ask，不硬编', priority: 9 });
console.log('加:', JSON.stringify(add));
if (!add.ok || add.dup) throw new Error('加失败');
const dup = addSpeak(conn, { kind: 'voice', text: '不确定就 ask，不硬编', priority: 9 });
if (!dup.ok || !dup.dup || dup.id !== add.id) throw new Error('同句不该新建');
if (listSpeak(conn).find((r) => r.id === add.id).times !== 2) throw new Error('次数没累计');

// 4. 记下他的纠正：fix 带日期和原话，进注入行最前
const fx = recordFix(conn, { said: '别用英文啦！', fix: '中文优先，英文只在有必要时出现', why: '测试' });
console.log('纠正:', JSON.stringify(fx));
if (!fx.ok) throw new Error('recordFix 失败');
const row = listSpeak(conn, { kind: 'fix' }).find((r) => r.id === fx.id);
if (!row || !row.why.includes('别用英文啦') || !row.why.includes('他说')) throw new Error('why 没记住原话');
const line2 = speakLine(conn, { budget: 300 });
if (!line2.includes('中文优先，英文只在有必要时出现')) throw new Error('新纠正没进注入行');
if (line2.indexOf('中文优先') > line2.indexOf('像人一样说话')) throw new Error('新纠正没排在前面');

// 5. 关一条 → 注入行里没有；归档一条 → list 里没有
if (!setSpeakEnabled(conn, fx.id, false)) throw new Error('关失败');
if (speakLine(conn, { budget: 300 }).includes('中文优先')) throw new Error('关了还注入');
if (!archiveSpeak(conn, fx.id)) throw new Error('归档失败');
if (listSpeak(conn).some((r) => r.id === fx.id)) throw new Error('归档后 list 还看得到');

// 6. 给 prompt 用的短句
const rules = speakRules(conn, { limit: 4 });
console.log('prompt 短句:', rules.length, '条');
if (!rules.length || rules.length > 4) throw new Error('speakRules 数量不对');

// 7. 自检：AI 腔 / 英文堆太多能报出来，短白话不报
const bad = speakLint('综上所述，首先我们要做的是赋能业务，这个改动呢它是作为一个 AI 我有以下几点建议，我们需要把底层逻辑讲清楚。');
console.log('lint 坏的:', bad.issues);
if (bad.ok) throw new Error('AI 腔没报出来');
const good = speakLint('好，我这就去看。');
if (!good.ok) throw new Error('短白话不该报: ' + good.issues.join('; '));

// 8. 预算很小时不乱给半句
if (speakLine(conn, { budget: 6 }) !== '') throw new Error('预算太小时应返回空');

// 9. 0.28.0 结构腔 + 留白（标准来自 dsh-fish-tone 的 B 站语料实测）
if (!listSpeak(conn).some((r) => r.text.includes('别堆结构腔'))) throw new Error('0.28.0 结构腔规矩没播种');
const structures = speakLint('不是他变了，而是他在长。最要紧的是，先看清再动手。');
console.log('lint 结构腔:', structures.issues);
if (structures.ok) throw new Error('结构腔没报出来');
if (!structures.issues.some((x) => x.includes('结构腔'))) throw new Error('没报结构腔');
if (!structures.issues.some((x) => x.includes('扎堆'))) throw new Error('没报句式扎堆');
if (structures.frames.length !== 3) throw new Error(`结构腔命中数不对: ${structures.frames.length}`);
const plain = speakLint('今天先把这段看一遍，把要紧的三件事记下来。明天照这个顺序去做，做完再回头核对一遍，别漏了。应该不会出岔子，我好像记得你提过一句。');
if (!plain.ok) throw new Error('普通人话不该报: ' + plain.issues.join('; '));
if (!plain.notes.some((x) => x.includes('留白词'))) throw new Error('留白提示没给');
if (plain.hedge !== 2) throw new Error(`留白词数不对: ${plain.hedge}`);
const dash = speakLint('我看过了——这段还行。');
if (!dash.notes.some((x) => x.includes('破折号'))) throw new Error('破折号没进判断层');
if (dash.tone.band !== 'slight') throw new Error('短句单个破折号应判「略重」: ' + dash.tone.band);
if (!dash.tone.hits[0]?.ask?.includes('逗号')) throw new Error('破折号缺「要你答」的问题');

console.log('OK 语言终枢测试通过');
conn.db.close();

