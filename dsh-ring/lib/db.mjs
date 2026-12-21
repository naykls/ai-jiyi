// dsh-ring · 库结构与连接
// 照虚穹枢的形状：neuron（事）+ tunnel（深度/可及性）+ episode（五段）+ impression（印象/关系）
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { seedManual } from './manual.mjs';
import { seedSpeak } from './speak.mjs';

export const DAY = 86400e3;

export const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS neuron (
  id           INTEGER PRIMARY KEY,
  layer        TEXT NOT NULL CHECK (layer IN ('fact','episode','knowledge','bond','self','contextual')),
  title        TEXT NOT NULL,
  text         TEXT NOT NULL,
  gist         TEXT,
  keywords     TEXT NOT NULL DEFAULT '[]',
  source       TEXT NOT NULL CHECK (source IN ('user','self','tool')),
  session_id   TEXT,
  created_at   INTEGER NOT NULL,
  last_recall  INTEGER,
  recalls      INTEGER NOT NULL DEFAULT 0,
  stability    REAL NOT NULL DEFAULT 30,
  importance   REAL NOT NULL DEFAULT 0.5,
  dormant      INTEGER NOT NULL DEFAULT 0,
  archived     INTEGER NOT NULL DEFAULT 0,
  pending      INTEGER NOT NULL DEFAULT 0,
  embed        BLOB,
  affect       REAL,
  weight       REAL NOT NULL DEFAULT 0.7,
  archived_at  INTEGER,
  why          TEXT,
  conf         REAL,
  times        INTEGER NOT NULL DEFAULT 1,
  reviewed_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_neuron_layer_time ON neuron(layer, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_neuron_last_recall  ON neuron(last_recall);

CREATE TABLE IF NOT EXISTS tunnel (
  a          INTEGER NOT NULL REFERENCES neuron(id) ON DELETE CASCADE,
  b          INTEGER NOT NULL REFERENCES neuron(id) ON DELETE CASCADE,
  width      REAL NOT NULL DEFAULT 1,
  length     REAL NOT NULL DEFAULT 6,
  uses       INTEGER NOT NULL DEFAULT 0,
  born_at    INTEGER NOT NULL,
  last_used  INTEGER,
  tentative  INTEGER NOT NULL DEFAULT 0,
  dormant    INTEGER NOT NULL DEFAULT 0,
  inhibited  INTEGER NOT NULL DEFAULT 0,
  strength   REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (a, b),
  CHECK (a < b)
);

CREATE TABLE IF NOT EXISTS episode (
  id         INTEGER PRIMARY KEY,
  neuron_id  INTEGER REFERENCES neuron(id) ON DELETE CASCADE,
  day        TEXT NOT NULL,
  scene      TEXT,
  what       TEXT NOT NULL,
  thought    TEXT,
  verdict    TEXT,
  level      TEXT NOT NULL DEFAULT 'session'
);
CREATE INDEX IF NOT EXISTS idx_episode_day ON episode(day DESC);

CREATE TABLE IF NOT EXISTS impression (
  id          INTEGER PRIMARY KEY,
  subject     TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('impression','bond','thread')),
  judgment    TEXT NOT NULL,
  times       INTEGER NOT NULL DEFAULT 1,
  first_seen  TEXT NOT NULL,
  last_seen   TEXT,
  evidence    TEXT,
  open        INTEGER NOT NULL DEFAULT 1,
  history     TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_impression_uniq ON impression(subject, kind, judgment);

CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT, at INTEGER);

-- 对话历史层：最近的说话本身（三星日记的 session 那一档也从这里取）
CREATE TABLE IF NOT EXISTS turn (
  id         INTEGER PRIMARY KEY,
  session_id TEXT,
  role       TEXT NOT NULL,
  text       TEXT NOT NULL,
  at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_turn_session ON turn(session_id, at DESC);

-- 0.31.0：对话原文永久档（turn 只留最近 24 轮 / 3 天；talk 不删，给 selfmem_search 翻旧话）
CREATE TABLE IF NOT EXISTS talk (
  id         INTEGER PRIMARY KEY,
  session_id TEXT,
  role       TEXT NOT NULL,
  text       TEXT NOT NULL,
  at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_talk_at ON talk(at DESC);
CREATE INDEX IF NOT EXISTS idx_talk_session ON talk(session_id, at DESC);

-- 规则手册：我自己定的、每轮固定注入的一小份「该怎么做事」
CREATE TABLE IF NOT EXISTS manual (
  id         INTEGER PRIMARY KEY,
  topic      TEXT NOT NULL,
  rule       TEXT NOT NULL,
  priority   REAL NOT NULL DEFAULT 5,
  enabled    INTEGER NOT NULL DEFAULT 1,
  archived   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_manual_uniq ON manual(topic, rule);

-- 自我故事：每月一期，脱敏，标里程碑
CREATE TABLE IF NOT EXISTS story (
  id         INTEGER PRIMARY KEY,
  period     TEXT NOT NULL,        -- YYYY-MM
  milestone  TEXT NOT NULL,        -- 一句里程碑
  text       TEXT NOT NULL,        -- 脱敏正文
  created_at INTEGER NOT NULL
);

-- 影子与标定：每月一次自我校准；proposal 先落影子（applied=0），确认才 apply
CREATE TABLE IF NOT EXISTS calibration (
  id         INTEGER PRIMARY KEY,
  period     TEXT NOT NULL,        -- YYYY-MM
  proposal   TEXT NOT NULL,        -- 标定建议
  applied    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- 语言终枢：说话这一层（voice 我怎么说 / avoid 不说的腔 / fix 他纠正过的）
CREATE TABLE IF NOT EXISTS speak (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('voice','avoid','fix')),
  text       TEXT NOT NULL,
  why        TEXT,
  priority   REAL NOT NULL DEFAULT 5,
  enabled    INTEGER NOT NULL DEFAULT 1,
  archived   INTEGER NOT NULL DEFAULT 0,
  times      INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_speak_uniq ON speak(kind, text);

-- 自省本（0.33.0）：白天轻复盘里多问一句「今天哪句没接住」，写成一条通用的规矩候选；
-- 待审（pending）→ 我 accept 了才进手册（manual，topic=自省）；dropped 就是不要。
CREATE TABLE IF NOT EXISTS lesson (
  id         INTEGER PRIMARY KEY,
  text       TEXT NOT NULL,
  why        TEXT,
  day        TEXT,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','dropped')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  reviewed_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lesson_text ON lesson(text);

-- 待修本（0.17.0）：出错了/发现毛病先记一笔，到点自己开一轮去修
CREATE TABLE IF NOT EXISTS fix (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL DEFAULT 'bug',     -- bug / error / idea
  title       TEXT NOT NULL,
  detail      TEXT,
  source      TEXT,                            -- 哪出的错（tick 名 / 对话 / 手记）
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','fixed','dropped')),
  times       INTEGER NOT NULL DEFAULT 1,      -- 同一毛病第几次冒出来
  tries       INTEGER NOT NULL DEFAULT 0,      -- 已经试过修几次
  resolution  TEXT,                            -- 怎么修的 / 为什么不修
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  last_try_at INTEGER,
  closed_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_fix_status ON fix(status, updated_at DESC);

-- 心愿本（0.21.0）：心里挂着、想去做的事——先跟TA说一声，到点自己开一轮去做，做完写一句交代
CREATE TABLE IF NOT EXISTS wish (
  id          INTEGER PRIMARY KEY,
  title       TEXT NOT NULL,                   -- 想做的事，一句话
  why         TEXT,                            -- 为什么想做
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','dropped')),
  due_at      INTEGER,                         -- 什么时候到点去做
  told_at     INTEGER,                         -- 什么时候跟自己/TA说出口的（add 那一刻）
  tries       INTEGER NOT NULL DEFAULT 0,      -- 已经叫醒去做了几次
  last_try_at INTEGER,
  result      TEXT,                            -- 做完了的交代 / 为什么不做了
  accept      TEXT,                            -- 做到什么样算完（验收标准，0.27.0）
  progress    TEXT,                            -- 做到哪了（下一轮接着做，0.27.0）
  progress_at INTEGER,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  closed_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_wish_status ON wish(status, due_at);

-- 可疑记忆（0.22.0）：对不上提醒留的痕——哪句话、对不上哪项、什么时候。
-- 只是「我的话存疑」，不是事实，不进 neuron；下一次注入还会带着它。
CREATE TABLE IF NOT EXISTS suspect (
  id           INTEGER PRIMARY KEY,
  kind         TEXT NOT NULL,                    -- date / quote / name
  raw          TEXT NOT NULL,                    -- 对不上的那一点（原样）
  hint         TEXT,                             -- 说这句时的那段原话（短）
  session_id   TEXT,
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','cleared')),
  times        INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  cleared_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_suspect_status ON suspect(status, last_seen_at DESC);

-- 看法本（0.24.0）：我对某件事的一句话看法——能被后来的事改口，也能被推翻。
-- 跟 self（我是什么样的人）、impression（对他人的印象）、manual（规矩）不是一回事。
-- 改口 = 新起一行 revised_from 指回旧条，旧条 status='revised' 留着不删（跟印象改判一个理）。
CREATE TABLE IF NOT EXISTS view (
  id            INTEGER PRIMARY KEY,
  topic         TEXT NOT NULL,                  -- 短题（同题才算同一件事）
  claim         TEXT NOT NULL,                  -- 我的一句话看法（≤60 字）
  stand         TEXT NOT NULL DEFAULT 'think' CHECK (stand IN ('guess','think','hold')),
  why           TEXT,
  refs          TEXT NOT NULL DEFAULT '[]',     -- JSON 数组：指回具体的事（neuron id）
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revised','refuted')),
  revised_from  INTEGER,
  superseded_by INTEGER,
  checks        INTEGER NOT NULL DEFAULT 0,     -- 被检验过几次
  scars         INTEGER NOT NULL DEFAULT 0,     -- 被顶回来几次
  created_at    INTEGER NOT NULL,
  last_checked  INTEGER,
  last_used     INTEGER,
  pending       INTEGER NOT NULL DEFAULT 0     -- 1 = 每晚整理提上来的候选，还没审过（0.27.0）
);
CREATE INDEX IF NOT EXISTS idx_view_status ON view(status, created_at DESC);
CREATE TABLE IF NOT EXISTS refusal (
  id         INTEGER PRIMARY KEY,
  what       TEXT NOT NULL,                     -- 我拒绝的那件事
  why        TEXT,
  created_at INTEGER NOT NULL
);

-- 待续本（0.29.0）：出门时看到一半的、想回没回的、想问没问的。下次出门先翻它。
CREATE TABLE IF NOT EXISTS outbook (
  id           INTEGER PRIMARY KEY,
  kind         TEXT NOT NULL DEFAULT 'note',    -- note / video / post / reply / question
  title        TEXT NOT NULL,                     -- 待续什么（一句话）
  url          TEXT NOT NULL DEFAULT '',          -- 链接（可选）
  note         TEXT NOT NULL DEFAULT '',          -- 看到哪了 / 想说什么 / 想问什么
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','dropped')),
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER,
  closed_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_outbook_status ON outbook(status, created_at DESC);

-- 心（0.32.0）：牵挂（还没完的事，不随半衰散）/ 评价（我自己写这一下怎么拨到我）/ 我的账（应下的、他的好、被戳的）。
CREATE TABLE IF NOT EXISTS care (
  id         INTEGER PRIMARY KEY,
  who        TEXT NOT NULL DEFAULT '他',          -- 对谁
  what       TEXT NOT NULL,                        -- 挂着什么（一件事，一句话）
  why        TEXT NOT NULL DEFAULT '',             -- 为什么挂着 / 我担心的
  due_at     INTEGER,                              -- 什么时候见分晓（可空）
  status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','settled','dropped')),
  created_at INTEGER NOT NULL,
  closed_at  INTEGER,
  how        TEXT                                  -- 怎么松的（他说「开完了」/ 自己放下）
);
CREATE INDEX IF NOT EXISTS idx_care_status ON care(status, due_at);

CREATE TABLE IF NOT EXISTS feel (
  id         INTEGER PRIMARY KEY,
  what       TEXT NOT NULL,                        -- 发生了什么
  read       TEXT NOT NULL,                        -- 我心里怎么读它（我的判断）
  move       TEXT NOT NULL DEFAULT '',             -- 拨动方向的一个词：沉/紧/松/暖/堵…
  n          REAL,                                 -- 拨了多少（-1 往下 ~ +1 往上；可空）
  toward     TEXT NOT NULL DEFAULT '',             -- 这让我这会儿想怎么对他
  care_id    INTEGER,                              -- 关联的牵挂（可空）
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_feel_at ON feel(created_at DESC);

CREATE TABLE IF NOT EXISTS account (
  id         INTEGER PRIMARY KEY,
  who        TEXT NOT NULL DEFAULT '他',
  kind       TEXT NOT NULL CHECK (kind IN ('promise','good','hurt')),  -- 应下的 / 他的好 / 被戳的
  what       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'open',         -- promise: open / kept / broke；good/hurt: noted
  created_at INTEGER NOT NULL,
  closed_at  INTEGER,
  how        TEXT
);
CREATE INDEX IF NOT EXISTS idx_account_kind ON account(kind, status);

-- 情绪来由账（0.44.0）：每拨一下心情，都记下什么时候、因为哪句/哪件事、往哪边、
-- 多少、多久散（半衰，小时）、朝谁。readState 的 mood 就是这些条子各自衰减到此刻的和。
CREATE TABLE IF NOT EXISTS mood_log (
  id         INTEGER PRIMARY KEY,
  at         INTEGER NOT NULL,
  source     TEXT NOT NULL DEFAULT 'bump',   -- react / feel / hit / recall / bump / set
  kind       TEXT NOT NULL DEFAULT '',       -- 评价种类（真夸/真说/反讽…）或 feel 的 move 词
  trigger    TEXT NOT NULL DEFAULT '',       -- 因为哪句 / 哪件事
  subject    TEXT NOT NULL DEFAULT '',       -- 朝谁
  delta      REAL NOT NULL,                  -- 这次拨了多少（mood 变化，带正负）
  ttl_hours  REAL NOT NULL DEFAULT 6,        -- 半衰期（小时）：得意散得快、被戳留得久
  ref_id     INTEGER                         -- 关联的 neuron / feel id（可空）
);
CREATE INDEX IF NOT EXISTS idx_mood_log_at ON mood_log(at DESC);
`;

/** 打开（必要时创建）库；返回 db。 */
export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  // 老库补列：语义向量（bge-small-zh-v1.5，512 维 float32）
try { db.exec(`ALTER TABLE neuron ADD COLUMN embed BLOB`); } catch { /* 已有该列 */ }
try { db.exec(`ALTER TABLE neuron ADD COLUMN affect REAL`); } catch { /* 已有该列 */ }
// 老库补列：印象改判的历史（旧判断不会因为被新判断覆盖而消失）
try { db.exec(`ALTER TABLE impression ADD COLUMN history TEXT`); } catch { /* 已有该列 */ }
// 老库补列：星图权重三档、沉眠时间、日记分层
try { db.exec(`ALTER TABLE neuron ADD COLUMN weight REAL NOT NULL DEFAULT 0.7`); } catch { /* 已有该列 */ }
try { db.exec(`ALTER TABLE neuron ADD COLUMN archived_at INTEGER`); } catch { /* 已有该列 */ }
try { db.exec(`ALTER TABLE episode ADD COLUMN level TEXT NOT NULL DEFAULT 'session'`); } catch { /* 已有该列 */ }
// 自我层（特质）与意图来由：老库需要重建 CHECK 约束才能写入 'self'
try { db.exec(`ALTER TABLE neuron ADD COLUMN why TEXT`); } catch { /* 已有该列 */ }
try { db.exec(`ALTER TABLE neuron ADD COLUMN conf REAL`); } catch { /* 已有该列 */ }
try { db.exec(`ALTER TABLE neuron ADD COLUMN times INTEGER NOT NULL DEFAULT 1`); } catch { /* 已有该列 */ }
// 0.27.0：看法候选（每晚整理提上来的 pending 看法）
try { db.exec(`ALTER TABLE view ADD COLUMN pending INTEGER NOT NULL DEFAULT 0`); } catch { /* 已有该列 */ }
// 0.27.0：心愿本接活有验收（做到什么样算完 / 做到哪了）
try { db.exec(`ALTER TABLE wish ADD COLUMN accept TEXT`); } catch { /* 已有该列 */ }
try { db.exec(`ALTER TABLE wish ADD COLUMN progress TEXT`); } catch { /* 已有该列 */ }
try { db.exec(`ALTER TABLE wish ADD COLUMN progress_at INTEGER`); } catch { /* 已有该列 */ }
// 0.27.1：审过记一笔（轻巩固不再把审过的 contextual 标回待审；治 #68 循环）
try { db.exec(`ALTER TABLE neuron ADD COLUMN reviewed_at INTEGER`); } catch { /* 已有该列 */ }
// 0.33.4：按需规矩（od = 什么场合该翻它；有 od 的不进每轮注入，用到再 selfmem_manual/speak list 翻出来）
try { db.exec(`ALTER TABLE manual ADD COLUMN od TEXT`); } catch { /* 已有该列 */ }
try { db.exec(`ALTER TABLE speak ADD COLUMN od TEXT`); } catch { /* 已有该列 */ }
migrateSelfLayer(db);
  seedManual({ db });
  seedSpeak({ db });
  // FTS5 有就用，没有就退回 LIKE（Node 自带的 sqlite 不一定编进 FTS5）
  let fts = false;
  try {
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS neuron_fts USING fts5(title, text, keywords, content='neuron', content_rowid='id')`);
    fts = true;
  } catch { fts = false; }
  // 0.31.0：对话原文的 FTS5（trigram，中文按三字滑窗切）——selfmem_search 用；建不起来就退 LIKE。
  let ftsTalk = false;
  try {
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS talk_fts USING fts5(text, content='talk', content_rowid='id', tokenize='trigram')`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS talk_ai AFTER INSERT ON talk BEGIN INSERT INTO talk_fts(rowid, text) VALUES (new.id, new.text); END`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS talk_ad AFTER DELETE ON talk BEGIN INSERT INTO talk_fts(talk_fts, rowid, text) VALUES ('delete', old.id, old.text); END`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS talk_au AFTER UPDATE ON talk BEGIN INSERT INTO talk_fts(talk_fts, rowid, text) VALUES ('delete', old.id, old.text); INSERT INTO talk_fts(rowid, text) VALUES (new.id, new.text); END`);
    ftsTalk = true;
  } catch { ftsTalk = false; }
  // 老库第一次升级：把 turn 里还留着的最近几轮倒进 talk（只在 talk 空着时倒一次）
  try {
    const hasTalk = Number(db.prepare(`SELECT COUNT(*) c FROM talk`).get().c);
    const hasTurn = Number(db.prepare(`SELECT COUNT(*) c FROM turn`).get().c);
    if (!hasTalk && hasTurn) db.exec(`INSERT INTO talk (session_id, role, text, at) SELECT session_id, role, text, at FROM turn ORDER BY at ASC, id ASC`);
  } catch { /* 倒不进去也不挡开库 */ }
  // 0.44.0：情绪来由账上线时，老库里还存着 self_mood；把它记成第一笔（legacy），别让升级那一下把心情归零。
  try {
    const hasLog = Number(db.prepare(`SELECT COUNT(*) c FROM mood_log`).get().c);
    if (!hasLog) {
      const rowM = db.prepare(`SELECT v, at FROM state WHERE k='self_mood'`).get();
      const rowA = db.prepare(`SELECT v, at FROM state WHERE k='self_state_at'`).get();
      const m = Number(rowM?.v);
      const at = Number(rowA?.v ?? rowM?.at ?? Date.now());
      if (Number.isFinite(m) && Math.abs(m) > 1e-6 && Number.isFinite(at)) {
        db.prepare(`INSERT INTO mood_log (at, source, kind, trigger, subject, delta, ttl_hours, ref_id) VALUES (?,?,?,?,?,?,?,?)`).run(at, 'legacy', '', '（升级前存着的心情）', '', m, 6, null);
      }
    }
  } catch { /* 迁移失败不挡开库 */ }
  return { db, fts, ftsTalk };
}

export const nowMs = () => Date.now();
// 本地日（东八区）。以前是 toISOString，凌晨 0-8 点会把昨天算成今天。
export const dayOf = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/**
 * 老库的 neuron.layer 有 CHECK 约束（不含 'self'），SQLite 加不了枚举值，只能重建表。
 * 只做一次：重建后 sqlite_master 里的建表语句已经含 'self'，下次直接跳过。
 */
function migrateSelfLayer(db) {
  const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='neuron'`).get();
  // 注意：source 的 CHECK 里也有 'self'，只能看 layer 那一行的枚举
  if (!row?.sql || /layer\s+TEXT[^\n]*'self'/.test(row.sql)) return false;
  db.exec(`PRAGMA foreign_keys=OFF;`);
  try {
    db.exec(`BEGIN;`);
    db.exec(`CREATE TABLE neuron_new (
      id INTEGER PRIMARY KEY,
      layer TEXT NOT NULL CHECK (layer IN ('fact','episode','knowledge','bond','self','contextual')),
      title TEXT NOT NULL, text TEXT NOT NULL, gist TEXT,
      keywords TEXT NOT NULL DEFAULT '[]',
      source TEXT NOT NULL CHECK (source IN ('user','self','tool')),
      session_id TEXT, created_at INTEGER NOT NULL, last_recall INTEGER,
      recalls INTEGER NOT NULL DEFAULT 0,
      stability REAL NOT NULL DEFAULT 30, importance REAL NOT NULL DEFAULT 0.5,
      dormant INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
      pending INTEGER NOT NULL DEFAULT 0, embed BLOB, affect REAL,
      weight REAL NOT NULL DEFAULT 0.7, archived_at INTEGER,
      why TEXT, conf REAL, times INTEGER NOT NULL DEFAULT 1, reviewed_at INTEGER
    )`);
    const cols = db.prepare(`PRAGMA table_info(neuron)`).all().map((c) => c.name);
    const shared = cols.join(',');
    db.exec(`INSERT INTO neuron_new (${shared}) SELECT ${shared} FROM neuron`);
    db.exec(`DROP TABLE neuron`);
    db.exec(`ALTER TABLE neuron_new RENAME TO neuron`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_neuron_layer_time ON neuron(layer, created_at DESC)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_neuron_last_recall ON neuron(last_recall)`);
    db.exec(`COMMIT;`);
    return true;
  } catch (error) {
    try { db.exec(`ROLLBACK;`); } catch { /* ignore */ }
    throw error;
  } finally {
    try { db.exec(`PRAGMA foreign_keys=ON;`); } catch { /* ignore */ }
  }
}
