// 情绪来由账（0.44.0）· 冒烟测试：
// 账本记来由、各自按半衰期散、mood 从账本来、setState 补调整条、moodLine 进注入行、
// react / addFeel 会带 meta 落账、冲动层敲钟（bellCandidate/bellPrompt/inBellQuiet）。
import { existsSync, unlinkSync } from 'node:fs';
import { openDb } from '../lib/db.mjs';
import { readState, bump, setState, addWant } from '../lib/selfstate.mjs';
import { logMood, listMood, moodNow, moodLine, ttlFor, DEFAULT_TTL_HOURS } from '../lib/mood.mjs';
import { react } from '../lib/react.mjs';
import { addFeel } from '../lib/heart.mjs';
import { bellCandidate, bellPrompt, inBellQuiet, BELL_MIN_GAP_MS, BELL_DAILY_MAX, availableCandidates } from '../lib/impulse.mjs';
import { WHO } from '../lib/who.mjs';

const file = process.argv[2] || 'D:/temp/test-mood.db';
if (file !== ':memory:' && existsSync(file)) unlinkSync(file);
const conn = openDb(file);
let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };
const T = new Date(2026, 11, 21, 18, 0, 0).getTime(); // 本地时间钉住，避免跨天/时区影响

// ---------- 1. 半衰期分档 ----------
ok(ttlFor({ kind: '真夸' }) === 2.5, '真夸散得快：2.5h');
ok(ttlFor({ kind: '哄' }) === 1.5 && ttlFor({ kind: '逗' }) === 1.5, '哄/逗 1.5h');
ok(ttlFor({ kind: '真说' }) === 8 && ttlFor({ kind: '反讽' }) === 8, '真说/反讽留得久：8h');
ok(ttlFor({ move: '惦记' }) === 18, '惦记挂得久：18h');
ok(ttlFor({ move: '暖' }) === 2.5, '暖的散得快：2.5h');
ok(ttlFor({ n: 0.5 }) === 2.5 && ttlFor({ n: -0.5 }) === 10, '往上 2.5h、往下 10h');
ok(ttlFor({ care: 3 }) === 18, '牵挂 18h');
ok(ttlFor({ source: 'recall' }) === 3, '想起旧事 3h');
ok(ttlFor({}) === DEFAULT_TTL_HOURS, '默认 6h');

// ---------- 2. 账本：记 → 读 → 各自衰减 ----------
ok(moodNow(conn, T) === 0, '空账本 mood=0');
ok(moodLine(conn, { now: T }) === '', '空账本没有情绪来由行');
const m1 = logMood(conn, { at: T, delta: 0.2, source: 'react', kind: '真夸', trigger: '你做的真棒，我喜欢', subject: WHO.user });
ok(m1 && m1.ttl_hours === 2.5, '真夸落账 ttl=2.5');
const m2 = logMood(conn, { at: T, delta: -0.3, source: 'hit', move: '堵', trigger: '我怕你是假的', subject: WHO.user });
ok(m2.ttl_hours === 10, '往下堵一笔 ttl=10');
ok(Math.abs(Number(moodNow(conn, T).toFixed(3)) - (-0.1)) < 1e-9, 'mood=0.2-0.3=-0.1');
// 过了 2.5 小时：真夸那笔散一半（0.1），堵那笔还多（-0.3*0.5^(2.5/10)≈-0.252）
const after = moodNow(conn, T + 2.5 * 3600e3);
const want = 0.1 - 0.3 * Math.pow(0.5, 0.25);
ok(Math.abs(after - want) < 1e-6, `2.5h 后按各自半衰衰减（${after.toFixed(4)} vs ${want.toFixed(4)}）`);
// 很久以后基本散完
ok(Math.abs(moodNow(conn, T + 30 * 24 * 3600e3)) < 0.01, '一个月后基本散完');
ok(logMood(conn, { at: T, delta: 0 }) === null, 'delta=0 不落账');
const lm = listMood(conn, { now: T, limit: 5 });
ok(lm.length === 2 && lm[0].id === m2.id, 'listMood 按时间倒序');
ok(lm[0].remaining < 0 && lm[0].halfHours === 10, 'listMood 带 remaining/halfHours');

// ---------- 3. readState.mood 来自账本；bump 带 meta 落账 ----------
const f2 = file.replace(/\.db$/, '-2.db');
if (file !== ':memory:' && existsSync(f2)) unlinkSync(f2);
const conn2 = openDb(f2);
const s00 = readState(conn2, T);
ok(s00.mood === 0, '新库 readState.mood=0');
const s1 = bump(conn2, { mood: 0.3 }, T, { source: 'react', kind: '真夸', trigger: '真棒', subject: WHO.user });
ok(Math.abs(readState(conn2, T).mood - 0.3) < 1e-9, 'bump 0.3 后 readState.mood=0.3');
const rows2 = listMood(conn2, { now: T });
ok(rows2.length === 1 && rows2[0].kind === '真夸' && rows2[0].trigger === '真棒', 'bump 的 meta 落成了来由');
ok(rows2[0].ttl_hours === 2.5, 'bump 带 kind 真夸 → 2.5h');
// 不带 meta 的 bump 也落账（source=bump，默认 6h）
bump(conn2, { mood: -0.1 }, T + 1000);
const rows3 = listMood(conn2, { now: T + 1000 });
ok(rows3.length === 2 && rows3[0].source === 'bump' && rows3[0].ttl_hours === 10, '不带 meta 也记一笔（往下的一笔 10h）');
// 3 小时后：真夸那笔散了一半多，bump 那笔小
const v3 = readState(conn2, T + 3 * 3600e3).mood;
ok(v3 > 0 && v3 < 0.2, '3h 后 mood 回落（真夸散得快）');

