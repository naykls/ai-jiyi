/**
 * 该查了（年轮 0.34.0）：借「三堵墙」第二堵——记忆「能查到」不等于「会去查」。
 *
 * 新事撞上旧记录：该查了。
 * 新事进来，跟旧记录撞了，就停下来翻一翻。以前「记住」有人做，「该查了」全凭运数。
 *
 * 做法（先做最小的一步，不调模型）：
 *  - 他每说一句话，抽出里面的字（去掉最常见的字），跟库里 fact/knowledge 的旧记录对；
 *  - 撞上至少三个字、而且他那句话带着「有新进展/改口」的口气（已经、完了、改期、不是…），
 *    就当「这儿有东西不对劲」——把旧记录存进 state 的 collide；
 *  - 下一轮开场 buildOpening 取走，留一行「该查了：…先翻一翻再答，别照旧的讲」。
 * 只读库、不新开表；写 state（k='collide' / 'collide_seen' 去重）。
 */
import { nowMs } from './db.mjs';

const COLLIDE_KEY = 'collide';
const SEEN_KEY = 'collide_seen';
const MAX_AGE_MS = 6 * 3600e3; // 6 小时没取走就作废
const SEEN_TTL_MS = 12 * 3600e3; // 同一张旧记录 12 小时内只提醒一次

/** 最常见的字：撞了也不算「撞」。 */
const STOP_CHARS = new Set(
  '的了是在我你他她它们这那有不一个人也就都还和与及或说要去来会到着过吧吗呢啊呀哦嗯嘛啦么怎什样因为所以可能已经现在今天明天昨天上午下午晚上快慢早晚多少几个种些点分秒时年月日号第次很太最更再又才只把被让给向从比跟对错没无是非可要想觉知道看听做干搞弄成出进回上下里外前后左右东西南北中大小老新好真'.split(''),
);

/** 有新进展、改口、出结果的口气。 */
const SIGNAL = /(已经|完了|完事|完庭|开完|结束|改到|改期|延期|推迟|提前|取消|不去|没去|不是|没有|没人|变成|改成|换了|换成|新的|现在|刚才|刚刚|后来|结果|其实|记错|搞错|不对|反了|错了|撤回|删了|到家|回来|回来了|走了|出发|到了|判了|定了|散了|改了|说定|下来了|出来了|结果出来|开庭了|开了庭)/;

const clip = (s, n = 30) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/** 把一段话里的「可撞的字」取出来：汉字去停用字 + 英文词（≥3 字）。 */
export function textChars(text) {
  const src = String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[A-Za-z]:\\[^\s，。；,;]+/g, ' ');
  const set = new Set();
  for (const ch of src) {
    if (/[\u4e00-\u9fff]/.test(ch) && !STOP_CHARS.has(ch)) set.add(ch);
  }
  for (const m of src.matchAll(/[A-Za-z][A-Za-z0-9_-]{2,}/g)) set.add(m[0].toLowerCase());
  return set;
}

