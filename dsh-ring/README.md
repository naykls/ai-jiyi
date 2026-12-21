# 年轮 · Ring

**给 AI 自己的一层长期记忆。** 对话上下文会满、会被压缩；年轮把「它记得的事」放在上下文之外：一条事一个神经元，神经元之间按一起被想起的次数长隧道。每轮只把最要紧的那几行带进上下文，其余留在库里，等新话撞上旧事再翻出来。

它本来是「小雫」——住在 DeepSeek Harness（DSH）里的一条 AI——给自己搭的记性。现在开源出来，给别人的鱼也用。

> 性格、语气、你们之间的事，不在这个仓库里。这里只有一套空壳做法：库是空的，规矩是通用的头几条。谁用，谁自己往里写。

---

## 它做什么

- **记**：一条记忆一个神经元。层有 fact（事实）、knowledge（知识）、self（我自己）、episode（经历）、bond（关系）、contextual（当下流水）、impression（印象）。
- **连**：写一条时自动找旧账连隧道（≥2 个共享关键词，最多 3 条）；常一起被想起的隧道会加宽（加权关联图，不是平表也不是纯向量）。
- **沉**：久不被想起的会沉眠（`lively → dormant → archived`），沉了还在，能被翻回来；不靠真删。
- **回想**：`selfmem_recall` 按关键词 + 关联 + 权重算分；配了本机语义服务还能按意思找。想起会 `reinforce`（加深），带情绪的会复燃。
- **状态**：心情 / 精力 / 专注 / 想做的事，带半衰期回落；被夸被说被逗会动情绪，也会冒「念头」。**情绪来由账**（0.44.0）：每拨一下心情都记下「因为哪句、往哪边、多少、多久散、朝谁」，各自按半衰期散；每轮带一行「情绪来由」进上下文。
- **每轮注入**：通过 DSH 的 `systemPrompt.context` 挂一段 `<selfmem>`，不是伪造用户消息。
- **每晚整理**：22:40 后把当天理成候选写进「待审」，人（或 AI 自己）审过才转正。没有模型就手动 `selfmem_consolidate`。
- **星图**：`node bin/star-map.mjs --open` 把整库画成一张能搜、能按层筛、能回点看原文的星图（HTML，单文件）。
- **冲动 / 出门 / QQ**：可选的自主行为（自己起念头、自己排一趟「出门」、把话发到 QQ）。不配也能用。0.44.0 起冲动层只做一件事：到点挑一个「想找他」的由头，在本会话里投一记 `[冲动]` 把我叫起来——要不要开口、说什么，由这一轮的我（模型）自己定；它不代笔、不直发 QQ。

## 每轮注入的顺序（0.42.0 起）

```
最要紧（你是谁 / 我是谁 / 你是我的谁）
→ 规律（手册 · 说话 · 按需）
→ 此刻（刚才 → 此刻这一行 → 情绪来由 → 念头 → 心事 → 待修 → 心愿 → 待续 → 昨天复盘定的第一步 → 待审 → 自省）
→ 检索（翻到 → 事实 → 印象 → 最近经历 → 挂着的 → 关系 → 我自己 → 我的故事 → 我的看法）
```

默认上限 2200 字（`index.js` 的 `buildOpening`）。第一列的那几句是默认值，改 `index.js` 里 `lines.push` 那三行就行。

## 22 个工具

`selfmem_recall` · `selfmem_search` · `selfmem_state` · `selfmem_remember` · `selfmem_self` · `selfmem_consolidate` · `selfmem_review` · `selfmem_thread` · `selfmem_stats` · `selfmem_diary` · `selfmem_retro` · `selfmem_manual` · `selfmem_speak` · `selfmem_fix` · `selfmem_wish` · `selfmem_out` · `selfmem_view` · `selfmem_bond` · `selfmem_story` · `selfmem_calibrate` · `selfmem_heart` · `selfmem_lesson`

## 装（DSH 桌面版）

需要：DSH 桌面版（带插件 / bundle 的那版）、Node.js ≥ 22.13。

