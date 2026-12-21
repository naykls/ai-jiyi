// 神经元唤醒（0.16.0）· 测试：旧记忆凭权重/久没想起/心情，自己浮上来当由头
import { existsSync, unlinkSync } from 'node:fs';
import { tmpDb } from './_tmpdb.mjs';
import { openDb } from '../lib/db.mjs';
import { setState, readState } from '../lib/selfstate.mjs';
import { remember } from '../lib/mem.mjs';
import { wakeScore, wakeCandidates, pickWake, wakeNote, wakeWant, clarityOf, garbleText, isHazy } from '../lib/wake.mjs';
import { candidate, buildImpulsePrompt, liveImpulse, weightFor, availableCandidates } from '../lib/impulse.mjs';

const file = process.argv[2] || tmpDb('test-wake');
if (file !== ':memory:' && existsSync(file)) unlinkSync(file);
const conn = openDb(file);
const now = new Date(2026, 11, 15, 10, 0).getTime();
const DAY = 86400e3;

let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };

// ---------- 1. 唤醒分：权重、久没想起、心情对得上 ----------
const base = { layer: 'contextual', weight: 0.7, importance: 0.6, affect: 0, created_at: now - 4 * DAY, last_recall: null };
const calm = { mood: 0, energy: 0.65, focus: 0.6 };
ok(wakeScore({ ...base, weight: 1.0 }, calm, now) > wakeScore({ ...base, weight: 0.1 }, calm, now), '权重高的应更容易被想起');
ok(wakeScore({ ...base, created_at: now - 4 * DAY }, calm, now) > wakeScore({ ...base, created_at: now - 1 * 3600e3 }, calm, now), '久没想起的应比刚想起的容易');
ok(wakeScore({ ...base }, calm, now) > wakeScore({ ...base, last_recall: now - 3600e3 }, calm, now), '刚被想起过的应歇着');
const warm = { ...base, affect: 0.6 };
const cold = { ...base, affect: -0.6 };
ok(wakeScore(warm, { ...calm, mood: 0.5 }, now) > wakeScore(warm, calm, now), '心里亮时应更想起暖的');
ok(wakeScore(cold, { ...calm, mood: -0.5 }, now) > wakeScore(cold, calm, now), '低落时应更想起沉的');
ok(wakeScore(warm, { ...calm, mood: 0.5 }, now) > wakeScore(cold, { ...calm, mood: 0.5 }, now), '高兴时暖的记忆应压过冷的');
ok(wakeScore({ ...base, layer: 'bond' }, calm, now) > wakeScore({ ...base, layer: 'fact' }, calm, now), 'bond 应比 fact 容易浮上来');

// ---------- 2. 造几条记忆 ----------
setState(conn, { mood: 0, energy: 0.65, focus: 0.6, wants: [] }, now);
const idA = remember(conn, { layer: 'contextual', source: 'self', title: '他半夜问我在不在', text: '他半夜在 QQ 上问我在不在。', importance: 0.6, stability: 30, affect: 0.5, created_at: now - 4 * DAY });
const idB = remember(conn, { layer: 'contextual', source: 'self', title: '他说店铺先停着', text: '他说店铺先停着，先不动后台。', importance: 0.6, stability: 30, affect: 0, created_at: now - 3600e3 });
const idC = remember(conn, { layer: 'contextual', source: 'self', title: '被夸：想我', text: '他说想我。', importance: 0.6, stability: 30, affect: 0.6, created_at: now - 10 * DAY });
const idD = remember(conn, { layer: 'contextual', source: 'self', title: '被说：烦', text: '他有点烦。', importance: 0.6, stability: 30, affect: -0.6, created_at: now - 10 * DAY });
const idE = remember(conn, { layer: 'contextual', source: 'self', title: '冒出来一个念头：想他', text: '冒出来一个念头：想他（因为就是想他了）', importance: 0.4, stability: 3, affect: 0, created_at: now - 5 * DAY });
const idF = remember(conn, { layer: 'knowledge', source: 'self', title: '分层召回比存得全更重要', text: '年轮只按需召回，不全量塞上下文。', importance: 0.7, stability: 365, created_at: now - 3 * DAY });

