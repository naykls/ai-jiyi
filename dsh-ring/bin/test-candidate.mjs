// 年轮 0.27.0 测试：每晚整理提上来的「看法候选」（pending）+ 存疑自动划掉（sweepSuspects）
import { openDb } from '../lib/db.mjs';
import { remember } from '../lib/mem.mjs';
import {
  addView, viewLine, viewStats, listViews, pendingViews, confirmView, denyView, reviseView, refuteView, checkView, getView,
} from '../lib/view.mjs';
import { gateCounts } from '../lib/gate.mjs';
import { buildStances } from '../lib/stance.mjs';
import { recordSuspects, suspectCount, listSuspects, sweepSuspects, loadCorpus, findMismatches } from '../lib/mismatch.mjs';

const conn = openDb(':memory:');
const now = new Date(2026, 11, 16, 3, 0).getTime();
let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };

// ---------- 1. 候选不进注入、不算看法 ----------
const c1 = addView(conn, { topic: '记性', claim: '记性不是存得多，是能想起', stand: 'guess', why: '今晚想过', pending: true, now });
ok(c1.ok && c1.pending === true && c1.id > 0, '候选 addView 带 pending');
ok(viewLine(conn) === '', '候选不进注入');
ok(listViews(conn).length === 0, 'listViews 默认不看候选');
ok(listViews(conn, { includePending: true }).length === 1, 'includePending 才看得到');
const st0 = viewStats(conn);
ok(st0.pending === 1 && st0.active === 0, `stats pending=1 active=0（${JSON.stringify(st0)}）`);
ok(gateCounts(conn).trust === 0, '候选不算「信任」门');
ok(pendingViews(conn).length === 1 && pendingViews(conn)[0].id === c1.id, 'pendingViews 列得出候选');

// 候选不能被直接改口/推翻/检验
ok(reviseView(conn, { id: c1.id, claim: '换一句', now }).ok === false, '候选不能改口');
ok(refuteView(conn, { id: c1.id, why: 'x', now }).ok === false, '候选不能推翻');
ok(checkView(conn, { id: c1.id, now }).ok === false, '候选不能算检验');

// 重复候选只算一条（同 claim）
const c1d = addView(conn, { topic: '记性', claim: '记性不是存得多，是能想起', pending: true, now });
ok(c1d.dup === true && c1d.id === c1.id, '同一句候选不重复开');

// 两个同题同向候选也不长立场
addView(conn, { topic: '记性', claim: '记性不是存得多，是能想起', pending: true, now });
addView(conn, { topic: '记性', claim: '能想起的才算记性', pending: true, now });
ok(buildStances(conn).stances.length === 0, '候选不长立场');

// ---------- 2. confirm 转正 → 进注入、算信任门 ----------
ok(confirmView(conn, c1.id) === true, 'confirm 候选成功');
ok(confirmView(conn, c1.id) === false, 'confirm 第二次 false');
const v1 = getView(conn, c1.id);
ok(v1.pending === 0 && v1.status === 'active', 'confirm 后 pending=0');
ok(viewLine(conn).includes('记性不是存得多'), 'confirm 后进注入');
ok(gateCounts(conn).trust === 1, 'confirm 后 trust=1');
ok(viewStats(conn).pending === 1 && viewStats(conn).active === 1, 'stats: pending 1 / active 1');

// ---------- 3. deny 删掉 ----------
const c2 = pendingViews(conn)[0];
ok(denyView(conn, c2.id) === true, 'deny 候选成功');
ok(denyView(conn, c2.id) === false, 'deny 第二次 false');
ok(getView(conn, c2.id) === null, 'deny 后候选不在了');
ok(viewStats(conn).pending === 0, 'deny 后 pending 归零');

// ---------- 4. 存疑自动划掉：超过 7 天 / 后来对得上了 ----------
recordSuspects(conn, [{ kind: 'date', raw: '12 月 20 日' }], { now: now - 9 * 86400000, text: '老早说的一句' });
recordSuspects(conn, [{ kind: 'quote', raw: '从没说过出处的那句话' }], { now, text: '刚说的' });
ok(suspectCount(conn) === 2, '两条 open');
let gone = sweepSuspects(conn, { now });
ok(gone.length === 1 && gone[0] === listSuspects(conn, { status: 'cleared' })[0].id, '7 天那条被划掉');
ok(suspectCount(conn) === 1, '另一条还挂着');

// 后来对得上了 → 划掉
const before = loadCorpus(conn);
let hit = -1;
try { hit = findMismatches(conn, '他说过「从没说过出处的那句话」', { corpus: before }).length; } catch { hit = -1; }
ok(hit > 0, '加记忆前 corpus 里对不上');
remember(conn, { title: '出处找到了', text: '他后来真的说过：从没说过出处的那句话' });
gone = sweepSuspects(conn, { now });
ok(gone.length === 1 && suspectCount(conn) === 0, '对得上了就划掉');

console.log(`OK 看法候选 + 存疑自动划掉（0.27.0）测试通过（${n} 条断言）`);
