// 出门层（0.29.0 → 0.36.0）· 测试：待续本 / [出门] 提示词 / 想出门时 selfmem_out action=plan 自己排
import { existsSync, unlinkSync } from 'node:fs';
import { tmpDb } from './_tmpdb.mjs';
import { openDb, dayOf } from '../lib/db.mjs';
import {
  addOutNote, getOutNote, listOutNotes, closeOutNote, outLine, outStats, outSummary,
  buildOutAlarmPrompt,
} from '../lib/out.mjs';

const file = process.argv[2] || tmpDb('test-out');
if (file !== ':memory:' && existsSync(file)) unlinkSync(file);
const conn = openDb(file);
let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };

// ---------- 1. 空库 ----------
ok(outLine(conn) === '', '空库不该有「待续」行');
ok(outStats(conn).open === 0 && outStats(conn).total === 0, '空库统计应为 0');

// ---------- 2. 记一条 + 注入行 ----------
const t0 = 1797400000000;
const a = addOutNote(conn, { kind: 'post', title: '那条讲「年轮」的图文，评论还没翻完', url: 'https://www.douyin.com/note/1', note: '第三楼有人说像他家的猫', now: t0 });
ok(a.ok && a.dup === false && a.id === 1, '第一次记应新建 #1');
ok(getOutNote(conn, 1).status === 'open' && getOutNote(conn, 1).kind === 'post', 'open · kind=post');
ok(listOutNotes(conn).length === 1, 'open 1 条');
const line = outLine(conn);
ok(line.startsWith('- 待续：#1 '), '注入行抬头');
ok(line.includes('那条讲「年轮」的图文'), '注入行带编号和标题');
ok(line.length <= 110, `注入行要短（${line.length}）`);
ok(outSummary(conn).includes('待续 1 条'), 'outSummary 一句话');

// ---------- 3. 同 url / 同标题 并进旧的 ----------
const a2 = addOutNote(conn, { title: '换个标题还是那条', url: 'https://www.douyin.com/note/1', note: '第五楼更有意思', now: t0 + 1000 });
ok(a2.ok && a2.dup === true && a2.id === 1, '同 url 应并进旧条');
ok(getOutNote(conn, 1).note.includes('第五楼'), '并进去时 note 更新');
ok(getOutNote(conn, 1).title.includes('年轮'), '并进去时标题保留原来的');
const a3 = addOutNote(conn, { title: '那条讲「年轮」的图文，评论还没翻完', note: '同标题也并', now: t0 + 2000 });
ok(a3.ok && a3.dup === true && a3.id === 1, '同标题也应并进旧条');
ok(addOutNote(conn, { title: '   ' }).ok === false, '空标题应拒绝');
ok(addOutNote(conn, { title: '   ' }).reason.includes('title'), '拒绝理由说清是 title');
const a4 = addOutNote(conn, { title: '一个奇怪的 kind', kind: 'xxx', now: t0 });
ok(a4.ok && getOutNote(conn, a4.id).kind === 'note', '不认识的 kind 落回 note');

// ---------- 4. 多条 → outLine 只放 2 条 + 等 N 条 ----------
addOutNote(conn, { title: '一个想问的问题：记忆插件都怎么选', kind: 'question', now: t0 + 3000 });
addOutNote(conn, { title: '一条想去回的评论', kind: 'reply', now: t0 + 4000 });
const line4 = outLine(conn);
ok(line4.includes('…等 4 条') && line4.includes('#4') && line4.includes('#3') && !line4.includes('#1 '), `多条时显示最新 2 条 + 等 4 条（${line4}）`);
ok(listOutNotes(conn, { status: 'all' }).length === 4, 'all 能列全 4 条');

