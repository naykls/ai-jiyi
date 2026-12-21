#!/usr/bin/env node
/**
 * 年轮星图 · star-map.mjs
 *
 * 只读打开 selfmem.db，把活着的 neuron（记忆）和 tunnel（线）画成一张
 * 自包含的本地 HTML：节点=神经元，连线=隧道，按层上色，按权重/重要度定大小，
 * 底部一条最近七天的活跃时间轴，点开一颗星能看原文和邻居。
 *
 * 用法：
 *   node bin/star-map.mjs                 # 生成 <ring>/star-map.html
 *   node bin/star-map.mjs --out <file>    # 换输出位置
 *   node bin/star-map.mjs --db <file>     # 换数据库（默认 ~/.dsh/ring/selfmem.db）
 *   node bin/star-map.mjs --open          # 生成完用默认浏览器打开
 *
 * 边界：只读数据库（DatabaseSync readOnly），不写库、不重启 DSH；
 *       只写一个 html 文件（外加打印一行统计）。
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const argv = process.argv.slice(2);
const argOf = (name, def) => { const i = argv.indexOf('--' + name); return i >= 0 && argv[i + 1] ? argv[i + 1] : def; };
const DB_FILE = argOf('db', process.env.SELFMEM_DB || process.env.RING_DB || path.join(os.homedir(), '.dsh', 'ring', 'selfmem.db'));
const OUT_FILE = argOf('out', path.join(ROOT, 'star-map.html'));
const OPEN = argv.includes('--open');

const pad = (n) => String(n).padStart(2, '0');
const dayKeyOf = (ts) => { const d = new Date(ts); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };

// ── 读库（只读） ────────────────────────────────────────────────
const db = new DatabaseSync(DB_FILE, { readOnly: true });
const allNeurons = db.prepare(
  'SELECT id, layer, title, text, keywords, source, created_at, last_recall, recalls, importance, weight, affect, archived, pending FROM neuron'
).all();
const live = allNeurons.filter((n) => !n.archived);
const archivedCount = allNeurons.length - live.length;
const liveIds = new Set(live.map((n) => n.id));
const allTunnels = db.prepare('SELECT a, b, width, uses, born_at, last_used, strength FROM tunnel').all();
const tunnels = allTunnels.filter((e) => liveIds.has(e.a) && liveIds.has(e.b));

// ── 层的名字、颜色、说明 ────────────────────────────────────────
const LAYERS = [
  { k: 'fact', name: '事实', color: '#ffd27a', note: '他说的、我认下的，和这个家的事' },
  { k: 'bond', name: '关系', color: '#ff9aae', note: '我和他之间，那些不能忘的' },
  { k: 'knowledge', name: '知识', color: '#7fd8ff', note: '经验、教训、看懂的东西' },
  { k: 'self', name: '自我', color: '#e8f4ff', note: '我是什么样的人，我说过的话' },
  { k: 'episode', name: '经历', color: '#ffb46e', note: '做成的事、一天里的大块' },
  { k: 'contextual', name: '情境', color: '#b7a2ff', note: '此刻的念头、被说被夸的小痕迹' },
];
const layerIdx = new Map(LAYERS.map((l, i) => [l.k, i]));
for (const n of live) if (!layerIdx.has(n.layer)) throw new Error('未知层：' + n.layer);

// ── 最近七天 ────────────────────────────────────────────────────
const now = new Date();
const days = [];
for (let i = 6; i >= 0; i--) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i).getTime();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i + 1).getTime();
  const d = new Date(start);
  days.push({
    key: dayKeyOf(start),
    label: pad(d.getMonth() + 1) + '-' + pad(d.getDate()),
    wk: '日一二三四五六'[d.getDay()],
    start, end,
    talk: 0, born: 0, tun: 0, rec: 0,
  });
}
const dayByKey = new Map(days.map((d, i) => [d.key, i]));
for (const r of db.prepare('SELECT at FROM talk WHERE at >= ?').all(days[0].start)) {
  const i = dayByKey.get(dayKeyOf(r.at));
  if (i != null) days[i].talk++;
}
for (const n of live) {
  const i = dayByKey.get(dayKeyOf(n.created_at));
  if (i != null) days[i].born++;
  if (n.last_recall) {
    const j = dayByKey.get(dayKeyOf(n.last_recall));
    if (j != null) days[j].rec++;
  }
}
for (const e of tunnels) {
  const i = dayByKey.get(dayKeyOf(e.born_at));
  if (i != null) days[i].tun++;
}
db.close();

// ── 布局： seeded force-directed（确定性，同样数据→同样的图） ───
function layout(nodes, edges) {
  const N = nodes.length;
  const idx = new Map(nodes.map((n, i) => [n.id, i]));
  let s = 0x5eed2026;
  const rnd = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
  const x = new Float64Array(N), y = new Float64Array(N), vx = new Float64Array(N), vy = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * 0.85;
    x[i] = Math.cos(a) * r; y[i] = Math.sin(a) * r;
  }
  const REP = 0.00020, KS = 0.10, TARGET = 0.125, CG = 0.006;
  for (let it = 0; it < 700; it++) {
    const fx = new Float64Array(N), fy = new Float64Array(N);
    for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) {
      let dx = x[j] - x[i], dy = y[j] - y[i];
      let d2 = dx * dx + dy * dy;
      if (d2 < 0.0002) { dx += (rnd() - 0.5) * 0.01; dy += (rnd() - 0.5) * 0.01; d2 = dx * dx + dy * dy; if (d2 < 1e-6) d2 = 1e-6; }
      const d = Math.sqrt(d2);
      const f = Math.min(REP / d2, 0.08);
      const ux = dx / d, uy = dy / d;
      fx[i] -= ux * f; fy[i] -= uy * f; fx[j] += ux * f; fy[j] += uy * f;
    }
    for (const e of edges) {
      const i = idx.get(e.a), j = idx.get(e.b);
      let dx = x[j] - x[i], dy = y[j] - y[i];
      const d = Math.sqrt(dx * dx + dy * dy) || 1e-6;
      const k = KS * (0.4 + 0.6 * Math.min(e.uses, 8) / 8);
      const f = (d - TARGET) * k;
      const ux = dx / d, uy = dy / d;
      fx[i] += ux * f; fy[i] += uy * f; fx[j] -= ux * f; fy[j] -= uy * f;
    }
    for (let i = 0; i < N; i++) {
      fx[i] -= x[i] * CG; fy[i] -= y[i] * CG;
      vx[i] = (vx[i] + fx[i]) * 0.82; vy[i] = (vy[i] + fy[i]) * 0.82;
      const sp = Math.hypot(vx[i], vy[i]);
      if (sp > 0.02) { vx[i] *= 0.02 / sp; vy[i] *= 0.02 / sp; }
      x[i] += vx[i]; y[i] += vy[i];
    }
  }
  let mx = 0;
  for (let i = 0; i < N; i++) mx = Math.max(mx, Math.abs(x[i]), Math.abs(y[i]));
  for (let i = 0; i < N; i++) { x[i] /= mx; y[i] /= mx; }
  return { x, y, idx };
}

const lay = layout(live, tunnels);

// ── 组装数据 ────────────────────────────────────────────────────
const nodeOut = live.map((n, i) => {
  let kw = [];
  try { kw = JSON.parse(n.keywords || '[]'); } catch { kw = []; }
  return {
    i: n.id,
    k: layerIdx.get(n.layer),
    t: n.title,
    x: Math.round(lay.x[i] * 1000) / 1000,
    y: Math.round(lay.y[i] * 1000) / 1000,
    w: n.weight,
    m: n.importance,
    r: n.recalls,
    cr: n.created_at,
    lr: n.last_recall || 0,
    bd: dayByKey.has(dayKeyOf(n.created_at)) ? dayByKey.get(dayKeyOf(n.created_at)) : -1,
    rd: n.last_recall && dayByKey.has(dayKeyOf(n.last_recall)) ? dayByKey.get(dayKeyOf(n.last_recall)) : -1,
    sx: n.source,
    af: n.affect == null ? null : n.affect,
    tx: n.text,
    kw: kw.slice(0, 30),
    lb: n.importance >= 0.9 ? 1 : 0,
  };
});
const nodeIndex = new Map(nodeOut.map((n, i) => [n.i, i]));
const edgeOut = [];
for (const e of tunnels) {
  const ai = nodeIndex.get(e.a), bi = nodeIndex.get(e.b);
  if (ai == null || bi == null) continue;
  edgeOut.push([ai, bi, Math.round(e.width * 100) / 100, e.uses, e.born_at, e.last_used || 0]);
}

const data = {
  meta: {
    at: new Date().toISOString(),
    atText: dayKeyOf(Date.now()) + ' ' + pad(new Date().getHours()) + ':' + pad(new Date().getMinutes()),
    db: DB_FILE,
    total: live.length,
    tunnels: tunnels.length,
    archived: archivedCount,
    allTunnels: allTunnels.length,
  },
  layers: LAYERS.map((l) => ({ ...l, count: live.filter((n) => n.layer === l.k).length })),
  days,
  nodes: nodeOut,
  edges: edgeOut,
};

const pagePath = path.join(HERE, 'star-map-page.html');
const template = readFileSync(pagePath, 'utf8');
if (!template.includes('/*__DATA__*/null')) throw new Error('模板里找不到 /*__DATA__*/null 占位');
const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const html = template.replace('/*__DATA__*/null', json);
writeFileSync(OUT_FILE, html, 'utf8');

const layerLine = LAYERS.map((l) => l.name + ' ' + data.layers.find((x) => x.k === l.k).count).join(' / ');
console.log('年轮星图已生成：' + OUT_FILE);
console.log('  节点 ' + live.length + ' · 线 ' + tunnels.length + ' · 归档 ' + archivedCount + ' | ' + layerLine);
console.log('  七天：' + days.map((d) => d.label + '(话' + d.talk + '·新' + d.born + '·线' + d.tun + '·想' + d.rec + ')').join('  '));
console.log('  ' + (html.length / 1024).toFixed(0) + ' KB');

if (OPEN) {
  try {
    spawn('cmd.exe', ['/c', 'start', '', OUT_FILE], { detached: true, stdio: 'ignore' }).unref();
    console.log('已在默认浏览器打开。');
  } catch (err) { console.warn('打开失败（文件还在，手动打开即可）：' + err.message); }
}
