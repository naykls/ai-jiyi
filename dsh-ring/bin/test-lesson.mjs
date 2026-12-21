// 自省本（0.33.0）· 测试：轻复盘提的规矩候选 → 待审 → accept 进手册 / drop 丢掉；不硬找、不重复
import { existsSync, unlinkSync } from 'node:fs';
import { tmpDb } from './_tmpdb.mjs';
import { openDb } from '../lib/db.mjs';
import {
  addLesson, listLessons, pendingLessons, acceptLesson, dropLesson, lessonStats, lessonLine,
  LESSON_TOPIC, LESSON_TEXT_MAX, LESSON_WHY_MAX,
} from '../lib/lesson.mjs';
import { addRule, listRules } from '../lib/manual.mjs';

const file = process.argv[2] || tmpDb('test-lesson');
if (file !== ':memory:' && existsSync(file)) unlinkSync(file);
const conn = openDb(file);
let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };

// ---------- 1. 新库：表在，空的 ----------
ok(!!conn.db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='lesson'`).get(), 'lesson 表建了');
ok(lessonStats(conn).pending === 0 && lessonStats(conn).accepted === 0 && lessonStats(conn).dropped === 0, '一开始三样都是 0');
ok(pendingLessons(conn).length === 0, '没有待审');
ok(lessonLine(conn) === '', '没有待审就不占注入行');

// ---------- 2. 落一条：去重、裁字、带 day ----------
ok(addLesson(conn, { text: '   ' }).ok === false, '空的收不了');
const a = addLesson(conn, { text: '他递来邀请时，先接住再答', why: '他说「你是不是也要上学」，我连着两个「不」', day: '2026-12-17' });
ok(a.ok === true && a.dup === false && a.id === 1, '第一条落成 #1');
const a2 = addLesson(conn, { text: '他递来邀请时，先接住再答', why: 'again' });
ok(a2.ok === true && a2.dup === true && a2.id === 1, '同 text 不重复收');
ok(lessonStats(conn).pending === 1, '待审 1 条');

const long = '字'.repeat(200);
const b = addLesson(conn, { text: long, why: 'w'.repeat(400), day: '2026-12-18' });
const brow = conn.db.prepare(`SELECT text, why, day, status, created_at, updated_at FROM lesson WHERE id=?`).get(b.id);
ok(brow.text.length === LESSON_TEXT_MAX, `text 裁到 ${LESSON_TEXT_MAX} 字`);
ok(brow.why.length === LESSON_WHY_MAX, `why 裁到 ${LESSON_WHY_MAX} 字`);
ok(brow.day === '2026-12-18', 'day 记下来了');
ok(brow.status === 'pending', '新的一律 pending');
ok(typeof brow.created_at === 'number' && brow.created_at > 0, '带时间');

// ---------- 3. 注入行 ----------
const line = lessonLine(conn);
ok(line.startsWith('- 自省（待审）：'), '注入行带抬头');
ok(line.includes('#1「他递来邀请时，先接住再答」'), '注入行带待审内容');
ok(line.includes('selfmem_lesson accept/drop'), '注入行带怎么处理');
ok(lessonLine(conn, { max: 1, budget: 40 }).length <= 40, 'budget 能卡住');
ok(listLessons(conn, { status: 'all' }).length === 2, 'list all 有 2 条');
ok(listLessons(conn, { status: 'pending' }).length === 2, 'list pending 有 2 条');
ok(listLessons(conn, { status: 'accepted' }).length === 0, '还没 accept 的');

// ---------- 4. accept：转正成手册里一条（topic=自省，priority 6） ----------
const okA = acceptLesson(conn, 1);
ok(okA.ok === true && okA.manualId, 'accept #1 写进手册');
const rule = conn.db.prepare(`SELECT topic, rule, priority, enabled, archived FROM manual WHERE id=?`).get(okA.manualId);
ok(rule && rule.topic === LESSON_TOPIC && rule.rule === '他递来邀请时，先接住再答', '手册那条 topic=自省，字没动');
ok(rule.priority === 6 && rule.enabled === 1 && rule.archived === 0, 'priority 6，enabled 未归档');
ok(conn.db.prepare(`SELECT status FROM lesson WHERE id=1`).get().status === 'accepted', 'lesson 标 accepted');
const st1 = lessonStats(conn);
ok(st1.pending === 1 && st1.accepted === 1 && st1.dropped === 0, '统计跟着变');
ok(acceptLesson(conn, 1).ok === false, '处理过的不再 accept');
ok(acceptLesson(conn, 999).ok === false, '不存在的 id 收不了');
ok(lessonLine(conn).includes(`#${b.id}`) && !lessonLine(conn).includes('#1「'), '转正那条从注入行里没了');

// ---------- 5. drop：丢掉，不进手册 ----------
const beforeManual = conn.db.prepare(`SELECT COUNT(*) c FROM manual`).get().c;
const d1 = dropLesson(conn, b.id);
ok(d1.ok === true, 'drop 成功');
ok(conn.db.prepare(`SELECT status FROM lesson WHERE id=?`).get(b.id).status === 'dropped', '标 dropped');
ok(conn.db.prepare(`SELECT COUNT(*) c FROM manual`).get().c === beforeManual, 'drop 不动手册');
ok(dropLesson(conn, b.id).ok === false, 'drop 过的不再 drop');
ok(dropLesson(conn, 999).ok === false, '不存在的 drop 不了');
ok(lessonLine(conn) === '', '清干净后注入行空');
ok(lessonStats(conn).pending === 0 && lessonStats(conn).accepted === 1 && lessonStats(conn).dropped === 1, '统计三样对');

// ---------- 6. accept 时改字；手册里已有同一条 ----------
const c = addLesson(conn, { text: '收尾时别把眼前的事丢了', why: '梳头答应了又说自己梳', day: '2026-12-17' });
const okC = acceptLesson(conn, c.id, { text: '收尾时，别把眼前正在做的事丢了' });
ok(okC.ok === true && okC.manualId, 'accept 可改字');
const crule = conn.db.prepare(`SELECT rule FROM manual WHERE id=?`).get(okC.manualId);
ok(crule.rule === '收尾时，别把眼前正在做的事丢了', '手册收的是改过的字');
ok(conn.db.prepare(`SELECT text FROM lesson WHERE id=?`).get(c.id).text === '收尾时，别把眼前正在做的事丢了', 'lesson 里也改过来');

const e = addLesson(conn, { text: '先接住，再回答', why: '先手动写进过手册' });
addRule(conn, { topic: LESSON_TOPIC, rule: '先接住，再回答', priority: 6 });
const okE = acceptLesson(conn, e.id);
ok(okE.ok === true && okE.manualId === null && okE.inManual === false, '手册已有同一条：不重复写，也算收下');
ok(conn.db.prepare(`SELECT status FROM lesson WHERE id=?`).get(e.id).status === 'accepted', '仍标 accepted');
ok(conn.db.prepare(`SELECT COUNT(*) c FROM manual WHERE topic=? AND rule=?`).get(LESSON_TOPIC, '先接住，再回答').c === 1, '手册里就一条');

// ---------- 7. 待审在注入行里最多挂 2 条 ----------
for (let i = 0; i < 4; i++) addLesson(conn, { text: `待审第 ${i} 条`, day: '2026-12-18' });
const many = lessonLine(conn);
ok((many.match(/#\d+「/g) || []).length === 2, '注入行最多挂 2 条待审');
ok(pendingLessons(conn).length === 4, '库里待审还是 4 条');

// ---------- 8. 自省进手册后，manual list 能看见 ----------
const rules = listRules(conn);
ok(rules.some((r) => r.topic === LESSON_TOPIC), '手册里能看到 topic=自省');

console.log(`OK 自省本测试通过（${n} 条断言）`);
process.exit(0);
