// 看法本（0.24.0）· 测试：add/认下要 refs/改口留旧条/推翻留疤/检验/注入行/预算
import { existsSync, unlinkSync } from 'node:fs';
import { openDb } from '../lib/db.mjs';
import { remember } from '../lib/mem.mjs';
import {
  addView, reviseView, refuteView, checkView, listViews, getView, viewLine, viewStats, standOf, parseRefs,
} from '../lib/view.mjs';

const file = process.argv[2] || ':memory:';
if (file !== ':memory:' && existsSync(file)) unlinkSync(file);
const conn = openDb(file);
const now = new Date(2026, 11, 16, 2, 0).getTime();
const DAY = 86400000;

let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };
const count = () => conn.db.prepare('SELECT COUNT(*) c FROM view').get().c;

// ---------- 1. 空库 ----------
ok(viewLine(conn) === '', '空库 viewLine 返回空串');
ok(listViews(conn).length === 0, '空库 listViews 为空');
ok(viewStats(conn).total === 0, '空库 stats total=0');

// ---------- 2. 归一 ----------
ok(standOf('我认下') === 'hold' && standOf('guess') === 'guess' && standOf('随便') === 'think', 'standOf 归一');
ok(JSON.stringify(parseRefs('3,4,4, x')) === '[3,4]', 'parseRefs 去重');

// ---------- 3. add：我的看法；重复不新开 ----------
let r = addView(conn, { topic: '记性', claim: '先把人记住，再谈功能', stand: 'think', why: '他反复说过', now });
ok(r.ok && r.id > 0 && r.stand === 'think', 'add think ok');
ok(getView(conn, r.id).refs.length === 0, '没给 refs 是空数组');
let dup = addView(conn, { topic: '别的题', claim: '先把人记住，再谈功能', now });
ok(dup.ok && dup.dup === true && dup.id === r.id, '同一条看法不重复开');
ok(count() === 1, '仍然只有 1 条');

// ---------- 4. 我认下 → 必须指回具体的事 ----------
let h = addView(conn, { topic: '认下没证据', claim: '没有出处的认下', stand: 'hold', now });
ok(h.ok && h.downgraded === true && h.stand === 'guess', '认下没 refs 自动降成猜的');
const a = remember(conn, { title: 'TA说：先把人记住', text: '他反复说过先把人记住，再谈功能。' });
const b = remember(conn, { title: 'TA说：做出来才算', text: '他说做出来才算数。' });
let h2 = addView(conn, { topic: '记性', claim: '做出来才算数', stand: 'hold', refs: `${b},99999`, now: now + 1 });
ok(h2.ok && h2.stand === 'hold' && h2.refs.length === 1 && h2.refs[0] === b, '认下要 refs，不存在的 id 被丢掉');
h2 = getView(conn, h2.id);
ok(h2.stand === 'hold' && h2.refs.length === 1, '取回的认下有 refs');

// ---------- 5. 改口：新条指回旧条，旧条留档 ----------
let rv = reviseView(conn, { id: r.id, claim: '先把人记住，再谈功能——但记住要挑真的', why: '被 0.18 的对不上提醒打了脸', stand: 'think', now: now + 2 });
ok(rv.ok && rv.id !== r.id && rv.from === r.id, '改口新起一行指回旧条');
let old = getView(conn, r.id);
ok(old.status === 'revised' && old.superseded_by === rv.id, '旧条标 revised 并指向新条');
let nv = getView(conn, rv.id);
ok(nv.revised_from === r.id && nv.status === 'active', '新条记着 revised_from');
ok(count() === 4, '改口不删旧条（4 条都在）');
ok(listViews(conn, { status: 'active' }).every((v) => v.id !== r.id), 'active 列表里没有旧条');
ok(listViews(conn, { status: 'revised' }).some((v) => v.id === r.id), 'revised 列表里能翻到旧条');
ok(reviseView(conn, { id: r.id, claim: '再改一次' }).ok === false, '已改口的旧条不能再改口');

// ---------- 6. 推翻：留疤 ----------
const hh = addView(conn, { topic: '先试试', claim: '大肥鱼视频必须先做房间那种', stand: 'guess', now: now + 3 });
let rf = refuteView(conn, { id: hh.id, why: '太贵，做星图更划算', now: now + 4 });
ok(rf.ok && rf.scars === 1, '推翻返回疤 1');
let hrow = getView(conn, hh.id);
ok(hrow.status === 'refuted' && hrow.scars === 1 && String(hrow.why).includes('被推翻'), '推翻留疤、留原因、不删');
ok(refuteView(conn, { id: hh.id }).ok === false, '已经推翻的不能再推翻');

// ---------- 7. 检验 ----------
let ck = checkView(conn, { id: h2.id, now: now + 5 });
ok(ck.ok && ck.checks === 1, 'check 1 次');
ck = checkView(conn, { id: h2.id, now: now + 6 });
ok(ck.checks === 2, 'check 2 次');
ok(getView(conn, h2.id).last_checked === now + 6, 'last_checked 更新');

// ---------- 8. 注入行 ----------
let line = viewLine(conn, { now: now + 7 });
ok(line.startsWith('- 我的看法：'), `viewLine 前缀：${line}`);
ok(line.includes('做出来才算数') && line.includes('认下'), '注入行带说法与站法');
ok(line.includes('验过2次'), `注入行带验过次数：${line}`);
ok(line.includes('改过口') && line.includes('以前「'), `近期改口有一行：${line}`);
ok(!line.includes('大肥鱼视频必须先做'), '被推翻的条不进注入');
ok(line.split('\n').length <= 2, '注入行最多 2 行（主行 + 改过口）');

// ---------- 9. 预算：长 claim 不撑爆 ----------
const long = '这是一条非常非常长的看法，用来测试注入行在预算内会不会被截断，下面还有好多个字呢，再加一点凑满六十个字的长度';
const lv = addView(conn, { topic: '预算', claim: long, stand: 'think', now: now + 8 });
ok(lv.ok, '长 claim 可以记');
let tight = viewLine(conn, { budget: 120, now: now + 9 });
ok(tight.length < 400, `预算 120 时注入行不会太长（${tight.length}）`);
ok(tight.includes('我的看法'), '预算紧也保留前缀');

// ---------- 10. 统计 ----------
const st = viewStats(conn);
ok(st.total === count(), 'stats total 对齐');
ok(st.active >= 2 && st.revised >= 1 && st.refuted >= 1, `stats 分类：${JSON.stringify(st)}`);
ok(st.checks >= 2 && st.scars >= 1, 'stats 检查次数/疤');

// ---------- 11. 14 天前的改口不再挂「改过口」 ----------
const conn2 = openDb(':memory:');
const ov = addView(conn2, { topic: '旧改口', claim: '旧说法', now: now - 30 * DAY });
const nv2 = reviseView(conn2, { id: ov.id, claim: '又改了一次', now: now - 20 * DAY });
ok(nv2.ok, '造一条 20 天前的改口');
ok(viewLine(conn2, { now: now - 19 * DAY }).includes('改过口'), '刚改口那阵有改过口行');
const line2 = viewLine(conn2, { now: now + 10 });
ok(!line2.includes('改过口'), '20 天前的改口不挂改过口行');

console.log(`OK 看法本（0.24.0）测试通过（${n} 条断言）`);
