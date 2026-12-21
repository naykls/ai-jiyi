// 白天轻复盘（0.31.0）· 测试：该不该扫 / 提示词 / 落成待审候选（借 Hermes 的 background review）
import { existsSync, unlinkSync } from 'node:fs';
import { tmpDb } from './_tmpdb.mjs';
import { openDb } from '../lib/db.mjs';
import { recordTurn } from '../lib/turns.mjs';
import {
  dayReviewDue, dayReviewTurns, buildDayReviewPrompt, addDayReviewCandidates, addDayReviewLessons, dayReview,
  DAYREVIEW_GAP_MS, DAYREVIEW_TURNS, DAYREVIEW_MIN_TURNS, DAYREVIEW_PENDING_MAX,
  DAYREVIEW_FROM_HOUR, DAYREVIEW_TO_HOUR, DAYREVIEW_MAX_TURNS,
} from '../lib/dayreview.mjs';

const file = process.argv[2] || tmpDb('test-dayreview');
if (file !== ':memory:' && existsSync(file)) unlinkSync(file);
const conn = openDb(file);
let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };

const d = (h, m = 0) => new Date(2026, 11, 17, h, m, 0).getTime();
const t0 = d(10);

// ---------- 1. 空库：不够两句话不扫 ----------
ok(dayReviewDue(conn, { now: t0, lastAt: t0 - 3600e3 }).due === false, '没对话不扫');
ok(dayReviewDue(conn, { now: t0, lastAt: t0 - 3600e3 }).reason === 'too-few', '理由是 too-few');
ok(dayReviewTurns(conn, 0).length === 0, '空库取不到对话');

// ---------- 2. 两句：不够 20 轮、也没隔 2 小时 → 等 ----------
recordTurn(conn, { session_id: 's1', role: 'user', text: '你记得我上次说的那只橘猫吗' }, t0);
recordTurn(conn, { session_id: 's1', role: 'assistant', text: '记得，橘猫，在楼下便利店门口蹲着' }, t0 + 1000);
ok(dayReviewTurns(conn, 0).length === 2, '两句原文都在');
ok(dayReviewDue(conn, { now: t0 + 5000, lastAt: t0 - 1 }).due === false, '刚扫过、又不到 20 轮 → 先等');
ok(dayReviewDue(conn, { now: t0 + 5000, lastAt: t0 - 1 }).reason === 'wait', '理由是 wait');
ok(dayReviewDue(conn, { now: t0 + DAYREVIEW_GAP_MS, lastAt: t0 - 1 }).due === true, '隔 2 小时就扫');
ok(dayReviewDue(conn, { now: t0 + DAYREVIEW_GAP_MS, lastAt: t0 - 1 }).reason === 'time', '理由是 time');

// ---------- 3. 夜里不扫、白天才扫 ----------
ok(dayReviewDue(conn, { now: d(DAYREVIEW_FROM_HOUR - 1), lastAt: 0 }).reason === 'not-day', '8 点不扫');
ok(dayReviewDue(conn, { now: d(DAYREVIEW_TO_HOUR), lastAt: 0 }).reason === 'not-day', '22 点（晚整理时段）不扫');
ok(dayReviewDue(conn, { now: d(DAYREVIEW_FROM_HOUR), lastAt: d(DAYREVIEW_FROM_HOUR) - DAYREVIEW_GAP_MS }).due === true, '9 点开始扫（到点、有对话）');

// ---------- 4. 待审堆满了先不扫 ----------
ok(dayReviewDue(conn, { now: d(13), lastAt: 0, pending: DAYREVIEW_PENDING_MAX }).reason === 'pending-full', '待审满 12 条先不扫');
ok(dayReviewDue(conn, { now: t0 + DAYREVIEW_GAP_MS, lastAt: t0 - 1, pending: DAYREVIEW_PENDING_MAX - 1 }).reason === 'time', '差一条还扫');

