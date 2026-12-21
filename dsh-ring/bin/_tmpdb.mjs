// 测试用临时库：每次跑各自一个文件，不碰真实数据。
import os from 'node:os';
import path from 'node:path';

export function tmpDb(name = 'ring') {
  return path.join(os.tmpdir(), `dsh-ring-test-${name}-${process.pid}-${Date.now()}.db`);
}
