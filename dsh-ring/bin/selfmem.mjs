#!/usr/bin/env node
// dsh-ring CLI —— 手工试跑 / 定时任务用
// 用法：
//   node bin/selfmem.mjs --db ~/.dsh/ring/selfmem.db add --layer contextual --title "标题" --text "正文" [--importance 0.6]
//   node bin/selfmem.mjs recall "关键词"
//   node bin/selfmem.mjs stats | age | consolidate
import { openDb } from '../lib/db.mjs';
import os from 'node:os';
import path from 'node:path';
import { remember, recall, reinforce, link, age, stats, consolidateDraft, upsertImpression, backfillEmbeds, collapseDuplicates, dormantList } from '../lib/mem.mjs';
import { relayer } from '../lib/layer.mjs';
import { snapshot, listSnapshots } from '../lib/backup.mjs';
import { setCloseness, addMeme, readBond, reviseImpression, impressionHistory } from '../lib/bond.mjs';
import { lightConsolidate } from '../lib/light.mjs';
import { recordTurn, recentTurns, trim } from '../lib/turns.mjs';
import { writeDigest, listDigests, digestDue, markDigestDone, writeSessionDigest } from '../lib/diary.mjs';
import { weightStats, bumpWeight, setWeight, enforceQuietFloor, archivedList, purgeArchived } from '../lib/weight.mjs';
import { addSpeak, recordFix, listSpeak, setSpeakEnabled, archiveSpeak, speakLine, speakLint } from '../lib/speak.mjs';

const argv = process.argv.slice(2);
const opt = { db: process.env.SELFMEM_DB || process.env.RING_DB || path.join(os.homedir(), '.dsh', 'ring', 'selfmem.db') };
const pos = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--db') opt.db = argv[++i];
  else if (a === '--layer') opt.layer = argv[++i];
  else if (a === '--title') opt.title = argv[++i];
  else if (a === '--text') opt.text = argv[++i];
  else if (a === '--gist') opt.gist = argv[++i];
  else if (a === '--source') opt.source = argv[++i];
  else if (a === '--importance') opt.importance = Number(argv[++i]);
  else if (a === '--scene') opt.scene = argv[++i];
  else if (a === '--what') opt.what = argv[++i];
  else if (a === '--thought') opt.thought = argv[++i];
  else if (a === '--verdict') opt.verdict = argv[++i];
  else if (a === '--subject') opt.subject = argv[++i];
  else if (a === '--judgment') opt.judgment = argv[++i];
  else if (a === '--kind') opt.kind = argv[++i];
  else if (a === '--why') opt.why = argv[++i];
  else if (a === '--limit') opt.limit = Number(argv[++i]);
  else if (a === '--dir') opt.dir = argv[++i];
  else if (a === '--keep') opt.keep = Number(argv[++i]);
  else if (a === '--min') opt.min = Number(argv[++i]);
  else if (a === '--day') opt.day = argv[++i];
  else if (a === '--session') opt.session = argv[++i];
  else if (a === '--role') opt.role = argv[++i];
  else if (a === '--level') opt.level = argv[++i];
  else if (a === '--days') opt.days = Number(argv[++i]);
  else if (a === '--said') opt.said = argv[++i];
  else if (a === '--fix') opt.fix = argv[++i];
  else if (a === '--priority') opt.priority = Number(argv[++i]);
  else if (a === '--force') opt.force = true;
  else if (a === '--apply') opt.apply = true;
  else pos.push(a);
}
const cmd = pos.shift() ?? 'stats';
const conn = openDb(opt.db);
const out = (v) => console.log(JSON.stringify(v, null, 2));
const day = new Date().toISOString().slice(0, 10);

