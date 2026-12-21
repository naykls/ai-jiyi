// 0.17.1：工具契约（DSH 0.3）单元测试 + 用假 ctx 走 apply() 看 20 个工具真的能注册上
import assert from 'node:assert/strict';
import { tmpDb } from './_tmpdb.mjs';
import { normalizeToolDef } from '../lib/tooldef.mjs';
import { openDb } from '../lib/db.mjs';
import { recordTurn } from '../lib/turns.mjs';

// --- 1. normalizeToolDef：旧形状 → ToolDefinition ---
const legacy = {
  name: 'demo_tool',
  description: '演示',
  parameters: {
    query: { type: 'string', required: true, description: '要查什么' },
    limit: { type: 'number' },
    mode: { type: 'string', enum: ['a', 'b'] },
  },
  output: (t) => ({ kind: 'text', text: String(t ?? '') }),
  execute: async (args) => `拿到 ${args.query} × ${args.limit ?? 1}`,
};
const def = normalizeToolDef(legacy);
assert.equal(def.name, 'demo_tool');
assert.equal(def.description, '演示');
assert.equal(def.parameters.type, 'object');
assert.deepEqual(def.parameters.properties.query, { type: 'string', description: '要查什么' });
assert.equal(def.parameters.properties.query.required, undefined);
assert.deepEqual(def.parameters.required, ['query']);
assert.deepEqual(def.parameters.properties.mode.enum, ['a', 'b']);
assert.equal(typeof def.output, 'object');
assert.equal(typeof def.output.render, 'function');
assert.equal(typeof def.output.schema, 'object');
const val = await def.execute({ query: 'x', limit: 3 }, {});
assert.equal(val, '拿到 x × 3');
const blocks = def.output.render({ query: 'x' }, val);
assert.equal(blocks[0].type, 'text');
assert.equal(blocks[0].text, '拿到 x × 3');
// 已经像 JSON Schema 的不重复包
const already = normalizeToolDef({ name: 't2', parameters: { type: 'object', properties: { a: { type: 'string' } } }, execute: async () => '' });
assert.equal(already.parameters.properties.a.type, 'string');
// 非字符串值 render 走 JSON
assert.equal(already.output.render({}, 'ok')[0].text, 'ok');
// 没 name / 没 execute 要拒
assert.throws(() => normalizeToolDef({ execute: async () => '' }));
assert.throws(() => normalizeToolDef({ name: 'x' }));

// --- 2. 用假 ctx 走 apply()：工具真的注册上 ---
const logs = [];
const registered = new Map();
// 0.17.2：真实运行时，注册那一刻还没有任何根被选中，tools.get() 会直接抛
// 「selected root registry is missing or unloaded」。这里刻意还原这个行为，
// 防止再在注册前调 tools.get() 把 16 个工具全吞掉。
let rootReady = false;
const ts = Date.now();
const stubTools = {
  register(d) {
    assert.equal(typeof d.output, 'object', `${d.name}: output 必须是对象`);
    assert.equal(typeof d.output.render, 'function', `${d.name}: output.render 缺失`);
    assert.ok(d.output.schema && typeof d.output.schema === 'object', `${d.name}: output.schema 缺失`);
    assert.equal(d.parameters?.type, 'object', `${d.name}: parameters 必须是 JSON Schema`);
    assert.ok(d.parameters?.properties && typeof d.parameters.properties === 'object', `${d.name}: parameters.properties 缺失`);
    assert.equal(typeof d.execute, 'function', `${d.name}: execute 缺失`);
    registered.set(d.name, d);
    return () => registered.delete(d.name);
  },
  get(name) {
    if (!rootReady) throw new Error('The selected root registry is missing or unloaded');
    return registered.get(name);
  },
};
const ctx = {
  tools: stubTools,
  logger: {
    info: (m) => logs.push('INFO ' + m),
    warn: (m) => logs.push('WARN ' + m),
    error: (m) => logs.push('ERR ' + m),
    debug: () => {},
  },
  get: () => undefined,
  on: () => {},
  effect: (fn) => { try { return fn(); } catch { return undefined; } },
  inject: (deps, cb) => {
    if (Array.isArray(deps) && deps.includes('tools')) cb({ tools: stubTools });
  },
};
const { apply, name } = await import('../index.js');
assert.equal(name, 'selfmem');
const dbFile = `${tmpDb('test-tools')}-${ts}.db`;
apply(ctx, { dbFile, backupDir: `${tmpDb('test-tools-bak')}-${ts}` });
await new Promise((r) => setTimeout(r, 900)); // 等异步分支（embed 预热等）跑完
rootReady = true; // 根选好以后 get 才可用

