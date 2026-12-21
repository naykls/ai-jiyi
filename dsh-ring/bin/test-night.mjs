// 夜晚两件事（0.30.0）· 测试：错过 22:40 跨零点补昨天 / 整理完把旧流水沉眠
import { existsSync, unlinkSync } from 'node:fs';
import { tmpDb } from './_tmpdb.mjs';
import { openDb } from '../lib/db.mjs';
import { nightlyTargetDay, slumberDay, slumberOld } from '../lib/night.mjs';
import { recall } from '../lib/mem.mjs';
import { stats, dormantList } from '../lib/mem.mjs';

const file = process.argv[2] || tmpDb('test-night');
if (file !== ':memory:' && existsSync(file)) unlinkSync(file);
const conn = openDb(file);
let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };
const T = (s) => new Date(s).getTime();

// ---------- 1. 今晚该整理哪一天 ----------
// 过了点：今天时间到 22:40 就整理今天
ok(nightlyTargetDay({ now: T('2026-12-17T22:40:00'), done: '2026-12-16' }) === '2026-12-17', '22:40 整理今天');
ok(nightlyTargetDay({ now: T('2026-12-17T23:59:00'), done: '2026-12-16' }) === '2026-12-17', '23:59 整理今天');
ok(nightlyTargetDay({ now: T('2026-12-17T22:39:00'), done: '2026-12-16' }) === null, '22:39 还没到点、昨天已整理 → 不动');
// 今天已经整理过
ok(nightlyTargetDay({ now: T('2026-12-17T23:50:00'), done: '2026-12-17' }) === null, '今天已整理 → 不动');
ok(nightlyTargetDay({ now: T('2026-12-18T00:05:00'), done: '2026-12-17' }) === null, '零点后昨天已整理 → 不动');
ok(nightlyTargetDay({ now: T('2026-12-18T09:00:00'), done: '2026-12-17' }) === null, '上午昨天已整理 → 不动');
// 0.30.0 核心：昨天没整理成，跨了零点也要补
ok(nightlyTargetDay({ now: T('2026-12-18T00:05:00'), done: '2026-12-16' }) === '2026-12-17', '跨零点补昨天');
ok(nightlyTargetDay({ now: T('2026-12-18T09:00:00'), done: '2026-12-16' }) === '2026-12-17', '白天补昨天');
ok(nightlyTargetDay({ now: T('2026-12-18T22:30:00'), done: '2026-12-16' }) === '2026-12-17', '22:30 没过点 → 还补昨天');
ok(nightlyTargetDay({ now: T('2026-12-18T22:40:00'), done: '2026-12-16' }) === '2026-12-18', '过了点 → 先整理今天');
ok(nightlyTargetDay({ now: T('2026-12-18T03:00:00'), done: '' }) === '2026-12-17', '从没整理过 → 补昨天');
ok(nightlyTargetDay({ now: T('2026-12-17T22:45:00'), done: '' }) === '2026-12-17', '没过零点、到了点 → 今天');
// 自定义时点
ok(nightlyTargetDay({ now: T('2026-12-17T20:00:00'), done: '2026-12-16', nightHour: 19, nightMinute: 30 }) === '2026-12-17', 'nightHour 可配');
ok(nightlyTargetDay({ now: T('2026-12-17T19:20:00'), done: '2026-12-16', nightHour: 19, nightMinute: 30 }) === null, '没到自定义时点 → 不动');

