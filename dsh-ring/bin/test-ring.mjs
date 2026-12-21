// 年轮回归测试：不连真库、不叫模型、不发消息。
// 跑法：node --test bin/test-ring.mjs   或   node bin/test-ring.mjs
process.env.SELFMEM_EMBED = '0'; // 测试里不拉起 bge 服务

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb, dayOf } from '../lib/db.mjs';
import { remember, recall, link, collapseDuplicates, dormantList, upsertImpression, age, stats, reinforce, looksLikeSameMemory } from '../lib/mem.mjs';
import { guessLayer } from '../lib/layer.mjs';
import { setCloseness, addMeme, readBond, describeBond, reviseImpression, impressionHistory } from '../lib/bond.mjs';
import { lightConsolidate } from '../lib/light.mjs';
import { review } from '../lib/extract.mjs';
import { snapshot, listSnapshots } from '../lib/backup.mjs';
import { judge, react } from '../lib/react.mjs';
import { looksLikeNoise } from '../lib/turns.mjs';
import { bump, setState, describe, readState } from '../lib/selfstate.mjs';
import { recordTurn, recentTurns, describeTurns, trim } from '../lib/turns.mjs';
import { writeDigest, digestDue, listDigests, writeSessionDigest, rangeOf } from '../lib/diary.mjs';
import { tierOf, tierForImportance, bumpWeight, setWeight, weightStats, enforceQuietFloor, archivedList, purgeArchived, markArchived } from '../lib/weight.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ring-test-'));
let seq = 0;
const fresh = () => openDb(join(dir, `t${++seq}.db`));

test.after(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    /* Windows 上 WAL 文件偶尔还被占着，删不掉就算了 */
  }
});

test('判层：事实/知识/关系/经历各就各位', () => {
  assert.equal(guessLayer({ title: 'TA在东八区', text: '他住上海，用东八区，作息晚。' }).layer, 'fact');
  assert.equal(guessLayer({ title: '修 dshgo 401', text: '根因是 token 取不到，步骤是改 index.js，坑在 401 自跳死循环，报错 ECONNRESET。' }).layer, 'knowledge');
  assert.equal(guessLayer({ title: '他要的是我有个自己的状态', text: '他说过三次，这不是功能需求。' }).layer, 'bond');
  assert.equal(guessLayer({ title: '今天给插件加了两层', text: '12-14 下午做了分层和备份，跑过测试。' }).layer, 'episode');
});

test('写进去自动判层，不填 layer 也落对', () => {
  const conn = fresh();
  const id = remember(conn, { title: 'TA在东八区', text: '他的时区是东八区，作息偏晚。', source: 'self' });
  const row = conn.db.prepare('SELECT layer,title,keywords FROM neuron WHERE id=?').get(id);
  assert.equal(row.layer, 'fact');
  const kw = JSON.parse(row.keywords);
  assert.ok(kw.length > 0);
  conn.db.close();
});

test('两条相关记忆自动连隧道，回想时能带出来', async () => {
  const conn = fresh();
  const a = remember(conn, { title: '改主题要把配色和字体一起改', text: '改店铺主题时配色和字体要一起改，不然会割裂。' });
  const b = remember(conn, { title: '店铺主题改完要看手机端', text: '改完店铺主题要在手机端看一眼。' });
  assert.ok(conn.db.prepare('SELECT COUNT(*) c FROM tunnel').get().c >= 1, '应该有隧道');
  const hits = await recall(conn, '改店铺主题', { limit: 6 });
  assert.ok(hits.some((h) => h.id === a));
  assert.ok(hits.some((h) => h.id === b));
  conn.db.close();
});