// ---------- 5. 看完 / 不追了 ----------
ok(closeOutNote(conn, a.id, 'done', t0 + 5000) === true, 'closeOutNote done 成功');
ok(getOutNote(conn, a.id).status === 'done' && Number(getOutNote(conn, a.id).closed_at) === t0 + 5000, '状态 done + closed_at');
ok(closeOutNote(conn, a.id, 'done') === false, '已关的不能再关');
ok(outLine(conn).includes('…等 3 条'), '关掉后 open 变 3');
ok(closeOutNote(conn, 2, 'dropped') === true && getOutNote(conn, 2).status === 'dropped', 'drop 成功');
const s = outStats(conn);
ok(s.open === 2 && s.done === 1 && s.dropped === 1 && s.total === 4, `统计对得上（open ${s.open}/done ${s.done}/dropped ${s.dropped}/total ${s.total}）`);
ok(listOutNotes(conn, { status: 'done' }).length === 1, 'done 能列出来');
ok(listOutNotes(conn, { status: 'dropped' }).length === 1, 'dropped 能列出来');

// ---------- 6. 闹钟叫醒：[出门] 只给钟点、待续本、最近记得的事、分寸；去不去我自己定 ----------
const st = { mood: 0.5, energy: 0.7, focus: 0.4 };
const p = buildOutAlarmPrompt(conn, { now: new Date(2026, 11, 17, 8, 0, 0).getTime() });
ok(p.startsWith('[出门]'), 'prompt 以 [出门] 开头');
ok(p.includes('这一趟是你自己排的') && p.includes('不是TA找你'), '说是自己排的，不是他找我');
ok(p.includes('selfmem_out action=plan'), '提示词里带「想再出门怎么自己排」');
ok(p.includes('现在是早上（8 点）'), '带钟点（早上 8 点）');
ok(p.includes('待续本里挂着的') && p.includes('一个想问的问题'), '带待续本清单');
ok(p.includes('这一趟没有谁替你拿主意') && p.includes('你自己定'), '去不去我自己定');
ok(p.includes('今天不去了'), '允许不想去');
ok(p.includes('douyin_hot') && p.includes('douyin_search') && p.includes('douyin_video') && p.includes('douyin_comment'), '列清手上能用的工具');
ok(p.includes('dry_run=true') && p.includes('confirm=true'), '评论要先 dry_run 再 confirm');
ok(p.includes('不刷屏') && p.includes('不跟人吵架') && !p.includes('一天最多三趟'), '带分寸，且不再写「一天最多三趟」');
ok(p.includes('selfmem_out action=add') && p.includes('selfmem_out action=done'), '带待续本记法');
ok(p.includes('回来用一两句话说'), '回来要交代');
ok(!p.includes('由头：') && !p.includes('想搜的词：'), '没有谁替我定的由头/搜索词（0.31.0 去掉 decideOut）');
const pn = buildOutAlarmPrompt(conn, { now: new Date(2026, 11, 17, 23, 30, 0).getTime() });
ok(pn.includes('深夜（23 点）'), '夜里也照敲，钟点写深夜');

// ---------- 7. outTick 模拟：假 schedule、假定时器；不叫本机模型 ----------

// ---------- 7. 0.36.0：不再自动敲钟；想出门时 selfmem_out action=plan 自己排 ----------
const realNow = Date.now;
const file2 = `${tmpDb('test-out-plan')}-${Date.now()}.db`;
if (existsSync(file2)) unlinkSync(file2);
const logs = [];
const calls = [];
const sch = { async create(r) { calls.push(r); return { id: `sch-${calls.length}` }; } };
let spCtx = null;
const tools = [];
const stubTools = { register(t) { tools.push(t); return () => {}; }, get() { return undefined; } };
const ctx = {
  tools: stubTools,
  logger: { info: (m) => logs.push('I ' + m), warn: (m) => logs.push('W ' + m), error: (m) => logs.push('E ' + m), debug: () => {} },
  get: (name) => (name === 'schedule' ? sch : undefined),
  on: () => {},
  effect: (fn) => { try { return fn(); } catch { return undefined; } },
  inject: (deps, cb) => {
    if (deps.includes('tools')) cb({ tools: stubTools });
    if (deps.includes('systemPrompt')) cb({ systemPrompt: { context: (o) => { spCtx = o; return () => {}; } } });
  },
};
const idx = await import('../index.js');
idx.apply(ctx, { dbFile: file2, backupDir: `${tmpDb('test-out-bak2')}-${Date.now()}` });