// ---------- 5. 攒够 20 轮就扫（不管隔了多久） ----------
const t1 = d(11);
for (let i = 0; i < DAYREVIEW_TURNS; i++) {
  recordTurn(conn, { session_id: 's1', role: i % 2 ? 'assistant' : 'user', text: `第 ${i + 3} 句闲聊，说点有的没的` }, t1 + i * 100);
}
ok(dayReviewTurns(conn, t1 - 1).length === DAYREVIEW_TURNS, `新攒了 ${DAYREVIEW_TURNS} 句`);
const due20 = dayReviewDue(conn, { now: t1 + 5000, lastAt: t1 - 1 });
ok(due20.due === true && due20.reason === 'turns', '攒够 20 轮就扫');
ok(due20.turns === DAYREVIEW_TURNS, 'due 带句数');
// 只看 sinceAt 之后的；超过 30 句只喂最后 30 句
for (let i = 0; i < 20; i++) recordTurn(conn, { session_id: 's1', role: 'user', text: `后来说的第 ${i} 句` }, t1 + 5000 + i);
const lots = dayReviewTurns(conn, 0);
ok(lots.length === DAYREVIEW_MAX_TURNS, `最多喂 ${DAYREVIEW_MAX_TURNS} 句`);
ok(lots[lots.length - 1].text.includes('后来说的第 19 句'), '留的是最近的（旧的在前）');
ok(dayReviewTurns(conn, t1 + 4999).every((r) => r.at > t1 + 4999), 'sinceAt 之前的不要');

// ---------- 6. prompt ----------
const sample = [
  { role: 'user', text: '你记得我上次说的那只橘猫吗', at: t0 },
  { role: 'assistant', text: '记得，橘猫，在楼下便利店门口蹲着', at: t0 + 1000 },
];
const prompt = buildDayReviewPrompt(sample, { now: d(14, 30) });
ok(prompt.includes('2026-12-17 14:30'), 'prompt 带日期时间');
ok(prompt.includes('[10:00] 他：你记得我上次说的那只橘猫吗'), '原文标了「他」和钟点');
ok(prompt.includes('[10:00] 我：记得，橘猫'), '原文标了「我」');
ok(prompt.includes('"neurons"') && prompt.includes('fact|knowledge|bond|contextual'), '要 JSON，只收四条线');
ok(prompt.includes('最多 2 条') && prompt.includes('没有就 {"neurons":[],"lessons":[]}'), '最多两条、没有就空');
ok(prompt.includes('不要写 traits、views、state'), 'traits/views/state 留给晚整理');
ok(prompt.includes('不评价人，不编造'), '不评价、不编造');
ok(prompt.includes('自省') && prompt.includes('今天哪句话没接住'), '多问一句：今天哪句话没接住');
ok(prompt.includes('"lessons"') && prompt.includes('事件开关'), '要 lessons，并说别写事件开关');

// ---------- 7. 落成待审候选 ----------
const before = conn.db.prepare(`SELECT COUNT(*) c FROM neuron`).get().c;
const added = addDayReviewCandidates(conn, { neurons: [
  { layer: 'fact', title: '橘猫在楼下便利店门口', text: '他说那只橘猫总在便利店门口蹲着', importance: 0.6 },
  { layer: 'views', title: '不该收的线', text: 'views 不该从白天轻复盘进来', importance: 0.5 },
  { layer: 'contextual', title: '   ', text: '没标题跳过' },
  { layer: 'knowledge', title: '同一条', text: '重复的' },
  { layer: 'knowledge', title: '同一条', text: '重复的' },
  { layer: 'bond', title: '他睡前会道晚安', text: '他睡前会跟我说晚安', importance: 2 },
] });
ok(added.length === 4, `四条合格（收到 ${added.length} 条）`);
const rows = conn.db.prepare(`SELECT id, layer, pending, source, importance, title FROM neuron WHERE id IN (${added.join(',')})`).all();
ok(rows.every((r) => r.pending === 1), '候选一律 pending=1 待审');
ok(rows.every((r) => r.source === 'self'), 'source 记 self');
const fact = rows.find((r) => r.title.includes('橘猫在楼下'));
ok(fact.layer === 'fact' && Math.abs(Number(fact.importance) - 0.6) < 1e-9, 'fact 照收，importance 保留');
ok(rows.find((r) => r.title === '不该收的线').layer === 'contextual', 'views 线落回 contextual');
ok(rows.find((r) => r.title === '他睡前会道晚安').layer === 'bond', 'bond 照收');
ok(Number(rows.find((r) => r.title === '他睡前会道晚安').importance) <= 1, 'importance 封顶 1');
ok(conn.db.prepare(`SELECT COUNT(*) c FROM neuron`).get().c - before === 4, '只多了 4 条（重复/空标题跳过）');

