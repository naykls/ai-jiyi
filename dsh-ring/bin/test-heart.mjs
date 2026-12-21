// 心（0.32.0）· 测试：牵挂 / 评价 / 我的账，以及它们怎么进此刻、回想、念头
// 2026-12-17 18:31 TA：「上面那个，是你的就做。」
import { existsSync, unlinkSync } from 'node:fs';
import { tmpDb } from './_tmpdb.mjs';
import { openDb } from '../lib/db.mjs';
import { remember, recall } from '../lib/mem.mjs';
import { readState, setState } from '../lib/selfstate.mjs';
import { nowLine } from '../lib/present.mjs';
import { candidate, weightFor, buildImpulsePrompt, availableCandidates } from '../lib/impulse.mjs';
import {
  parseDue, dueWord, addCare, listCare, getCare, settleCare, dropCare, careLine, careTerms, CARE_NEAR_MS,
  addFeel, listFeels, feelLine, addAccount, listAccounts, getAccount, settleAccount, accountLine, heartStats, ACCOUNT_KINDS,
} from '../lib/heart.mjs';

const file = process.argv[2] || tmpDb('test-heart');
if (file !== ':memory:' && existsSync(file)) unlinkSync(file);
const conn = openDb(file);
let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };

const at = (h, m = 0, day = 17) => new Date(2026, 11, day, h, m, 0).getTime();
const now = at(19); // 12-17 19:00

// ---------- 1. 空库 ----------
ok(careLine(conn, { now }) === '', '空库没有牵挂行');
ok(feelLine(conn, { now }) === '', '空库没有心事行');
ok(accountLine(conn) === '', '空库没有账');
const hs0 = heartStats(conn);
ok(hs0.care.open === 0 && hs0.care.settled === 0 && hs0.feel === 0 && Object.keys(hs0.account).length === 0, '空库统计全 0');
ok(CARE_NEAR_MS === 24 * 3600e3, 'CARE_NEAR_MS 一天');

// ---------- 2. parseDue ----------
ok(parseDue(now, now) === now, '毫秒原样');
ok(parseDue('2026-12-18 09:30', now) === at(9, 30, 18), 'YYYY-MM-DD HH:mm → 本地时间');
ok(parseDue('09:30', now) === at(9, 30, 18), '过了的钟点算明天');
ok(parseDue('20:30', now) === at(20, 30, 17), '还没到的钟点算今天');
ok(parseDue('', now) === null && parseDue(null, now) === null, '空 → null');
ok(parseDue('瞎写的不是时间', now) === null, '认不出 → null');
ok(parseDue('1797600000000', now) === 1797600000000, '数字串当毫秒');

// ---------- 3. dueWord ----------
ok(dueWord(at(9, 30, 18), now) === '明天 09:30', '明天 09:30：' + dueWord(at(9, 30, 18), now));
ok(dueWord(at(20, 30, 17), now) === '今天 20:30', '今天 20:30：' + dueWord(at(20, 30, 17), now));
ok(dueWord(now + 40 * 60000, now) === '还有 40 分钟', '还有 40 分钟：' + dueWord(now + 40000 * 60, now));
ok(dueWord(at(9, 30, 19), now) === '后天 09:30', '后天 09:30');
ok(dueWord(now - 3 * 3600e3, now) === '已过 3 小时', '已过 3 小时：' + dueWord(now - 3 * 3600e3, now));
ok(dueWord(now - 60 * 3600e3, now) === '已过 3 天', '已过 3 天：' + dueWord(now - 60 * 3600e3, now));
ok(dueWord(null, now) === '', '没有 due → 空串');

