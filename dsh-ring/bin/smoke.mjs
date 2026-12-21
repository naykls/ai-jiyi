// 冒烟测试：写入 3 条（事实/经历/知识）+ 印象 + 隧道，再读回、老化、统计。用临时库，不碰正式库。
import { openDb } from '../lib/db.mjs';
import { tmpDb } from './_tmpdb.mjs';
import { remember, recall, reinforce, link, age, stats, consolidateDraft, upsertImpression } from '../lib/mem.mjs';

const f = tmpDb('smoke');
const { rmSync } = await import('node:fs');
for (const s of ['', '-wal', '-shm']) { try { rmSync(f + s); } catch { /* 不存在 */ } }
const conn = openDb(f);
const t0 = performance.now();

const a = remember(conn, {
  layer: 'fact', title: 'TA要求：五段式经历',
  text: 'TA要求把重要经历按五段写：时间、场景、发生了什么、我当时怎么想、事后判断。',
  source: 'user', importance: 0.85,
  impression: { subject: 'TA', kind: 'impression', judgment: '要结构不要空话，给结论要带依据' },
});
const b = remember(conn, {
  layer: 'episode', title: '今晚：先算成本砍功能，被他反问',
  text: '我问要不要用肥鱼，先按省 token 去重给他砍功能，他反问装它是为了什么。',
  source: 'self', importance: 0.8,
  episode: { scene: '夜里讨论 feiyu 与灵枢怎么合', what: '我先把功能砍了再说成本', thought: '先省资源总是对的', verdict: '顺序错了：他提这种需求时该先问补的是哪一块' },
});
const c = remember(conn, {
  layer: 'knowledge', title: 'Node 自带的 sqlite 可用',
  text: 'DSH 自带 Electron 运行时以 ELECTRON_RUN_AS_NODE 当 node 24.22 使用，node:sqlite 的 DatabaseSync 可直接建表、写中文。',
  source: 'tool', importance: 0.7,
});
link(conn, a, b, { tentative: true });
link(conn, b, c, { tentative: true });
upsertImpression(conn, { subject: 'TA', kind: 'bond', judgment: '一起往同一个方向搭东西' });

const hits = await recall(conn, '五段 经历 怎么记', { limit: 5 });
hits.forEach((h) => reinforce(conn, h.id));
const hits2 = await recall(conn, '肥鱼 砍功能', { limit: 3 });
const aged0 = age(conn, {}); // 第一次：只记时间
const aged = age(conn, { now: Date.now() + 3 * 3600e3 }); // 三小时后：真的扣
const draft = consolidateDraft(conn, new Date().toISOString().slice(0, 10));
const st = stats(conn);
conn.db.close();

const show = (h, i) => `${i + 1}. [${h.layer}] ${h.title}  score=${h.score} keep=${h.keep}`;
console.log('写入 3 条（事实/经历/知识）+ 2 条隧道 + 2 条印象');
console.log('\nQ1「五段 经历 怎么记」→');
console.log(hits.map(show).join('\n'));
console.log('\nQ2「肥鱼 砍功能」→');
console.log(hits2.map(show).join('\n'));
console.log('\n老化 首次:', JSON.stringify(aged0), '\n老化 3 小时:', JSON.stringify(aged));
console.log('巩固草稿：', draft.episodes.length, '条经历 /', draft.fresh.length, '条事实知识 /', draft.impressions.length, '条印象');
console.log('草稿提示词前 6 行：\n' + draft.prompt.split('\n').slice(0, 6).join('\n'));
console.log('统计:', JSON.stringify(st));
console.log('耗时:', (performance.now() - t0).toFixed(0), 'ms');