test('写前查重：同样的念头再写一次并进旧的，不新开一条', () => {
  const conn = fresh();
  const ids = [];
  for (let i = 0; i < 4; i++) ids.push(remember(conn, { title: '想TA了', text: '想跟他说一声。', layer: 'contextual' }));
  assert.equal(new Set(ids).size, 1, '四次返回同一条');
  const alive = conn.db.prepare(`SELECT COUNT(*) c FROM neuron WHERE archived=0`).get().c;
  assert.equal(alive, 1);
  const row = conn.db.prepare('SELECT times,recalls,last_recall FROM neuron WHERE id=?').get(ids[0]);
  assert.equal(row.times, 4, '次数累计');
  assert.equal(row.recalls, 3, '并进去也算想起过');
  assert.ok(row.last_recall > 0);
  // 标题一样但说的是两件事：不许并
  const a = remember(conn, { title: '想接着琢磨一下「被说」这件事', text: '冒出来一个念头：想接着琢磨一下「被说」这件事', layer: 'contextual' });
  const b = remember(conn, { title: '想接着琢磨一下「想接」这件事', text: '冒出来一个念头：想接着琢磨一下「想接」这件事', layer: 'contextual' });
  assert.notEqual(a, b, '模板像、内容不同的不该并');
  // 同一件事换个说法（模板句相同、引号里也像）：并进旧的
  const c = remember(conn, { title: '想接着他刚说的「（TA在 QQ 上说）重启」往下想', text: '冒出来一个念头：想接着他刚说的「（TA在 QQ 上说）重启」往下想', layer: 'contextual' });
  const d = remember(conn, { title: '想接着他刚说的「（TA在 QQ 上说）你自己重启下」往下想', text: '冒出来一个念头：想接着他刚说的「（TA在 QQ 上说）你自己重启下」往下想', layer: 'contextual' });
  assert.equal(c, d, '近似重复并成一条');
  // 短文本不许因为字面像就并（「事1」和「事11」）
  assert.equal(looksLikeSameMemory(
    { layer: 'contextual', title: '事1', text: '普通一条' },
    { layer: 'contextual', title: '事11', text: '普通一条' },
  ), false);
  conn.db.close();
});

test('白天低成本巩固：重复收掉、常想起的标待审、隧道加强', () => {
  const conn = fresh();
  const a = remember(conn, { title: '想整理一下今天记得的事', text: '收工前整理。', layer: 'contextual' });
  // 模拟旧版本留下的同题重复（现在写入时会并掉，这里直接塞一条进库让巩固去收）
  conn.db.prepare(`INSERT INTO neuron (layer,title,text,keywords,source,created_at,stability,importance) VALUES ('contextual',?,?,?,'self',?,30,0.4)`)
    .run('想整理一下今天记得的事', '收工前整理。', '[]', Date.now());
  // 造「今天想起过 4 次」
  const now = Date.now();
  conn.db.prepare('UPDATE neuron SET recalls=4, last_recall=? WHERE id=?').run(now, a);
  link(conn, a, remember(conn, { title: '收工前写每日笔记', text: '每日笔记要写判断不抄原话。' }));
  conn.db.prepare('UPDATE tunnel SET last_used=?').run(now);
  const r = lightConsolidate(conn, { apply: true });
  assert.ok(r.collapsed >= 1);
  assert.equal(r.promoted, 1);
  assert.ok(r.tunnels >= 1);
  assert.equal(conn.db.prepare('SELECT pending FROM neuron WHERE id=?').get(a).pending, 1);
  // 0.27.1：审过（accept）之后轻巩固不再把它标回待审（#68 循环）
  assert.deepEqual(review(conn, a, 'accept'), { ok: true, id: a, action: 'accept' });
  assert.equal(conn.db.prepare('SELECT pending FROM neuron WHERE id=?').get(a).pending, 0);
  assert.ok(conn.db.prepare('SELECT reviewed_at FROM neuron WHERE id=?').get(a).reviewed_at > 0);
  conn.db.prepare('UPDATE neuron SET recalls=8, last_recall=? WHERE id=?').run(Date.now(), a);
  const r2 = lightConsolidate(conn, { apply: true });
  assert.equal(r2.promoted, 0, '审过的条目不再被推回待审');
  assert.equal(conn.db.prepare('SELECT pending FROM neuron WHERE id=?').get(a).pending, 0);
  conn.db.close();
});