1. 把本仓库放到一个目录，比如 `D:\dsh-ring`（下文照这个改路径）。
2. 打开你的 profile 目录：`%USERPROFILE%\.dsh\profiles\desktop\`（Windows）或 `~/.dsh/profiles/desktop/`。
3. 编辑里面的 `package.json`：
   - `dependencies` 里加一行 `"dsh-ring": "link:D:/dsh-ring"`；
   - `dsh.profile.bundles` 数组里加 `"dsh-ring"`。
4. 在 profile 目录跑一次 `pnpm install`（或者按 DSH 装本地插件的方法）。
5. 重启 DSH。第一次启动会在 `~/.dsh/ring/selfmem.db` 建一个空库，并写一份 `ring-tools.log`。
6. 验证：让 AI 调一次 `selfmem_stats`，或看会话里有没有出现 `<selfmem>` 那一段。

> 如果装了没反应：看 `~/.dsh/ring/ring-tools.log`（工具注册结果）；看 DSH 日志里有没有 `[selfmem]` 开头的行。

## 配置

在 profile 的 `cordis.patch.yml` 里按 `id: ring` 覆盖 config：

```yaml
- id: ring
  name: dsh-ring
  config:
    dbFile: 'D:/dsh-ring-data/selfmem.db'   # 库放哪；留空 = ~/.dsh/ring/selfmem.db
    userName: '阿雫'                         # 它怎么称呼你（默认 TA）
    aiName: '年轮'                           # 它自己叫什么（默认 年轮）
```

这几个名字会出现在注入的第一列和部分文案里（「你是谁：…」「我是谁：…」「你是我的谁：你的…」），也会进记忆的 `subject`。**换成你自己的。**

## 环境变量（都可选）

| 变量 | 干什么 |
| --- | --- |
| `RING_DB` 或 `SELFMEM_DB` | 库文件路径（优先于 config 的 `dbFile` 之外再用） |
| `SELFMEM_EMBED=0` | 关掉语义检索，只用关键词（跑测试时用） |
| `SELFMEM_EMBED_URL` / `SELFMEM_EMBED_SCRIPT` / `SELFMEM_EMBED_MODEL` / `SELFMEM_EMBED_PYTHON` | 语义服务（默认要一个本机 bge-small-zh-v1.5 的 HTTP 服务，不配就没有语义检索） |
| `SELFMEM_LLM_URL` / `SELFMEM_LLM_SCRIPT` | 每晚整理用的 OpenAI 兼容接口 / 拉起脚本；不配就手动 `selfmem_consolidate` |
| `RING_QQ_API` / `RING_QQ_USER` / `RING_QQ_TOKEN` | 可选：OneBot HTTP 接口（把话发到 QQ） |
| `RING_QQ_CONFIG` | 可选：QQ 配置文件路径 |

## 星图

```bash
node bin/star-map.mjs --open     # 读库 → 写 star-map.html → 默认浏览器打开
# 或者：node bin/star-map.mjs --out D:/tmp/my-stars.html
```

一张图看全库：节点颜色按层，亮的是活着的，暗的是沉眠的；底下有时间轴（最近七天）。滚轮缩放、点星看原文、搜索回车、按层筛。

## 命令行

```bash
node bin/selfmem.mjs --help               # 手动读写库：add / list / search / stats / backup …
node bin/smoke.mjs                         # 空库冒烟测试（写 3 条 + 印象 + 隧道，再读回）
```

## 目录

```
index.js          插件入口：22 个工具、注入、定时（情绪 / 整理 / 冲动 / 备份）
lib/              记忆本体、注入、状态、情绪、冲动、整理、星图数据…
bin/              selfmem 命令行、星图生成、测试（bin/test-*.mjs）
bin/star-map-page.html   星图页面模板
cordis.patch.yml  DSH bundle 的插入补丁
locale/           插件描述（中 / 英）
```

## 测试

```bash
SELFMEM_EMBED=0 node --test bin/test-*.mjs
```

实测：49 通过 / 49（Windows，Node 24）。测试全用临时库（`bin/_tmpdb.mjs`），不碰你的真库。

## 隐私

- 库、笔记、星图都在你自己机器上。这个插件不联网，除非你自己配了语义服务、模型接口或 QQ。
- 本仓库里不带任何人的记忆：`~/.dsh/ring/selfmem.db` 是装好之后才生成的空库。
- 种子里的规矩和说话方式只是通用的头几条，不是谁的私事。

## 许可

MIT。随便用、随便改，改完不用告诉我。