// ---------- 4. setState：补调整条，不清历史 ----------
setState(conn2, { mood: -0.3 }, T + 4000);
ok(Math.abs(readState(conn2, T + 4000).mood - (-0.3)) < 1e-9, 'setState(-0.3) 生效');
const rows4 = listMood(conn2, { now: T + 4000 });
const cntSet = () => Number(conn2.db.prepare(`SELECT COUNT(*) c FROM mood_log WHERE source='set'`).get().c);
ok(cntSet() === 1, 'setState 补了一条 source=set 调整条');
ok(rows4.some((r) => r.source === 'react'), 'setState 没清历史来由');
ok(rows4.every((r) => r.source !== 'set'), 'listMood 不把 set 调整条当来由列出来');
// 同一时刻设成同值不重复补
setState(conn2, { mood: -0.3 }, T + 4000);
ok(cntSet() === 1, '设同值不重复补条');

// ---------- 5. moodLine：因为哪句、往哪边、还剩多少、多久散 ----------
const line = moodLine(conn2, { now: T + 4000 });
ok(line.startsWith('- 情绪来由：'), 'moodLine 开头');
ok(line.includes('「真棒」') && line.includes('往上抬了一下'), '带原话和方向（往上）');
ok(line.includes('还剩') && line.includes('小时半衰'), '带还剩多少、多久散');
ok(line.includes('set') === false, 'moodLine 不显示 set 调整条');
const lineLong = moodLine(conn, { now: T, budget: 40 });
ok(lineLong === '' || lineLong.length <= 40, '预算太小不硬塞');
ok(!moodLine(conn2, { now: T + 30 * 24 * 3600e3 }).includes('真棒'), '散完的旧账不进情绪来由行');

// ---------- 6. react / addFeel 带 meta 落账 ----------
const before = readState(conn2, T + 6000).mood;
const r = react(conn2, '你真棒，我喜欢', { session_id: 's-mood' });
ok(r.wrote && ['真夸', '客气'].includes(r.kind), 'react 认出了评价');
const rRows = listMood(conn2, { now: Date.now(), limit: 20 });
const rHit = rRows.find((x) => x.source === 'react' && String(x.trigger).includes('真棒'));
ok(!!rHit, 'react 拨了 mood 就落账（带原话）');
ok(rHit && Math.abs(rHit.delta - r.mood) < 0.05, '落账的 delta 跟拨动一致');
const f = addFeel(conn2, { what: '他说怕我是假的', read: '心里堵了一下', move: '堵', n: -0.6, toward: '好好应他', at: T + 7000 });
ok(f.ok && f.moved === -0.15, 'addFeel 拨动 -0.15');
const fRows = listMood(conn2, { now: T + 7000, limit: 20 });
const fHit = fRows.find((x) => x.source === 'feel');
ok(!!fHit && fHit.trigger === '他说怕我是假的' && fHit.ttl_hours === 10 && fHit.ref_id === f.id, 'feel 的来由落账（因什么、10h、refId）');
// 惦记 / 暖 分档
addFeel(conn2, { what: '说好明天见', read: '有点惦记', move: '惦记', n: 0.2, toward: '等明天', at: T + 8000 });
const gRows = listMood(conn2, { now: T + 8000, limit: 20 });
ok(gRows.find((x) => x.trigger === '说好明天见')?.ttl_hours === 18, '惦记 → 18h 半衰');

// ---------- 7. 冲动层敲钟 ----------
ok(inBellQuiet(2) && inBellQuiet(8) && !inBellQuiet(9) && !inBellQuiet(1) && !inBellQuiet(14), '静默窗 2–9 点');
ok(BELL_MIN_GAP_MS === 3600e3 && BELL_DAILY_MAX === 6, '敲钟限频常量');
try { unlinkSync('D:/temp/test-mood-3.db'); } catch { /* 第一次没有 */ }
const c3 = openDb('D:/temp/test-mood-3.db');
const tb = new Date(2026, 11, 21, 14, 0, 0).getTime();
setState(c3, { mood: 0.5 }, tb);
addWant(c3, '想跟他说句话', tb);
const pick = bellCandidate(c3, tb);
ok(pick && pick.reach === true, 'bellCandidate 只挑 reach 的由头');
ok(['happy', 'miss', 'care', 'low', 'night'].includes(pick.kind), '由头来自「想找他」那几类');
const bp = bellPrompt(pick);
ok(bp.startsWith('[冲动]') && bp.includes('你自己定') && bp.includes('（这轮没开口）'), 'bellPrompt 摆由头，说不说我自己定');
ok(!bp.includes('TA，'), 'bellPrompt 不替我把话说好');
ok(availableCandidates(c3, tb).some((o) => o.reach), '原始候选仍可用（旧测试不受影响）');

console.log(`OK 情绪来由账 + 冲动敲钟测试通过（${n} 条断言）`);
