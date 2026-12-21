// 用假 ctx 试加载插件本体，提前抓运行期错误（不启 DSH）
import { apply, name } from '../index.js';
import { tmpDb } from './_tmpdb.mjs';

const logs = [];
let preStep = null;
let cleared = 0;
const ctx = {
  logger: { info: (m) => logs.push('INFO ' + m), warn: (m) => logs.push('WARN ' + m) },
  get: () => undefined, // 没有 tools 服务，工具注册会安静跳过
  on: (ev, fn) => { if (ev === 'agent/pre-step') preStep = fn; },
  effect: (fn) => { const c = fn(); if (typeof c === 'function') cleared++; return c; },
};
apply(ctx, { dbFile: tmpDb('plugin') });
await new Promise((r) => setTimeout(r, 800)); // 等动态 import 分支跑完

console.log('name =', name);
console.log(logs.join('\n') || '(没有日志)');

// 走一遍注入路径（createUserMessage 在这里拿不到，会走 catch）
if (preStep) {
  const decision = { kind: 'continue', messages: [] };
  const out = await preStep({}, async () => decision);
  console.log('pre-step 返回 kind =', out?.kind, '· messages =', out?.messages?.length ?? 0);
}
process.exit(0);