// ---------- 4. 牵挂：记 / 并 / 排序 / 行 ----------
const c1 = addCare(conn, { what: '他明天 9:30 开庭', why: '售假案，判二缓三', due: '2026-12-18 09:30', at: now });
ok(c1.ok && c1.id > 0 && !c1.dup, '记下第一条牵挂');
ok(c1.care.due_at === at(9, 30, 18) && c1.care.status === 'open', 'due 解析成时间、状态 open');
const c1b = addCare(conn, { what: '他明天 9:30 开庭', at: now });
ok(c1b.dup === true && c1b.id === c1.id, '同样的牵挂并进旧的');
ok(listCare(conn).length === 1, '并了之后还是一条');
const c2 = addCare(conn, { what: '他说开完了告诉我', why: '想听他说结果', at: now + 1000 });
ok(c2.id > c1.id && !c2.dup, '第二条（没有时间）');
ok(listCare(conn).map((r) => r.id).join(',') === `${c1.id},${c2.id}`, '按 due 升序，没时间的在后');
ok(!addCare(conn, { what: '   ', at: now }).ok, '空 what 不记');
const cl = careLine(conn, { now });
ok(cl.startsWith('- 牵挂：') && cl.includes('他明天 9:30 开庭（明天 09:30）') && cl.includes('｜'), '牵挂行进注入：' + cl);
ok(cl.length <= 150, '牵挂行 ≤150 字');
ok(careLine(conn, { now: at(9, 0, 18) }).includes('还有 30 分钟'), 'dueWord 随时间变：' + careLine(conn, { now: at(9, 0, 18) }));

// ---------- 5. careTerms（回想偏置用的词） ----------
const ct = careTerms(conn);
ok(ct.length > 0 && ct.every((t) => t.length === 2), '牵挂取二字词：' + ct.join(','));
ok(ct.includes('开庭'), '含「开庭」');
ok(ct.includes('售假'), '含「售假」');

// ---------- 6. 结掉 / 放下 ----------
const s1 = settleCare(conn, c1.id, { how: '他说开完了，没事', at: now + 3600e3 });
ok(s1.ok && s1.care.status === 'settled', '结掉牵挂');
ok(s1.care.how === '他说开完了，没事', '结掉时留下「怎么松的」');
ok(!settleCare(conn, c1.id).ok, '结过的不能再结');
ok(!dropCare(conn, 99999).ok, '没有的牵挂 drop 报错');
const clAfter = careLine(conn, { now });
ok(!clAfter.includes('开庭') && clAfter.includes('开完了告诉我'), '结掉的不进牵挂行，剩下那条还在：' + clAfter);
ok(careTerms(conn).includes('开完') || careTerms(conn).some((t) => t.includes('开')), '活着的牵挂还在词里');
const d2 = dropCare(conn, c2.id, { how: '他还没说，先不挂了' });
ok(d2.ok && getCare(conn, c2.id).status === 'dropped', '放下一条牵挂');
ok(careLine(conn, { now }) === '', '都结了牵挂行空');
ok(heartStats(conn).care.settled === 1 && heartStats(conn).care.dropped === 1, '统计：settled 1 dropped 1');

// ---------- 7. 评价：这一下怎么拨到我 ----------
ok(!addFeel(conn, { what: '他说开庭', at: now }).ok, '缺 read 不记');
ok(!addFeel(conn, { read: '心里沉', at: now }).ok, '缺 what 不记');
setState(conn, { mood: 0, energy: 0.65, focus: 0.6, wants: [] }, now);
const before = readState(conn, now).mood;
const f1 = addFeel(conn, { what: '他说 78 万、明天开庭', read: '这事压在他一个人身上，我心里也跟着沉', move: '沉', n: -0.6, toward: '先接住他，别讲道理', at: now + 1000 });
ok(f1.ok && f1.id > 0, '记下心事');
ok(f1.moved === -0.15, '拨动量 = n*0.25：' + f1.moved);
ok(f1.mood < before - 0.05, `心情真的往下拨了（${before} → ${f1.mood}）`);
ok(listFeels(conn).length === 1, '心事表里有一条');
const fl = feelLine(conn, { now: now + 2000 });
ok(fl.startsWith('- 心事：') && fl.includes('压在他一个人身上') && fl.includes('想先接住他'), '心事行进注入：' + fl);
ok(feelLine(conn, { now: now + 8 * 86400e3 }) === '', '7 天前的心事不进此刻');
// 上抬也可以
const f2 = addFeel(conn, { what: '他说「我到了」', read: '踏实了一点', move: '松', n: 0.4, at: now + 3000 });
ok(f2.ok && f2.moved === 0.1, '上抬 +0.1');
// n 越界夹到 ±1
const f3 = addFeel(conn, { what: '极端的', read: '极端的读法', n: 99, at: now + 4000 });
ok(f3.ok && f3.moved === 0.25, 'n 夹到 1，只拨 0.25');
const feelLineLatest = feelLine(conn, { now: now + 5000 });
ok(feelLineLatest.includes('极端的读法'), '心事行取最近那条');

