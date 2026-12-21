// 立场清单（0.25.0）· 测试：门槛（同向多条 / 被检验 / 有疤）、尾巴、对不上、上限、注入行
import { existsSync, unlinkSync } from 'node:fs';
import { openDb } from '../lib/db.mjs';
import { addView, reviseView, refuteView, checkView } from '../lib/view.mjs';
import { buildStances, stanceLine, stanceStats, STANCE_MAX, CONFLICT_QUIET_DAYS } from '../lib/stance.mjs';

const file = process.argv[2] || ':memory:';
if (file !== ':memory:' && existsSync(file)) unlinkSync(file);
const conn = openDb(file);
const now = new Date(2026, 11, 16, 2, 5).getTime();
const DAY = 86400000;

let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };
const stOf = (topic) => buildStances(conn, { now }).stances.find((s) => s.topic === topic);
const confOf = (topic) => buildStances(conn, { now }).conflicts.find((c) => c.topic === topic);

// ---------- 1. 空 ----------
let b = buildStances(conn, { now });
ok(b.stances.length === 0 && b.conflicts.length === 0, '空库没有立场');
ok(stanceLine(conn, { now }) === '', '空库 stanceLine 返回空串');

// ---------- 2. 同题同向 ≥2 条 → 立场，尾巴「说过不止一次」 ----------
addView(conn, { topic: '记性', claim: '先把人记住，再谈功能', now });
addView(conn, { topic: '记性', claim: '把人记住比多做功能重要', now: now + 1 });
let s = stOf('记性');
ok(s && s.multiple === true, '同题同向两条 → 立场');
ok(s.tails.includes('这句话我说过不止一次'), `尾巴该带「说过不止一次」：${JSON.stringify(s.tails)}`);
ok(!s.tails.some((t) => t.includes('栽过')), '没疤就不写栽过');

// ---------- 3. 被检验 ≥2 次 → 立场 ----------
let v = addView(conn, { topic: '真数据', claim: '技术活要用真数据', now });
checkView(conn, { id: v.id, now });
checkView(conn, { id: v.id, now });
s = stOf('真数据');
ok(s && s.tails.includes('被检验过 2 次'), '被检验两次 → 立场 + 尾巴');
ok(s.multiple === false, '只有一条不算 multiple');

// ---------- 4. 有疤 → 立场，尾巴「栽过一次」 ----------
let c1 = addView(conn, { topic: 'B站', claim: '该自己刷 B 站', now });
refuteView(conn, { id: c1.id, why: '太贵', now });
addView(conn, { topic: 'B站', claim: '自己刷 B 站不值得', now: now + 2 });
s = stOf('B站');
ok(s && s.tails.includes('这件事我栽过一次，没忘'), `疤 → 栽过一次：${JSON.stringify(s?.tails)}`);

// ---------- 5. 普通单条，没检验没疤 → 还不算立场 ----------
addView(conn, { topic: '随便', claim: '今天天气不错', now });
ok(!stOf('随便'), '没到门槛的不进立场清单');

// ---------- 6. 改过口 → 尾巴 ----------
let r1 = addView(conn, { topic: '视频', claim: '大肥鱼视频该先做房间', now });
let r2 = reviseView(conn, { id: r1.id, claim: '大肥鱼视频该先做星图', now: now + 3 });
checkView(conn, { id: r2.id, now });
checkView(conn, { id: r2.id, now });
s = stOf('视频');
ok(s && s.tails.includes('这件事我改过口，以前不是这么说的'), `改过口 → 尾巴：${JSON.stringify(s?.tails)}`);
ok(s.claim === '大肥鱼视频该先做星图', '立场用最新的说法');

// ---------- 7. 两句对不上 → 冲突；不进立场 ----------
addView(conn, { topic: '早睡', claim: '该早点睡', now });
addView(conn, { topic: '早睡', claim: '不该早点睡', now: now + 1 });
let cf = confOf('早睡');
ok(cf && cf.claims.length === 2, '对不上 → 冲突');
ok(!stOf('早睡'), '对不上的不进立场清单');
let line = stanceLine(conn, { now });
ok(line.includes('这两句对不上——你还没定'), `注入行带冲突句：${line}`);

// ---------- 8. 拖过 14 天 → 「有件事你一直没定」 ----------
addView(conn, { topic: '旧早睡', claim: '该早睡', now: now - 20 * DAY });
addView(conn, { topic: '旧早睡', claim: '不该早睡', now: now - 20 * DAY + 1 });
ok(confOf('旧早睡').days >= CONFLICT_QUIET_DAYS, '冲突天数算对');
line = stanceLine(conn, { now });
ok(line.includes('有件事你一直没定'), `拖过 14 天换一句：${line}`);
ok(line.includes('旧早睡'), '命名那个题');

// ---------- 9. 上限 12；统计 ----------
const c2 = openDb(':memory:');
for (let i = 0; i < 14; i++) {
  addView(c2, { topic: `题${i}`, claim: `站这边${i}`, now });
  addView(c2, { topic: `题${i}`, claim: `还是站这边${i}`, now: now + i });
}
const many = buildStances(c2, { now });
ok(many.stances.length === STANCE_MAX, `上限 12 条（${many.stances.length}）`);
const st = stanceStats(conn, now);
ok(st.count === buildStances(conn, { now }).stances.length, 'stanceStats count 对齐');
ok(st.conflicts === 2, `stanceStats conflicts（${st.conflicts}）`);

// ---------- 10. 预算：长尾巴不撑爆 ----------
const c3 = openDb(':memory:');
for (let i = 0; i < 6; i++) {
  addView(c3, { topic: `长题${i}`, claim: `这是一条很长很长的立场${i}用来测预算`, now });
  addView(c3, { topic: `长题${i}`, claim: `这一条同样很长很长的立场${i}用来测预算`, now: now + i });
}
const tight = stanceLine(c3, { now, budget: 100 });
ok(tight.length < 400 && tight.startsWith('- 我站哪边：'), `预算 100 时不撑爆（${tight.length}）`);

// ---------- 11. 看法被改后，立场跟着变 ----------
const l1 = addView(c2, { topic: '跟随', claim: '先做 A 再做 B', now });
const l2 = reviseView(c2, { id: l1.id, claim: '先做 B 再做 A', now: now + 5 });
checkView(c2, { id: l2.id, now });
checkView(c2, { id: l2.id, now });
const sf = buildStances(c2, { now }).stances.find((x) => x.topic === '跟随');
ok(sf && sf.claim === '先做 B 再做 A', '立场从 view 派生，跟着改口走');

console.log(`OK 立场清单（0.25.0）测试通过（${n} 条断言）`);