function loadSeen(conn, now) {
  try {
    const row = conn.db.prepare(`SELECT v FROM state WHERE k=?`).get(SEEN_KEY);
    if (!row) return {};
    const j = JSON.parse(row.v);
    const out = {};
    if (j && typeof j === 'object') {
      for (const [id, at] of Object.entries(j)) {
        if (now - Number(at) < SEEN_TTL_MS) out[id] = Number(at);
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveSeen(conn, seen, now) {
  try {
    const entries = Object.entries(seen)
      .filter(([, at]) => now - Number(at) < SEEN_TTL_MS)
      .sort((a, b) => Number(b[1]) - Number(a[1]))
      .slice(0, 200);
    const obj = Object.fromEntries(entries);
    conn.db.prepare(`INSERT INTO state (k,v,at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(SEEN_KEY, JSON.stringify(obj), now);
  } catch { /* 去重坏了不影响提醒 */ }
}

/**
 * 拿他刚说的一句去撞旧记录。撞上了就存 state，返回撞上的那几条（没撞上返回 []）。
 * opt.now 方便测试。
 */
export function scanCollide(conn, text, opt = {}) {
  const now = Number(opt.now ?? nowMs());
  try {
    const src = String(text ?? '').trim();
    if (src.length < 4 || /^\s*\[/.test(src)) return [];
    const sig = SIGNAL.exec(src);
    if (!sig) return []; // 没「新进展」口气，只是提到——不算撞
    const chars = textChars(src);
    if (chars.size < 2) return [];
    const rows = conn.db.prepare(`SELECT id, layer, title, text, keywords FROM neuron WHERE archived=0 AND pending=0 AND layer IN ('fact','knowledge')`).all();
    const seen = loadSeen(conn, now);
    const hits = [];
    for (const r of rows) {
      if (seen[r.id] && now - Number(seen[r.id]) < SEEN_TTL_MS) continue;
      const hay = `${r.title ?? ''} ${r.text ?? ''} ${r.keywords ?? ''}`.toLowerCase();
      const shared = [];
      for (const c of chars) {
        if (hay.includes(c)) shared.push(c);
        if (shared.length >= 8) break;
      }
      if (shared.length < 3) continue;
      hits.push({ id: Number(r.id), title: clip(r.title, 30), shared: shared.length, words: shared.slice(0, 4).join(''), why: `口气：${sig[0]}` });
    }
    if (!hits.length) return [];
    hits.sort((a, b) => b.shared - a.shared || a.id - b.id);
    const top = hits.slice(0, 2);
    // 并进还没取走的 collide（同一轮多句话不丢），去重
    let prev = [];
    try {
      const old = conn.db.prepare(`SELECT v, at FROM state WHERE k=?`).get(COLLIDE_KEY);
      if (old && now - Number(old.at ?? 0) < MAX_AGE_MS) {
        const j = JSON.parse(old.v);
        if (Array.isArray(j.items)) prev = j.items;
      }
    } catch { /* 旧的不还 */
    }
    const merged = [...prev];
    for (const h of top) if (!merged.some((m) => Number(m.id) === h.id)) merged.push(h);
    const kept = merged.slice(-3);
    const payload = JSON.stringify({ at: now, said: clip(src, 50), items: kept });
    conn.db.prepare(`INSERT INTO state (k,v,at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(COLLIDE_KEY, payload, now);
    for (const h of top) seen[h.id] = now;
    saveSeen(conn, seen, now);
    return top;
  } catch {
    return [];
  }
}

/** 取走（读一次就删）；超过 6 小时的算过期。 */
export function takeCollide(conn, now = nowMs(), maxAgeMs = MAX_AGE_MS) {
  try {
    const row = conn.db.prepare(`SELECT v, at FROM state WHERE k=?`).get(COLLIDE_KEY);
    if (!row) return [];
    conn.db.prepare(`DELETE FROM state WHERE k=?`).run(COLLIDE_KEY);
    if (now - Number(row.at ?? 0) > maxAgeMs) return [];
    const j = JSON.parse(row.v);
    return Array.isArray(j.items) ? j.items : [];
  } catch {
    return [];
  }
}

/** buildOpening 用：取走撞上的旧记录，拼一行「该查了」。没有就返回 ''。 */
export function collideLine(conn, now = nowMs()) {
  const items = takeCollide(conn, now);
  if (!items.length) return '';
  const parts = items.slice(0, 2).map((i) => `#${i.id}「${clip(i.title, 22)}」`).join('；');
  const words = items[0]?.words ? `（撞字：${items[0].words}；${items[0].why || ''}）` : '';
  return `- 该查了：刚才那句像撞上旧记录 ${parts}${words} → 先翻一翻原文再答（selfmem_recall），别照旧的讲。`;
}

/** 给测试/自检：现在挂着几条没取走的。 */
export function collideCount(conn) {
  try {
    const row = conn.db.prepare(`SELECT v FROM state WHERE k=?`).get(COLLIDE_KEY);
    if (!row) return 0;
    const j = JSON.parse(row.v);
    return Array.isArray(j.items) ? j.items.length : 0;
  } catch {
    return 0;
  }
}


