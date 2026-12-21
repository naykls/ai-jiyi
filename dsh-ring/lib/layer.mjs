// Ring · 分层判断：写进来的时候就知道该放哪一层，别让整库都变成流水
//
// 六层：fact（谁是什么）knowledge（怎么做）bond（我怎么看他、我们之间）
//       self（我是什么样的人——特质）episode（一次经历）contextual（当下的流水，留给当天整理）
//
// 判断只用可解释的词面线索，不猜语义：命中就给分，分最高且过线才算。
// 宁可判回 contextual（晚上整理会捞），也不乱挪已有的条目。

export const LAYERS = ['fact', 'knowledge', 'bond', 'self', 'episode', 'contextual'];

// 每条规则的线索都要求「这条记忆在陈述什么」，而不是碰到「是」就判事实。
const RULES = [
  {
    layer: 'self',
    cues: [
      /(我这个人|我做事|我习惯|我通常|我宁愿|我总是|我容易|我受不了自己|我答应|我会先|我不太会|我不喜欢自己|我的性子|我的脾气|我的习惯|我判断自己|我是什么样)/,
      /(我遇事|我第一反应|我做事先|我碰到.*会)/,
    ],
    weight: 1.2,
  },
  {
    layer: 'fact',
    cues: [
      /(路径|位置|地址|端口|版本|时区|账号|密码|目录|配置在|放在|存在在|安装在|位于)/,
      /(叫什么|名字是|生日|哪年|哪一天|几点|多长|多大)/,
      /(是年轮|是我的|是他的|是我的工作区|真身)/,
      /(用的是|装的是|跑在|监听)/,
      // 「他住在上海、作息偏晚」这类长期不变的属性
      /(住在|住哪|作息|上班|下班|平时|通常在)/,
    ],
    weight: 1.0,
  },
  {
    layer: 'knowledge',
    cues: [
      /(怎么做|步骤|流程|命令|脚本|配置项|参数|报错|坑|排查|修复|安装|部署|启动|拉起)/,
      /(才能|必须先|要注意|别用|不要用|只能|要点|规则是|原理是)/,
      /(因为.*所以|原因是|根因|失败的原因)/,
      /(分层|结构|设计|做法|方案|实现|机制|思路)/,
    ],
    weight: 1.0,
  },
  {
    layer: 'bond',
    cues: [
      /(他要的是|他不要|他在意|他喜欢|他讨厌|他习惯|他愿意|他受不了)/,
      /(我们之间|对我来说|我对他|他对我的|我判断|我看他|亲疏)/,
      /(那一次他|从那天起|我记着他)/,
    ],
    weight: 1.2,
  },
  {
    layer: 'episode',
    cues: [
      /(今天|昨天|刚才|当时|后来|那天|那一晚|早上|下午|晚上)/,
      /(他说|我说|我做了|他问|我回答|发生)/,
      /\d{4}-\d{2}-\d{2}/,
    ],
    weight: 0.8,
  },
];

const DATE_RE = /\d{4}-\d{2}-\d{2}/;

/**
 * 判一条该进哪一层。
 * @returns {{layer: string, score: number, why: string[]}}
 */
export function guessLayer(n = {}) {
  const title = String(n.title || '');
  const text = String(n.text || '');
  const body = `${title}\n${text}`;
  if (!body.trim()) return { layer: 'contextual', score: 0, why: [] };

  let best = { layer: 'contextual', score: 0, why: [] };
  for (const rule of RULES) {
    let score = 0;
    const why = [];
    // 经历层按「时间词的个数」算，不按命中不命中算：一句话里今天/下午/12-14 越多，越像一次经历
    if (rule.layer === 'episode') {
      const words = body.match(/(今天|昨天|刚才|当时|后来|那天|那一晚|早上|早上|下午|晚上|凌晨|\d{1,2}[-/月]\d{1,2})/g) ?? [];
      score = Math.min(2.0, words.length * rule.weight);
      if (words.length) why.push(...[...new Set(words)].slice(0, 4));
      if (score > 0 && !(DATE_RE.test(body) || /\d{1,2}[-/月]\d{1,2}/.test(body) || /(我当时怎么想|事后判断|场景)/.test(body))) {
        score -= 0.4;
      }
      if (score > best.score) best = { layer: rule.layer, score: Number(score.toFixed(2)), why };
      continue;
    }
    for (const re of rule.cues) {
      const m = body.match(re);
      if (m) {
        score += rule.weight;
        why.push(m[0]);
      }
    }
    if (score > best.score) best = { layer: rule.layer, score: Number(score.toFixed(2)), why };
  }

  // 事实层与知识层容易互抢：出现「怎么/步骤/坑」就归知识
  if (best.layer === 'fact' && /(怎么|步骤|坑|报错)/.test(body)) {
    return { layer: 'knowledge', score: best.score, why: [...best.why, '互抢→知识'] };
  }
  if (best.score < 0.8) return { layer: 'contextual', score: best.score, why: best.why };
  return best;
}

/**
 * 批量重判已有条目（默认只预演）。只挪高分且明确换了层的，避免把流水层搅乱。
 * @returns {{scanned:number, moved:Array<{id:number,from:string,to:string,score:number,title:string}>}}
 */
export function relayer(conn, opt = {}) {
  const apply = opt.apply === true;
  const min = Number(opt.min ?? 1.0);
  const rows = conn.db.prepare(`SELECT id,layer,title,text FROM neuron WHERE archived=0 ORDER BY id`).all();
  const moved = [];
  for (const row of rows) {
    const g = guessLayer(row);
    if (g.layer === row.layer || g.score < min) continue;
    moved.push({ id: row.id, from: row.layer, to: g.layer, score: g.score, title: String(row.title || '').slice(0, 40) });
  }
  if (apply) {
    const up = conn.db.prepare(`UPDATE neuron SET layer=? WHERE id=?`);
    for (const m of moved) {
      up.run(m.to, m.id);
      // 事实与知识是长命条目：挪过去顺手把稳定度抬起来，别被老化沉掉
      if (m.to === 'fact' || m.to === 'knowledge') {
        conn.db.prepare(`UPDATE neuron SET stability=MAX(180, stability) WHERE id=?`).run(m.id);
      }
    }
  }
  return { scanned: rows.length, moved };
}