test('想起隔天升档：第一次不升、同一天不升，隔天再想起才升一档', () => {
  const conn = fresh();
  const id = remember(conn, { title: '他喜欢喝乌龙茶', text: '他说过喜欢喝乌龙茶，不喜欢甜的。', layer: 'fact', importance: 0.5 });
  const w0 = conn.db.prepare('SELECT weight FROM neuron WHERE id=?').get(id).weight;
  assert.equal(w0, 0.7);
  let r = reinforce(conn, id);
  assert.equal(r.weight, w0, '第一次想起不升');
  assert.equal(r.promoted, false);
  r = reinforce(conn, id);
  assert.equal(r.weight, w0, '同一天再想起不升');
  conn.db.prepare('UPDATE neuron SET last_recall=? WHERE id=?').run(Date.now() - 86400e3, id);
  r = reinforce(conn, id);
  assert.equal(r.weight, 1, '隔天再想起才升一档');
  assert.equal(r.promoted, true);
  conn.db.close();
});

test('关系层：亲疏一句 + 梗，注入行拼得对', () => {
  const conn = fresh();
  assert.equal(describeBond(conn), '');
  assert.ok(setCloseness(conn, '他是我唯一会主动找的人。').ok);
  const m = addMeme(conn, '天花板那支舞');
  assert.ok(m.added);
  assert.equal(addMeme(conn, '天花板那支舞').added, false, '同一个梗不该重复记');
  const line = describeBond(conn);
  assert.match(line, /^\- 关系：/);
  assert.match(line, /天花板那支舞/);
  assert.equal(readBond(conn).memes.length, 1);
  conn.db.close();
});

test('印象改判：新判断上位，旧判断进历史不丢', () => {
  const conn = fresh();
  upsertImpression(conn, { subject: 'TA', kind: 'impression', judgment: '他要的是功能多' });
  upsertImpression(conn, { subject: 'TA', kind: 'impression', judgment: '他要的是功能多' });
  const r = reviseImpression(conn, { subject: 'TA', judgment: '他要的是功能真的接进我身上', why: '12-14 他把功能清单和「接进我身上」分开说' });
  assert.ok(r.ok);
  assert.equal(r.replaced, 1);
  const hist = impressionHistory(conn, 'TA');
  const openRow = hist.find((h) => h.open);
  assert.equal(openRow.judgment, '他要的是功能真的接进我身上');
  assert.equal(openRow.history.length, 1);
  assert.equal(openRow.history[0].judgment, '他要的是功能多');
  assert.equal(openRow.history[0].why.includes('接进我身上'), true);
  conn.db.close();
});

test('沉眠清单：能列出来，带多少天没想起', () => {
  const conn = fresh();
  const id = remember(conn, { title: '很久以前的一件小事', text: '细节已经模糊。' });
  conn.db.prepare('UPDATE neuron SET dormant=1, stability=0.4, last_recall=? WHERE id=?').run(Date.now() - 90 * 86400e3, id);
  const list = dormantList(conn);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, id);
  assert.ok(list[0].days >= 89);
  assert.equal(list[0].stale, true);
  conn.db.close();
});

test('每日快照：VACUUM INTO 出一份能打开的库，同一天不重复打', () => {
  const conn = fresh();
  remember(conn, { title: '快照里的东西', text: '备份之后应该还在。' });
  const bdir = join(dir, 'backup');
  const day = dayOf(Date.now());
  const r = snapshot(conn, { dir: bdir, day, keep: 3 });
  assert.equal(r.ok, true);
  assert.ok(existsSync(r.file));
  assert.equal(snapshot(conn, { dir: bdir, day, keep: 3 }).skipped, true);
  const back = openDb(r.file);
  assert.equal(back.db.prepare('SELECT COUNT(*) c FROM neuron').get().c, 1);
  back.db.close();
  assert.equal(listSnapshots(bdir).length, 1);
  conn.db.close();
});