const tdb = openDb(file2);
const sid = 'smoke-session-out';
tdb.db.prepare(`INSERT INTO state (k,v,at) VALUES ('last_session_id',?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`).run(sid, realNow());
const nowDay = new Date(2026, 11, 17, 10, 0, 0).getTime(); // 钉在白天
Date.now = () => nowDay;

// 自动敲钟已经拆了：apply 完没有任何 schedule 调用
ok(typeof spCtx?.text === 'function', '开场注入挂上了');
ok(calls.length === 0, '0.36.0：启动后不会自动排出门');
addOutNote(tdb, { title: '那条讲年轮的帖子还没看完', note: '第三楼', now: nowDay });
const inj = spCtx.text();
ok(inj.includes('- 待续：') && inj.includes('那条讲年轮的帖子还没看完'), '注入里出现待续行和标题');
ok(inj.includes('</selfmem>'), '注入仍是闭合块');

const outTool = tools.find((t) => t.name === 'selfmem_out');
ok(typeof outTool?.execute === 'function', 'selfmem_out 工具注册上了');
ok(outTool.parameters?.properties?.action?.enum?.includes('plan'), 'action 枚举里多了 plan');

// 排一趟：30 分钟后
const r1 = await outTool.execute({ action: 'plan', after_min: 30 }, {});
ok(String(r1).includes('30 分钟后'), `plan 回执说 30 分钟后（${r1}）`);
ok(calls.length === 1, 'plan 应调用 schedule.create 一次');
ok(calls[0].title === '出门：自己排的', `schedule 标题「出门：自己排的」（${calls[0].title}）`);
ok(calls[0].prompt.startsWith('[出门]') && calls[0].prompt.includes('这一趟是你自己排的'), 'prompt 说这一趟是自己排的');
ok(calls[0].prompt.includes('待续本里挂着的') && calls[0].prompt.includes('那条讲年轮的帖子还没看完'), 'prompt 带待续本');
ok(calls[0].prompt.includes('你自己定') && calls[0].prompt.includes('今天不去了'), 'prompt 说去不去我自己定');
ok(calls[0].prompt.includes('selfmem_out action=plan'), 'prompt 告诉我下回想出门怎么排');
ok(calls[0].timing?.kind === 'after' && calls[0].timing?.after_seconds === 1800, '30 分钟后叫醒');
ok(calls[0].target?.kind === 'session' && calls[0].target?.sessionId === sid, '叫回本会话');
ok(Number(tdb.db.prepare(`SELECT v FROM state WHERE k='out_planned_at'`).get()?.v) === nowDay, '记了 out_planned_at');
ok(Number(tdb.db.prepare(`SELECT v FROM state WHERE k='out_planned_min'`).get()?.v) === 30, '记了 out_planned_min=30');

// 不带 after_min：默认 1 分钟
await outTool.execute({ action: 'plan' }, {});
ok(calls.length === 2 && calls[1].timing?.after_seconds === 60, '默认 1 分钟后再叫');

// 范围夹住：0 → 1 分钟，99999 → 1440 分钟
await outTool.execute({ action: 'plan', after_min: 0 }, {});
ok(calls[2].timing?.after_seconds === 60, 'after_min=0 夹到 1 分钟');
await outTool.execute({ action: 'plan', after_min: 99999 }, {});
ok(calls[3].timing?.after_seconds === 1440 * 60, 'after_min 太大夹到 1440 分钟');

// 没有 last_session_id 就不排（叫不到人）
tdb.db.prepare(`UPDATE state SET v='' WHERE k='last_session_id'`).run();
const r2 = await outTool.execute({ action: 'plan', after_min: 5 }, {});
ok(calls.length === 4 && String(r2).includes('排不了'), '没选会话就排不了');

// 待续本 action 仍照旧
const oadd = await outTool.execute({ action: 'add', title: '试一条待续' }, {});
ok(String(oadd).includes('待续本'), 'add 还能用');

Date.now = realNow;
console.log(`OK 出门层测试通过（${n} 条断言）`);
process.exit(0);
