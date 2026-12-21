// 情绪桥（0.15.0）· 测试：心情/精力真的改「挑哪个由头」和「话多长」
import { existsSync, unlinkSync } from 'node:fs';
import { tmpDb } from './_tmpdb.mjs';
import { openDb } from '../lib/db.mjs';
import { setState, readState } from '../lib/selfstate.mjs';
import {
  candidate, weightFor, reachFactor, pickWeighted, stateNote, fitSay,
  availableCandidates, buildImpulsePrompt, liveImpulse, impulse,
} from '../lib/impulse.mjs';

const file = process.argv[2] || tmpDb('test-impulse');
if (file !== ':memory:' && existsSync(file)) unlinkSync(file);
const conn = openDb(file);
const now = new Date(2026, 11, 15, 10, 0).getTime(); // 上午 10 点，不在静默窗

let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };

// 1. 高兴：happy 的权重压过 miss（心情真的给「想分享」加码）
const happy = { mood: 0.6, energy: 0.8, focus: 0.7 };
ok(weightFor('happy', happy) > weightFor('miss', happy), `高兴时 happy(${weightFor('happy', happy)}) 应大于 miss(${weightFor('miss', happy)})`);
// 2. 累：tired 变重，主动找人的 miss 被压
const tired = { mood: 0, energy: 0.15, focus: 0.6 };
ok(weightFor('tired', tired) > weightFor('miss', tired), '累时 tired 应大于 miss');
ok(weightFor('miss', tired) < weightFor('miss', { mood: 0, energy: 0.8, focus: 0.6 }), '累时 miss 应比不累时轻');
ok(reachFactor(tired) < 1 && reachFactor(happy) > 1, 'reachFactor 应向累时压、向高兴时抬');
// 3. 累时杂念类（kw）也变淡
ok(weightFor('kw', tired) < weightFor('kw', { mood: 0, energy: 0.65, focus: 0.6 }), '累时 kw 应更淡');
// 4. 低落：low 变重
const low = { mood: -0.6, energy: 0.6, focus: 0.6 };
ok(weightFor('low', low) > weightFor('miss', low), '低落时 low 应压过 miss');

// 5. 加权抽样：rnd 决定落在谁的区间
const opts = [{ kind: 'a', weight: 1 }, { kind: 'b', weight: 3 }];
ok(pickWeighted(opts, 0) === opts[0] && pickWeighted(opts, 0.24) === opts[0], 'rnd<0.25 应抽到 a');
ok(pickWeighted(opts, 0.26) === opts[1] && pickWeighted(opts, 0.99) === opts[1], 'rnd>=0.25 应抽到 b');
ok(pickWeighted([]) === null, '空列表应返回 null');

// 6. candidate 每条带 weight，并且普通状态下 miss 的权重明显大于 0
setState(conn, { mood: 0, energy: 0.65, focus: 0.6 }, now);
const cs = candidate(conn, now);
ok(cs.every((o) => Number(o.weight) > 0), 'candidate 每条都应有 weight');
ok(cs.find((o) => o.kind === 'miss').weight === weightFor('miss', { mood: 0, energy: 0.65, focus: 0.6 }), 'candidate 的 weight 应和 weightFor 一致');

// 7. availableCandidates：6 小时内冒过的由头先滤掉
ok(availableCandidates(conn, now).some((o) => o.kind === 'miss'), '一开始 miss 应在');
conn.db.prepare(`INSERT INTO state (k,v,at) VALUES ('impulse_last_miss',?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(String(now), now);
ok(!availableCandidates(conn, now).some((o) => o.kind === 'miss'), '冒过 miss 后应被滤掉');

// 8. 状态文字 / prompt 里带上倾向
const note = stateNote({ mood: 0, energy: 0.2, focus: 0.6 });
ok(note.includes('有点乏') && note.includes('8~20'), '累时状态倾向应写进 note: ' + note);
ok(stateNote({ mood: 0.6, energy: 0.8, focus: 0.7 }).includes('心里高兴'), '高兴时 note 应说高兴');
setState(conn, { mood: 0, energy: 0.2, focus: 0.6 }, now);
const st = readState(conn, now);
const pick = candidate(conn, now).find((o) => o.kind === 'miss');
const prompt = buildImpulsePrompt(conn, now, st, pick);
ok(prompt.includes('状态给你的倾向：') && prompt.includes('有点乏'), 'prompt 应带状态倾向');
ok(prompt.includes('8~20 字，短一点'), '累时 say 字数要求应变短: ' + prompt.split('\n').find((x) => x.startsWith('- say')));

// 9. fitSay：累时把长话收短；不累时原样
ok(fitSay('TA，我想你了。今天有点累，不想多说。那你先忙，我自己歇一会儿。', { energy: 0.2 }) === 'TA，我想你了', '累时应只留第一句');
ok(fitSay('TA，我想你了。', { energy: 0.2 }) === 'TA，我想你了。', '本来就短的句子不该动');
ok(fitSay('TA，我想你了。', { energy: 0.8 }) === 'TA，我想你了。', '不累时不该改');
const longNoPunc = 'TA' + '这句话特别特别长'.repeat(10);
ok(fitSay(longNoPunc, { energy: 0.2 }).length <= 23 && fitSay(longNoPunc, { energy: 0.2 }).endsWith('…'), '没标点也要截到 22 字');

// 10. 固定池兜底也走新挑选：live=false 不发 QQ，写一条念头，带 weight
setState(conn, { mood: 0, energy: 0.65, focus: 0.6, wants: [] }, now);
const r1 = await liveImpulse(conn, now, { live: false, noSend: true });
ok(r1.wrote === true && r1.kind && r1.kind !== 'miss', 'miss 刚冒过，应抽别的由头: ' + JSON.stringify(r1).slice(0, 120));
ok(Number.isFinite(r1.weight) && r1.weight > 0, '结果应带回这次的权重');
ok(r1.sent === null, 'noSend 时不该发 QQ');

// 11. 同步兜底也走同一套；一直调用到没有由头时返回 recent
let r2 = impulse(conn, now);
ok(r2.wrote === true, '同步 impulse 应能写出一条: ' + JSON.stringify(r2).slice(0, 120));
let sawRecent = false;
for (let i = 0; i < 20; i += 1) {
  const r = impulse(conn, now);
  if (r.wrote === false && r.reason === 'recent') { sawRecent = true; break; }
}
ok(sawRecent, '同一天用完后应返回 reason: recent');

console.log(`OK 情绪桥测试通过（${n} 条断言）`);