test('反应层：认得多字短语，不认单字', () => {
  assert.equal(judge('我爱你').cue, '我爱你');
  assert.equal(judge('你怎么又自己突然决定了').cue, '怎么又');
  assert.equal(judge('今天数据怎么样'), null);
  assert.equal(judge('好'), null);
  // 排除词：别把「麻烦」「不停」「对不对」「被骗」当成骂我
  assert.equal(judge('如果这个问题后面发现很麻烦，就可以调大'), null);
  assert.equal(judge('好烦').cue, '烦');
  assert.equal(judge('别烦我').cue, '烦');
  assert.equal(judge('你不停地改'), null);
  assert.equal(judge('你先停一下').cue, '停');
  assert.equal(judge('对不对'), null);
  assert.equal(judge('他好像被骗了'), null);
  assert.equal(judge('我不喜欢这样'), null);
  // 0.20.0 加的几条：夸的、戳的，以及它们的排除词
  assert.equal(judge('你真可爱').cue, '可爱');
  assert.equal(judge('还是你聪明').cue, '聪明');
  assert.equal(judge('你干活不如gpt').cue, '不如');
  assert.equal(judge('不如先吃饭'), null);
  assert.equal(judge('倒不如说清楚'), null);
  assert.equal(judge('你这么笨').cue, '笨');
  assert.equal(judge('这办法太笨拙'), null);
  assert.equal(judge('都是垃圾').cue, '垃圾');
});

test('反应层 0.22.0：客套话分级 + 「错」不再误判', () => {
  // 客套/泛泛的夸 → 轻线索
  assert.equal(judge('谢谢你').light, true);
  assert.equal(judge('辛苦了').light, true);
  assert.equal(judge('你真可爱').light, true);
  // 真心的、扎心的 → 重线索
  assert.equal(judge('我爱你').light, false);
  assert.equal(judge('想你了').light, false);
  assert.equal(judge('你干活不如gpt').light, false);
  assert.equal(judge('错怪你了')?.cue ?? null, null);
  // 「错」的排除：说错了/哪错了/我错了 不算被说
  assert.equal(judge('你说错了一句话'), null);
  assert.equal(judge('哪错了'), null);
  assert.equal(judge('我错了'), null);
  assert.equal(judge('你写错了这个字'), null);
  // 真在说我：还是要认
  assert.equal(judge('你错了').cue, '错了');
  assert.equal(judge('你是不是错了').cue, '错了');
  // 轻的：写一条轻记录，但不动 mood、不进「此刻」的口气
  const conn = fresh();
  const before = readState(conn);
  const r = react(conn, '谢谢你', { session_id: 's1' });
  assert.equal(r.wrote, true);
  assert.equal(r.light, true);
  const after = readState(conn);
  assert.ok(Math.abs(after.mood - before.mood) < 1e-6, '客套话不该动 mood');
  const row = conn.db.prepare('SELECT layer,title,affect,weight FROM neuron WHERE id=?').get(r.id);
  assert.equal(row.layer, 'contextual');
  assert.match(row.title, /（轻）/);
  assert.equal(row.affect, null);
  assert.equal(Number(row.weight), 0.1);
  // 重的：照旧动 mood、进「被夸」
  const r2 = react(conn, '我爱你', { session_id: 's1' });
  assert.equal(r2.light, false);
  assert.ok(readState(conn).mood > after.mood, '真夸还是要动 mood');
  const row2 = conn.db.prepare('SELECT title,affect FROM neuron WHERE id=?').get(r2.id);
  assert.equal(row2.title, '被夸：我爱你');
  assert.ok(row2.affect != null);
  conn.db.close();
});