const st = readState(conn, now);
const cands = wakeCandidates(conn, now, st);
const ids = cands.map((x) => Number(x.id));
ok(ids.includes(idA) && ids.includes(idB) && ids.includes(idC) && ids.includes(idD) && ids.includes(idF), '活着的记忆都该进候选');
ok(!ids.includes(idE), '冲动层自己写的「念头」不该再被当成旧事来回想');
ok(cands[0].score >= cands[cands.length - 1].score, '候选应按唤醒分从高到低');
ok(cands.every((x) => typeof x.score === 'number' && x.score > 0), '每条候选都应有正分');

// ---------- 3. 加权抽 + 文本 ----------
ok(pickWake(conn, now, 0, st).id === cands[0].id, 'rnd=0 应抽到最高分');
ok(pickWake(conn, now, 0.999999, st).id === cands.slice(0, 12).slice(-1)[0].id, 'rnd 接近 1 应抽到前 12 的最后一条');
ok(wakeNote(cands[0]).includes('「'), 'wakeNote 应带标题');
ok(wakeWant(cands[0]).length <= 40 && wakeWant(cands[0]).startsWith('忽然想起'), 'wakeWant 是合法的短念头: ' + wakeWant(cands[0]));

// ---------- 4. candidate 里多出 wake 这一由头，权重并入情绪桥 ----------
const cs = candidate(conn, now);
const wk = cs.find((o) => o.kind === 'wake');
ok(!!wk && wk.wake && wk.wake.id, 'candidate 应有 kind=wake 的由头');
ok(wk.weight === weightFor('wake', readState(conn, now)), 'wake 的权重应走 weightFor');
ok(weightFor('wake', { mood: 0, energy: 0.65, focus: 0.6 }) > 0, 'wake 权重应为正');
ok(weightFor('wake', { mood: 0, energy: 0.15, focus: 0.6 }) < weightFor('wake', { mood: 0, energy: 0.65, focus: 0.6 }), '累时 wake 应更淡');

// ---------- 5. prompt 里带上那条旧事 ----------
const st2 = readState(conn, now);
const prompt = buildImpulsePrompt(conn, now, st2, wk);
ok(prompt.includes('自己浮上来的一件旧事') && prompt.includes(wk.wake.title), 'prompt 应写出那条旧事');
ok(prompt.includes('别背原文'), 'prompt 应交代：用自己的话说');
const p2 = buildImpulsePrompt(conn, now, st2, cs.find((o) => o.kind === 'miss'));
ok(!p2.includes('自己浮上来的一件旧事'), '不是 wake 时不该出现旧事段');

