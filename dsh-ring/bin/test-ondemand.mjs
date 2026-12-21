// 0.33.4 · 按需规矩：带 od 的手册/说话条不进每轮注入，只用一行 pointer 提醒「用到再翻」
import { rmSync } from 'node:fs';
import { tmpDb } from './_tmpdb.mjs';
import { openDb } from '../lib/db.mjs';
import { addRule, listRules, manualLine, manualUsage, setRuleOd, ondemandLine, MANUAL_BUDGET } from '../lib/manual.mjs';
import { addSpeak, listSpeak, speakLine, speakRules, speakUsage, setSpeakOd, SPEAK_BUDGET } from '../lib/speak.mjs';

const file = process.argv[2] || tmpDb('test-ondemand');
for (const f of [file, `${file}-wal`, `${file}-shm`]) { try { rmSync(f, { force: true }); } catch { /* 没有就算了 */ } }
const conn = openDb(file);
let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error('FAIL: ' + msg); n += 1; };

// 0.33.4 种子自带 od（写记忆/收工/说判断…）；先清空以便测「无按需时 pointer 为空」
conn.db.exec('UPDATE manual SET od=NULL; UPDATE speak SET od=NULL;');

// 1. 新库里按需标签为空 → pointer 为空
ok(ondemandLine(conn) === '', '没有按需条时 pointer 应为空');
ok(manualUsage(conn).ondemand === 0, 'manualUsage.ondemand 初始 0');
ok(speakUsage(conn).ondemand === 0, 'speakUsage.ondemand 初始 0');

// 2. 手册：加一条并设按需 → 不进注入行、usage 里记 ondemand、list 里带 od
const r1 = addRule(conn, { topic: '做视频', rule: '测试按需条：剪辑前先看素材', priority: 11 });
ok(r1.ok, '加手册条');
ok(setRuleOd(conn, r1.id, '做视频'), 'setRuleOd');
ok(!manualLine(conn, { budget: MANUAL_BUDGET }).includes('测试按需条'), '按需条不该进手册注入行');
ok(manualUsage(conn).ondemand === 1, 'manualUsage.ondemand 应计 1');
const listed = listRules(conn).find((r) => r.id === r1.id);
ok(listed && listed.od === '做视频', 'listRules 带 od');
const od1 = ondemandLine(conn);
ok(od1.includes('做视频'), `pointer 带场合标签: ${od1}`);
ok(od1.includes('selfmem_manual/speak list'), 'pointer 说明去哪儿翻');
ok(od1.length <= 220, `pointer 不超预算: ${od1.length}`);

// 3. 撤掉 od → 又回到注入行
ok(setRuleOd(conn, r1.id, ''), '清掉 od');
ok(manualLine(conn, { budget: MANUAL_BUDGET }).includes('测试按需条'), '清掉 od 后应回到注入行');
ok(manualUsage(conn).ondemand === 0, '清掉 od 后 ondemand 归零');
ok(!ondemandLine(conn).includes('做视频'), 'pointer 里标签消失');

// 4. 说话：按需后不进注入行、不进 speakRules（冲动层 prompt）
const s1 = addSpeak(conn, { kind: 'voice', text: '测试按需说话条：写长文别一下堆三段', priority: 11 });
ok(s1.ok, '加说话条');
ok(setSpeakOd(conn, s1.id, '写长文'), 'setSpeakOd');
ok(!speakLine(conn, { budget: SPEAK_BUDGET }).includes('测试按需说话条'), '按需说话条不该进说话注入行');
ok(!speakRules(conn, { limit: 50 }).includes('测试按需说话条'), '按需说话条不该进冲动层 speakRules');
ok(listSpeak(conn).find((r) => r.id === s1.id).od === '写长文', 'listSpeak 带 od');
ok(speakUsage(conn).ondemand === 1, 'speakUsage.ondemand 应计 1');
ok(ondemandLine(conn).includes('写长文'), 'pointer 带说话条标签');

// 5. 同一个标签多条（手册 + 说话）只列一次
const s2 = addSpeak(conn, { kind: 'avoid', text: '测试按需说话条二：黑话测试', priority: 11 });
ok(s2.ok && setSpeakOd(conn, s2.id, '写长文'), '第二条按需说话条');
const od2 = ondemandLine(conn);
ok((od2.match(/写长文/g) || []).length === 1, `同标签应去重: ${od2}`);

// 6. 手动检查：A 条被 archive/disable 后不再出现在 pointer
const r2 = addRule(conn, { topic: '收工', rule: '测试按需条二：收工前看一遍', priority: 3 });
ok(setRuleOd(conn, r2.id, '收工'), '第二条手册按需');
ok(ondemandLine(conn).includes('收工'), 'pointer 应收工');
conn.db.prepare('UPDATE manual SET archived=1 WHERE id=?').run(r2.id);
ok(!ondemandLine(conn).includes('收工'), '归档后 pointer 不再提该场合');
conn.db.prepare('UPDATE speak SET archived=1 WHERE id=?').run(s2.id);
ok(ondemandLine(conn).includes('写长文'), '还有一条写长文按需，标签还在');
conn.db.prepare('UPDATE speak SET archived=1 WHERE id=?').run(s1.id);
ok(!ondemandLine(conn).includes('写长文'), '全归档后标签消失');

// 7. pointer 在预算内截断（不爆）
const r3 = addRule(conn, { topic: '测试', rule: '按需预算测试条', priority: 3 });
setRuleOd(conn, r3.id, '这是一个很长很长的场合说明文字用来把预算挤爆');
const small = ondemandLine(conn, { budget: 60 });
ok(small.startsWith('- 按需') && small.length <= 60, `预算截断: ${small} (${small.length})`);
ok(ondemandLine(conn, { budget: 10 }) === '', '预算连前缀都装不下时应返回空');

// 8. 真库跑一遍的形态：现有种子（无 od）不受影响
ok(manualUsage(conn).total >= 3, '手册常驻条还在');
ok(manualLine(conn, { budget: MANUAL_BUDGET }).startsWith('- 手册：'), '手册注入行正常');
ok(speakLine(conn, { budget: SPEAK_BUDGET }).startsWith('- 说话：'), '说话注入行正常');

console.log(`OK 按需规矩测试通过（${n} 条断言）`);
conn.db.close();