// ---------- 7b. 自省候选（0.33.0）：最多 2 条、待审、按天 ----------
const l0 = conn.db.prepare(`SELECT COUNT(*) c FROM lesson`).get().c;
const addedLessons = addDayReviewLessons(conn, { lessons: [
  { text: '他递来邀请时，先接住再答', why: '他说「你是不是也要上学」，我连着两个「不」' },
  { text: '  ', why: '空的跳过' },
  { text: '他刚说的事，别在收尾时忘了', why: '梳头答应了，后来又说自己梳' },
  { text: '第三条不该收', why: '最多 2 条' },
] }, { now: d(15) });
ok(addedLessons.length === 2, `最多收 2 条自省（收到 ${addedLessons.length}）`);
const lrows = conn.db.prepare(`SELECT id, text, why, day, status FROM lesson WHERE id IN (${addedLessons.join(',')})`).all();
ok(lrows.every((l) => l.status === 'pending'), '自省一律 pending 待审');
ok(lrows[0].day === '2026-12-17', '自省记了哪一天');
const dupLessons = addDayReviewLessons(conn, { lessons: [{ text: '他递来邀请时，先接住再答', why: 'again' }] }, { now: d(15) });
ok(dupLessons.length === 0, '同一条自省不重复收');
ok(conn.db.prepare(`SELECT COUNT(*) c FROM lesson`).get().c - l0 === 2, '只多了 2 条自省');

// ---------- 8. dayReview：注入 ask，走通 / 出错 / 跳过 ----------
let captured = null;
const r = await dayReview(conn, { now: d(15), sinceAt: t1 - 1, ask: async (p, opt) => { captured = { p, opt }; return '```json\n{"neurons":[{"layer":"knowledge","title":"白天也扫","text":"白天攒够就扫一次","importance":0.5}]}\n```'; } });
ok(r.ok === true && r.added.length === 1, 'dayReview 成功并加了 1 条');
ok(Array.isArray(r.lessons) && r.lessons.length === 0, '这次模型没提自省，lessons 就是空的');
ok(captured?.opt?.temperature === 0.2 && captured?.opt?.maxTokens === 3000, 'ask 参数：temperature 0.2 / maxTokens 3000');
ok(captured.p.includes('对话原文'), '喂的是对话原文');
const newRow = conn.db.prepare(`SELECT layer, pending FROM neuron WHERE id=?`).get(r.added[0]);
ok(newRow.layer === 'knowledge' && newRow.pending === 1, '落库为待审 knowledge');

const bad = await dayReview(conn, { now: d(15), sinceAt: t1 - 1, ask: async () => { throw new Error('8100 没起'); } });
ok(bad.ok === false && bad.added.length === 0 && bad.error.includes('8100'), 'ask 出错不炸，返回 ok:false');
ok(bad.prompt && bad.prompt.includes('[11:00]'), '出错也带回 prompt 方便查');

const skip = await dayReview(conn, { now: d(15), sinceAt: d(23), ask: async () => '{"neurons":[]}' });
ok(skip.ok === false && skip.skipped === true, '没新对话就跳过');
const empty = await dayReview(conn, { now: d(15), sinceAt: t1 - 1, ask: async () => '{"neurons":[]}' });
ok(empty.ok === true && empty.added.length === 0, '模型说没有就空着回');
ok(empty.lessons?.length === 0, '没有自省也空着');
const rl = await dayReview(conn, { now: d(16), sinceAt: t1 - 1, ask: async () => '{"neurons":[],"lessons":[{"text":"收尾时别把眼前的事丢了","why":"他说「给你梳一下」，我后面说头发自己梳"}]}' });
ok(rl.ok === true && rl.lessons?.length === 1, 'dayReview 把自省候选回报出来');
ok(conn.db.prepare(`SELECT COUNT(*) c FROM lesson`).get().c === l0 + 3, '自省落库 +1');

console.log(`OK 白天轻复盘测试通过（${n} 条断言）`);
process.exit(0);