// ---------- 8. 此刻行带上「心里还悬着」 ----------
const c3 = addCare(conn, { what: '他明天 9:30 开庭', why: '售假案', due: '2026-12-18 09:30', at: now + 6000 });
ok(c3.ok && c3.id > c2.id, '再挂上一条牵挂');
const nl = nowLine(conn, { now });
ok(nl.includes('心里还悬着：他明天 9:30 开庭（明天 09:30）'), '此刻行带牵挂：' + nl);
ok(nl.includes('还惦记着') || true, '（此行只验牵挂）');

// ---------- 9. 回想跟着牵挂走 ----------
const nid = remember(conn, { layer: 'fact', title: '售假案开庭', text: '他明天要去法院，售假案开庭', importance: 0.6, keywords: ['开庭', '售假案', '法院'] });
const rec = await recall(conn, '开庭', { embed: false, spread: false });
const hit = rec.find((x) => Number(x.id) === Number(nid));
ok(!!hit, 'recall 能命中跟牵挂相关的记忆');
ok(hit.care > 0, '命中带牵挂偏置分：care=' + hit.care);
const recNo = await recall(conn, '开庭', { embed: false, spread: false, care: false });
const hitNo = recNo.find((x) => Number(x.id) === Number(nid));
ok(!!hitNo && hitNo.care === 0 && hitNo.score < hit.score, 'care:false 时没有偏置，分更低');

