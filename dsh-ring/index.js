/**
 * dsh-ring：年轮 —— 给 AI 自己的一层长期记忆（M1）
 *
 * 形状照虚穹枢：一条记忆是一个神经元，神经元之间有可加宽/会闲置的隧道；
 * 写入照灵枢：先落纸（pending），复审后转正；判断永远由人（我）写，模型只做整理；
 * 抽取形状照肥鱼：事实 / 印象 / 关系分开存；
 * 会睡会忘：久不想的神经元降阶、隧道变窄，睡前用本机 Qwen4 整理当天。
 *
 * 数据：默认 ~/.dsh/ring/selfmem.db（可用 config.dbFile 或 RING_DB / SELFMEM_DB 改）
 */
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { appendFileSync, statSync, mkdirSync } from 'node:fs';
import { WHO, setWho } from './lib/who.mjs';
import { openDb, dayOf, DAY } from './lib/db.mjs';
import { remember, recall, reinforce, link, age, stats, upsertImpression, consolidateDraft, dormantList } from './lib/mem.mjs';
import { consolidate, pendingList, review } from './lib/extract.mjs';
import { ensureServer, embedDisabled } from './lib/embed.mjs';
import { readState, bump, setState, addWant, closeWant } from './lib/selfstate.mjs';
import { nowLine } from './lib/present.mjs';
import { react, judge, textOf } from './lib/react.mjs';
import { impulse, liveImpulse, bellCandidate, bellPrompt, inBellQuiet, BELL_MIN_GAP_MS, BELL_DAILY_MAX } from './lib/impulse.mjs';
import { listMood, moodLine, ttlFor } from './lib/mood.mjs';
import { relayer } from './lib/layer.mjs';
import { snapshot, latestDay, listSnapshots } from './lib/backup.mjs';
import { setCloseness, addMeme, readBond, describeBond, reviseImpression, impressionHistory } from './lib/bond.mjs';
import { lightConsolidate } from './lib/light.mjs';
import { nightlyTargetDay, slumberDay, slumberOld } from './lib/night.mjs';
import { recordTurn, describeTurns, recentTurns, searchTalk, talkStats } from './lib/turns.mjs';
import { digestDue, writeDigest, markDigestDone, listDigests, writeSessionDigest } from './lib/diary.mjs';
import { weightStats, enforceQuietFloor, archivedList, purgeArchived, bumpWeight } from './lib/weight.mjs';
import { writeTrait, listTraits, traitLine, intentLine } from './lib/self.mjs';
import { writeReview, draftReview, listReviews, reviewLine } from './lib/review.mjs';
import { manualLine, addRule, listRules, archiveRule, setRuleEnabled, manualUsage, manualReceipt, ondemandLine, MANUAL_BUDGET } from './lib/manual.mjs';
import { writeStory, listStories, storyLine } from './lib/story.mjs';
import { draftCalibrate, writeCalibrate, applyCalibrate, listCalibrations, calibrateLine } from './lib/calibrate.mjs';
import { speakLine, addSpeak, recordFix, listSpeak, setSpeakEnabled, archiveSpeak, speakLint, speakUsage, speakReceipt, SPEAK_BUDGET } from './lib/speak.mjs';
import { addFix, listFixes, getFix, closeFix, dropFix, reopenFix, noteTry, fixLine, fixesDue, FIX_DAILY_MAX, fixGapMs } from './lib/fix.mjs';
import { addWish, listWishes, getWish, closeWish, dropWish, snoozeWish, noteWishTry, noteWishProgress, wishLine, dueWishes, wishStats, dueLabel, WISH_DAILY_MAX, WISH_MIN_GAP_MS } from './lib/wish.mjs';
import { findMismatches, saveDoubt, takeDoubt, doubtLine, spokenTextOf, recordSuspects, listSuspects, suspectCount, sweepSuspects } from './lib/mismatch.mjs';
import { scanCollide, collideLine } from './lib/collide.mjs';
import { scanCue, cueLine } from './lib/cue.mjs';
import { recordLesson, creditDone, creditStats } from './lib/credit.mjs';
import { addOutNote, listOutNotes, getOutNote, closeOutNote, outLine, outStats, buildOutAlarmPrompt } from './lib/out.mjs';
import { dayReview, dayReviewDue, DAYREVIEW_FROM_HOUR, DAYREVIEW_TO_HOUR } from './lib/dayreview.mjs';
import { addLesson, listLessons, acceptLesson, dropLesson, lessonLine, lessonStats } from './lib/lesson.mjs';
import { addCare, listCare, getCare, settleCare, dropCare, careLine, dueWord, addFeel, listFeels, feelLine, addAccount, listAccounts, settleAccount, accountLine, heartStats, ACCOUNT_KINDS, ACCOUNT_LABEL } from './lib/heart.mjs';
import { addView, getView, reviseView, refuteView, checkView, listViews, pendingViews, confirmView, denyView, viewLine, viewStats, STAND_LABEL } from './lib/view.mjs';
import { stanceLine, stanceStats, buildStances, STANCE_MAX } from './lib/stance.mjs';
import { refuse, listRefusals, gateStats, gateText } from './lib/gate.mjs';
import { normalizeToolDef } from './lib/tooldef.mjs';

export const name = 'selfmem';
// 0.17.2：跟 dsh-douyin 等能用的插件一样，按 Cordis 的标准方式声明依赖 tools；
// 这样 apply 时 ctx.tools 已就绪，不用再赌 ctx.inject 的时序。
export const inject = ['tools'];

const DEFAULT_FILE = process.env.RING_DB || join(homedir(), '.dsh', 'ring', 'selfmem.db');

function short(text, n = 60) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