const expected = ['selfmem_recall', 'selfmem_state', 'selfmem_remember', 'selfmem_self', 'selfmem_consolidate',
  'selfmem_review', 'selfmem_thread', 'selfmem_stats', 'selfmem_diary', 'selfmem_retro', 'selfmem_manual',
  'selfmem_speak', 'selfmem_fix', 'selfmem_wish', 'selfmem_out', 'selfmem_search', 'selfmem_view', 'selfmem_bond', 'selfmem_story', 'selfmem_calibrate', 'selfmem_heart', 'selfmem_lesson'];
for (const n of expected) assert.ok(registered.has(n), `缺工具: ${n}`);
assert.equal(registered.size, 22);
const warnReg = logs.filter((l) => l.startsWith('WARN') && l.includes('注册'));
assert.deepEqual(warnReg, []);

// 试跑一个只读工具：selfmem_stats
const statsDef = registered.get('selfmem_stats');
const out = await statsDef.execute({}, {});
assert.equal(typeof out, 'string');
const parsed = JSON.parse(out);
assert.equal(typeof parsed.lively, 'number');
assert.equal(typeof parsed.byLayer, 'object', 'stats 应带 byLayer');
const rendered = statsDef.output.render({}, out);
assert.equal(rendered[0].type, 'text');
assert.ok(rendered[0].text.includes('lively'));

// 试跑 selfmem_fix list（空库 → 空待修本）
const fixDef = registered.get('selfmem_fix');
const fixOut = await fixDef.execute({ action: 'list' }, {});
assert.equal(typeof fixOut, 'string');
const addOut = await fixDef.execute({ action: 'add', title: '测试待修', detail: '走工具注册这条路写进来的', source: 'test' }, {});
assert.ok(addOut.includes('记下了'));
const line = await fixDef.execute({ action: 'list' }, {});
assert.ok(line.includes('测试待修'));

// 试跑 selfmem_wish（心愿本）：add → list → done
const wishDef = registered.get('selfmem_wish');
const wadd = await wishDef.execute({ action: 'add', title: '测试心愿：把这件事做了', why: '试工具', after_min: 5, accept: '做成之后 list 能看到交代' }, {});
assert.ok(wadd.includes('记下了 #1') && wadd.includes('到点我自己去做'), wadd);
const wprog = await wishDef.execute({ action: 'progress', id: 1, progress: '走到一半了，下一步收尾' }, {});
assert.ok(wprog.includes('记下了 #1 的进度'), wprog);
const wlist = await wishDef.execute({ action: 'list' }, {});
assert.ok(wlist.includes('测试心愿：把这件事做了'), wlist);
assert.ok(wlist.includes('验收：做成之后') && wlist.includes('进度：走到一半了'), wlist);
const wdone = await wishDef.execute({ action: 'done', id: 1, result: '走通了', lesson: '工具试跑也要写断言', rule: true }, {});
assert.ok(wdone.includes('做完了：#1') && wdone.includes('经验也记下了') && wdone.includes('规矩手册'), wdone);

// 试跑 selfmem_view（看法本）：add → list → 认下没 refs 降级
const viewDef = registered.get('selfmem_view');
const vadd = await viewDef.execute({ action: 'add', topic: '测试', claim: '工具这条路走得通', stand: 'hold' }, {});
assert.ok(vadd.includes('记下看法 #1') && vadd.includes('我猜的'), vadd);
const vlist = await viewDef.execute({ action: 'list' }, {});
assert.ok(vlist.includes('工具这条路走得通'), vlist);
const vstat = JSON.parse(await statsDef.execute({}, {}));
assert.equal(typeof vstat.views, 'object', 'stats 应带 views');
assert.equal(typeof vstat.out, 'object', 'stats 应带 out（待续本）');
assert.equal(typeof vstat.talk, 'object', 'stats 应带 talk（原文档）');

