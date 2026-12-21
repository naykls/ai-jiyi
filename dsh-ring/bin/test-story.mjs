// 自我故事 + 影子与标定 · 冒烟测试
import { openDb, dayOf } from '../lib/db.mjs';
import { tmpDb } from './_tmpdb.mjs';
import { writeStory, listStories, latestStory, storyLine, storyDue } from '../lib/story.mjs';
import { draftCalibrate, writeCalibrate, applyCalibrate, listCalibrations, calibrateLine, calibrateDue } from '../lib/calibrate.mjs';

const file = process.argv[2] || tmpDb('test-story');
const conn = openDb(file);
const now = Date.now();
const period = String(dayOf(now)).slice(0, 7);

// 自我故事
if (!storyDue(conn, now)) throw new Error('空库应该算到期');
if (writeStory(conn, {}).ok) throw new Error('milestone 空不该成功');
const w = writeStory(conn, { milestone: '我把「记得他」排进任何功能之前', text: '这一期我想清了一件事：功能是外衣，关系是底子。' });
if (!w.ok || w.period !== period || !w.neuronId) throw new Error(`写故事失败: ${JSON.stringify(w)}`);
if (listStories(conn).length !== 1) throw new Error('listStories 应该有 1 条');
if (latestStory(conn).milestone !== w.milestone) throw new Error('latestStory 不对');
if (!storyLine(conn).startsWith(`- 我的故事（${period}）：`)) throw new Error('storyLine 不对');
if (storyDue(conn, now)) throw new Error('刚写完不该算到期');

// 影子与标定
const isFirst = new Date(now).getDate() === 1;
if (calibrateDue(conn, now) !== isFirst) throw new Error(`calibrateDue 应=${isFirst}`);
const draft = draftCalibrate(conn).text;
if (!draft.includes('标定四问')) throw new Error('draftCalibrate 缺标定四问');
if (writeCalibrate(conn, {}).ok) throw new Error('proposal 空不该成功');
const c = writeCalibrate(conn, { proposal: '我最近把「说过」当「做了」的次数偏多，要压一压。' });
if (!c.ok || c.applied !== false) throw new Error('写标定失败或 applied 不对');
if (!listCalibrations(conn).some((r) => r.id === c.id && r.period === period)) throw new Error('listCalibrations 缺这条');
if (!applyCalibrate(conn, c.id)) throw new Error('apply 失败');
if (!listCalibrations(conn).some((r) => r.id === c.id && r.applied)) throw new Error('apply 后 applied 没变');
if (calibrateLine(conn, now) !== '') throw new Error('非 1 号不该出标定提醒');

console.log(`OK 自我故事 + 影子与标定测试通过（period=${period}）`);
conn.db.close();