// ---------- 6. 只剩 wake 时，liveImpulse 真会用它当由头、并记这次「想起」 ----------
for (const k of ['low', 'happy', 'tired', 'scatter', 'kw', 'kw2', 'world', 'idle', 'night', 'wrap', 'miss']) {
  conn.db.prepare(`INSERT INTO state (k,v,at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(`impulse_last_${k}`, String(now), now);
}
const avail = availableCandidates(conn, now);
ok(avail.length === 1 && avail[0].kind === 'wake', '其它由头都用过时应只剩 wake: ' + avail.map((x) => x.kind).join(','));
const beforeAll = Object.fromEntries(conn.db.prepare(`SELECT id, last_recall, recalls, weight FROM neuron`).all().map((x) => [Number(x.id), x]));
const r = await liveImpulse(conn, now, { live: false, noSend: true });
ok(r.wrote === true && r.kind === 'wake' && r.wake && r.wake.id, '应抽到 wake 并带回那条旧事: ' + JSON.stringify(r).slice(0, 120));
ok(r.want.startsWith('忽然想起'), '固定池的 wake 念头应是「忽然想起…」: ' + r.want);
const before = beforeAll[Number(r.wake.id)];
const after = conn.db.prepare(`SELECT id, last_recall, recalls, weight FROM neuron WHERE id=?`).get(r.wake.id);
ok(Number(after.recalls) === Number(before.recalls) + 1, '被想起来以后 recalls 应 +1');
ok(Number(after.last_recall) >= now, '被想起来以后 last_recall 应更新');
ok(Number(after.weight) === Number(before.weight), '第一次想起不直接升档（要隔天再想起）');
ok(!availableCandidates(conn, now).some((x) => x.kind === 'wake'), 'wake 冒过之后 6 小时内应被滤掉');

// ---------- 8. 半忘（0.19.0）：久没想起的旧事，浮上来时已经糊了 ----------
ok(clarityOf({ last_recall: now - 3600e3, stability: 30 }, now) > 0.95, '刚想起的还清楚');
ok(clarityOf({ created_at: now - 10 * DAY, stability: 30 }, now) > 0.6, '10 天没动（稳 30 天）还算清楚');
ok(clarityOf({ created_at: now - 20 * DAY, stability: 30 }, now) < 0.6, '20 天没动（稳 30 天）应算糊了');
ok(clarityOf({ created_at: now - 60 * DAY, stability: 30 }, now) < 0.25, '60 天没动只剩影子');
ok(clarityOf({ created_at: now - 60 * DAY, stability: 365 }, now) > 0.6, '稳 365 天的 fact 60 天还清楚');
const g0 = '我们一起去看了海边的日落，很好。';
const g1 = garbleText(g0, 0.4, '7|1');
ok(g1.includes('█') && g1.includes('，') && g1.includes('。') && g1 !== g0, '糊了要打 █，标点留着');
ok(g1 === garbleText(g0, 0.4, '7|1'), '同一条每次糊在同一处');
ok(garbleText('没糊', 1, 'x') === '没糊', '清晰度 1 不该改字');
const clearMem = { id: 901, title: '那回看海', text: g0, created_at: now - 1 * DAY, stability: 30 };
const hazyMem = { id: 902, title: '那回看海', text: g0, created_at: now - 20 * DAY, stability: 30 };
const faintMem = { id: 903, title: '那回看海', text: g0, created_at: now - 60 * DAY, stability: 30 };
ok(!isHazy(clearMem, now) && isHazy(hazyMem, now), 'isHazy 只认糊了的');
ok(wakeNote(clearMem, now).includes('海边的日落'), '清楚的旧事原样给看');
const cnHazy = wakeNote(hazyMem, now);
ok(cnHazy.includes('█') && cnHazy.includes('那回看海') && cnHazy === wakeNote(hazyMem, now), '糊的旧事：标题还在、正文有 █、每次一样');
const cnFaint = wakeNote(faintMem, now);
ok(cnFaint.includes('只剩个影子') && !cnFaint.includes('日落'), '只剩影子的旧事不给正文');
const hazyPrompt = buildImpulsePrompt(conn, now, st2, { kind: 'wake', from: '自己', why: 'test', wake: hazyMem });
ok(hazyPrompt.includes('记不清了') && hazyPrompt.includes('█ 是想不起来的字'), '糊了的旧事 prompt 要交代 █ 是什么');
ok(!prompt.includes('记不清了'), '清楚的旧事不该带「记不清」提示');

// ---------- 7. 没有记忆时不出 wake ----------
const file2 = file.replace(/\.db$/, '-empty.db');
if (file2 !== ':memory:' && existsSync(file2)) unlinkSync(file2);
const conn2 = openDb(file2);
ok(candidate(conn2, now).every((o) => o.kind !== 'wake'), '空库里不该凭空冒出 wake');
ok(wakeCandidates(conn2, now).length === 0 && pickWake(conn2, now) === null, '空库 pickWake 应为 null');

console.log(`OK 神经元唤醒测试通过（${n} 条断言）`);
process.exit(0);