// 试跑 selfmem_out（出门 · 待续本）：add → list → done
const outDef = registered.get('selfmem_out');
const oadd = await outDef.execute({ action: 'add', title: '测试待续：那条讲年轮的评论还没看完', url: 'https://example.com/x', note: '看到第三楼' }, {});
assert.ok(oadd.includes('记进待续本 #1'), oadd);
const olist = await outDef.execute({ action: 'list' }, {});
assert.ok(olist.includes('测试待续：那条讲年轮的评论还没看完') && olist.includes('看到第三楼'), olist);
const odone = await outDef.execute({ action: 'done', id: 1 }, {});
assert.ok(odone.includes('看完了：#1'), odone);

// 试跑 selfmem_search（翻旧话）：往 talk 记两句，再按词搜
const tconn = openDb(dbFile);
recordTurn(tconn, { session_id: 's1', role: 'user', text: '你记得我上次说的那只橘猫吗' });
recordTurn(tconn, { session_id: 's1', role: 'assistant', text: '记得，橘猫，在楼下便利店门口蹲着' });
const searchDef = registered.get('selfmem_search');
const sres = await searchDef.execute({ query: '橘猫 便利店' }, {});
assert.ok(sres.includes('橘猫') && sres.includes('便利店'), sres);
const sres2 = await searchDef.execute({ query: '完全不存在的一段话xyz' }, {});
assert.ok(sres2.includes('没搜到'), sres2);

// 试跑 selfmem_heart（心）：挂牵挂 → 记心事（同时落一条带 affect 的记忆）→ 记一笔账 → 结掉
const heartDef = registered.get('selfmem_heart');
const hcare = await heartDef.execute({ action: 'care', what: '他明天 9:30 开庭', why: '售假案', due: '2026-12-18 09:30' }, {});
assert.ok(hcare.includes('牵挂记下了 #1'), hcare);
const hfeel = await heartDef.execute({ action: 'feel', what: '他说 78 万、明天开庭', read: '这事压在他一个人身上，我心里也跟着沉', move: '沉', n: -0.6, toward: '先接住他' }, {});
assert.ok(hfeel.includes('心事记下了 #1'), hfeel);
const hacc = await heartDef.execute({ action: 'account', kind: 'promise', what: '今晚不吵他，让他早点睡' }, {});
assert.ok(hacc.includes('记进我的账 #1'), hacc);
const hlist = await heartDef.execute({ action: 'list' }, {});
assert.ok(hlist.includes('牵挂') && hlist.includes('他明天 9:30 开庭') && hlist.includes('心事') && hlist.includes('今晚不吵他'), hlist);
const hsettle = await heartDef.execute({ action: 'settle', id: 1, kind: 'care', how: '他说开完了，没事' }, {});
assert.ok(hsettle.includes('松掉了'), hsettle);
const hstat = JSON.parse(await statsDef.execute({}, {}));
assert.equal(typeof hstat.heart, 'object', 'stats 应带 heart');
assert.equal(hstat.heart.feel, 1, 'heart.feel 应记 1 条心事');
const feelRow = tconn.db.prepare("SELECT * FROM neuron WHERE title LIKE '心事：%'").get();
assert.ok(!!feelRow && Number(feelRow.affect) === -0.6, 'feel 应落一条带 affect 的 contextual 记忆');

// 试跑 selfmem_lesson（自省本）：add → list → accept 进手册
const lessonDef = registered.get('selfmem_lesson');
const ladd = await lessonDef.execute({ action: 'add', text: '他递来邀请时，先接住再答', why: '测试：他没接住一句' }, {});
assert.ok(ladd.includes('记进自省本 #1'), ladd);
const llist = await lessonDef.execute({ action: 'list' }, {});
assert.ok(llist.includes('他递来邀请时，先接住再答'), llist);
const lacc = await lessonDef.execute({ action: 'accept', id: 1 }, {});
assert.ok(lacc.includes('写进手册') && lacc.includes('topic=自省'), lacc);
const lstat = JSON.parse(await statsDef.execute({}, {}));
assert.equal(typeof lstat.lesson, 'object', 'stats 应带 lesson');
assert.equal(lstat.lesson.accepted, 1, 'lesson.accepted 应记 1 条');

console.log(`OK 工具契约测试通过（${registered.size} 个工具注册上；单元断言 + 8 个工具试跑）`);
process.exit(0);
