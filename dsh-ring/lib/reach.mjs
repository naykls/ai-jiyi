// dsh-ring · 主动找他：把「想跟他说的话」发到 QQ（OneBot HTTP）。
// 默认关闭。要开，在环境变量里配三样（或只配 RING_QQ_CONFIG 指向 OneBot 的配置文件）：
//   RING_QQ_API    例如 http://127.0.0.1:3000/send_private_msg
//   RING_QQ_USER   你的 QQ 号
//   RING_QQ_TOKEN  OneBot 的 accessToken（没有就空着）
//   RING_QQ_CONFIG （可选）SnowLuma/OneBot 的 json 配置，用来读 accessToken
import { readFileSync } from 'node:fs';

const API = process.env.RING_QQ_API || '';
const OWNER = process.env.RING_QQ_USER || '';
const CONFIG = process.env.RING_QQ_CONFIG || '';

function token() {
  if (process.env.RING_QQ_TOKEN) return process.env.RING_QQ_TOKEN;
  try {
    const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
    return cfg?.networks?.httpServers?.[0]?.accessToken ?? '';
  } catch {
    return '';
  }
}

/** 发一条 QQ 私聊文本；没配置就返回 { ok:false, error:'not configured' }，永不抛。 */
export async function sendToAznu(text) {
  if (!API || !OWNER) return { ok: false, error: 'not configured' };
  const body = JSON.stringify({ user_id: OWNER, message: [{ type: 'text', data: { text: String(text ?? '') } }] });
  try {
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` },
      body,
    });
    const raw = await res.text();
    return { ok: res.ok, status: res.status, raw: raw.slice(0, 200) };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}
