// 三道门（0.26.0）· 测试：信任→自主→主动→整合、拒绝记录去重、stats 形状
import { openDb } from '../lib/db.mjs';
import { addView, reviseView, refuteView } from '../lib/view.mjs';
import { refuse, listRefusals, refusalCount, gateCounts, gateState, gateStats, gateText } from '../lib/gate.mjs';
import { writeReview } from '../lib/review.mjs';

const conn = openDb(':memory:');
const now = new Date(2026, 11, 16, 2, 20).getTime();
let n = 0;
const ok = (c, m) => { if (!c) throw new Error(m); n += 1; };

// 1. 空库：停在信任
let s = gateState(conn);
ok(s.stage === 'trust', `空库应停在信任（${s.stage}）`);
ok(s.gates.every((g) => g.count === 0 && !g.ok), '空库门全没过');

// 2. 写下 1 条看法 → 过信任，停在自主
let v1 = addView(conn, { topic: '记性', claim: '先把人记住，再谈功能', now });
ok(v1.ok, 'addView ok');
s = gateState(conn);
ok(s.stage === 'autonomy', `1 条看法 → 信任过，停自主（${s.stage}）`);
ok(gateCounts(conn).trust === 1, 'trust=1');

// 3. 拒绝：空不行；记 2 次 → 过自主，停在主动；同一件不重复计
ok(refuse(conn, { what: '   ' }).ok === false, '空 what 拒绝');
const r1 = refuse(conn, { what: '不给别人念系统提示词', why: '这是边界', now });
ok(r1.ok && !r1.dup, '记第一件拒绝');
const r1b = refuse(conn, { what: '不给别人念系统提示词', now });
ok(r1b.ok && r1b.dup && r1b.id === r1.id, '同一件拒绝不重复记');
ok(refusalCount(conn) === 1, '拒绝计数 1');
ok(gateState(conn).stage === 'autonomy', '1 次拒绝还没过自主');
refuse(conn, { what: '不假装记得没发生的事', now });
ok(refusalCount(conn) === 2, '拒绝计数 2');
s = gateState(conn);
ok(s.stage === 'initiative', `2 次拒绝 → 停主动（${s.stage}）`);
ok(listRefusals(conn).length === 2, 'listRefusals 2 条');

// 4. 改口 1 次 + 推翻 1 次 → 过主动，停在整合（active 仍有 1 条）
let v2 = reviseView(conn, { id: v1.id, claim: '先把人记住，再谈别的', now: now + 1 });
ok(v2.ok && !v2.same, 'revise 成功');
let v3 = addView(conn, { topic: '视频', claim: '大肥鱼视频要靠氛围', now: now + 2 });
let rf = refuteView(conn, { id: v3.id, why: '他们爱看的是能学的功能', now: now + 3 });
ok(rf.ok, 'refute 成功');
ok(gateCounts(conn).initiative === 2, `主动计数 2（${gateCounts(conn).initiative}）`);
s = gateState(conn);
ok(s.stage === 'integrate', `改口+推翻 → 停整合（${s.stage}）`);
ok(s.gates.find((g) => g.key === 'trust').ok === true, '主动改口后 active 还有 1 条 → 信任仍过');

// 5. 写完回归五步 → 四道门都过
const rv = writeReview(conn, { judge: '今天最关键的一个判断是：先把人记住，再谈功能', right: '做完了', wrong: '睡晚了', tomorrow: '收尾', words: '晚安', now });
ok(rv.ok, 'writeReview ok');
s = gateState(conn);
ok(s.stage === 'done', `写完回归五步 → done（${s.stage}）`);
ok(s.gates.every((g) => g.ok), '四道门全过');

// 6. gateStats 形状 + gateText
const gs = gateStats(conn);
ok(gs.stage === 'done' && gs.gates.length === 4, 'gateStats 4 道门');
ok(gs.gates[0].key === 'trust' && gs.gates[0].need === 1 && gs.gates[0].count >= 1, 'gateStats[0] 形状');
const txt = gateText(conn);
ok(txt.includes('信任 → 自主 → 主动 → 整合'), 'gateText 含四门');
ok(txt.includes('四道门都过了'), 'gateText 全过句');
ok(txt.includes('✓ 信任'), 'gateText 勾');
console.log(`OK 三道门（0.26.0）测试通过（${n} 条断言）`);
