// 判断层 + 微标记（0.35.0）· 拆包 dsh-fish-tone 的「先判再用」和「三组微标记」。
// 测试：文体基线、necessity 四种 verdict、判档、扎堆、微标记密度、speakLint 的新分界。
import { registerOf, REGISTERS, speakTone, frameNecessity, frameScan, markDensity, speakLint, MICRO_MARKS, overlap, sentenceAt } from '../lib/speak.mjs';

let n = 0;
const ok = (cond, msg) => { if (!cond) throw new Error(msg); n += 1; };
const verdictOf = (text, id) => {
  const h = frameScan(text).find((x) => x.id === id);
  if (!h) throw new Error(`没找到命中 ${id}: ${text}`);
  return frameNecessity(h, text, registerOf(text));
};

// ---------- 1. 文体 ----------
ok(registerOf('哈哈哈哈笑死我了') === 'chat', '哈哈哈 → 闲聊');
ok(registerOf('嗯嗯') === 'chat', '太短 → 闲聊');
ok(registerOf('第一步打开，然后点设置，接着保存，之后重启，最后看一下结果。') === 'steps', '然后/接着/第一步多 → 步骤');
ok(registerOf('其实我觉得这个问题，但是也有另一种可能，不过要看情况，反而很正常，先别急着下结论，再听他说两句再说吧。') === 'argue', '但是/其实/我觉得 → 论证');
ok(registerOf('因为这样，所以那样，也就是说本质上是一样的，原因是这个，换句话说就是那么回事，意味着后面还得再看。') === 'explain', '因为/所以 → 解释');
ok(registerOf('今天天气不错，出去转了一圈，回来的时候买了点水果，晚上随便煮了点面吃，味道还行，挺省事的。') === 'note', '四十多字不带信号 → 随手记');
ok(REGISTERS.steps.per1k === 2.6 && REGISTERS.chat.per1k === 0.8, '基线数字没变样');

// ---------- 2. 每一处的处境（keep / ask / cut） ----------
ok(verdictOf('很多人以为他变了，其实不是他变了，而是他在长。', 'not-but')?.verdict === 'keep', '前面种过「以为」→ 可以留');
ok(verdictOf('今天不是下雨，而是刮风。', 'not-but')?.verdict === 'ask', '前面没误会 → 要你判');
ok(verdictOf('不是他不努力，而是他不够努力。', 'not-but')?.verdict === 'cut', '两半是同一个意思 → 建议删');
ok(verdictOf('苹果、香蕉和橘子，最甜的是苹果。', 'most-de')?.verdict === 'keep', '前面有候选集 → 可以留');
ok(verdictOf('这是最好的办法。最要紧的是先看。', 'most-de')?.verdict === 'ask', '没有候选集 → 要你判');
ok(verdictOf('第一步打开，然后点设置，接着保存，之后重启，最后先看一眼再动手。', 'first-then')?.verdict === 'keep', '步骤文体 → 可以留');
ok(verdictOf('先看一眼再动手。', 'first-then')?.verdict === 'cut', '短文里的先…再… → 建议删');
ok(verdictOf('我改完了——因为那份文件过期了。', 'emdash')?.verdict === 'keep', '破折号后是解释 → 可以留');
ok(verdictOf('我看过了——这段还行。', 'emdash')?.verdict === 'cut', '短句里的破折号 → 建议删');
ok(verdictOf('东西、事情、地方，这三样。', 'triple')?.verdict === 'ask', '三个短抽象词 → 要你判');
ok(frameScan('今天天气不错。').length === 0, '无命中不报');
ok(overlap('他变了', '他变了') === 1, 'overlap 同串=1');
ok(overlap('苹果香蕉', '橘子葡萄') === 0, 'overlap 不同=0');
ok(sentenceAt('前面一句。这句有破折号——后面。', 8).includes('破折号'), 'sentenceAt 取到命中那句');

// ---------- 3. 判档 ----------
const tpl = speakTone('不是他变了，而是他在长。最要紧的是，先看清再动手。');
ok(tpl.band === 'template', '三个不同句式挤在 100 字 → 模板腔，实得: ' + tpl.band);
ok(tpl.cluster.maxDistinct === 3, '三种句式');
ok(tpl.questions.length >= 1, '模板腔要给问题');
ok(tpl.baseline === REGISTERS[tpl.register].per1k, '基线对上文体');

const clean = speakTone('今天去市场买了一斤排骨，回来炖了锅汤。下午收拾了一会儿屋子，傍晚出门走了走，风挺大，回来把窗关好就早点睡了。');
ok(clean.band === 'clean', '普通人话应为像人，实得: ' + clean.band);
ok(clean.hits.length === 0, '普通人话不该有结构腔命中');

const heavyText = '今天开会说了三件事，不是A而是B，最要紧的是C。后来大家先讨论再表决。对了，我还买了杯咖啡。';
const heavy = speakTone(heavyText);
ok(heavy.band === 'template' || heavy.band === 'heavy', '三个句式应该到重/模板：' + heavy.band);

const slight = speakTone('我看过了——这段还行。');
ok(slight.band === 'slight', '短句一个破折号 → 略重');
ok(slight.hits[0].verdict === 'cut' && slight.hits[0].ask.includes('逗号'), '逐处带建议和问句');

// ---------- 4. 微标记 ----------
const md = markDensity('我也觉得应该先看看，好像挺麻烦的，特别难搞，根本搞不定。');
ok(md.relate >= 1 && md.hedge >= 2 && md.boost >= 2, `三组要都数到: relate ${md.relate} hedge ${md.hedge} boost ${md.boost}`);
ok(md.per1k.hedge > 0 && md.per1k.relate > 0 && md.per1k.boost > 0, '每组每千字都要有值');
const empty = markDensity('今天去了市场，买了排骨，回家炖汤。');
ok(empty.relate === 0 && empty.hedge === 0 && empty.boost === 0, '没有微标记就是 0（提醒敢不敢留白）');
ok(MICRO_MARKS.length === 13, '微标记表 13 个词');
ok(MICRO_MARKS.filter((m) => m.kind === 'hedge').length === 5, '留白 5 个');

// ---------- 5. speakLint：只有模板腔进 issues，略重只给 notes ----------
const l1 = speakLint('不是他变了，而是他在长。最要紧的是，先看清再动手。');
ok(!l1.ok && l1.issues.some((x) => x.includes('结构腔')) && l1.issues.some((x) => x.includes('扎堆')), '模板腔要进 issues');
ok(l1.notes.some((x) => x.includes('逐处')) && l1.notes.some((x) => x.includes('要你自己答')), '模板腔要有逐处和问题');
const l2 = speakLint('我看过了——这段还行。');
ok(l2.ok && l2.notes.some((x) => x.includes('破折号')) && l2.notes.some((x) => x.includes('判档')), '略重不进 issues 只在 notes 里给');
const l3 = speakLint('今天去了市场，买了一斤排骨，回来炖了锅汤。下午收拾了一会儿屋子，傍晚出门走了走，风挺大。也没有谁催我，就这样慢慢过了一天，我觉得应该挺好吧。');
ok(l3.ok, '普通人话 ok');
ok(l3.notes.some((x) => x.includes('微标记')), '长一点的话要带微标记密度');
ok(l3.tone.band === 'clean', '普通人话像人');
const l4 = speakLint('今天去了市场，买了排骨，回家炖汤。');
ok(!l4.notes.some((x) => x.includes('微标记')), '太短（<30 汉字）不必出微标记');

console.log(`OK 判断层 + 微标记测试通过（${n} 条断言）`);
