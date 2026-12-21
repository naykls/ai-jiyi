# 更新历史

> 版本号在 `package.json`。这份从开源版开始记；之前是内部版本（0.1–0.42），没发布过。

## 0.44.0 — 2026-12-21

### 情绪来由账
- 新 `lib/mood.mjs`：`mood_log` 账本——每拨一下心情都记「因为哪句、往哪边、多少、多久散、朝谁」。`ttlFor` 分档：真夸/暖 2.5h、哄/逗 1.5h、真说/反讽 8h、往下（被戳）10h、惦记 18h、想起旧事 3h、默认 6h。
- `lib/selfstate.mjs`：`readState` 的 mood 从账本算；`bump(conn, delta, now, meta)` 拨了 mood 就落账；`setState` 不再清历史，补一条 `source='set'` 的调整条。
- `lib/react.mjs` / `lib/heart.mjs` / `lib/mem.mjs`：评价层、feel、想起旧事都会带上来由落账。
- `lib/db.mjs`：新表 `mood_log` + 索引；升级时把旧的 `self_mood` 记成第一笔（`legacy`），心情不因升级归零。
- `index.js`：`selfmem_state` 加 `hit`（把词表接不住的那一下自己记成来由）、`log`（看最近的情绪来由）；注入加一行「情绪来由」。

### 冲动层：只敲钟，话由模型自己说
- `lib/impulse.mjs`：新增 `bellCandidate` / `bellPrompt` / `inBellQuiet` / `BELL_MIN_GAP_MS`（1 小时）/ `BELL_DAILY_MAX`（6 次/天）。旧的 `liveImpulse`（本机模型代笔 + 直发 QQ）保留导出，但不再进定时器。
- `index.js` 冲动 tick：挑一个「想找他」的由头 → `schedule.create` 60 秒后回本会话起 `[冲动]` 回合；说不说、说什么，由这一轮的模型自己定（不想说就只回「（这轮没开口）」）。
- 顺手修：待修本 / 心愿本两个 tick 的夜间门写反（`hour < 9 || hour >= 2` 恒真，从没跑过）→ 改成 `hour >= 2 && hour < 9`。

### 测试
- 新 `bin/test-mood.mjs`（49 条断言）；全量 `--test bin/test-*.mjs` 49 项全过。

## 0.43.0 — 2026-12-21

第一个公开版。

- 清掉个人数据与个人脚本（原 `bin/blind-eval.mjs`、`bin/backup-src.mjs` 及几个只对旧数据有效的测试），所有硬编码路径改走配置 / 环境变量。
- 新增 `lib/who.mjs`：`userName`、`aiName` 可配，注入第一列和文案里不再写死名字。
- 库默认放 `~/.dsh/ring/selfmem.db`；日志、备份、疑点文件跟着库走。
- 语义检索（bge-small-zh）、每晚整理模型、QQ 回传、自主「出门」全部变成可选：没配就退回关键词 / 手动 / 不发。
- 测试改成临时库（`bin/_tmpdb.mjs`），48 项全过。
- 去掉个人的默认规矩和说话方式，换成中性的头几条；怎么改写在 `MANUAL.md`。
- README 重写：装法、配置、环境变量、星图、目录。

## 之前（没发布）

0.1–0.42：记忆本体（神经元 + 隧道）、状态 / 情绪 / 冲动、每晚整理与待审、手册 / 说话 / 待修 / 心愿 / 待续 / 看法 / 关系 / 故事 / 校准 / 自省、星图、盲测题集、注入次序重排。细节不在公开仓库里。
