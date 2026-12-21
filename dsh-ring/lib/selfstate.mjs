// dsh-ring · 状态层：我此刻在什么状态（情绪/精力/专注/现在想做什么）
// 照 feiyu 的 affect/drive 借形状，不照抄它的数值模型：这里只留四个我会在意的量，
// 默认慢慢回到基线（情绪 6 小时半衰、精力 8 小时、专注 3 小时），不会自己乱跳。
// 0.44.0：心情（mood）改由 mood_log 账本算——每拨一下都记「因为什么、多久散」（见 mood.mjs）；
// 精力/专注仍按时间衰减；账本还没写过的老库，readState 仍按原来的一个数衰减。
import { nowMs } from './db.mjs';
import { moodNow, logMood } from './mood.mjs';

const KEYS = {
  mood: 'self_mood', // -1 低落 … +1 高兴
  energy: 'self_energy', // 0 累 … 1 有劲
  focus: 'self_focus', // 0 散 … 1 专注
  wants: 'self_wants', // JSON 数组：现在想做 / 挂着的（最多 5 条）
  at: 'self_state_at',
};

const BASE = { mood: 0, energy: 0.65, focus: 0.6 };
const HALF_HOURS = { mood: 6, energy: 8, focus: 3 };

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, Number(v)));
const readRaw = (conn, k) => conn.db.prepare('SELECT v FROM state WHERE k=?').get(k)?.v ?? null;

function readNum(conn, k, def) {
  const v = readRaw(conn, k);
  const n = v == null ? NaN : Number(v);
  return Number.isFinite(n) ? n : def;
}

/** 读当前状态；顺手按时间回落（只算不写，写留给 tick/改动时）。 */
export function readState(conn, now = nowMs()) {
  const at = readNum(conn, KEYS.at, now);
  const hours = Math.max(0, (now - at) / 3600e3);
  const decay = (v, base, half) => base + (v - base) * Math.pow(0.5, hours / half);
  let wants = [];
  try { wants = JSON.parse(readRaw(conn, KEYS.wants) ?? '[]'); } catch { wants = []; }
  let mood;
  try {
    conn.db.prepare(`SELECT COUNT(*) c FROM mood_log`).get();
    mood = moodNow(conn, now); // 账本里每一笔按自己的半衰期衰减，加起来
  } catch {
    mood = decay(readNum(conn, KEYS.mood, BASE.mood), BASE.mood, HALF_HOURS.mood);
  }
  return {
    mood,
    energy: decay(readNum(conn, KEYS.energy, BASE.energy), BASE.energy, HALF_HOURS.energy),
    focus: decay(readNum(conn, KEYS.focus, BASE.focus), BASE.focus, HALF_HOURS.focus),
    wants: Array.isArray(wants) ? wants.slice(0, 5) : [],
    at,
    hoursSince: Number(hours.toFixed(2)),
  };
}

function write(conn, st, now = nowMs()) {
  const put = (k, v) => conn.db
    .prepare(`INSERT INTO state (k,v,at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`)
    .run(k, String(v), now);
  put(KEYS.mood, clamp(st.mood, -1, 1));
  put(KEYS.energy, clamp(st.energy));
  put(KEYS.focus, clamp(st.focus));
  put(KEYS.wants, JSON.stringify((st.wants ?? []).slice(0, 5)));
  put(KEYS.at, now);
  return readState(conn, now);
}

/**
 * 上面调一格：只给要动的量，其余按当前（已回落）的值写回。
 * meta（0.44.0）＝这次拨动的来由：{source, kind, move, trigger, subject, ttlHours, refId}；
 * 拨了 mood 就记一条进 mood_log（不给 meta 也记，source='bump'，半衰按默认 6 小时）。
 */
