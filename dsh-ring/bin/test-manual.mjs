// 规则手册 · 冒烟测试
import { openDb } from '../lib/db.mjs';
import { tmpDb } from './_tmpdb.mjs';
import { seedManual, addRule, listRules, archiveRule, setRuleEnabled, manualLine, SEED_RULES } from '../lib/manual.mjs';

const file = process.argv[2] || tmpDb('test-manual');
const conn = openDb(file);

// 1. 开库自动播种，五条都在，按 priority 从高到低
const rules = listRules(conn);
console.log('种子:', rules.map((r) => `#${r.id}[${r.priority}]${r.topic}`).join(' '));
if (rules.length !== SEED_RULES.length) throw new Error(`种子数不对: ${rules.length}`);
if (rules[0].topic !== '他' || rules[0].priority !== 10) throw new Error('最高优先级的「他」没排第一');
if (seedManual(conn) !== 0) throw new Error('再播种不该再插');

// 2. 注入行：在预算内、以「- 手册：」开头、且带最高优先级那条
const line = manualLine(conn, { budget: 130 });
console.log('注入行:', line);
if (!line.startsWith('- 手册：')) throw new Error('注入行开头不对');
if (!line.includes('要记得他这个人')) throw new Error('注入行没带最高优先级那条');

// 3. 加一条 + 同题同句去重
const add = addRule(conn, { topic: '测试', rule: '写代码前先看 README', priority: 11 });
console.log('加:', JSON.stringify(add));
if (!add.ok) throw new Error('加失败');
const dup = addRule(conn, { topic: '测试', rule: '写代码前先看 README', priority: 11 });
if (dup.ok) throw new Error('同题同句不该再加');
const after = manualLine(conn, { budget: 200 });
if (!after.includes('写代码前先看 README')) throw new Error('新规则没进注入行（priority 最高）');

// 4. 关一条 → 注入行里消失；归档一条 → list 里消失
const off = setRuleEnabled(conn, add.id, false);
if (!off) throw new Error('关失败');
if (manualLine(conn, { budget: 200 }).includes('写代码前先看 README')) throw new Error('关了还注入');
const arch = archiveRule(conn, add.id);
if (!arch) throw new Error('归档失败');
if (listRules(conn).some((r) => r.id === add.id)) throw new Error('归档后 list 还看得到');

console.log('OK 规则手册测试通过');
conn.db.close();