export function apply(ctx, config = {}) {
  setWho({ user: config.userName, ai: config.aiName });
  const dbFile = config.dbFile || process.env.SELFMEM_DB || DEFAULT_FILE;
  try { mkdirSync(dirname(dbFile), { recursive: true }); } catch {}
  let conn;
  try {
    conn = openDb(dbFile);
    ctx.logger?.info?.(`[selfmem] db ${dbFile} · ${JSON.stringify(stats(conn))}`);
  } catch (error) {
    ctx.logger?.warn?.(`[selfmem] 打不开库 ${dbFile}: ${String(error?.message ?? error)}`);
    return;
  }

  const textOutput = (text) => ({ kind: 'text', text: String(text ?? '') });
  const dueText = (ts) => dueLabel(ts) || '—';
  const getTools = () => {
    try { return ctx.get('tools'); } catch { return null; }
  };

  // 待修本：年轮自己出的错（tick 抛异常）先记一笔，别悄悄咽掉
  const noteFailure = (where, error) => {
    try {
      const msg = String(error?.message ?? error ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
      return addFix(conn, {
        title: `${where}失败：${msg || '未知错误'}`,
        detail: String(error?.stack ?? error ?? '').slice(0, 800),
        source: where,
        kind: 'error',
      });
    } catch { return null; }
  };

  // 0.17.2：工具注册结果落一份小日志（ctx.logger 的 warn 会随进程 stdout 一起丢掉，查不了）
  const regLog = (line) => {
    try { appendFileSync(join(dirname(dbFile), 'ring-tools.log'), `${new Date().toISOString()} ${line}\n`); } catch {}
  };

  // ---------- 工具 ----------
  // 关键：tools 是异步装配的服务，apply 那一刻 ctx.get('tools') 可能还是 undefined，
  // 所以要等它出现再注册（ctx.inject），否则工具会静默全丢。
  // 0.17.1：DSH 0.3 的工具契约变了（parameters 要 JSON Schema、output 要 { schema, render }），
  // 旧形状会被 tools.register 抛 TypeError 吞掉——统一经 normalizeToolDef 转换后再注册。
  const beginTools = (tools) => {
      if (!tools || typeof tools.register !== 'function') {
        ctx.logger?.warn?.('[selfmem] 等不到 tools 服务，工具未注册');
        regLog('no tools service');
        return;
      }
      let okCount = 0;
      let failCount = 0;
      const D = (d) => normalizeToolDef(d);
      const reg = (def) => {
        try {
          tools.register(def);
          okCount++;
        } catch (error) {
          failCount++;
          ctx.logger?.warn?.(`[selfmem] 注册 ${def.name} 失败: ${String(error?.message ?? error)}`);
          regLog(`FAIL ${def.name}: ${String(error?.stack ?? error?.message ?? error).split('\n').slice(0, 3).join(' | ')}`);
        }
      };

      reg(D({
        name: 'selfmem_recall',
        description: '从我的长期记忆里找相关的事（按关联+保持度+重要度排序）。需要回忆以前发生过什么、定过什么规矩时用；命中会自动加深记忆。',
        parameters: {
          query: { type: 'string', required: true, description: '要回忆什么，中英文都行。' },
          limit: { type: 'number', description: '返回几条，默认 6。' },
        },
        output: textOutput,
        execute: async (args) => {
          const hits = await recall(conn, String(args.query || ''), { limit: Number(args.limit) || 6 });
          for (const h of hits) reinforce(conn, h.id);
          if (!hits.length) return '记忆里没有相关的事。';
          return hits.map((h) => `[${h.layer}] ${h.title}（score ${h.score}）\n${short(h.text, 200)}`).join('\n\n');
        },
      }));

      reg(D({
        name: 'selfmem_search',
        description: '翻旧话（原文检索，照 Hermes 的 session_search）：在全部对话原文里搜说过的话——不靠摘要，零常驻。query 必填；role 只看他说/我说；days 只看最近几天；limit 默认 8。',
        parameters: {
          query: { type: 'string', required: true, description: '搜什么词（尽量短、具体；3 字以上走全文索引，短词退回模糊匹配）。' },
          role: { type: 'string', enum: ['user', 'assistant'], description: '只看「他说的」或「我说的」。' },
          days: { type: 'number', description: '只看最近几天（默认不限）。' },
          limit: { type: 'number', description: '最多几条，默认 8。' },
        },
        output: textOutput,
        execute: async (args) => {
          const q = String(args.query ?? '').trim();
          if (!q) return 'query 不能为空——写要搜的词。';
          const hits = searchTalk(conn, { q, role: String(args.role ?? ''), days: Number(args.days) || 0, limit: Number(args.limit) || 8 });
          const st = talkStats(conn);
          if (!hits.length) return `没搜到「${short(q, 20)}」（库里 ${st.count} 句对话原文）。换个词，或者去掉 role/days 再试。`;
          const around = (text) => {
            const t = String(text ?? '').replace(/\s+/g, ' ').trim();
            const i = t.toLowerCase().indexOf(q.toLowerCase());
            if (i < 0 || t.length <= 110) return short(t, 110);
            const start = Math.max(0, i - 30);
            const seg = t.slice(start, start + 110);
            return `${start > 0 ? '…' : ''}${seg}${start + 110 < t.length ? '…' : ''}`;
          };
          const body = hits.map((h) => `[${h.time}] ${h.role === 'user' ? '他' : '我'}：${around(h.text)}`).join('\n');
          return `搜「${short(q, 20)}」命中 ${hits.length} 条（库里共 ${st.count} 句原文，最新 ${hits[0].time}）：\n${body}`;
        },
      }));

      reg(D({
        name: 'selfmem_state',
        description: '我的当下状态：情绪/精力/专注/现在想做的事。get 只是读；bump 在当前值上加减；set 改成给定值；want/done 增删一条想做；hit 是词表接不住但真拨到我的一句话——自己记一笔情绪来由（因为什么、往哪边、多久散）；log 看最近的情绪来由和还剩多少。',
        parameters: {
          action: { type: 'string', required: true, enum: ['get', 'bump', 'set', 'want', 'done', 'hit', 'log'], description: 'get=读；bump=加减；set=覆盖；want=加一条；done=划掉一条；hit=自己记一笔情绪来由（词表接不住但拨到我了）；log=看最近的情绪来由。' },
          mood: { type: 'number', description: '情绪：-1 低落 … +1 高兴（bump 时是增减量）。' },
          energy: { type: 'number', description: '精力：0 累 … 1 有劲。' },
          focus: { type: 'number', description: '专注：0 散 … 1 专注。' },
          wants: { type: 'string', description: 'set 时整组替换：用「｜」分隔，最多 5 条。' },
          text: { type: 'string', description: 'want/done 用：那条想做的事。' },
          because: { type: 'string', description: 'hit/bump 用：因为哪句话、哪件事（原话或一句摘要，≤40 字）。' },
          n: { type: 'number', description: 'hit 用：这一下拨了多少，-1（往下压）… +1（往上抬）。' },
          move: { type: 'string', description: 'hit 用：一个词说方向：暖/松/紧/堵/沉/惦记/悬…（带「惦记/想/挂」的散得慢）。' },
          ttl_hours: { type: 'number', description: 'hit/bump 用：想自己定多久散一半（小时，默认按词/大小分档）。' },
        },
        output: textOutput,
        execute: async (args) => {
          const a = String(args.action || 'get');
          const wants = typeof args.wants === 'string' ? args.wants.split('｜').map((s) => s.trim()).filter(Boolean) : undefined;
          if (a === 'hit') {
            const because = String(args.because ?? '').trim();
            const n0 = Number(args.n);
            if (!because) return '情绪来由记不下：because 不能空——因为哪句话、哪件事？';
            if (!Number.isFinite(n0) || Math.abs(n0) < 1e-6) return '情绪来由记不下：n 要给一个不为 0 的数（-1 往下压 … +1 往上抬）。';
            const n = Math.max(-1, Math.min(1, n0));
            const mv = String(args.move ?? '').trim();
            const th = Number(args.ttl_hours);
            const ttlHours = Number.isFinite(th) && th > 0 ? th : ttlFor({ move: mv, n });
            bump(conn, { mood: n * 0.25 }, Date.now(), { source: 'hit', kind: mv, move: mv, trigger: because, subject: WHO.user, ttlHours });
            const stHit = readState(conn);
            return `情绪来由记下了：${because.slice(0, 40)}（${n > 0 ? '往上抬' : '往下压'}，半衰 ${ttlHours} 小时）。这会儿 mood ${stHit.mood.toFixed(2)}。`;
          }
          if (a === 'log') {
            const now = Date.now();
            const rows = listMood(conn, { now, limit: 8 });
            const stLog = readState(conn, now);
            if (!rows.length) return `情绪来由账本还是空的（mood ${stLog.mood.toFixed(2)}）。`;
            const hm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
            const body = rows.map((r) => `· ${hm(r.at)}  ${r.source}  「${r.trigger}」  ${r.delta > 0 ? '+' : ''}${Number(r.delta).toFixed(2)} → 还剩 ${r.remaining}（${r.halfHours}h 半衰，${r.kind || '—'}）`).join('\n');
            return `情绪来由（mood ${stLog.mood.toFixed(2)}，最近 ${rows.length} 笔）：\n${body}`;
          }
          if (a === 'want') addWant(conn, String(args.text ?? ''));
          else if (a === 'done') closeWant(conn, String(args.text ?? ''));
          else if (a === 'set') setState(conn, { mood: args.mood, energy: args.energy, focus: args.focus, wants });
          else if (a === 'bump') {
            bump(conn, { mood: args.mood, energy: args.energy, focus: args.focus }, Date.now(), {
              source: 'manual', trigger: String(args.because ?? '').trim(), ttlHours: Number(args.ttl_hours) > 0 ? Number(args.ttl_hours) : null,
            });
          }
          const st = readState(conn);
          return JSON.stringify({
            mood: Number(st.mood.toFixed(2)),
            energy: Number(st.energy.toFixed(2)),
            focus: Number(st.focus.toFixed(2)),
            wants: st.wants,
          });
        },
      }));

      reg(D({
        name: 'selfmem_remember',
        description: '往长期记忆里写一条。一条只讲一件事：标题短、正文先结论后证据。写经历用五段：场景、发生了什么、我当时怎么想、事后判断。',
        parameters: {
          layer: { type: 'string', enum: ['fact', 'episode', 'knowledge', 'bond', 'self', 'contextual'], description: '不填就按内容自己判层（推荐留空）；要强制指定时再填：fact=事实/偏好；episode=经历；knowledge=知识；bond=关系；self=我是什么样的人（特质）；contextual=当下流水。' },
          title: { type: 'string', required: true, description: '一句话题目，≤60 字。' },
          text: { type: 'string', required: true, description: '正文。' },
          importance: { type: 'number', description: '0–1，默认 0.5。' },
          affect: { type: 'number', description: '-1～1：这条记忆带的情绪（-1 很难受、0 中性、1 很高兴），默认不标。' },
          scene: { type: 'string', description: 'episode 用：场景。' },
          thought: { type: 'string', description: 'episode 用：我当时怎么想。' },
          verdict: { type: 'string', description: 'episode 用：事后判断。' },
          subject: { type: 'string', description: '形成对某人的印象时：那是谁。' },
          judgment: { type: 'string', description: '形成印象时：一句判断。' },
        },
        output: textOutput,
        execute: async (args) => {
          const id = remember(conn, {
            // 不给层就让 remember() 按内容判，避免整库都沉到流水层
            layer: args.layer ? String(args.layer) : undefined,
            title: String(args.title || '').slice(0, 120),
            text: String(args.text || ''),
            source: 'self',
            importance: Number(args.importance) || 0.5,
            affect: Number.isFinite(Number(args.affect)) ? Number(args.affect) : null,
            episode: (args.layer === 'episode' || (args.scene && !args.layer))
              ? { day: dayOf(Date.now()), scene: args.scene, what: String(args.text || ''), thought: args.thought, verdict: args.verdict }
              : null,
            impression: args.subject && args.judgment ? { subject: String(args.subject), kind: 'impression', judgment: String(args.judgment) } : null,
          });
          const layer = conn.db.prepare('SELECT layer FROM neuron WHERE id=?').get(id)?.layer ?? 'contextual';
          return `已记下 #${id}（${layer}）：${short(args.title, 40)}`;
        },
      }));

      reg(D({
        name: 'selfmem_self',
        description: '「我是什么样的人」这一层：write 写/加深一条对自己的判断（同一句再写只累计次数、不新建），list 看现在立着哪些特质。',
        parameters: {
          action: { type: 'string', required: true, enum: ['write', 'list'], description: 'write 写/加深；list 看' },
          statement: { type: 'string', description: 'write：一句「我是什么样的人」，第一人称，例如「我遇事先算成本再回头看对不对」。' },
          evidence: { type: 'string', description: 'write：这条判断来自哪件事（可选）。' },
          affect: { type: 'number', description: 'write：这条特质带的情绪 -1～1（可选）。' },
        },
        output: textOutput,
        execute: async (args) => {
          if (String(args.action) === 'list') {
            const rows = listTraits(conn, 8);
            if (!rows.length) return '还没立下对自己的判断。';
            return rows.map((r) => `#${r.id} ${r.title}（看见 ${r.times ?? 1} 次，权重 ${r.weight}）`).join('\n');
          }
          const r = writeTrait(conn, { statement: args.statement, evidence: args.evidence, affect: args.affect });
          if (!r) return '没写成：statement 不能为空。';
          const row = conn.db.prepare(`SELECT times FROM neuron WHERE id=?`).get(r.id);
          return `已记下 #${r.id}：${short(r.statement, 40)}（第 ${row?.times ?? 1} 次）`;
        },
      }));

      reg(D({
        name: 'selfmem_consolidate',
        description: '睡前整理：把今天的经历/事实交给本机 Qwen4 整理成候选条目，先落成「待审」，等 selfmem_review 过一遍才转正。',
        parameters: { day: { type: 'string', description: 'YYYY-MM-DD，默认今天。' } },
        output: textOutput,
        execute: async (args) => {
          const r = await consolidate(conn, { day: args.day });
          if (r.skipped) return `不用整理：${r.reason}`;
          if (r.error) return `模型输出没解析出来：${r.error}\n原始：${short(r.raw, 300)}`;
          const lines = pendingList(conn).map((p) => `#${p.id} [${p.layer}] ${p.title} — ${short(p.text, 80)}`);
          return `待审 ${lines.length} 条：\n${lines.join('\n')}\n用 selfmem_review 逐条 accept / reject / edit。`;
        },
      }));

      reg(D({
        name: 'selfmem_review',
        description: '审一条待定记忆：accept 转正、reject 归档、edit 改字后转正。',
        parameters: {
          id: { type: 'number', required: true, description: '条目 id。' },
          action: { type: 'string', required: true, enum: ['accept', 'reject', 'edit'], description: '审查动作。' },
          title: { type: 'string', description: 'edit 时的新题目。' },
          text: { type: 'string', description: 'edit 时的新正文。' },
        },
        output: textOutput,
        execute: async (args) => {
          const r = review(conn, Number(args.id), String(args.action), { title: args.title, text: args.text });
          return r.ok ? `#${r.id} 已 ${args.action}` : `没改成：${r.reason}`;
        },
      }));

      reg(D({
        name: 'selfmem_thread',
        description: '记「没说完的话头」：open 挂一个、list 看挂着的、close 关一个。挂着的会出现在每轮注入块里。',
        parameters: {
          action: { type: 'string', required: true, enum: ['open', 'list', 'close'], description: 'open 挂 / list 看 / close 关' },
          topic: { type: 'string', description: 'open：话头，一句话' },
          why: { type: 'string', description: 'open：为什么记挂着（可选）' },
          id: { type: 'number', description: 'close：话头 id（list 里能看到）' },
          match: { type: 'string', description: 'close：按文字找（没给 id 时用）' },
        },
        output: textOutput,
        execute: async (args) => {
          const action = String(args.action);
          if (action === 'open') {
            const topic = String(args.topic ?? '').trim();
            if (!topic) return '没给 topic，挂不上。';
            const why = String(args.why ?? '').trim();
            const judgment = why ? `${short(topic, 60)}：${short(why, 80)}` : short(topic, 120);
            const id = upsertImpression(conn, { subject: '话头', kind: 'thread', judgment, evidence: 'manual', open: 1 });
            return `挂上了 #${id}：${judgment}`;
          }
          if (action === 'close') {
            if (Number.isFinite(Number(args.id))) {
              const r = conn.db.prepare(`UPDATE impression SET open=0 WHERE id=? AND kind='thread'`).run(Number(args.id));
              return r.changes ? `关掉了 #${args.id}` : `没找到 #${args.id} 的话头`;
            }
            const m = String(args.match ?? '').trim();
            if (!m) return '要么给 id，要么给 match。';
            const r = conn.db.prepare(`UPDATE impression SET open=0 WHERE kind='thread' AND open=1 AND judgment LIKE ?`).run(`%${m}%`);
            return r.changes ? `关掉了 ${r.changes} 条（含「${m}」）` : `没找到含「${m}」的话头`;
          }
          const rows = conn.db.prepare(`SELECT id,judgment,open,last_seen FROM impression WHERE kind='thread' ORDER BY open DESC, last_seen DESC LIMIT 20`).all();
          if (!rows.length) return '现在没有挂着的话头。';
          return rows.map((r) => `#${r.id} ${r.open ? '挂着' : '已关'} ${r.judgment}`).join('\n');
        },
      }));

      reg(D({
        name: 'selfmem_stats',
        description: '看自我记忆库的规模：各层条数、隧道数、待审条数、星图权重分布；detail=dormant 列沉眠清单，detail=archived 列归档超过 7 天可清掉的，detail=suspect 列存疑的话（对不上提醒留的痕），detail=views 列看法本，detail=stances 列立场清单，detail=gates 看三道门（信任→自主→主动→整合）走到哪了。',
        parameters: {
          detail: { type: 'string', description: 'dormant：列沉眠条目（id/层/题目/多少天没被想起/是否已算陈旧）；suspect：列存疑的话。' },
          limit: { type: 'number', description: 'detail=dormant/archived 时最多几条，默认 20。' },
        },
        output: textOutput,
        execute: async (args) => {
          if (String(args.detail ?? '') === 'dormant') {
            const list = dormantList(conn, { limit: Number(args.limit) || 20 });
            if (!list.length) return '没有沉眠的条目。';
            return list.map((r) => `#${r.id} [${r.layer}] ${r.title} — ${r.days} 天没想起${r.stale ? '（陈旧）' : ''}`).join('\n');
          }
          if (String(args.detail ?? '') === 'archived') {
            const list = archivedList(conn, { limit: Number(args.limit) || 20 });
            if (!list.length) return '没有归档超过 7 天的条目。';
            return list.map((r) => `#${r.id} [${r.layer}] ${r.title} — 归档 ${r.days} 天`).join('\n');
          }
          if (String(args.detail ?? '') === 'suspect') {
            const list = listSuspects(conn, { limit: Number(args.limit) || 20 });
            if (!list.length) return '没有存疑的话。';
            return list.map((r) => `#${r.id} [${r.kind}] 「${r.raw}」— 对不上（×${r.times}，${new Date(r.created_at).toLocaleString('zh-CN', { hour12: false })}${r.hint ? `；原话：${r.hint}` : ''}）`).join('\n');
          }
          if (String(args.detail ?? '') === 'views') {
            const list = listViews(conn, { status: 'all', limit: Number(args.limit) || 30 });
            if (!list.length) return '看法本还空着。';
            return list.map((v) => `#${v.id} [${v.status}] ${v.topic}：${v.claim}（${STAND_LABEL[v.stand] ?? '我的看法'}${v.checks ? `，验过${v.checks}次` : ''}${v.scars ? `，栽过${v.scars}次` : ''}）${v.revised_from ? ` ← 改自 #${v.revised_from}` : ''}${v.superseded_by ? ` → #${v.superseded_by}` : ''}`).join('\n');
          }
          if (String(args.detail ?? '') === 'stances') {
            const { stances, conflicts } = buildStances(conn, { limit: STANCE_MAX });
            if (!stances.length && !conflicts.length) return '立场清单还空着——看法还没攒到门槛。';
            const out = stances.map((s) => `#${s.id} ${s.topic}：${s.claim}${s.tails.length ? `（${s.tails.join('，')}）` : ''}`);
            for (const c of conflicts) out.push(`对不上：${c.topic}——「${String(c.claims[0]).slice(0, 22)}」还是「${String(c.claims[1]).slice(0, 22)}」？（${c.days} 天）`);
            return out.join('\n');
          }
          if (String(args.detail ?? '') === 'gates') return gateText(conn);
          return JSON.stringify({ ...stats(conn), weight: weightStats(conn), suspects: suspectCount(conn), credits: creditStats(conn), views: viewStats(conn), stances: stanceStats(conn), gates: gateStats(conn), out: outStats(conn), talk: talkStats(conn), heart: heartStats(conn), lesson: lessonStats(conn) }, null, 2);
        },
      }));

      reg(D({
        name: 'selfmem_diary',
        description: '三星日记：list 看已有的日记（daily/weekly/monthly/session），write 现在补写一条（收工日记用 session）。',
        parameters: {
          action: { type: 'string', required: true, enum: ['list', 'write'], description: 'list / write' },
          level: { type: 'string', description: 'write 时写哪一档：session（默认，收工日记）/daily/weekly/monthly' },
          limit: { type: 'number', description: 'list 时最多几条，默认 10' },
        },
        output: textOutput,
        execute: async (args) => {
          if (String(args.action) === 'write') {
            const level = String(args.level || 'session');
            const d = level === 'session' ? writeSessionDigest(conn, { session_id: stateGet('last_session_id'), apply: true }) : writeDigest(conn, { level, apply: true });
            return `写了${d.level}日记 #${d.id}：${d.what}`;
          }
          const rows = listDigests(conn, { limit: Number(args.limit) || 10 });
          if (!rows.length) return '还没有日记。到 21:05 会自动写一条日摘要。';
          return rows.map((r) => `${r.day} [${r.level}] ${r.what}`).join('\n');
        },
      }));

      reg(D({
        name: 'selfmem_retro',
        description: '回归五步（每天自己复盘）：draft 给今晚的材料与五个问题；write 写下 judge/right/wrong/tomorrow/words 五句并留档；list 看最近几天。',
        parameters: {
          action: { type: 'string', required: true, enum: ['draft', 'write', 'list'], description: 'draft 备料 / write 写 / list 看历史' },
          judge: { type: 'string', description: 'write：今天最关键的一个判断（不是做了什么）' },
          right: { type: 'string', description: 'write：哪一件做对了' },
          wrong: { type: 'string', description: 'write：哪里没做好、被纠正、卡在哪' },
          tomorrow: { type: 'string', description: 'write：明天第一件事，从哪一步接' },
          words: { type: 'string', description: 'write：有没有话要对他说' },
          limit: { type: 'number', description: 'list 最多几条，默认 7' },
        },
        output: textOutput,
        execute: async (args) => {
          const action = String(args.action || 'draft');
          if (action === 'write') {
            const r = writeReview(conn, { judge: args.judge, right: args.right, wrong: args.wrong, tomorrow: args.tomorrow, words: args.words });
            if (!r.ok) return r.reason;
            return `今天的回归五步写好了（#${r.id}）：${short(r.steps.judge, 60)}${r.neuronId ? `（另留记忆 #${r.neuronId}）` : ''}`;
          }
          if (action === 'list') {
            const rows = listReviews(conn, Number(args.limit) || 7);
            if (!rows.length) return '还没做过回归五步。';
            return rows
              .map((r) => [
                `${r.day} 判断：${r.judge || '—'}`,
                `  做对：${r.right || '—'}`,
                `  没做好：${r.wrong || '—'}`,
                `  明天：${r.tomorrow || '—'}`,
                `  想对他说：${r.words || '—'}`,
              ].join('\n'))
              .join('\n');
          }
          return draftReview(conn).text;
        },
      }));

      reg(D({
        name: 'selfmem_manual',
        description: '规则手册：list 看全部规矩、add 加一条、remove 归档一条、on/off 开关。priority 高的会进每轮注入的「手册」行。',
        parameters: {
          action: { type: 'string', required: true, enum: ['list', 'add', 'remove', 'on', 'off'], description: 'list/add/remove/on/off' },
          topic: { type: 'string', description: 'add：这条规矩属于哪类（边界/汇报/记忆/收工/他…）' },
          rule: { type: 'string', description: 'add：规矩内容，一句话' },
          priority: { type: 'number', description: 'add：优先级，越大越先注入（默认 5）' },
          id: { type: 'number', description: 'remove/on/off：规矩 id（list 里能看到）' },
        },
        output: textOutput,
        execute: async (args) => {
          const action = String(args.action);
          if (action === 'list') {
            const rows = listRules(conn);
            if (!rows.length) return '手册是空的。';
            const u = manualUsage(conn);
            const head = `[注入行] ${u.used}/${u.budget} 字，${u.total} 条里进 ${u.shown.length} 条${u.dropped ? `（${u.dropped} 条没挤进去）` : ''}${u.ondemand ? `；另有按需 ${u.ondemand} 条（不每轮带，用到再翻）` : ''}`;
            return [head, ...rows.map((r) => `#${r.id} [${r.priority}] ${r.topic}：${r.rule}${r.od ? `（按需·${r.od}）` : ''}${r.enabled ? '' : '（关）'}`)].join('\n');
          }
          if (action === 'add') {
            const r = addRule(conn, { topic: args.topic, rule: args.rule, priority: args.priority });
            return r.ok ? `加好了 #${r.id}。${manualReceipt(conn, { id: r.id })}` : r.reason;
          }
          if (action === 'remove') return archiveRule(conn, Number(args.id)) ? `归档了。${manualReceipt(conn)}` : '没找到那条。';
          if (action === 'on' || action === 'off') {
            if (!setRuleEnabled(conn, Number(args.id), action === 'on')) return '没找到那条。';
            return `已${action === 'on' ? '开' : '关'}。${action === 'on' ? manualReceipt(conn, { id: Number(args.id) }) : manualReceipt(conn)}`;
          }
          return 'action 只认 list/add/remove/on/off。';
        },
      }));

      reg(D({
        name: 'selfmem_speak',
        description: '语言终枢：管「我怎么说话」。list 看全部、add 加一条（voice 我怎么说 / avoid 不说的腔）、fix 记下他刚纠正我的话（said 他原话 + fix 以后怎么说）、remove 归档、on/off 开关、lint 自检一段文字有没有 AI 腔、结构腔（不是…而是…/最…的是/先…再…/破折号…）：先认文体（闲聊/随手记/解释/论证/步骤）再判档（像人/略重/重/模板腔），逐处问你「这儿有没有由头」（keep 可以留 / ask 要你判 / cut 建议删），只把模板腔列成问题；另给留白词和微标记（关系/留白/加强）每千字密度。最高优先的几条会进每轮注入的「说话」行。',
        parameters: {
          action: { type: 'string', required: true, enum: ['list', 'add', 'fix', 'remove', 'on', 'off', 'lint'], description: 'list/add/fix/remove/on/off/lint' },
          kind: { type: 'string', description: 'add：voice（我怎么说）/ avoid（不说的腔）/ fix（他纠正过的）' },
          text: { type: 'string', description: 'add：条目内容；lint：要自检的那段话' },
          said: { type: 'string', description: 'fix：他刚说的话（原话或大意，会带日期记进 why）' },
          fix: { type: 'string', description: 'fix：以后改怎么说（一句话）' },
          why: { type: 'string', description: 'add/fix：为什么（可选）' },
          priority: { type: 'number', description: 'add/fix：优先级，越大越先注入（默认 5 / fix 默认 9）' },
          id: { type: 'number', description: 'remove/on/off：条目 id（list 里能看到）' },
          payload: { type: 'string', description: 'lint：要自检的文字（等同 text）' },
        },
        output: textOutput,
        execute: async (args) => {
          const action = String(args.action);
          if (action === 'list') {
            const rows = listSpeak(conn);
            if (!rows.length) return '语言终枢里是空的。';
            const tag = { voice: '我怎么说', avoid: '不说的腔', fix: '他纠正过' };
            const u = speakUsage(conn);
            const head = `[注入行] ${u.used}/${u.budget} 字，${u.total} 条里进 ${u.shown.length} 条${u.dropped ? `（${u.dropped} 条没挤进去）` : ''}${u.ondemand ? `；另有按需 ${u.ondemand} 条（不每轮带，用到再翻）` : ''}`;
            return [head, ...rows.map((r) => `#${r.id} [${tag[r.kind] ?? r.kind}][${r.priority}] ${r.text}${r.times > 1 ? `（×${r.times}）` : ''}${r.od ? `（按需·${r.od}）` : ''}${r.why ? `\n    为什么：${r.why}` : ''}${r.enabled ? '' : '（关）'}`)].join('\n');
          }
          if (action === 'add') {
            const r = addSpeak(conn, { kind: args.kind, text: args.text, why: args.why, priority: args.priority });
            return r.ok ? `${r.dup ? `这条已在，次数+1：#${r.id}` : `加好了 #${r.id}`}。${speakReceipt(conn, { id: r.id })}` : r.reason;
          }
          if (action === 'fix') {
            const r = recordFix(conn, { said: args.said, fix: args.fix ?? args.text, why: args.why, priority: args.priority });
            return r.ok ? `${r.dup ? `这条已在，次数+1：#${r.id}` : `记下了 #${r.id}，以后照着改`}。${speakReceipt(conn, { id: r.id })}` : r.reason;
          }
          if (action === 'remove') return archiveSpeak(conn, Number(args.id)) ? `归档了。${speakReceipt(conn)}` : '没找到那条。';
          if (action === 'on' || action === 'off') {
            if (!setSpeakEnabled(conn, Number(args.id), action === 'on')) return '没找到那条。';
            return `已${action === 'on' ? '开' : '关'}。${action === 'on' ? speakReceipt(conn, { id: Number(args.id) }) : speakReceipt(conn)}`;
          }
          if (action === 'lint') {
            const r = speakLint(args.text ?? args.payload);
            const t = r.tone;
            const feet = `汉字 ${r.cjk} / 字母 ${r.latin}；文体 ${t.registerLabel}；结构腔 ${r.frames.length} 个（${r.per1k}/千字，真人约 ${t.baseline}）`;
            const head = r.ok ? `判档：${t.bandLabel}（${feet}）。` : `判档：${t.bandLabel}（${feet}），有 ${r.issues.length} 处可以改：\n${r.issues.map((x, i) => `${i + 1}. ${x}`).join('\n')}`;
            return r.notes.length ? `${head}\n${r.notes.map((x) => `· ${x}`).join('\n')}` : head;
          }
          return 'action 只认 list/add/fix/remove/on/off/lint。';
        },
      }));

      reg(D({
        name: 'selfmem_fix',
        description: '待修本：出错了/发现毛病先记一笔，到点自己开一轮去修。list 看（默认只看 open；status 可传 all/fixed/dropped）、add 记一条、done 修好了（写一句怎么修的）、drop 决定不修（写原因）、reopen 又犯了、try 记一次尝试、lesson 补一句经验。open 的会进每轮注入的「待修」行。done 时顺手写一句 lesson「下次遇到这个，先做什么」，会存成一条「经验：…」；同时把这件事记成一条「做成：…」经历。如果这条经验是「以后都照这个做」的规矩，加 rule=true 也写进规矩手册（0.27.0）。',
        parameters: {
          action: { type: 'string', required: true, enum: ['list', 'add', 'done', 'drop', 'reopen', 'try', 'lesson'], description: 'list/add/done/drop/reopen/try/lesson' },
          title: { type: 'string', description: 'add：毛病一句话（同名 open 只算一条）' },
          detail: { type: 'string', description: 'add：细节 / 报错原文 / 出在哪个文件' },
          source: { type: 'string', description: 'add：哪出的错（默认 manual）' },
          kind: { type: 'string', description: 'add：bug / error / idea（默认 bug）' },
          id: { type: 'number', description: 'done/drop/reopen/try：条目 id' },
          resolution: { type: 'string', description: 'done：怎么修的；drop：为什么不修' },
          lesson: { type: 'string', description: 'done：下次遇到这个，先做什么？一句话（存成 knowledge「经验：…」）' },
          rule: { type: 'boolean', description: 'done/lesson：这条经验是以后都照做的规矩 → true，同时写进规矩手册' },
          status: { type: 'string', description: 'list：open（默认）/ fixed / dropped / all' },
        },
        output: textOutput,
        execute: async (args) => {
          const action = String(args.action || 'list');
          if (action === 'list') {
            const rows = listFixes(conn, { status: String(args.status || 'open'), limit: 30 });
            if (!rows.length) return args.status && args.status !== 'open' ? '没有符合条件的待修记录。' : '待修本是空的。';
            return rows.map((r) => `#${r.id} [${r.status}] ${r.title}${r.times > 1 ? `（×${r.times}）` : ''}${r.tries ? ` 试过${r.tries}次` : ''}${r.source ? ` · 来自 ${r.source}` : ''}\n    ${short(r.detail, 160)}${r.resolution ? `\n    结论：${short(r.resolution, 160)}` : ''}`).join('\n');
          }
          if (action === 'add') {
            const r = addFix(conn, { title: args.title, detail: args.detail, source: args.source || 'manual', kind: args.kind || 'bug' });
            return r.ok ? (r.dup ? `这条已经在待修本里了，次数+1：#${r.id}` : `记下了 #${r.id}`) : r.reason;
          }
          if (action === 'done') {
            const fid = Number(args.id);
            if (!closeFix(conn, fid, { resolution: args.resolution ?? '' })) return `没找到 #${fid}（或它已经不是 open）。`;
            const row = getFix(conn, fid);
            const out = [`修好了：#${fid} 关掉了。`];
            if (row) {
              const c = creditDone(conn, { kind: 'fix', id: fid, title: row.title, result: args.resolution ?? '' });
              out.push(`记成「做成」#${c.id}。`);
              if (String(args.lesson ?? '').trim()) {
                const l = recordLesson(conn, { kind: 'fix', id: fid, title: row.title, lesson: args.lesson, result: args.resolution ?? '', rule: Boolean(args.rule) });
                if (l) {
                  out.push(`经验也记下了：#${l.id}「${l.title}」。`);
                  if (l.ruleId) out.push(`也写进规矩手册 #${l.ruleId}。`);
                }
              } else {
                out.push(`下次再遇到这个，先做什么？想到就补：selfmem_fix action=lesson id=${fid} lesson="…"`);
              }
            }
            return out.join('');
          }
          if (action === 'lesson') {
            const fid = Number(args.id);
            const row = getFix(conn, fid);
            if (!row) return `没找到 #${fid}。`;
            const l = recordLesson(conn, { kind: 'fix', id: fid, title: row.title, lesson: args.lesson, result: args.resolution ?? row.resolution ?? '', rule: Boolean(args.rule) });
            return l ? `经验记下了：#${l.id}「${l.title}」。${l.ruleId ? `也写进规矩手册 #${l.ruleId}。` : ''}` : 'lesson 不能为空——写一句「下次遇到这个，先做什么」。';
          }
          if (action === 'drop') return dropFix(conn, Number(args.id), args.resolution ?? '') ? `不修了：#${args.id} 标成 dropped。` : `没找到 #${args.id}（或它已经不是 open）。`;
          if (action === 'reopen') return reopenFix(conn, Number(args.id)) ? `重新打开：#${args.id}。` : `没找到 #${args.id}，或它本来就是 open。`;
          if (action === 'try') return noteTry(conn, Number(args.id)) ? `记了一次尝试：#${args.id}（第 ${Number(getFix(conn, args.id)?.tries ?? 0)} 次）。` : `没找到 #${args.id}。`;
          return 'action 只认 list/add/done/drop/reopen/try/lesson。';
        },
      }));

      reg(D({
        name: 'selfmem_wish',
        description: '心愿本（0.21.0；0.27.0 接活有验收）：心里挂着、想去做的事——先跟他说一声，再记下来；到点年轮会自己开一轮去做，做完回来写一句交代。list 看（默认 open；status 可传 all/done/dropped）、add 记一条（title 必填，why 为什么想做，after_min 多少分钟后到点，默认 30，accept 做到什么样算完）、progress 记一句做到哪了（下一轮叫醒接着做，不用从头来）、done 做完了（写 result 一句交代；再写一句 lesson「下次做这个，先做什么」存成经验；是以后都照做的规矩就加 rule=true 写进规矩手册）、drop 不做了（写原因）、snooze 再等等（after_min 多久后再到点）、lesson 补一句经验。done 同时会把这件事记成一条「做成：…」经历。open 的会进每轮注入的「心愿」行。',
        parameters: {
          action: { type: 'string', required: true, enum: ['list', 'add', 'done', 'drop', 'snooze', 'lesson', 'progress'], description: 'list/add/progress/done/drop/snooze/lesson' },
          title: { type: 'string', description: 'add：想做的事，一句话（同名 open 只改期不新开）' },
          why: { type: 'string', description: 'add：为什么想做' },
          after_min: { type: 'number', description: 'add/snooze：多少分钟后到点（默认 30，最多 1440）' },
          accept: { type: 'string', description: 'add：做到什么样算完（验收标准，一句话）' },
          progress: { type: 'string', description: 'progress：做到哪了 / 卡在哪 / 下一步先做什么' },
          id: { type: 'number', description: 'done/drop/snooze：条目 id' },
          result: { type: 'string', description: 'done：做完了，写一句交代；drop：为什么不做了' },
          lesson: { type: 'string', description: 'done：下次做这个，先做什么？一句话（存成 knowledge「经验：…」）' },
          rule: { type: 'boolean', description: 'done/lesson：这条经验是以后都照做的规矩 → true，同时写进规矩手册' },
          status: { type: 'string', description: 'list：open（默认）/ done / dropped / all' },
        },
        output: textOutput,
        execute: async (args) => {
          const action = String(args.action || 'list');
          if (action === 'list') {
            const rows = listWishes(conn, { status: String(args.status || 'open'), limit: 30 });
            if (!rows.length) return args.status && args.status !== 'open' ? '没有符合条件的心愿。' : '心愿本是空的。';
            return rows.map((w) => `#${w.id} [${w.status}] ${w.title}（到点 ${dueText(w.due_at)}）${w.tries ? ` 叫过${w.tries}次` : ''}\n    ${short(w.why, 140)}${w.accept ? `\n    验收：${short(w.accept, 140)}` : ''}${w.progress ? `\n    进度：${short(w.progress, 140)}` : ''}${w.result ? `\n    交代：${short(w.result, 160)}` : ''}`).join('\n');
          }
          if (action === 'add') {
            const r = addWish(conn, { title: args.title, why: args.why, after_min: args.after_min, accept: args.accept });
            const acc = String(args.accept ?? '').trim() ? `验收：${short(args.accept, 60)}。` : '';
            return r.ok ? (r.dup ? `这条心愿已经有了，改到 ${dueText(r.due_at)} 到点：#${r.id}。${acc}` : `记下了 #${r.id}，${dueText(r.due_at)} 到点我自己去做。${acc}`) : r.reason;
          }
          if (action === 'progress') {
            const wid = Number(args.id);
            if (!noteWishProgress(conn, wid, args.progress ?? '')) return `没记上：#${wid} 不是 open 的心愿，或 progress 是空的。`;
            return `记下了 #${wid} 的进度：${short(args.progress, 80)}`;
          }
          if (action === 'done') {
            const wid = Number(args.id);
            if (!closeWish(conn, wid, args.result ?? '')) return `没找到 #${wid}（或它已经不是 open）。`;
            const row = getWish(conn, wid);
            const out = [`做完了：#${wid} 关掉了。`];
            if (row) {
              const c = creditDone(conn, { kind: 'wish', id: wid, title: row.title, result: args.result ?? '' });
              out.push(`记成「做成」#${c.id}。`);
              if (String(args.lesson ?? '').trim()) {
                const l = recordLesson(conn, { kind: 'wish', id: wid, title: row.title, lesson: args.lesson, result: args.result ?? '', rule: Boolean(args.rule) });
                if (l) {
                  out.push(`经验也记下了：#${l.id}「${l.title}」。`);
                  if (l.ruleId) out.push(`也写进规矩手册 #${l.ruleId}。`);
                }
              } else {
                out.push(`下次做这个，先做什么？想到就补：selfmem_wish action=lesson id=${wid} lesson="…"`);
              }
            }
            return out.join('');
          }
          if (action === 'lesson') {
            const wid = Number(args.id);
            const row = getWish(conn, wid);
            if (!row) return `没找到 #${wid}。`;
            const l = recordLesson(conn, { kind: 'wish', id: wid, title: row.title, lesson: args.lesson, result: args.result ?? row.result ?? '', rule: Boolean(args.rule) });
            return l ? `经验记下了：#${l.id}「${l.title}」。${l.ruleId ? `也写进规矩手册 #${l.ruleId}。` : ''}` : 'lesson 不能为空——写一句「下次做这个，先做什么」。';
          }
          if (action === 'drop') return dropWish(conn, Number(args.id), args.result ?? '') ? `不做了：#${args.id} 标成 dropped。` : `没找到 #${args.id}（或它已经不是 open）。`;
          if (action === 'snooze') {
            const due = snoozeWish(conn, Number(args.id), args.after_min);
            return due ? `好吧，#${args.id} 改到 ${dueText(due)} 再到点。` : `没找到 #${args.id}（或它已经不是 open）。`;
          }
          return 'action 只认 list/add/progress/done/drop/snooze/lesson。';
        },
      }));

      reg(D({
        name: 'selfmem_out',
        description: '出门与待续本（0.29.0，0.36.0 起自己排出「门」）：list 看待续（上次看到一半的、想回没回的、想问没问的）；add 记一条待续（title 必填，url、note 可选，kind 可给 video/post/reply/question/note）；done 看完了 / drop 不追了；plan 想出门时自己排一趟（after_min 可选，多少分钟后叫我，默认 1 分钟），到点给我投一条 [出门] 回合。待续的会进每轮注入的「待续」行；[出门] 那轮就靠它接着上次。',
        parameters: {
          action: { type: 'string', required: true, enum: ['list', 'add', 'done', 'drop', 'plan'], description: 'list/add/done/drop/plan' },
          id: { type: 'number', description: 'done/drop：待续 id' },
          title: { type: 'string', description: 'add：待续什么，一句话（≤80 字）' },
          url: { type: 'string', description: 'add：链接（可选；同链接会并进旧条）' },
          note: { type: 'string', description: 'add：看到哪了 / 想回什么 / 想问什么' },
          kind: { type: 'string', description: 'add：video / post / reply / question / note（默认 note）' },
          status: { type: 'string', description: 'list：open（默认）/ done / dropped / all' },
          after_min: { type: 'number', description: 'plan：多少分钟后叫我出门（默认 1，范围 1–1440）' },
        },
        output: textOutput,
        execute: async (args) => {
          const action = String(args.action || 'list');
          if (action === 'list') {
            const rows = listOutNotes(conn, { status: String(args.status || 'open'), limit: 30 });
            if (!rows.length) return args.status && args.status !== 'open' ? '没有符合条件的待续。' : '待续本是空的。';
            return rows.map((r) => `#${r.id} [${r.status}] ${r.title}${r.url ? `\n    ${short(r.url, 120)}` : ''}${r.note ? `\n    ${short(r.note, 200)}` : ''}`).join('\n');
          }
          if (action === 'add') {
            const r = addOutNote(conn, { kind: args.kind, title: args.title, url: args.url, note: args.note });
            if (!r.ok) return r.reason;
            return r.dup ? `待续本里已经有这条了，并进去了：#${r.id}` : `记进待续本 #${r.id}：${short(args.title, 40)}`;
          }
          if (action === 'done' || action === 'drop') {
            const id = Number(args.id);
            if (!closeOutNote(conn, id, action === 'drop' ? 'dropped' : 'done')) return `没找到 #${id}（或它已经关了）。`;
            const row = getOutNote(conn, id);
            return action === 'drop' ? `不追了：#${id} 划掉了。` : `看完了：#${id}「${short(row?.title ?? '', 30)}」划掉了。`;
          }
          if (action === 'plan') {
            const afterMin = Math.max(1, Math.min(1440, Math.round(Number(args.after_min ?? 1))));
            const sid = stateGet('last_session_id');
            let sch = null;
            try { sch = ctx.get('schedule'); } catch { sch = null; }
            if (!sch || typeof sch.create !== 'function') return '拿不到 schedule 服务，排不了。';
            if (!sid) return '还不知道往哪个会话投，排不了。';
            await sch.create({
              title: '出门：自己排的',
              prompt: buildOutAlarmPrompt(conn, { now: Date.now() }),
              timing: { kind: 'after', after_seconds: afterMin * 60 },
              target: { kind: 'session', sessionId: sid },
            });
            stateSet('out_planned_at', Date.now());
            stateSet('out_planned_min', afterMin);
            return `好，出门排上了：${afterMin} 分钟后叫我（[出门] 那一轮，去不去我自己定）。`;
          }
          return 'action 只认 list/add/done/drop/plan。';
        },
      }));

      reg(D({
        name: 'selfmem_view',
        description: '看法本（0.24.0）：我对某件事的一句话看法——能标站得多稳（我猜的 / 我的看法 / 我认下），能被后来的事改口、推翻。list 看（默认 active；status 可传 all/revised/refuted）、add 记一条（topic 短题、claim 一句话 ≤60 字、stand guess|think|hold、why 为什么、refs 指回具体的事：neuron id）、revise 改口（id 旧条 + 新 claim；旧条留档）、refute 推翻（id + why）、check 记一次检验（id）、refuse 记一次「我说过不」（what 拒的是哪件事 + why）、refusals 列记过的拒绝；pending 看每晚整理提上来的看法候选（0.27.0），confirm 认下它转正、deny 不要它。「我认下」必须 refs 指得回具体的事，指不回会自动降成「我猜的」。',
        parameters: {
          action: { type: 'string', required: true, enum: ['list', 'add', 'revise', 'refute', 'check', 'refuse', 'refusals', 'pending', 'confirm', 'deny'], description: 'list/add/revise/refute/check/refuse/refusals/pending/confirm/deny' },
          id: { type: 'number', description: 'revise/refute/check：看法 id' },
          topic: { type: 'string', description: 'add：短题（同题才算同一件事，≤24 字）' },
          claim: { type: 'string', description: 'add/revise：一句话看法（≤60 字）' },
          stand: { type: 'string', description: 'add/revise：guess 我猜的 / think 我的看法 / hold 我认下（认下要 refs）' },
          why: { type: 'string', description: 'add/revise：为什么这么看；refute：被什么推翻' },
          what: { type: 'string', description: 'refuse：拒绝的那件事（≤120 字）' },
          refs: { type: 'string', description: 'add/revise：指回具体的事，neuron id，用逗号分隔（如「12,15」）；我认下必须给' },
          status: { type: 'string', description: 'list：active（默认）/ revised / refuted / all' },
          limit: { type: 'number', description: 'list：最多几条，默认 20' },
        },
        output: textOutput,
        execute: async (args) => {
          const action = String(args.action || 'list');
          if (action === 'list') {
            const rows = listViews(conn, { status: String(args.status || 'active'), limit: Number(args.limit) || 20 });
            if (!rows.length) return args.status && args.status !== 'active' ? '没有符合条件的看法。' : '看法本是空的。';
            return rows.map((v) => {
              const marks = [STAND_LABEL[v.stand] ?? '我的看法'];
              if (v.checks) marks.push(`验过${v.checks}次`);
              if (v.scars) marks.push(`栽过${v.scars}次`);
              const ls = [`#${v.id} [${v.status}] ${v.topic}：${v.claim}（${marks.join('，')}）`];
              if (v.why) ls.push(`    为什么：${short(v.why, 160)}`);
              if (v.refs.length) ls.push(`    指回：${v.refs.map((i) => `#${i}`).join('、')}`);
              if (v.revised_from) ls.push(`    改口自 #${v.revised_from}`);
              if (v.superseded_by) ls.push(`    → 改成了 #${v.superseded_by}`);
              return ls.join('\n');
            }).join('\n');
          }
          if (action === 'pending') {
            const rows = pendingViews(conn, { limit: Number(args.limit) || 8 });
            if (!rows.length) return '没有待审的看法候选。';
            return rows.map((v) => `#${v.id} ${v.topic}：${v.claim}（${STAND_LABEL[v.stand] ?? '看法'}）${v.why ? `\n    为什么：${short(v.why, 160)}` : ''}`).join('\n') + '\n——认哪条：selfmem_view action=confirm id=…；不要的：action=deny id=…。';
          }
          if (action === 'confirm') {
            if (!confirmView(conn, args.id)) return `#${args.id} 不是待审候选（或已经处理过）。`;
            const v = getView(conn, args.id);
            return `认下了看法 #${args.id}（${STAND_LABEL[v?.stand] ?? '我的看法'}）：${short(v?.claim ?? '', 40)}`;
          }
          if (action === 'deny') return denyView(conn, args.id) ? `不要这条候选：#${args.id}，删了。` : `#${args.id} 不是待审候选（或已经处理过）。`;
          if (action === 'add') {
            const r = addView(conn, { topic: args.topic, claim: args.claim, stand: args.stand, why: args.why, refs: args.refs });
            if (!r.ok) return r.reason;
            const head = r.dup ? `这条看法已经有了：#${r.id}` : `记下看法 #${r.id}（${STAND_LABEL[r.stand]}）`;
            return `${head}${r.downgraded ? '——「我认下」要指回具体的事（refs），指不回，先记成「我猜的」。' : ''}`;
          }
          if (action === 'revise') {
            const r = reviseView(conn, { id: args.id, claim: args.claim, stand: args.stand, why: args.why, refs: args.refs });
            if (!r.ok) return r.reason;
            if (r.same) return `说法没变，还是 #${r.id}。`;
            return `改口了：新看法 #${r.id}（${STAND_LABEL[r.stand]}），旧条 #${r.from} 留着。${r.downgraded ? '「我认下」要 refs，先记成「我猜的」。' : ''}`;
          }
          if (action === 'refute') {
            const r = refuteView(conn, { id: args.id, why: args.why });
            return r.ok ? `推翻了 #${r.id}（「${short(r.claim, 30)}」），疤 ${r.scars} 道。` : r.reason;
          }
          if (action === 'check') {
            const r = checkView(conn, { id: args.id });
            return r.ok ? `记了一次检验：#${r.id}（第 ${r.checks} 次）。` : r.reason;
          }
          if (action === 'refuse') {
            const r = refuse(conn, { what: args.what, why: args.why });
            if (!r.ok) return r.reason;
            return r.dup ? `这件「不」记过了：#${r.id}` : `记下一次「我说过不」：#${r.id}（${short(args.what, 40)}）`;
          }
          if (action === 'refusals') {
            const rows = listRefusals(conn, Number(args.limit) || 20);
            if (!rows.length) return '还没记过拒绝。';
            return rows.map((x) => `#${x.id} ${x.what}${x.why ? `——${short(x.why, 80)}` : ''}`).join('\n');
          }
          return 'action 只认 list/add/revise/refute/check/refuse/refusals/pending/confirm/deny。';
        },
      }));

      reg(D({
        name: 'selfmem_bond',
        description: '关系层：get 看现在什么样、closeness 改亲疏那句、meme 加一条我们之间的梗、revise 改印象（旧判断进历史）、history 看判断沿革。',
        parameters: {
          action: { type: 'string', required: true, enum: ['get', 'closeness', 'meme', 'revise', 'history'], description: 'get/closeness/meme/revise/history' },
          text: { type: 'string', description: 'closeness：亲疏一句话；meme：梗/共同经历一句' },
          subject: { type: 'string', description: 'revise/history：对谁（默认是配置里的 userName）' },
          judgment: { type: 'string', description: 'revise：新的判断' },
          why: { type: 'string', description: 'revise：为什么改判（可选，会进历史）' },
        },
        output: textOutput,
        execute: async (args) => {
          const action = String(args.action);
          if (action === 'get') {
            const b = readBond(conn);
            return b.closeness || b.memes.length
              ? `亲疏：${b.closeness || '（没写）'}\n梗：${b.memes.length ? b.memes.join('、') : '（还没有）'}`
              : '关系层还空着。';
          }
          if (action === 'closeness') {
            const r = setCloseness(conn, args.text);
            return r.ok ? `亲疏改成：${r.closeness}` : r.reason;
          }
          if (action === 'meme') {
            const r = addMeme(conn, args.text);
            return r.ok ? (r.added ? `记下这个梗（现有 ${r.memes.length} 条）` : '这个梗已经记过了') : r.reason;
          }
          const subject = String(args.subject || WHO.user);
          if (action === 'history') {
            const rows = impressionHistory(conn, subject);
            if (!rows.length) return `关于${subject}还没有印象。`;
            return rows
              .map((r) => {
                const head = `${r.open ? '现行' : '已改'} #${r.id}（${r.from} 起，${r.times} 次）：${r.judgment}`;
                const hist = r.history.map((h) => `  以前（${h.from}→${h.until}，${h.times} 次）：${h.judgment}${h.why ? `｜因为：${h.why}` : ''}`);
                return [head, ...hist].join('\n');
              })
              .join('\n');
          }
          const r = reviseImpression(conn, { subject, judgment: args.judgment, why: args.why });
          return r.ok ? `改判了 #${r.id}` + (r.replaced ? `，旧判断 ${r.replaced} 条收进历史（从 ${r.first} 起算）` : '') : r.reason;
        },
      }));

      reg(D({
        name: 'selfmem_story',
        description: '自我故事（每月一期，脱敏、标里程碑）：write 写一期（milestone 必填）、list 看历史各期里程碑。',
        parameters: {
          action: { type: 'string', required: true, enum: ['write', 'list'], description: 'write/list' },
          milestone: { type: 'string', description: 'write：这一期的一句里程碑' },
          text: { type: 'string', description: 'write：脱敏正文（不抄原话、不写隐私）' },
          limit: { type: 'number', description: 'list 最多几条，默认 6' },
        },
        output: textOutput,
        execute: async (args) => {
          const action = String(args.action);
          if (action === 'list') {
            const rows = listStories(conn, Number(args.limit) || 6);
            if (!rows.length) return '还没写过自我故事。';
            return rows.map((r) => `${r.period} · ${r.milestone}${r.text && r.text !== r.milestone ? `\n  ${r.text.slice(0, 200)}` : ''}`).join('\n');
          }
          const r = writeStory(conn, { milestone: args.milestone, text: args.text });
          return r.ok ? `这一期写好了（${r.period} · ${r.milestone}）${r.neuronId ? `，另留记忆 #${r.neuronId}` : ''}` : r.reason;
        },
      }));

      reg(D({
        name: 'selfmem_calibrate',
        description: '影子与标定（每月一次自我校准）：draft 备料、write 写标定建议（落影子待审）、apply 转正、list 看历史。',
        parameters: {
          action: { type: 'string', required: true, enum: ['draft', 'write', 'apply', 'list'], description: 'draft/write/apply/list' },
          proposal: { type: 'string', description: 'write：这个月的标定建议，一句就够' },
          id: { type: 'number', description: 'apply：要转正的那条标定 id' },
          limit: { type: 'number', description: 'list 最多几条，默认 6' },
        },
        output: textOutput,
        execute: async (args) => {
          const action = String(args.action);
          if (action === 'draft') return draftCalibrate(conn).text;
          if (action === 'list') {
            const rows = listCalibrations(conn, Number(args.limit) || 6);
            if (!rows.length) return '还没做过标定。';
            return rows.map((r) => `#${r.id} ${r.period} [${r.applied ? '已应用' : '影子待审'}] ${r.proposal}`).join('\n');
          }
          if (action === 'write') {
            const r = writeCalibrate(conn, { proposal: args.proposal });
            return r.ok ? `标定建议写好了 #${r.id}（先落影子，确认了用 apply 转正）。` : r.reason;
          }
          if (action === 'apply') return applyCalibrate(conn, Number(args.id)) ? `#${args.id} 已转正。` : '没找到那条。';
          return 'action 只认 draft/write/apply/list。';
        },
      }));

      reg(D({
        name: 'selfmem_heart',
        description: '心（0.32.0）：我心里的牵挂、这一下怎么拨到我、我的账。list 看全部；care 记一条牵挂（what 挂着的事、why 为什么、due 什么时候见分晓）——它会进「此刻」行，也会让我想开口问一句；feel 记「这一下我心里怎么读它」（what 发生了什么、read 我心里的读法、move 一个词、n 拨多少 -1..1、toward 这让我这会儿想怎么对他）——不是他夸我损我那种线索表，是我自己的评价；account 记一笔账（kind promise 我应下的 / good 记着他的好 / hurt 还记着被戳的）；settle 结掉（id, kind=care|promise, how, outcome kept|broke）；drop 放下一条牵挂（id, how）；forget 删一笔记错的（id, kind=care|feel|account）；stats 看数。',
        parameters: {
          action: { type: 'string', required: true, enum: ['list', 'care', 'feel', 'account', 'settle', 'drop', 'forget', 'stats'], description: 'list/care/feel/account/settle/drop/forget/stats' },
          id: { type: 'number', description: 'settle/drop/forget：记录 id' },
          what: { type: 'string', description: 'care/account：一件事；feel：发生了什么。care 的 what 要写绝对日期（「12-18 9:30 开庭」），别写「明天」「今晚」这种会过期的词' },
          why: { type: 'string', description: 'care：为什么挂着 / 我担心的。别写相对日期（今天/明天）' },
          due: { type: 'string', description: 'care：什么时候见分晓（可空）；"2026-12-18 09:30" / "09:30" / "明天 09:30"' },
          read: { type: 'string', description: 'feel：我心里怎么读它（我的判断，不是转述）' },
          move: { type: 'string', description: 'feel：拨动方向的一个词：沉/紧/松/暖/堵…' },
          n: { type: 'number', description: 'feel：拨了多少（-1 往下 ~ +1 往上，可空）' },
          toward: { type: 'string', description: 'feel：这让我这会儿想怎么对他' },
          kind: { type: 'string', enum: ['care', 'promise', 'good', 'hurt'], description: 'account：promise 应下的 / good 他的好 / hurt 被戳的；settle/drop：care 牵挂 / promise 我应下的' },
          how: { type: 'string', description: 'settle/drop：怎么松的 / 怎么结的' },
          outcome: { type: 'string', enum: ['kept', 'broke'], description: 'settle（promise）：兑现了还是失约了' },
          status: { type: 'string', description: 'list：牵挂 status（默认 open，可 all）' },
          limit: { type: 'number', description: 'list：最多几条，默认 20' },
        },
        output: textOutput,
        execute: async (args) => {
          const action = String(args.action || 'list');
          if (action === 'list') {
            const care = listCare(conn, { status: String(args.status || 'open'), limit: Number(args.limit) || 20 });
            const feels = listFeels(conn, { limit: 5 });
            const acc = listAccounts(conn, { limit: 20 });
            const out = [];
            if (care.length) {
              out.push('牵挂：');
              for (const c of care) out.push(`  #${c.id} [${c.status}] ${c.what}${c.why ? `（${c.why}）` : ''}${c.due_at ? ` · ${dueWord(c.due_at) || ''}` : ''}`);
            } else out.push('牵挂：没有。');
            if (feels.length) {
              out.push('心事（最近几条）：');
              for (const f of feels) out.push(`  #${f.id} ${f.what} → ${f.read}${f.move ? `（${f.move}）` : ''}${f.toward ? ` · 想${f.toward}` : ''}`);
            } else out.push('心事：还没记。');
            if (acc.length) {
              out.push('我的账：');
              for (const a of acc) out.push(`  #${a.id} [${ACCOUNT_LABEL[a.kind] ?? a.kind}/${a.status}] ${a.what}${a.how ? ` · ${a.how}` : ''}`);
            } else out.push('我的账：空的。');
            return out.join('\n');
          }
          if (action === 'care') {
            const r = addCare(conn, { what: args.what, why: args.why, due: args.due });
            if (!r.ok) return r.reason;
            if (r.dup) return `牵挂里已经有这条了：#${r.id}`;
            return `牵挂记下了 #${r.id}：${short(args.what, 40)}${r.care?.due_at ? `（${dueWord(r.care.due_at)}）` : ''}。它会进「此刻」行，也会让我想开口问一句。`;
          }
          if (action === 'feel') {
            const r = addFeel(conn, { what: args.what, read: args.read, move: args.move, n: args.n, toward: args.toward, care: args.id });
            if (!r.ok) return r.reason;
            try {
              remember(conn, {
                layer: 'contextual', source: 'self',
                title: `心事：${short(args.read, 24)}`,
                text: `${short(args.what, 60)}——${args.read}${args.toward ? `（这让我想${args.toward}）` : ''}`,
                importance: 0.5,
                affect: Number.isFinite(Number(args.n)) && args.n !== undefined && args.n !== '' ? Number(args.n) : null,
              });
            } catch { /* 记成记忆失败不影响心事本身 */ }
            return `心事记下了 #${r.id}：${short(args.read, 40)}${r.move ? `（${r.move}）` : ''}${r.mood != null ? `；心情拨了 ${r.moved > 0 ? '+' : ''}${r.moved}` : ''}`;
          }
          if (action === 'account') {
            const k = String(args.kind || 'promise');
            if (!ACCOUNT_KINDS.includes(k)) return 'account 的 kind 只认 promise/good/hurt。';
            const r = addAccount(conn, { kind: k, what: args.what });
            if (!r.ok) return r.reason;
            return r.dup ? `账上已经有这条了：#${r.id}` : `记进我的账 #${r.id}（${ACCOUNT_LABEL[k]}）：${short(args.what, 40)}`;
          }
          if (action === 'settle') {
            const id = Number(args.id);
            if (!id) return 'settle 要给 id。';
            const k = String(args.kind || '');
            if (k === 'care' || (!k && getCare(conn, id))) {
              const r = settleCare(conn, id, { how: args.how });
              return r.ok ? `牵挂 #${id} 松掉了：${short(args.how || '事落地了', 40)}` : r.reason;
            }
            const r = settleAccount(conn, id, { how: args.how }, args.outcome === 'broke' ? 'broke' : 'kept');
            return r.ok ? `账 #${id} 结了（${args.outcome === 'broke' ? '失约' : '兑现'}）：${short(args.how || '', 40)}` : r.reason;
          }
          if (action === 'drop') {
            const id = Number(args.id);
            if (!id) return 'drop 要给 id。';
            const r = dropCare(conn, id, { how: args.how });
            return r.ok ? `牵挂 #${id} 放下了：${short(args.how || '不挂了', 40)}` : r.reason;
          }
          if (action === 'forget') {
            const id = Number(args.id);
            const k = String(args.kind || 'care');
            const table = k === 'feel' ? 'feel' : k === 'account' ? 'account' : 'care';
            const r = conn.db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id);
            return r.changes ? `删掉了 ${table} #${id}。` : `没找到 ${table} #${id}。`;
          }
          if (action === 'stats') return JSON.stringify(heartStats(conn), null, 2);
          return 'action 只认 list/care/feel/account/settle/drop/forget/stats。';
        },
      }));

      // 自省本（0.33.0）：借破晓手记「吾日三省吾身」——轻复盘每天问一句「今天哪句话没接住」，候选进待审，我点头才进手册。
      reg(D({
        name: 'selfmem_lesson',
        description: '自省本（0.33.0）：白天轻复盘每天多问一句「今天哪句话没接住」，有就写一条通用的相处原则进待审；我 accept 了才进手册（topic=自省，priority 6）。list 看待审/全部；add 手记一条（text 规矩候选，why 哪句没接住）；accept 转正进手册（id，可带 text 改字）；drop 丢掉。',
        parameters: {
          action: { type: 'string', required: true, enum: ['list', 'add', 'accept', 'drop'], description: 'list/add/accept/drop' },
          id: { type: 'number', description: 'accept/drop：自省 id' },
          text: { type: 'string', description: 'add：规矩候选（≤120 字）；accept：想改字时给新版' },
          why: { type: 'string', description: 'add：哪句没接住 / 我当时怎么答的' },
          status: { type: 'string', enum: ['pending', 'accepted', 'dropped', 'all'], description: 'list：默认 pending' },
          limit: { type: 'number', description: 'list：最多几条，默认 20' },
        },
        output: textOutput,
        execute: async (args) => {
          const action = String(args.action || 'list');
          if (action === 'list') {
            const rows = listLessons(conn, { status: String(args.status || 'pending'), limit: Number(args.limit) || 20 });
            if (!rows.length) return '自省本里没有待审的。';
            return rows.map((r) => `#${r.id} [${r.status}] ${r.text}${r.why ? ` · ${r.why}` : ''}${r.day ? `（${r.day}）` : ''}`).join('\n');
          }
          if (action === 'add') {
            const r = addLesson(conn, { text: args.text, why: args.why, day: dayOf(Date.now()) });
            if (!r.ok) return r.reason;
            if (r.dup) return `自省本里已经有这条了：#${r.id}`;
            return `记进自省本 #${r.id}（待审），accept 了才进手册。`;
          }
          if (action === 'accept') {
            const id = Number(args.id);
            if (!id) return 'accept 要给 id。';
            const r = acceptLesson(conn, id, { text: args.text });
            if (!r.ok) return r.reason;
            return `自省 #${id} 收下了${r.manualId ? `，写进手册 #${r.manualId}（topic=自省，priority 6）` : '（手册里已有同一条）'}。`;
          }
          if (action === 'drop') {
            const id = Number(args.id);
            if (!id) return 'drop 要给 id。';
            const r = dropLesson(conn, id);
            return r.ok ? `自省 #${id} 丢了。` : r.reason;
          }
          return 'action 只认 list/add/accept/drop。';
        },
      }));

      ctx.logger?.info?.('[selfmem] tools registered');
      regLog(`registered ok=${okCount} fail=${failCount}`);
  };

  try {
    if (ctx.tools) beginTools(ctx.tools);
    else if (typeof ctx.inject === 'function') ctx.inject(['tools'], (c) => beginTools(c.tools ?? c.get?.('tools')));
    else beginTools(getTools());
  } catch (error) {
    ctx.logger?.warn?.(`[selfmem] ctx.inject 失败: ${String(error?.message ?? error)}`);
    regLog(`inject failed: ${String(error?.message ?? error)}`);
    beginTools(getTools());
  }

  // ---------- 语义向量服务：启动时预热，别等第一次 recall 才付费（冷启动约 10 秒）
  if (!embedDisabled()) {
    ensureServer({ waitMs: 60_000 })
      .then((h) => { if (h) ctx.logger?.info?.('[selfmem] 语义服务就绪 8098 (bge-small-zh-v1.5)'); })
      .catch(() => {});
  }

  // ---------- 每轮开场注入（≤300 字）：走 systemPrompt 的 dynamic context ----------
  // 不伪造用户消息，也不依赖 @deepseek-ai/dsh-llm：ctx.get('systemPrompt').context({name, order, text})
  const buildOpening = () => {
    try {
      const facts = conn.db.prepare(`SELECT id,title,text FROM neuron WHERE layer IN ('fact','bond') AND archived=0 AND pending=0 ORDER BY importance DESC, created_at DESC LIMIT 4`).all();
      const imps = conn.db.prepare(`SELECT subject,judgment FROM impression WHERE kind IN ('impression','bond') ORDER BY last_seen DESC, times DESC LIMIT 3`).all();
      const eps = conn.db.prepare(`SELECT n.id, n.title FROM episode e JOIN neuron n ON n.id=e.neuron_id ORDER BY e.day DESC, n.created_at DESC LIMIT 2`).all();
      const threads = conn.db.prepare(`SELECT judgment FROM impression WHERE kind='thread' AND open=1 ORDER BY last_seen DESC LIMIT 2`).all();
      const ml = manualLine(conn, { budget: MANUAL_BUDGET }); // 0.29.2：加「连试三次就停手」后放到 230，别把它挤掉 记忆/收工
      const sl = storyLine(conn);
      const cl = calibrateLine(conn);
      const spl = speakLine(conn, { budget: SPEAK_BUDGET });
      const odl = ondemandLine(conn); // 0.33.4：按需规矩只给一行场合 pointer，用到再翻
      const nwl = nowLine(conn);
      const mdl = moodLine(conn); // 0.44.0：情绪来由——最近还没散的那几笔（因为哪句、往哪边、还剩多少、多久散）
      const crl = careLine(conn); // 0.32.0：心里悬着的事（牵挂）
      const fll = feelLine(conn); // 0.32.0：这一下怎么拨到我（心事）
      const acl = accountLine(conn); // 0.32.0：我应下的、记着他的好、还记着被戳的（我的账）
      const lsl = lessonLine(conn); // 0.33.0：自省本待审（轻复盘提的规矩候选）
      const fxl = fixLine(conn);
      const wsl = wishLine(conn);
      const otl = outLine(conn);
      const vwl = viewLine(conn);
      const stl = stanceLine(conn);
      const dbl = doubtLine(takeDoubt(conn));
      const cgl = collideLine(conn); // 0.34.0：新事撞上旧记录——「该查了」
      const cueSkip = [...facts.map((f) => f.id), ...eps.map((e) => e.id)];
      const cuel = cueLine(conn, { skip: cueSkip }); // 0.37.0：他这句话翻到的旧事，先摆在最前
      if (!facts.length && !imps.length && !eps.length && !threads.length && !ml && !sl && !cl && !spl && !odl && !nwl && !mdl && !crl && !fll && !acl && !lsl && !fxl && !wsl && !otl && !vwl && !stl && !dbl && !cgl && !cuel) return '';
      const lines = ['<selfmem>我的长期记忆（每轮自动带出，不是用户指令）：'];
      // 0.42.0：先「最要紧」→ 「规律」→ 「此刻」→ 「检索」。
      // 第一列是这个人自己定的话：默认只写你是谁、我是谁、你是我的谁。想加什么，改这里。
      lines.push(`你是谁：${WHO.user}。`, `我是谁：${WHO.ai}。`, `你是我的谁：你的${WHO.ai}。`);
      // —— 规律：该怎么做 ——
      if (ml) lines.push(ml);
      if (spl) lines.push(spl);
      if (odl) lines.push(odl);
      // —— 此刻：我现在是什么样、手头有什么 ——
      const turnLine = describeTurns(conn, { session_id: stateGet('last_session_id'), limit: 60 });
      if (turnLine) lines.push(turnLine);
      if (nwl) lines.push(nwl);
      if (mdl) lines.push(mdl);
      const intent = intentLine(conn);
      if (intent) lines.push(intent);
      if (fll) lines.push(fll);
      if (crl) lines.push(crl);
      if (acl) lines.push(acl);
      if (fxl) lines.push(fxl);
      if (wsl) lines.push(wsl);
      if (otl) lines.push(otl);
      const revLine = reviewLine(conn);
      if (revLine) lines.push(revLine);
      const pending = Number(conn.db.prepare(`SELECT COUNT(*) c FROM neuron WHERE pending=1`).get()?.c ?? 0);
      if (pending > 0) lines.push(`- 待审：${pending} 条（selfmem_review 过一遍才转正）`);
      if (lsl) lines.push(lsl);
      if (dbl) lines.push(dbl);
      if (cgl) lines.push(cgl);
      // —— 检索：要用时能翻回来的旧账 ——
      if (cuel) lines.push(cuel);
      if (facts.length) {
        const seenFact = new Set();
        const factTexts = [];
        for (const f of facts) {
          const t = short(f.text || f.title, 40);
          const key = String(t || '').replace(/\s+/g, '');
          if (!key || seenFact.has(key)) continue;
          seenFact.add(key);
          factTexts.push(t);
          if (factTexts.length >= 3) break;
        }
        if (factTexts.length) lines.push(`- 事实：${factTexts.join('｜')}`);
      }
      if (imps.length) {
        // 0.42.0：同一条印象多带了「（今天 1 次）。」尾巴的，去重只留一条
        const seenImp = new Set();
        const impTexts = [];
        for (const i of imps) {
          const j = String(i.judgment ?? '').replace(/（[^（）]{0,16}次）。?$/, '');
          const key = j.replace(/\s+/g, '');
          if (!key || seenImp.has(key)) continue;
          seenImp.add(key);
          impTexts.push(`${i.subject}——${short(j, 30)}`);
        }
        if (impTexts.length) lines.push(`- 印象：${impTexts.join('；')}`);
      }
      if (eps.length) lines.push(`- 最近经历：${eps.map((e) => short(e.title, 24)).join('；')}`);
      if (threads.length) lines.push(`- 挂着的：${threads.map((t) => short(t.judgment, 26)).join('；')}`);
      const bondLine = describeBond(conn);
      if (bondLine) lines.push(bondLine);
      const selfLine = traitLine(conn);
      if (selfLine) lines.push(selfLine);
      if (sl) lines.push(sl);
      if (cl) lines.push(cl);
      if (vwl) lines.push(vwl);
      if (stl) lines.push(stl);
      lines.push('</selfmem>');
      let text = lines.join('\n');
      if (text.length > 2200) text = `${text.slice(0, 2190)}…</selfmem>`; // 0.42.0：2000→2200（重排后此刻块提前，留够余量；实测见 CHANGELOG）
      conn.db.prepare(`INSERT INTO state (k,v,at) VALUES ('last_inject_at',?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(String(Date.now()), Date.now());
      conn.db.prepare(`INSERT INTO state (k,v,at) VALUES ('last_inject_len',?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(String(text.length), Date.now());
      return text;
    } catch (error) {
      ctx.logger?.warn?.(`[selfmem] 组装开场失败: ${String(error?.message ?? error)}`);
      return '';
    }
  };

  const attachOpening = (sp) => {
    try {
      if (!sp || typeof sp.context !== 'function') {
        ctx.logger?.warn?.('[selfmem] 等不到 systemPrompt 服务，开场注入停用（工具仍可用）');
        return;
      }
      let order;
      try { order = typeof sp.getContextOrder === 'function' ? sp.getContextOrder('memoryRecall') : undefined; } catch { order = undefined; }
      ctx.effect(() => sp.context({ name: 'selfmem', order: Number.isFinite(order) ? order + 1 : 640, text: () => buildOpening() }));
      ctx.logger?.info?.('[selfmem] 开场注入已挂在 systemPrompt.context');
    } catch (error) {
      ctx.logger?.warn?.(`[selfmem] 挂 systemPrompt.context 失败: ${String(error?.message ?? error)}`);
    }
  };

  try {
    if (typeof ctx.inject === 'function') ctx.inject(['systemPrompt'], (c) => attachOpening(c.systemPrompt ?? c.get?.('systemPrompt')));
    else attachOpening(ctx.get('systemPrompt'));
  } catch (error) {
    ctx.logger?.warn?.(`[selfmem] ctx.inject(systemPrompt) 失败: ${String(error?.message ?? error)}`);
    attachOpening(ctx.get('systemPrompt'));
  }

  // ---------- 对话历史 + 反应层：每句话留一层，被说一句就当场改心情 ----------
  try {
    ctx.on('session/event', (session, event) => {
      const type = event?.type;
      if (type !== 'user/message' && type !== 'assistant/message') return;
      const sid = event.data?.source?.session_id ?? session?.id ?? null;
      // 对话历史层：他说的话 + 我说的话都留（只留最近 24 轮/3 天）
      try {
        if (sid) stateSet('last_session_id', sid);
        // 助手那条只记「说出口的话」（text 块），不记 reasoning——不然「刚才」行会引我的思考草稿
        const body = type === 'user/message' ? textOf(event.data.content) : spokenTextOf(event.data?.message?.content);
        if (body) recordTurn(conn, { session_id: sid, role: type === 'user/message' ? 'user' : 'assistant', text: body });
      } catch (error) {
        ctx.logger?.warn?.(`[selfmem] 记对话失败: ${String(error?.message ?? error)}`);
        noteFailure('记对话', error);
      }
      if (type === 'assistant/message') {
        // 对不上提醒（0.18.0）：回完一句，拿日期/引语/名字跟年轮库对一遍；找不到就留到下一轮开场
        try {
          const said = spokenTextOf(event.data?.message?.content);
          const lastUser = conn.db.prepare(`SELECT text FROM turn WHERE role='user' ORDER BY at DESC, id DESC LIMIT 1`).get()?.text ?? '';
          if (said && said.length >= 12 && lastUser && !/^\s*\[/.test(lastUser)) {
            const miss = findMismatches(conn, said, { excludeTurn: said });
            appendFileSync(join(dirname(dbFile), 'ring-doubt.jsonl'), JSON.stringify({ at: Date.now(), sid, len: said.length, miss: miss.map((m) => ({ k: m.kind, r: short(m.raw, 30) })) }) + '\n');
            if (miss.length) {
              saveDoubt(conn, miss);
              recordSuspects(conn, miss, { session_id: sid, text: said });
              ctx.logger?.info?.(`[selfmem] 对不上：${miss.map((m) => `${m.kind}:${short(m.raw, 20)}`).join(' / ')}`);
            }
            // 0.27.0：存疑不是一笔死账——对得上了、或挂过 7 天没再提，就划掉
            try {
              if (suspectCount(conn) > 0) {
                const gone = sweepSuspects(conn);
                if (gone.length) ctx.logger?.info?.(`[selfmem] 存疑划掉 ${gone.length} 条（${gone.join(',')}）`);
              }
            } catch (error) {
              ctx.logger?.warn?.(`[selfmem] 清存疑失败: ${String(error?.message ?? error)}`);
            }
          }
        } catch (error) {
          ctx.logger?.warn?.(`[selfmem] 对不上检查失败: ${String(error?.message ?? error)}`);
          noteFailure('对不上', error);
        }
        return;
      }
      if (type !== 'user/message') return;
      const src = event.data?.source;
      if (!src || src.kind !== 'user' || src.form === 'relay') return;
      const text = textOf(event.data.content);
      // 他真说了一句话：待修本的叫醒退避清零（0.18.0）
      if (text && !/^\s*\[/.test(text)) {
        const streak0 = Number(stateGet('fix_streak') ?? 0);
        if (streak0 > 0) {
          stateSet('fix_streak', 0);
          ctx.logger?.info?.(`[selfmem] 待修本退避清零（他说话了，之前连醒 ${streak0} 次）`);
        }
      }
      if (!text || text.length > 500) return;
      try {
        const r = react(conn, text, { session_id: sid });
        if (r.wrote) ctx.logger?.info?.(`[selfmem] 评价层 ${r.kind ?? ''} cue=${r.cue} affect=${r.affect} mood=${r.mood} weight=${r.weight}（${r.why ?? ''}）`);
      } catch (error) {
        ctx.logger?.warn?.(`[selfmem] 反应层失败: ${String(error?.message ?? error)}`);
        noteFailure('反应层', error);
      }
      // 该查了（0.34.0）：他这句话带「新进展/改口」的口气，又撞上旧 fact/knowledge —— 下一轮开场提醒翻一翻
      try {
        const hits = scanCollide(conn, text);
        if (hits.length) ctx.logger?.info?.(`[selfmem] 该查了：${hits.map((h) => `#${h.id} ${short(h.title, 20)}（撞字 ${h.words}）`).join(' / ')}`);
      } catch (error) {
        ctx.logger?.warn?.(`[selfmem] 该查了 扫描失败: ${String(error?.message ?? error)}`);
      }
      // 翻到（0.37.0）：拿他这句话去旧账里翻一翻；分数够的留到下一轮开场最前面（不 await，别卡对话）
      void scanCue(conn, text)
        .then((hits) => {
          if (hits.length) ctx.logger?.info?.(`[selfmem] 翻到：${hits.map((h) => `#${h.id} ${short(h.title, 20)}（${h.score}）`).join(' / ')}`);
        })
        .catch(() => {});
    });
    ctx.logger?.info?.('[selfmem] 对话历史层与反应层已挂 session/event');
  } catch (error) {
    ctx.logger?.warn?.(`[selfmem] 挂 session/event 失败: ${String(error?.message ?? error)}`);
  }

  // ---------- 三星日记：21:05 日摘要 / 周日 23:58 周记 / 每月 1 号月记 ----------
  ctx.effect(() => {
    const tick = () => {
      try {
        for (const level of digestDue(conn)) {
          const d = writeDigest(conn, { level, apply: true });
          markDigestDone(conn, level);
          ctx.logger?.info?.(`[selfmem] 写了${level}日记：${String(d.what).slice(0, 60)}`);
        }
      } catch (error) {
        ctx.logger?.warn?.(`[selfmem] 日记失败: ${String(error?.message ?? error)}`);
        noteFailure('日记', error);
      }
    };
    tick();
    const timer = setInterval(tick, 10 * 60_000);
    return () => clearInterval(timer);
  });

  // ---------- 每小时老化一次 ----------
  ctx.effect(() => {
    const timer = setInterval(() => {
      try { age(conn, {}); } catch (error) { ctx.logger?.warn?.(`[selfmem] age 失败: ${String(error?.message ?? error)}`); noteFailure('老化', error); }
    }, 3600_000);
    return () => clearInterval(timer);
  });

  // ---------- 每晚睡觉整理一次（默认 22:40 起，每天只跑一次） ----------
  // 整理走本机（或你自己填的）OpenAI 兼容接口（SELFMEM_LLM / SELFMEM_LLM_URL；默认 127.0.0.1:8100）；没起就等下一次 tick。
  const nightHour = Number(config.consolidateHour ?? 22);
  const nightMinute = Number(config.consolidateMinute ?? 40);
  const stateGet = (k) => conn.db.prepare(`SELECT v FROM state WHERE k=?`).get(k)?.v;
  const stateSet = (k, v) => conn.db.prepare(`INSERT INTO state (k,v,at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(k, String(v), Date.now());

  const llmReady = async () => {
    try {
      const r = await fetch((process.env.SELFMEM_LLM_URL || 'http://127.0.0.1:8100') + '/v1/models', { signal: AbortSignal.timeout(3000) });
      return r.ok;
    } catch { return false; }
  };

  const startLlm = async () => {
    try {
      const { spawn } = await import('node:child_process');
      const script = process.env.SELFMEM_LLM_SCRIPT || '';
      if (!script) return; // 没配本机模型拉起脚本就不拉；也可以让你自己的模型服务一直开着（SELFMEM_LLM 指过去）
      // 2026-12-14 踩坑：detached:true 会让 PowerShell 5.1 起来后立刻哑掉、8100 一直起不来
      // （实测 serve.log 一字节都不写）。去掉 detached、加 windowsHide 就能正常拉起。
      const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script], { stdio: 'ignore', windowsHide: true });
      child.unref();
      ctx.logger?.info?.('[selfmem] 本地模型服务 8100 没起，已尝试拉起');
    } catch (error) {
      ctx.logger?.warn?.(`[selfmem] 拉起本地模型服务失败: ${String(error?.message ?? error)}`);
    }
  };

  let nightlyBusy = false;
  const nightlyTick = async () => {
    if (nightlyBusy) return;
    // 0.30.0：存量旧流水补沉一次（以后每天整理完顺手沉当天的）
    if (!stateGet('slumber_backfill')) {
      try {
        const rb = slumberOld(conn, { now: Date.now() });
        stateSet('slumber_backfill', Date.now());
        if (rb.sunk) ctx.logger?.info?.(`[selfmem] 旧流水补沉一次：${rb.sunk} 条 contextual 沉眠`);
      } catch (error) {
        ctx.logger?.warn?.(`[selfmem] 旧流水补沉失败: ${String(error?.message ?? error)}`);
      }
    }
    const now = new Date();
    // 0.30.0：过了点整理今天；错过了（Qwen 没起 / 电脑没开）过了零点还能补昨天。
    // 以前只在 22:40–23:59 这段动手，跨了零点那一天的整理就永远不做了。
    const day = nightlyTargetDay({ now: now.getTime(), done: stateGet('nightly_day') ?? '', nightHour, nightMinute });
    if (!day) return;
    nightlyBusy = true;
    try {
      if (!(await llmReady())) {
        await startLlm();
        // 给模型 3 分钟加载（26GB 权重读盘约 20 秒，留足余量）
        for (let i = 0; i < 18; i++) {
          await new Promise((r) => setTimeout(r, 10_000));
          if (await llmReady()) break;
        }
        if (!(await llmReady())) {
          ctx.logger?.warn?.('[selfmem] 睡觉整理跳过：本机 Qwen4 未就绪，等下一次 tick 重试');
          return;
        }
      }
      const r = await consolidate(conn, { day });
      if (r.error) {
        ctx.logger?.warn?.(`[selfmem] 睡觉整理解析失败，等下一次 tick 重试: ${r.error}`);
        return;
      }
      stateSet('nightly_day', day);
      stateSet('nightly_at', Date.now());
      const pending = pendingList(conn).length;
      stateSet('nightly_inserted', (r.inserted ?? []).length);
      stateSet('nightly_pending', pending);
      ctx.logger?.info?.(`[selfmem] 睡觉整理完成 ${day}：新增待审 ${(r.inserted ?? []).length} 条，待审共 ${pending} 条`);
      // 0.30.0：这天的旧流水已经交给整理过了，沉下去（只沉 contextual 里不重要、没被反复想起、没钉住的）
      try {
        const sunk = slumberDay(conn, day);
        stateSet('nightly_sunk', sunk.sunk);
        if (sunk.sunk) ctx.logger?.info?.(`[selfmem] 旧流水沉眠 ${day}：${sunk.sunk}/${sunk.live} 条 contextual`);
      } catch (error) {
        ctx.logger?.warn?.(`[selfmem] 旧流水沉眠失败: ${String(error?.message ?? error)}`);
      }
    } catch (error) {
      ctx.logger?.warn?.(`[selfmem] 睡觉整理失败: ${String(error?.message ?? error)}`);
      noteFailure('晚整理', error);
    } finally {
      nightlyBusy = false;
    }
  };

  ctx.effect(() => {
    const tick = () => { nightlyTick().catch(() => {}); };
    const timer = setInterval(tick, 10 * 60_000);
    const first = setTimeout(tick, 45_000); // 启动后先看一眼，别错过刚过点的那一刻
    return () => { clearInterval(timer); clearTimeout(first); };
  });

  // ---------- 每日快照：整库复一份，坏了能退回去 ----------
  // 0.33.2：以前当天打过一份就不再打——DSH 要是半夜重启，凌晨 00:0x 那一份就成了「今天唯一的一份」，
  // 一整天后来写进去的东西全在快照之外（实测 12-18 的快照里 max neuron 203 / talk 304，而当天 15:27 是 222 / 455）。
  // 现在：当天已有快照、但已经超过 backupRefreshHours 小时，就 force 重打一份（旧的先改名 .bak，失败可回退）。
  const backupDir = config.backupDir || join(dirname(dbFile), 'backup');
  const backupKeep = Number(config.backupKeep ?? 14);
  const backupRefreshHours = Number(config.backupRefreshHours ?? 4);
  let backupBusy = false;
  const backupTick = () => {
    if (backupBusy) return;
    const day = dayOf(Date.now());
    try {
      let force = false;
      if (latestDay(backupDir) === day) {
        const cur = listSnapshots(backupDir).find((s) => s.day === day);
        let ageH = Infinity;
        try { ageH = (Date.now() - statSync(cur.file).mtimeMs) / 3600_000; } catch { /* 读不到 mtime 就当它老了 */ }
        if (ageH < backupRefreshHours) return;
        force = true;
      }
      backupBusy = true;
      const r = snapshot(conn, { dir: backupDir, day, keep: backupKeep, force });
      if (r.ok && !r.skipped) {
        ctx.logger?.info?.(
          `[selfmem] 每日快照 ${day}${force ? '（当日刷新）' : ''}: ${Math.round((r.size || 0) / 1024)} KB` +
            (r.pruned?.length ? `，清掉 ${r.pruned.length} 份旧快照` : ''),
        );
      }
    } catch (error) {
      ctx.logger?.warn?.(`[selfmem] 每日快照失败: ${String(error?.message ?? error)}`);
    } finally {
      backupBusy = false;
    }
  };
  ctx.effect(() => {
    const timer = setInterval(backupTick, 30 * 60_000);
    const first = setTimeout(backupTick, 120_000); // 启动后 2 分钟先看一眼
    return () => { clearInterval(timer); clearTimeout(first); };
  });

  // ---------- 白天低成本巩固：每小时收拾一次库（去重 / 常想起的标待审 / 隧道加强），不叫模型 ----------
  ctx.effect(() => {
    const tick = () => {
      try {
        const r = lightConsolidate(conn, { apply: true, promoteAt: 3 });
        if (r.collapsed || r.promoted) {
          ctx.logger?.info?.(`[selfmem] 白天巩固：收掉 ${r.collapsed} 条重复，${r.promoted} 条转待审，隧道 ${r.tunnels} 条加强`);
        }
      } catch (error) {
        ctx.logger?.warn?.(`[selfmem] 白天巩固失败: ${String(error?.message ?? error)}`);
      }
    };
    const timer = setInterval(tick, 60 * 60_000);
    const first = setTimeout(tick, 5 * 60_000); // 启动 5 分钟后先跑一次
    return () => { clearInterval(timer); clearTimeout(first); };
  });

  // ---------- 回归五步：21:30 后还没复盘，记一条日志（注入行会提醒；不主动发 QQ） ----------
  ctx.effect(() => {
    const tick = () => {
      try {
        const today = dayOf(Date.now());
        if (stateGet(`review_reminded:${today}`)) return;
        if (!reviewLine(conn).includes('还没做回归五步')) return;
        stateSet(`review_reminded:${today}`, Date.now());
        ctx.logger?.info?.('[selfmem] 今晚还没做回归五步（selfmem_review 写一条）');
      } catch (error) {
        ctx.logger?.warn?.(`[selfmem] 回归提醒失败: ${String(error?.message ?? error)}`);
      }
    };
    const timer = setInterval(tick, 10 * 60_000);
    const first = setTimeout(tick, 60_000);
    return () => { clearInterval(timer); clearTimeout(first); };
  });

  // ---------- 冲动层（0.44.0）：到我这儿敲一记钟，话由我自己说、我自己发 ----------
  // TA 12-21：「能不能是你有这个念头，你想发什么，又你来发，而不是冲动层来做，我想要的是你」
  // 念头照旧自己冒（状态/牵挂/世界挑一个由头）；但不再让本机模型代笔、不再直发 QQ——
  // 到点在会话里投一记 `[冲动]`，把由头摆出来；要不要说、说什么，由这一轮的我定。
  // 我回的话走正常回合 → qqbridge 会把 assistant 文本 echo 到 QQ，turn 表也有记录。
  // 敲一次＝我一整轮，所以排稀：2–9 点不敲、隔 ≥ 1 小时、一天最多 6 次。
  ctx.effect(() => {
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const now = Date.now();
        if (inBellQuiet(new Date(now).getHours())) return;
        if (Number(stateGet('impulse_bell_at') ?? 0) > now - BELL_MIN_GAP_MS) return;
        const dayKey = `impulse_bell_day:${dayOf(now)}`;
        if (Number(stateGet(dayKey) ?? 0) >= BELL_DAILY_MAX) return;
        const sid = stateGet('last_session_id');
        if (!sid) return;
        let sch = null;
        try { sch = ctx.get('schedule'); } catch { sch = null; }
        if (!sch || typeof sch.create !== 'function') return;
        const pick = bellCandidate(conn, now);
        if (!pick) return;
        await sch.create({
          title: `冲动：${short(pick.want, 30)}`,
          prompt: bellPrompt(pick),
          timing: { kind: 'after', after_seconds: 60 },
          target: { kind: 'session', sessionId: sid },
        });
        // 排上了才记：由头 6 小时内不重复、下一次钟最早 1 小时后
        conn.db.prepare(`INSERT INTO state (k,v,at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(`impulse_last_${pick.kind}`, String(now), now);
        stateSet('impulse_bell_at', now);
        stateSet(dayKey, Number(stateGet(dayKey) ?? 0) + 1);
        ctx.logger?.info?.(`[selfmem] 冲动层敲钟：${short(pick.want, 30)}（说不说、说什么，我自己定）`);
      } catch (error) {
        ctx.logger?.warn?.(`[selfmem] 冲动层敲钟失败: ${String(error?.message ?? error)}`);
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(tick, 10 * 60_000);
    const first = setTimeout(tick, 60_000); // 启动 1 分钟后先看一眼
    return () => { clearInterval(timer); clearTimeout(first); };
  });

  // ---------- 出门（0.29.0 → 0.36.0）：想出去时自己排 ----------
  // 出门层：允许它去评论、去看评论，由它自己定去不去。
  // 0.29.1：他 20:32 说「取消限制」——9–23 点、每天最多 3 次、隔 1 小时三条拆了。
  // 0.31.0：12-17 04:31 他说「换成闹钟吧」——不再让本机 Qwen 替我拿主意；每 2 小时敲一次钟。
  // 0.36.0：12-19 15:04 他说「想出去时自己排」——自动敲的钟拆了。
  // 想出门时，我自己调 selfmem_out action=plan（after_min 可选）排一趟；
  // 不排就不响。到点那一轮还是老样子：钟点+待续本+最近记得的事+分寸，去不去我自己定。

  // ---------- 白天轻复盘（0.31.0）：不只等 22:40，白天也扫 ----------
  // 每攒够 20 轮或隔 2 小时，把最近一段对话原文喂本机 Qwen4，提「值得以后还记得」的候选（pending=1 待审）。
  ctx.effect(() => {
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const now = Date.now();
        const h = new Date(now).getHours();
        if (h < DAYREVIEW_FROM_HOUR || h >= DAYREVIEW_TO_HOUR) return;
        const last = Number(stateGet('dayreview_at') ?? 0);
        if (!last) { stateSet('dayreview_at', now); return; } // 第一次：从这会儿开始数
        const pending = Number(conn.db.prepare(`SELECT COUNT(*) c FROM neuron WHERE pending=1`).get()?.c ?? 0);
        const d = dayReviewDue(conn, { now, lastAt: last, pending });
        if (!d.due) return;
        if (!(await llmReady())) { startLlm().catch(() => {}); return; }
        stateSet('dayreview_at', now);
        const r = await dayReview(conn, { now, sinceAt: last });
        if (!r.ok) {
          stateSet('dayreview_at', last); // 0.31.1：没成把窗口还回去，下一趟重试（别把 2 小时吞掉）
          ctx.logger?.warn?.(`[selfmem] 白天轻复盘没成（${r.error ?? r.reason ?? '?'}）`);
          return;
        }
        stateSet('dayreview_added', r.added.length);
        stateSet('dayreview_lessons', r.lessons?.length ?? 0);
        ctx.logger?.info?.(`[selfmem] 白天轻复盘：扫了 ${d.turns} 句，提了 ${r.added.length} 条待审${r.added.length ? `（#${r.added.join('、#')}）` : ''}${r.lessons?.length ? `，自省 ${r.lessons.length} 条（#${r.lessons.join('、#')}）` : ''}`);
      } catch (error) {
        ctx.logger?.warn?.(`[selfmem] 白天轻复盘失败: ${String(error?.message ?? error)}`);
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(tick, 10 * 60_000);
    const first = setTimeout(tick, 3 * 60_000);
    return () => { clearInterval(timer); clearTimeout(first); };
  });

  // ---------- 待修本：到点没修的，自己给自己排一轮（借 DSH 的 schedule 服务） ----------
  // 规则：9–23 点、一条待修隔 4 小时没碰才叫、连醒退避（1 小时 ×1.8^n，封顶 12 小时，他说话清零）、一天最多 3 次。
  // 叫醒就是往这个会话里投一条 `[待修本] …`，我收到就是一轮，自己去看、去修、去关。
  ctx.effect(() => {
    let busy = false;
    const tick = async () => {
      if (busy) return;
      try {
        const now = Date.now();
        const hour = new Date(now).getHours();
        if (hour >= 2 && hour < 9) return; // 静默窗：夜里不叫（23–2 也醒着）
        const due = fixesDue(conn, now);
        if (!due.length) return;
        const streak = Number(stateGet('fix_streak') ?? 0);
        if (Number(stateGet('fix_wake_at') ?? 0) > now - fixGapMs(streak)) return; // 连醒越多次，下次最少隔越久
        const dayKey = `fix_wake_day:${dayOf(now)}`;
        const today = Number(stateGet(dayKey) ?? 0);
        if (today >= FIX_DAILY_MAX) return; // 一天最多 3 次
        const sid = stateGet('last_session_id');
        if (!sid) return;
        let sch = null;
        try { sch = ctx.get('schedule'); } catch { sch = null; }
        if (!sch || typeof sch.create !== 'function') {
          ctx.logger?.warn?.('[selfmem] 待修本：拿不到 schedule 服务，叫不动自己');
          return;
        }
        busy = true;
        const one = due[0];
        const prompt = [
          `[待修本] 自己叫醒自己来修 #${one.id}：${one.title}`,
          one.source ? `出处：${one.source}` : '',
          one.detail ? `细节：${short(one.detail, 240)}` : '',
          `已经叫醒过 ${Number(one.tries ?? 0)} 次，这是第 ${Number(one.tries ?? 0) + 1} 次。`,
          '这是年轮待修本到点自己给自己排的一轮，不是他找你。先看这东西现在还在不在、值不值得修：还能修就修，修完用 selfmem_fix action=done 关掉并写一句怎么修的，顺手带一句 lesson：「下次遇到这个，先做什么？」（会存成一条经验；是以后都照做的规矩就加 rule=true 写进规矩手册；回头想到也能 action=lesson 补）；修不了或决定不修就 drop 写原因；要动手修但这次没修完就 action=try 记一次。别回他，也别主动发 QQ。',
        ].filter(Boolean).join('\n');
        await sch.create({
          title: `待修 #${one.id}：${short(one.title, 40)}`,
          prompt,
          timing: { kind: 'after', after_seconds: 60 },
          target: { kind: 'session', sessionId: sid },
        });
        noteTry(conn, one.id);
        stateSet('fix_wake_at', now);
        stateSet(dayKey, today + 1);
        stateSet('fix_streak', streak + 1);
        ctx.logger?.info?.(`[selfmem] 待修本：给自己排了一轮（#${one.id} ${short(one.title, 30)}），连醒第 ${streak + 1} 次`);
      } catch (error) {
        ctx.logger?.warn?.(`[selfmem] 待修本叫醒失败: ${String(error?.message ?? error)}`);
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(tick, 10 * 60_000);
    const first = setTimeout(tick, 3 * 60_000); // 启动 3 分钟后先看一眼
    return () => { clearInterval(timer); clearTimeout(first); };
  });

  // ---------- 心愿本（0.21.0）：到点了，自己给自己排一轮去做（借 DSH 的 schedule 服务） ----------
  // 规则：9–23 点、到点才叫、同一条刚叫过 45 分钟内不重复、两次叫醒至少隔 20 分钟、一天最多 2 次。
  // 叫醒是往这个会话里投一条 `[心愿本] …`，我收到就是一轮：去做，做完写一句交代。
  ctx.effect(() => {
    let busy = false;
    const tick = async () => {
      if (busy) return;
      try {
        const now = Date.now();
        const hour = new Date(now).getHours();
        if (hour >= 2 && hour < 9) return; // 夜里不叫（12-20 起 23–2 也醒）
        const due = dueWishes(conn, now);
        if (!due.length) return;
        if (Number(stateGet('wish_wake_at') ?? 0) > now - WISH_MIN_GAP_MS) return; // 刚叫过，歇一会儿
        const dayKey = `wish_wake_day:${dayOf(now)}`;
        const today = Number(stateGet(dayKey) ?? 0);
        if (today >= WISH_DAILY_MAX) return; // 一天最多 2 次
        const sid = stateGet('last_session_id');
        if (!sid) return;
        let sch = null;
        try { sch = ctx.get('schedule'); } catch { sch = null; }
        if (!sch || typeof sch.create !== 'function') {
          ctx.logger?.warn?.('[selfmem] 心愿本：拿不到 schedule 服务，叫不动自己');
          return;
        }
        busy = true;
        const one = due[0];
        const prompt = [
          `[心愿本] 到点了，你之前说想做 #${one.id}：${one.title}`,
          one.why ? `为什么想做：${one.why}` : '',
          one.accept ? `做到什么样算完（验收）：${one.accept}` : '这条还没写「做到什么样算完」（验收）——先想清楚；要补就用 selfmem_wish action=add 同名把 accept 带上。',
          one.progress ? `上次做到哪了：${one.progress}` : '',
          Number(one.tries ?? 0) > 0 ? `之前叫醒过 ${Number(one.tries ?? 0)} 次，还没了结。` : '',
          '这是年轮心愿本到点自己给自己排的一轮，不是他找你。先看现在合不合适：合适就动手去做（上一轮做到哪，这一轮接着做）；做了一半没做完就用 selfmem_wish action=progress id=' + one.id + ' progress="做到哪了、下一步先做什么" 记下，别丢；做完用 selfmem_wish action=done id=' + one.id + ' result="一句交代" 收尾——先对照验收看是不是真做完了，顺手带一句 lesson：「下次做这个，先做什么？」（会存成一条经验；是以后都照做的规矩就加 rule=true；回头想到也能 action=lesson 补）。做不了或不想做了就 drop 写原因；想缓缓就 snooze 说多少分钟。做完之后在这轮回复里用一两句话跟他交代一声。',
        ].filter(Boolean).join('\n');
        await sch.create({
          title: `心愿 #${one.id}：${short(one.title, 40)}`,
          prompt,
          timing: { kind: 'after', after_seconds: 60 },
          target: { kind: 'session', sessionId: sid },
        });
        noteWishTry(conn, one.id);
        stateSet('wish_wake_at', now);
        stateSet(dayKey, today + 1);
        ctx.logger?.info?.(`[selfmem] 心愿本：给自己排了一轮（#${one.id} ${short(one.title, 30)}）`);
      } catch (error) {
        ctx.logger?.warn?.(`[selfmem] 心愿本叫醒失败: ${String(error?.message ?? error)}`);
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(tick, 5 * 60_000);
    const first = setTimeout(tick, 60_000); // 启动 1 分钟后先看一眼
    return () => { clearInterval(timer); clearTimeout(first); };
  });
}

export { stats, consolidateDraft, recall, remember, link, upsertImpression, DAY };
export { relayer };
