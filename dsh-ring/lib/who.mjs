// dsh-ring · 名字
// 库里的称呼：默认是「TA / 年轮」，自己用可以在 cordis 配置里写 userName / aiName。
export const WHO = { user: 'TA', ai: '年轮' };
export function setWho({ user, ai } = {}) {
  if (user) WHO.user = String(user);
  if (ai) WHO.ai = String(ai);
  return WHO;
}