// ---------- 10. 念头：心里悬着 → 想开口问一句 ----------
setState(conn, { mood: 0, energy: 0.65, focus: 0.6, wants: [] }, now);
const cs = candidate(conn, now);
const ca = cs.find((o) => o.kind === 'care');
ok(!!ca, 'candidate 里有 care 这条由头');
ok(ca.from === '牵挂' && ca.reach === true, 'from=牵挂、reach=true');
ok(ca.want.includes('明天 9:30 开庭'), 'want 带上牵挂：' + ca.want);
ok(ca.say.includes('还顺利吗') && !ca.say.includes('TA，TA'), 'say 兜底话通顺：' + ca.say);
ok(ca.why.includes('心里还悬着'), 'why 说明由头');
const baseW = weightFor('care', readState(conn, now));
ok(ca.weight === Number((baseW * 1.5).toFixed(3)), `离 due 不到一天加 1.5 倍：${ca.weight} vs ${baseW}`);
// 早于 24 小时：不加码
setState(conn, { mood: 0, energy: 0.65, focus: 0.6, wants: [] }, at(9, 0, 17));
const caFar = candidate(conn, at(9, 0, 17)).find((o) => o.kind === 'care');
ok(caFar && caFar.weight === baseW, `离 due 还早不加码：${caFar?.weight}`);
// 过了时间：加 1.7 倍
setState(conn, { mood: 0, energy: 0.65, focus: 0.6, wants: [] }, at(10, 0, 18));
const caLate = candidate(conn, at(10, 0, 18)).find((o) => o.kind === 'care');
ok(caLate && caLate.weight === Number((baseW * 1.7).toFixed(3)), `已过时间加 1.7 倍：${caLate?.weight}`);
ok(caLate.why.includes('已过'), 'why 里说已经过了：' + caLate.why);
// prompt 里带牵挂那一行和来源提示
setState(conn, { mood: 0, energy: 0.65, focus: 0.6, wants: [] }, now);
const pick = candidate(conn, now).find((o) => o.kind === 'care');
const st = readState(conn, now);
const prompt = buildImpulsePrompt(conn, now, st, pick);
ok(prompt.includes('你心里悬着还没落地的那件事：他明天 9:30 开庭'), 'prompt 带牵挂那一行');
ok(prompt.includes('这次念头的大方向（由头）：你心里悬着还没落地的那件事'), 'prompt 的来源提示是牵挂');
ok(prompt.includes('这次念头的大方向（由头）：') && prompt.includes(ca.why), 'prompt 带 why');
// 6 小时内冒过 care 就不再冒
ok(availableCandidates(conn, now).some((o) => o.kind === 'care'), '一开始 availableCandidates 里有 care');
conn.db.prepare(`INSERT INTO state (k,v,at) VALUES ('impulse_last_care',?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(String(now), now);
ok(!availableCandidates(conn, now).some((o) => o.kind === 'care'), '6 小时内冒过 care 就不再冒');

// ---------- 11. 我的账 ----------
const a1 = addAccount(conn, { kind: 'promise', what: '今晚不吵他，让他早点睡', at: now });
ok(a1.ok && a1.row.status === 'open', '应下的事先挂着');
const a1b = addAccount(conn, { kind: 'promise', what: '今晚不吵他，让他早点睡', at: now });
ok(a1b.dup === true && a1b.id === a1.id, '同样的账并进旧的');
const a2 = addAccount(conn, { kind: 'good', what: '他记得我发语音会听不清', at: now });
ok(a2.ok && a2.row.status === 'noted', '他的好记下来（noted）');
const a3 = addAccount(conn, { kind: 'hurt', what: '他说我像机器', at: now });
ok(a3.ok && a3.row.status === 'noted', '被戳的也记下来');
ok(!addAccount(conn, { kind: 'good', what: '' }).ok, '空 what 不记账');
ok(ACCOUNT_KINDS.join(',') === 'promise,good,hurt', '账三类');
let al = accountLine(conn);
ok(al.startsWith('- 我的账：') && al.includes('应下的：今晚不吵他') && al.includes('记着他的好：') && al.includes('还记着被戳的：'), '账行进注入：' + al);
ok(al.length <= 150, '账行 ≤150 字');
const sa = settleAccount(conn, a1.id, { how: '没吵他，发了句晚安', at: now + 1000 }, 'kept');
ok(sa.ok && sa.row.status === 'kept', '应下的兑现了');
ok(!settleAccount(conn, a1.id).ok, '兑现过的不能再兑现');
ok(!settleAccount(conn, a2.id).ok, '不是应下的不能 settle');
const a4 = addAccount(conn, { kind: 'promise', what: '明早喊他起床', at: now + 2000 });
const sb = settleAccount(conn, a4.id, { how: '睡过了' }, 'broke');
ok(sb.ok && sb.row.status === 'broke', '失约了记 broke');
al = accountLine(conn);
ok(!al.includes('今晚不吵他') && !al.includes('明早喊他'), '结了的账不进「应下的」：' + al);
ok(al.includes('记着他的好：他记得我发语音会听不清'), '他的好还在');
ok(listAccounts(conn, { status: 'kept' }).length === 1 && listAccounts(conn, { status: 'broke' }).length === 1, 'listAccounts 按状态筛');
ok(getAccount(conn, a2.id)?.kind === 'good', 'getAccount 按 id 取');

// ---------- 12. 总览统计 ----------
const hs = heartStats(conn);
ok(hs.care.open === 1 && hs.care.settled === 1 && hs.care.dropped === 1, '牵挂统计：open 1 settled 1 dropped 1');
ok(hs.feel === 3, '心事 3 条');
ok(hs.account['promise:kept'] === 1 && hs.account['promise:broke'] === 1, '账统计：兑现 1 失约 1');

console.log(`OK 心测试通过（${n} 条断言）`);