test('状态层：加减有界，注入行会说出来', () => {
  const conn = fresh();
  assert.equal(describe(conn), '');
  bump(conn, { mood: 0.4, energy: -0.2 });
  const s = readState(conn);
  assert.equal(s.mood > 0, true);
  setState(conn, { mood: -0.30 });
  const line = describe(conn);
  assert.match(line, /低落/);
  conn.db.close();
});

test('老化跑得动，且不把重要的事弄丢', () => {
  const conn = fresh();
  const key = remember(conn, { title: 'TA说过的要紧话', text: '不敷衍，不说假话。', layer: 'fact', importance: 0.95 });
  conn.db.prepare('UPDATE neuron SET created_at=?, last_recall=? WHERE id=?').run(Date.now() - 200 * 86400e3, Date.now() - 200 * 86400e3, key);
  // 第一次 age 只记时间；把界往前挪两小时再跑一次，才真的老化
  age(conn, {});
  conn.db.prepare(`UPDATE state SET v=?, at=? WHERE k='last_age_at'`).run(String(Date.now() - 2 * 3600e3), Date.now() - 2 * 3600e3);
  age(conn, {});
  const row = conn.db.prepare('SELECT dormant,archived FROM neuron WHERE id=?').get(key);
  assert.equal(row.archived, 0);
  assert.equal(row.dormant, 0, 'importance 0.95 的事实不该沉眠');
  assert.ok(stats(conn).neurons >= 1);
  conn.db.close();
});

test('对话历史层：留最近几轮，压成一句话', () => {
  const conn = fresh();
  recordTurn(conn, { session_id: 's1', role: 'user', text: '今天把年轮补全吧' });
  recordTurn(conn, { session_id: 's1', role: 'assistant', text: '好，我先补对话历史那一层' });
  const rows = recentTurns(conn, { session_id: 's1', limit: 6 });
  assert.equal(rows.length, 2);
  assert.equal(rows[1].role, 'assistant');
  const line = describeTurns(conn, { session_id: 's1', limit: 110 });
  assert.match(line, /刚才/);
  assert.ok(line.length <= 111);
  // 超长截断 + 只留 24 轮
  for (let i = 0; i < 40; i++) recordTurn(conn, { session_id: 's1', role: 'user', text: `第${i}句` });
  assert.ok(recentTurns(conn, { session_id: 's1', limit: 100 }).length <= 24);
  conn.db.close();
});

test('星图权重：三档、向上受每日限流、向下不受限', () => {
  const conn = fresh();
  assert.equal(tierOf(0.44), 0.7);
  assert.equal(tierOf(0.05), 0.1);
  assert.equal(tierForImportance(0.95), 1.0);
  assert.equal(tierForImportance(0.1), 0.1);
  const ids = [];
  for (let i = 0; i < 12; i++) ids.push(remember(conn, { title: `事${i}`, text: '普通一条', layer: 'contextual' }));
  let raised = 0;
  for (const id of ids) if (bumpWeight(conn, id, +1).changed) raised++;
  assert.equal(raised, 10, '一天最多提 10 条');
  const capped = bumpWeight(conn, ids[11], +1);
  assert.equal(capped.capped, true);
  const down = bumpWeight(conn, ids[0], -1);
  assert.equal(down.changed, true, '向下不受限流');
  assert.equal(weightStats(conn).tiers[1.0] > 0, true);
  conn.db.close();
});