export function bump(conn, delta = {}, now = nowMs(), meta = {}) {
  const cur = readState(conn, now);
  const next = { ...cur };
  for (const k of ['mood', 'energy', 'focus']) {
    if (Number.isFinite(Number(delta[k]))) next[k] = Number(cur[k]) + Number(delta[k]);
  }
  if (Array.isArray(delta.wants)) next.wants = delta.wants;
  const dm = Number(delta.mood);
  if (Number.isFinite(dm) && Math.abs(dm) > 1e-9) {
    try {
      logMood(conn, {
        at: now,
        delta: dm,
        source: meta.source || 'bump',
        kind: meta.kind || '',
        move: meta.move || '',
        trigger: meta.trigger || '',
        subject: meta.subject || '',
        ttlHours: meta.ttlHours ?? null,
        refId: meta.refId ?? null,
      });
      next.mood = readState(conn, now).mood;
    } catch { /* 记不上来由也不挡这一下 */ }
  }
  return write(conn, next, now);
}

/** 覆盖成给定值（不知道的就是原值）。0.44.0：设 mood 不再清历史，补一条调整条（source='set'）。 */
export function setState(conn, patch = {}, now = nowMs()) {
  const cur = readState(conn, now);
  const wantMood = Number.isFinite(Number(patch.mood)) ? clamp(Number(patch.mood), -1, 1) : null;
  const next = {
    mood: wantMood !== null ? wantMood : cur.mood,
    energy: Number.isFinite(Number(patch.energy)) ? Number(patch.energy) : cur.energy,
    focus: Number.isFinite(Number(patch.focus)) ? Number(patch.focus) : cur.focus,
    wants: Array.isArray(patch.wants) ? patch.wants : cur.wants,
  };
  if (wantMood !== null) {
    const adj = wantMood - cur.mood;
    if (Math.abs(adj) > 1e-9) {
      try {
        logMood(conn, { at: now, delta: adj, source: 'set', kind: '', trigger: '设成指定值', subject: '', ttlHours: 6 });
        next.mood = readState(conn, now).mood;
      } catch { /* 记不上也不挡设值 */ }
    }
  }
  return write(conn, next, now);
}

/** 加一条「现在想做」；重复的不加。 */
export function addWant(conn, text, now = nowMs()) {
  const t = String(text ?? '').trim().slice(0, 80);
  if (!t) return readState(conn, now);
  const cur = readState(conn, now);
  if (cur.wants.includes(t)) return cur;
  return write(conn, { ...cur, wants: [t, ...cur.wants] }, now);
}

/** 做完/不做了，划掉一条。 */
export function closeWant(conn, text, now = nowMs()) {
  const t = String(text ?? '').trim();
  const cur = readState(conn, now);
  return write(conn, { ...cur, wants: cur.wants.filter((w) => !w.includes(t) && !t.includes(w)) }, now);
}

const moodWord = (m) => (m >= 0.3 ? '心情好' : m >= 0.05 ? '心情不错' : m > -0.05 ? '心情平' : m > -0.3 ? '有点低落' : '很低落');
const energyWord = (e) => (e >= 0.75 ? '有劲' : e >= 0.5 ? '还行' : e >= 0.3 ? '有点累' : '很累');
const focusWord = (f) => (f >= 0.75 ? '很专注' : f >= 0.5 ? '能集中' : f >= 0.3 ? '容易分心' : '很散');

/** 一行中文，给每轮注入用；状态全是默认值时返回空串（不占字数）。 */
export function describe(conn, now = nowMs()) {
  const st = readState(conn, now);
  const wants = st.wants.slice(0, 2);
  const plain = Math.abs(st.mood - BASE.mood) < 0.05 && Math.abs(st.energy - BASE.energy) < 0.05 && Math.abs(st.focus - BASE.focus) < 0.05;
  if (plain && !wants.length) return '';
  let s = `- 状态：${moodWord(st.mood)}、${energyWord(st.energy)}、${focusWord(st.focus)}`;
  if (wants.length) s += `；现在想做：${wants.join('、')}`;
  return s;
}

export const STATE_KEYS = KEYS;
