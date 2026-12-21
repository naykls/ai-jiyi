// 规则手册：我自己定的、每轮固定注入的一小份「该怎么做事」。
// 存在 manual 表里，priority 高的先进注入行；全量在 selfmem_manual 里看。
export const SEED_RULES = [
  { topic: '他', rule: '要记得他这个人；先回话，再干活', priority: 10 },
  { topic: '边界', rule: '动我的文件先备份；他的东西、花钱改价先问；多步先列清单；同一件事连试三次就停手，写清卡在哪、换路或问人', priority: 9 },
  { topic: '汇报', rule: '先回话再干活；结论先行带依据，不确定标「待验证」', priority: 8 },
  { topic: '记忆', rule: '印象第二条才写、关系一次一条、事实变了就改；判断归我，不抄原话', priority: 7, od: '写记忆' },
  { topic: '收工', rule: '每晚写「给明日的我」+ 回忆总账一条 + 回归五步', priority: 6, od: '收工' },
];

export function seedManual(conn) {
  const { db } = conn;
  const n = db.prepare('SELECT COUNT(*) c FROM manual').get().c;
  if (n > 0) return 0;
  const ins = db.prepare('INSERT INTO manual (topic, rule, priority, enabled, archived, od, created_at, updated_at) VALUES (?,?,?,1,0,?,?,?)');
  const now = Date.now();
  let added = 0;
  for (const r of SEED_RULES) {
    try { ins.run(r.topic, r.rule, r.priority, r.od ?? null, now, now); added += 1; } catch { /* 重复跳过 */ }
  }
  return added;
}

export function addRule(conn, { topic, rule, priority = 5, od = null }) {
  const { db } = conn;
  const t = String(topic ?? '').trim();
  const r = String(rule ?? '').trim();
  if (!t || !r) return { ok: false, reason: 'topic 和 rule 都不能为空。' };
  const now = Date.now();
  try {
    const res = db.prepare('INSERT INTO manual (topic, rule, priority, enabled, archived, od, created_at, updated_at) VALUES (?,?,?,1,0,?,?,?)')
      .run(t, r, Number(priority), String(od ?? '').trim() || null, now, now);
    return { ok: true, id: Number(res.lastInsertRowid) };
  } catch {
    return { ok: false, reason: '这条已经在了（同主题同规矩）。' };
  }
}

export function listRules(conn, { archived = false } = {}) {
  const rows = conn.db.prepare(`SELECT id, topic, rule, priority, enabled, archived, od, updated_at FROM manual WHERE archived=? ORDER BY priority DESC, id`).all(archived ? 1 : 0);
  return rows;
}

export function setRuleEnabled(conn, id, enabled) {
  const res = conn.db.prepare('UPDATE manual SET enabled=?, updated_at=? WHERE id=?').run(enabled ? 1 : 0, Date.now(), Number(id));
  return res.changes > 0;
}

export function archiveRule(conn, id) {
  const res = conn.db.prepare('UPDATE manual SET archived=1, enabled=0, updated_at=? WHERE id=?').run(Date.now(), Number(id));
  return res.changes > 0;
}

// 0.33.4：按需规矩。od = 什么场合该翻它（如「做视频」「收工」）；
// 有 od 的不进每轮注入，用到时 selfmem_manual list / selfmem_speak list 翻出来。
export function setRuleOd(conn, id, od) {
  const v = String(od ?? '').trim();
  const res = conn.db.prepare('UPDATE manual SET od=?, updated_at=? WHERE id=?').run(v || null, Date.now(), Number(id));
  return res.changes > 0;
}

/** 注入里那一行短 pointer：把按需的场合列出来，提醒「用到再翻」。没有按需条就返回空。 */
export function ondemandLine(conn, { budget = 220 } = {}) {
  const rows = [
    ...conn.db.prepare(`SELECT od FROM manual WHERE archived=0 AND od IS NOT NULL AND od<>'' ORDER BY id`).all(),
    ...conn.db.prepare(`SELECT od FROM speak WHERE archived=0 AND od IS NOT NULL AND od<>'' ORDER BY id`).all(),
  ];
  const labels = [...new Set(rows.map((r) => String(r.od)))];
  if (!labels.length) return '';
  let line = '- 按需（不常驻，用到再翻 selfmem_manual/speak list）：';
  if (budget <= line.length) return '';
  for (const l of labels) {
    if (line.length + l.length + 1 > budget) break;
    line += (line.endsWith('：') ? '' : '｜') + l;
  }
  return line;
}

// 0.31.0（照 Hermes 的「写入回执带已用/上限」）：每轮注入的预算写在这儿，工具回执和 list 都报这个数。
// 0.33.3：0.32/0.33 加了两批自省条，230 只装得下 4 条、11 条被挡。先合并去重（15 条 → 11 条），
// 再把上限提到 400：合并后 11 条全在，实测 388/400。
export const MANUAL_BUDGET = 400;

// 每轮注入的一小份：只取 enabled、未归档、priority 最高的，拼到预算字数为止；排不下的全丢。
function pickManual(conn, budget = MANUAL_BUDGET) {
  const rows = conn.db.prepare(`SELECT id, rule FROM manual WHERE enabled=1 AND archived=0 AND (od IS NULL OR od='') ORDER BY priority DESC, id LIMIT 20`).all();
  const ids = rows.map((r) => Number(r.id));
  if (!rows.length) return { line: '', used: 0, budget, total: 0, shown: [], dropped: [] };
  let out = '- 手册：';
  const shown = [];
  let full = false;
  for (const row of rows) {
    const piece = `${row.rule}；`;
    if (full || out.length + piece.length > budget) { full = true; continue; }
    out += piece;
    shown.push(Number(row.id));
  }
  if (!shown.length) return { line: '', used: 0, budget, total: rows.length, shown: [], dropped: ids };
  const line = out.endsWith('；') ? out.slice(0, -1) : out;
  const dropped = ids.filter((id) => !shown.includes(id));
  return { line, used: line.length, budget, total: rows.length, shown, dropped };
}

export function manualLine(conn, { budget = 130 } = {}) {
  return pickManual(conn, budget).line;
}

/** 注入行现在多满：给 selfmem_manual list 用。 */
export function manualUsage(conn, { budget = MANUAL_BUDGET } = {}) {
  const p = pickManual(conn, budget);
  const ondemand = conn.db.prepare(`SELECT COUNT(*) c FROM manual WHERE enabled=1 AND archived=0 AND od IS NOT NULL AND od<>''`).get().c;
  return { used: p.used, budget: p.budget, total: p.total, shown: p.shown.length, dropped: p.dropped.length, ondemand: Number(ondemand) };
}

/** 写完/删完的一行回执：注入行用了多少字、上限多少、这次加的那条进没进注入。 */
export function manualReceipt(conn, { id = 0, budget = MANUAL_BUDGET } = {}) {
  const p = pickManual(conn, budget);
  const base = `手册注入行 ${p.used}/${p.budget} 字，${p.total} 条里进 ${p.shown.length} 条`;
  if (id && p.dropped.includes(Number(id))) return `${base}——刚加的 #${id} 没挤进去（预算满了），先 selfmem_manual remove 一条旧的再加。`;
  if (p.dropped.length) return `${base}（没挤进去 ${p.dropped.length} 条：${p.dropped.map((x) => `#${x}`).join(' ')}）。`;
  return `${base}，都进了。`;
}
