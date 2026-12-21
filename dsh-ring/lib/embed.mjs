// dsh-ring · 语义向量（可选：本机 bge-small-zh-v1.5 服务；没配就退回纯词面检索）
// 服务不常在：每次调用先探活，不通就拉起 Python 进程，最多等 90 秒；仍不通就返回 null，调用方退回纯词面。
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';

const URL_BASE = process.env.SELFMEM_EMBED_URL || 'http://127.0.0.1:8098';
const PORT = Number(process.env.SELFMEM_EMBED_PORT || 8098);
const SCRIPT = process.env.SELFMEM_EMBED_SCRIPT || '';
const MODEL_DIR = process.env.SELFMEM_EMBED_MODEL || '';

// 用 pythonw.exe：它是 GUI 子系统的解释器，起服务时不会闪一个黑窗口。
// （用 python.exe 起会带出一个控制台窗口。）
function pickPython() {
  if (process.env.SELFMEM_EMBED_PYTHON) return process.env.SELFMEM_EMBED_PYTHON;
  return ''; // 没配就不起，只用词面检索
}
const PYTHON = pickPython();

// 服务自己写的进程号，用来判断「已经有一个实例在加载了」
const PID_FILE = join(dirname(SCRIPT), 'embed.pid');

function alivePidFromFile() {
  try {
    const pid = Number(readFileSync(PID_FILE, 'utf8').trim());
    if (!Number.isInteger(pid) || pid <= 0) return null;
    process.kill(pid, 0);          // 只为探活，不发信号
    return pid;
  } catch {
    return null;
  }
}

let starting = null;
let lastFailAt = 0;

export const embedDisabled = () => process.env.SELFMEM_EMBED === '0';

async function ping(timeoutMs = 800) {
  try {
    const r = await fetch(`${URL_BASE}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return null;
    const j = await r.json();
    return j?.ok ? j : null;
  } catch {
    return null;
  }
}

/** 确保服务在跑；成功返回 health，失败 null。 */
export async function ensureServer(opt = {}) {
  if (embedDisabled()) return null;
  const alive = await ping();
  if (alive) return alive;
  if (Date.now() - lastFailAt < 30_000) return null;
  if (!PYTHON || !SCRIPT || !existsSync(SCRIPT)) {
    lastFailAt = Date.now();
    return null;
  }
  if (!starting) {
    starting = (async () => {
      // 别重复拉起：已有进程在加载（pid 文件里的进程还活着）就只等它，不再 spawn
      if (!alivePidFromFile()) {
        try {
          const child = spawn(PYTHON, [SCRIPT], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
            env: { ...process.env, SELFMEM_EMBED_MODEL: MODEL_DIR, SELFMEM_EMBED_PORT: String(PORT) },
          });
          child.unref();
        } catch { /* 起不来就走失败分支 */ }
      }
      const until = Date.now() + (opt.waitMs ?? 90_000);
      while (Date.now() < until) {
        await new Promise((r) => setTimeout(r, 1200));
        const ok = await ping(1200);
        if (ok) return ok;
      }
      return null;
    })().finally(() => { starting = null; });
  }
  const ok = await starting;
  if (!ok) lastFailAt = Date.now();
  return ok;
}

/** 批量取向量；失败返回 null。kind: doc|query */
export async function embed(texts, kind = 'doc', opt = {}) {
  const list = (Array.isArray(texts) ? texts : [texts]).map((t) => String(t ?? '').trim()).filter(Boolean);
  if (!list.length) return [];
  const health = await ensureServer(opt);
  if (!health) return null;
  try {
    const r = await fetch(`${URL_BASE}/embed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ texts: list, kind }),
      signal: AbortSignal.timeout(opt.timeoutMs ?? 30_000),
    });
    if (!r.ok) return null;
    const j = await r.json();
    return Array.isArray(j?.vectors) ? j.vectors : null;
  } catch {
    return null;
  }
}

/** 单条向量（给写入用，失败 null）。 */
export async function embedOne(text, kind = 'doc') {
  const v = await embed([text], kind);
  return v?.[0] ?? null;
}

export function toBlob(vec) {
  return Buffer.from(Float32Array.from(vec).buffer);
}

export function fromBlob(buf) {
  if (!buf || !buf.length) return null;
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Float32Array(ab);
}

/** 余弦相似度（向量已在服务端归一化，点积即可，但这里仍按定义算，防止外部传入未归一化向量）。 */
export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / Math.sqrt(na * nb);
}