switch (cmd) {
  case 'add': {
    const id = remember(conn, {
      layer: opt.layer,
      title: opt.title ?? opt.text?.slice(0, 24) ?? '未命名',
      text: opt.text ?? '',
      gist: opt.gist,
      source: opt.source ?? 'self',
      importance: opt.importance ?? 0.5,
      episode: opt.what ? { day, scene: opt.scene, what: opt.what, thought: opt.thought, verdict: opt.verdict } : null,
    });
    out({ added: id });
    break;
  }
  case 'recall': {
    const q = pos.join(' ') || opt.text || '';
    const hits = await recall(conn, q, { limit: opt.limit ?? 8 });
    for (const h of hits) reinforce(conn, h.id);
    out({ query: q, hits: hits.map((h) => ({ id: h.id, layer: h.layer, title: h.title, text: h.text, score: h.score, keep: h.keep })) });
    break;
  }
  case 'embed': {
    let total = 0;
    for (;;) {
      const n = await backfillEmbeds(conn, { batch: opt.batch ?? 20 });
      total += n;
      if (!n || n < (opt.batch ?? 20)) break;
    }
    out({ embedded: total, ...stats(conn) });
    break;
  }
  case 'link': {
    out(link(conn, Number(pos[0]), Number(pos[1]), {}));
    break;
  }
  case 'impression': {
    out({ id: upsertImpression(conn, { subject: opt.subject, kind: opt.kind ?? 'impression', judgment: opt.judgment ?? '' }) });
    break;
  }
  case 'age': {
    out(age(conn, {}));
    break;
  }
  case 'relayer': {
    out(relayer(conn, { apply: opt.apply, min: opt.min ?? 1.0 }));
    break;
  }
  case 'dedupe': {
    out(collapseDuplicates(conn, { apply: opt.apply, minGroup: opt.minGroup ?? 2 }));
    break;
  }
  case 'backup': {
    const dir = opt.dir ?? path.join(path.dirname(opt.db), 'backup');
    const r = snapshot(conn, { dir, day: opt.day ?? day, keep: opt.keep ?? 14, force: opt.force === true });
    out({ ...r, snapshots: listSnapshots(dir).map((s) => ({ day: s.day, kb: Math.round(s.size / 1024) })) });
    break;
  }
  case 'consolidate': {
    const d = consolidateDraft(conn, day);
    out({ day: d.day, episodes: d.episodes.length, fresh: d.fresh.length, impressions: d.impressions.length, prompt: d.prompt });
    break;
  }
  case 'stats':
  default:
    out({ db: opt.db, ...stats(conn) });
    break;
  case 'dormant': {
    out(dormantList(conn, { limit: opt.limit ?? 20 }));
    break;
  }
  case 'light': {
    out(lightConsolidate(conn, { apply: opt.apply !== false, promoteAt: opt.min ?? 3 }));
    break;
  }
  case 'bond': {
    const what = pos[0] ?? 'get';
    if (what === 'closeness') out(setCloseness(conn, opt.text ?? pos.slice(1).join(' ')));
    else if (what === 'meme') out(addMeme(conn, opt.text ?? pos.slice(1).join(' ')));
    else if (what === 'revise') {
      out(reviseImpression(conn, { subject: opt.subject ?? 'TA', kind: opt.kind ?? 'impression', judgment: opt.judgment ?? opt.text, why: opt.why }));
    } else if (what === 'history') out(impressionHistory(conn, opt.subject ?? 'TA', opt.kind ?? 'impression'));
    else out(readBond(conn));
    break;
  }
  case 'turn': {
    const what = pos[0] ?? 'list';
    if (what === 'add') out({ id: recordTurn(conn, { session_id: opt.session ?? null, role: opt.role ?? 'user', text: opt.text ?? pos.slice(1).join(' ') }) });
    else if (what === 'trim') out(trim(conn));
    else out(recentTurns(conn, { session_id: opt.session ?? null, limit: opt.limit ?? 6 }));
    break;
  }
  case 'diary': {
    const what = pos[0] ?? 'list';
    if (what === 'due') out(digestDue(conn));
    else if (what === 'write') {
      const level = opt.level ?? pos[1] ?? 'session';
      const d = level === 'session' ? writeSessionDigest(conn, { session_id: opt.session ?? null, apply: opt.apply !== false }) : writeDigest(conn, { level, apply: opt.apply !== false });
      if (opt.apply !== false && level !== 'session') markDigestDone(conn, level);
      out(d);
    } else out(listDigests(conn, { level: opt.level ?? null, limit: opt.limit ?? 10 }));
    break;
  }
  case 'weight': {
    const what = pos[0] ?? 'stats';
    if (what === 'up') out(bumpWeight(conn, Number(pos[1]), +1));
    else if (what === 'down') out(bumpWeight(conn, Number(pos[1]), -1));
    else if (what === 'set') out(setWeight(conn, Number(pos[1]), Number(pos[2])));
    else if (what === 'floor') out(enforceQuietFloor(conn));
    else out(weightStats(conn));
    break;
  }
  case 'purge': {
    out(purgeArchived(conn, { days: opt.days ?? 7, apply: opt.apply === true, limit: opt.limit ?? 200 }));
    break;
  }
  case 'speak': {
    const what = pos[0] ?? 'list';
    if (what === 'add') out(addSpeak(conn, { kind: opt.kind ?? 'voice', text: opt.text ?? pos.slice(1).join(' '), why: opt.why, priority: opt.priority }));
    else if (what === 'fix') out(recordFix(conn, { said: opt.said, fix: opt.fix ?? opt.text ?? pos.slice(1).join(' '), why: opt.why, priority: opt.priority }));
    else if (what === 'on') out(setSpeakEnabled(conn, Number(pos[1]), true));
    else if (what === 'off') out(setSpeakEnabled(conn, Number(pos[1]), false));
    else if (what === 'remove') out(archiveSpeak(conn, Number(pos[1])));
    else if (what === 'line') out(speakLine(conn));
    else if (what === 'lint') out(speakLint(opt.text ?? pos.slice(1).join(' ')));
    else out(listSpeak(conn, { kind: opt.kind }));
    break;
  }
}
conn.db.close();