// ---------- 2. 沉眠条件 ----------
const mk = (o) => {
  const t = T(o.at ?? '2026-12-16T10:00:00');
  const r = conn.db
    .prepare(
      `INSERT INTO neuron (layer,title,text,keywords,source,created_at,importance,weight,recalls,pending,archived,dormant,stability)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(o.layer ?? 'contextual', o.title, o.text ?? '正文', '[]', 'self', t, o.importance ?? 0.4, o.weight ?? 0.7, o.recalls ?? 0, o.pending ?? 0, o.archived ?? 0, o.dormant ?? 0, o.stability ?? 30);
  return Number(r.lastInsertRowid);
};
const ids = {};
ids.low = mk({ title: '流水：普通小事' });
ids.imp7 = mk({ title: '流水：重要度 0.7', importance: 0.7 });
ids.pin = mk({ title: '流水：钉住的 weight 1.0', weight: 1.0 });
ids.rec2 = mk({ title: '流水：被想起 2 次', recalls: 2 });
ids.pend = mk({ title: '流水：待审', pending: 1 });
ids.arch = mk({ title: '流水：已归档', archived: 1 });
ids.dorm = mk({ title: '流水：已经沉了', dormant: 1 });
ids.fact = mk({ title: '事实：不该动', layer: 'fact' });
ids.know = mk({ title: '知识：不该动', layer: 'knowledge' });
ids.self = mk({ title: '特质：不该动', layer: 'self', importance: 0.85 });
ids.nextday = mk({ title: '第二天流水', at: '2026-12-17T01:00:00' });
ids.prev = mk({ title: '前一天的流水', at: '2026-12-15T09:00:00' });

let r = slumberDay(conn, '2026-12-16');
ok(r.sunk === 1 && r.ids.length === 1 && r.ids[0] === ids.low, `只沉不重要又没被想起的 contextual（沉了 ${r.sunk}：${r.ids}）`);
ok(r.live === 4, `live = 这天还在候场区里的 contextual（待审/归档/已沉不算，${r.live}）`);
const d = (id) => Number(conn.db.prepare(`SELECT dormant,archived FROM neuron WHERE id=?`).get(id).dormant);
ok(d(ids.low) === 1 && d(ids.imp7) === 0 && d(ids.pin) === 0 && d(ids.rec2) === 0 && d(ids.pend) === 0, '重要/钉住/被想起/待审 不沉');
ok(d(ids.fact) === 0 && d(ids.know) === 0 && d(ids.self) === 0, 'fact/knowledge/self 不碰');
ok(d(ids.nextday) === 0 && d(ids.prev) === 0, '只动这一天，别的日子不碰');
ok(d(ids.arch) === 0 && d(ids.dorm) === 1, '已归档/已沉的不动');
ok(Number(conn.db.prepare(`SELECT archived FROM neuron WHERE id=?`).get(ids.low).archived) === 0, '沉眠不是归档（archived 仍 0）');
// 幂等
ok(slumberDay(conn, '2026-12-16').sunk === 0, '再跑一遍不会重复沉');

// ---------- 3. 沉了还找得到、看得到、想起来会醒 ----------
const dl = dormantList(conn, { limit: 20 });
ok(dl.some((x) => x.id === ids.low), 'detail=dormant 能看到沉下去的');
const hits = await recall(conn, '普通小事', { limit: 5, embed: false, spread: false });
ok(hits.some((h) => Number(h.id) === ids.low), '字面命中还能想起沉眠的（不是删除）');
ok(stats(conn).dormant >= 2, 'stats.dormant 计数增加');

// ---------- 4. 存量补沉：今天零点之前的已整理流水 ----------
// 12-17 这一天还没整理，不该补沉
const r2 = slumberOld(conn, { now: T('2026-12-17T04:00:00') });
ok(d(ids.nextday) === 0, '今天的流水不补沉');
ok(d(ids.prev) === 1, '前一天的旧流水补沉');
ok(r2.sunk >= 1, '补沉有数');
// 再补一次：没得沉了
ok(slumberOld(conn, { now: T('2026-12-17T04:00:00') }).sunk === 0, '补沉幂等');
// 补沉也只沉该沉的
const oldImp = Number(conn.db.prepare(`SELECT COUNT(*) c FROM neuron WHERE archived=0 AND dormant=1 AND layer<>'contextual'`).get().c);
ok(oldImp === 0, '非 contextual 层一条没沉');
// 指定 before
const ids2 = mk({ title: '12-14 流水', at: '2026-12-14T09:00:00' });
ok(slumberOld(conn, { before: T('2026-12-15T00:00:00') }).sunk === 1 && d(ids2) === 1, 'before 可指定');

console.log(`OK 夜晚测试通过（${n} 条断言）`);
