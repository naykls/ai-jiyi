// Ring · 每日快照：库坏了能退回去，别的都不用救
//
// 做法：SQLite 的 VACUUM INTO 写一份干净的库副本（在线安全，不用停插件），
// 文件名带日期，只留最近 N 份。备份是整库，不是增量。
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

const NAME_RE = /^ring-(\d{4}-\d{2}-\d{2})\.db$/;

/** 现有快照（新→旧）。 */
export function listSnapshots(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((f) => {
      const m = f.match(NAME_RE);
      if (!m) return null;
      const p = join(dir, f);
      let size = 0;
      try { size = statSync(p).size; } catch { /* 读不到就算了 */ }
      return { day: m[1], file: p, size };
    })
    .filter(Boolean)
    .sort((a, b) => (a.day < b.day ? 1 : -1));
}

/** 只留最近 keep 份，旧的删掉。 */
export function prune(dir, keep = 14) {
  const removed = [];
  for (const s of listSnapshots(dir).slice(keep)) {
    try { rmSync(s.file, { force: true }); removed.push(s.day); } catch { /* 删不掉留到下次 */ }
  }
  return removed;
}

/**
 * 打一份今天的快照。
 * @param {{exec:Function}} db 打开的库
 * @param {{dir:string, day:string, keep?:number, force?:boolean}} opt
 */
export function snapshot(db, opt = {}) {
  const dir = opt.dir;
  const day = opt.day;
  if (!dir || !day) return { ok: false, reason: '缺 dir 或 day' };
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `ring-${day}.db`);
  if (existsSync(file) && !opt.force) {
    return { ok: true, skipped: true, file, size: statSync(file).size, pruned: [] };
  }
  // VACUUM INTO 不会覆盖已存在的文件（SQLite 直接报 output file already exists），
  // 所以 --force 得先把它删掉；删之前留一份 .bak，万一是今天唯一的那份还在。
  if (existsSync(file) && opt.force) {
    try { rmSync(`${file}.bak`, { force: true }); } catch { /* 留不下就算了 */ }
    try { renameSync(file, `${file}.bak`); } catch { rmSync(file, { force: true }); }
  }
  // VACUUM INTO 的目标路径是 SQL 字面量：单引号要转义
  const target = file.replace(/'/g, "''");
  // conn 有时是 { db, fts } 包装，有时是句柄本身：两种都认
  const handle = db.db && typeof db.db.exec === 'function' ? db.db : db;
  if (typeof handle.exec !== 'function') return { ok: false, reason: '拿到的是不可执行的对象' };
  handle.exec(`VACUUM INTO '${target}'`);
  // 成功就把 .bak 清掉（它只是失败时的退路）
  try { rmSync(`${file}.bak`, { force: true }); } catch { /* 无所谓 */ }
  const size = statSync(file).size;
  const pruned = prune(dir, opt.keep ?? 14);
  return { ok: true, skipped: false, file, size, pruned };
}

/** 最近一份快照的日期（没有就 null）。 */
export function latestDay(dir) {
  return listSnapshots(dir)[0]?.day ?? null;
}