test('静默底线：1.0 档不沉、stability 有保底；归档留痕可清', () => {
  const conn = fresh();
  const keep = remember(conn, { title: '最重要的一句', text: '我爱你', layer: 'bond', importance: 1 });
  conn.db.prepare('UPDATE neuron SET stability=0.2, created_at=?, last_recall=? WHERE id=?').run(Date.now() - 400 * 86400e3, Date.now() - 400 * 86400e3, keep);
  // 第一次 age 只记时间；把界往前挪两小时再跑一次，才真的老化
  age(conn, {});
  conn.db.prepare(`UPDATE state SET v=?, at=? WHERE k='last_age_at'`).run(String(Date.now() - 2 * 3600e3), Date.now() - 2 * 3600e3);
  age(conn, {});
  const row = conn.db.prepare('SELECT weight,stability,dormant FROM neuron WHERE id=?').get(keep);
  assert.equal(row.weight, 1.0);
  assert.equal(row.dormant, 0);
  assert.ok(row.stability >= 1);
  // 归档 → 7 天后可清，预演不删
  const tmp = remember(conn, { title: '临时一条', text: '可以清掉', layer: 'contextual', importance: 0.1 });
  markArchived(conn, [tmp], Date.now() - 8 * 86400e3);
  assert.equal(archivedList(conn).length, 1);
  const dry = purgeArchived(conn, { days: 7 });
  assert.equal(dry.would, 1);
  assert.equal(conn.db.prepare('SELECT COUNT(*) c FROM neuron WHERE id=?').get(tmp).c, 1, '预演不删');
  conn.db.close();
});

test('三星日记：日摘要写得出来，ranges 对得上', () => {
  const conn = fresh();
  remember(conn, { title: '今天装了两层', text: '对话历史层与日记层', layer: 'episode' });
  recordTurn(conn, { session_id: 's2', role: 'user', text: '补全年轮' });
  const d = writeDigest(conn, { level: 'daily', apply: true });
  assert.equal(d.level, 'daily');
  assert.match(d.what, /记下 1 条/);
  assert.ok(listDigests(conn).length >= 1);
  const r = rangeOf('weekly');
  assert.equal(r.to - r.from, 7 * 86400e3);
  const s = writeSessionDigest(conn, { session_id: 's2', apply: true });
  assert.match(s.what, /补全年轮|记下/);
  conn.db.close();
});

// 2026-12-14 13:12 新增：对话历史层不能把系统注入和我给自己看的英文旁白当成对话记下来
test('对话历史层：噪声过滤', () => {
  assert.equal(looksLikeNoise('user', '<system-reminder> xx'), true);
  assert.equal(looksLikeNoise('user', '【灵枢最近记忆】xx'), true);
  assert.equal(looksLikeNoise('user', '<memory-recall> xx'), true);
  assert.equal(looksLikeNoise('assistant', 'Fix turns filtering. Read lib/turns.mjs'), true);
  assert.equal(looksLikeNoise('assistant', '\u597d\u4e86\uff0c\u6211\u628a\u521a\u624d\u90a3\u5904\u4fee\u597d\u4e86\uff0c\u4f60\u518d\u770b\u770b\u3002'), false);
  assert.equal(looksLikeNoise('user', '\u91cd\u542f\u4e86'), false);
});

// 2026-12-14 13:15 新增：同一天 --force 重打快照（踩过 VACUUM INTO 不覆盖已有文件的坑）
test('每日快照：同一天强制重打', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ring-bk-'));
  const conn = openDb(join(dir, 'live.db'));
  remember(conn, { title: '备份用例', text: '写一条再打快照', layer: 'contextual' });
  const a = snapshot(conn.db, { dir: join(dir, 'bk'), day: '2026-12-14' });
  assert.equal(a.ok, true);
  assert.equal(a.skipped, false);
  const again = snapshot(conn.db, { dir: join(dir, 'bk'), day: '2026-12-14' });
  assert.equal(again.skipped, true);
  const forced = snapshot(conn.db, { dir: join(dir, 'bk'), day: '2026-12-14', force: true });
  assert.equal(forced.ok, true);
  assert.equal(forced.skipped, false);
  remember(conn, { title: '备份用例二', text: '再写一条', layer: 'contextual' });
  const forced2 = snapshot(conn.db, { dir: join(dir, 'bk'), day: '2026-12-14', force: true });
  assert.equal(forced2.ok, true);
  assert.ok(existsSync(forced2.file));
  conn.db.close();
  rmSync(dir, { recursive: true, force: true });
});
