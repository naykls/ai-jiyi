// 用本机 Qwen4 跑一轮睡前抽取（在冒烟库上，不碰正式库）
import { openDb } from '../lib/db.mjs';
import { tmpDb } from './_tmpdb.mjs';
import { stats } from '../lib/mem.mjs';
import { consolidate, pendingList, review } from '../lib/extract.mjs';

const conn = openDb(tmpDb('smoke'));
const t0 = performance.now();
const r = await consolidate(conn, {});
const ms = performance.now() - t0;
console.log('用时', (ms / 1000).toFixed(1), '秒');
if (r.skipped) console.log('跳过：', r.reason);
else if (r.error) console.log('解析失败：', r.error, '\n原始输出：', String(r.raw).slice(0, 300));
else {
  console.log('模型原始输出前 200 字：', String(r.raw).replace(/\s+/g, ' ').slice(0, 200));
  console.log('写入待审条目：', r.inserted.length, '条，印象：', r.impressions.length, '条');
  for (const p of pendingList(conn)) console.log(`  #${p.id} [${p.layer}] ${p.title} — ${p.text.slice(0, 60)}`);
  if (r.inserted.length) console.log('审第一条：', JSON.stringify(review(conn, r.inserted[0], 'accept')));
}
console.log('统计：', JSON.stringify(stats(conn)));
conn.db.close();
