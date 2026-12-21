# 年轮 · 怎么往里放你自己的东西

这份是给「装好之后想改」的人看的。库里实际生效的东西，一律以工具（`selfmem_manual list` / `selfmem_speak list` 等）读出来的为准。

## 手册（规矩）

- 放什么：做事要照着的规矩（边界、汇报口径、多步怎么做…）。一句话一条，越短越好。
- 怎么改：`selfmem_manual action=add topic=… rule=… priority=…`；关掉 `action=off id=…`；归档 `action=remove id=…`。
- 注入预算：400 字（`lib/manual.mjs` 的 `MANUAL_BUDGET`），按 priority 从高到低塞，塞不下的下次再说。全部条目在 `selfmem_manual list` 里看。
- 种子在 `lib/manual.mjs` 的 `SEED_RULES`。**那是给你改的**：换成你自己的规矩，别照抄。

## 说话（语气）

- 放什么：它怎么说话——句子长短、称呼、哪些腔不能有。
- 怎么改：`selfmem_speak action=list`；加一条 `action=add kind=voice text=…`；它纠正过你时 `action=fix said=… fix=…`。
- 预算：`lib/speak.mjs` 的 `SPEAK_BUDGET`（270 字，常驻 7 条；其余按需翻）。
- 种子在 `lib/speak.mjs` 的 `SEED_SPEAK`。

## 第一列（你是谁 / 我是谁 / 你是我的谁）

在 `index.js` 的 `buildOpening` 里：

```js
lines.push(`你是谁：${WHO.user}。`);
lines.push(`我是谁：${WHO.ai}。`);
lines.push(`你是我的谁：你的${WHO.ai}。`);
```

想加「我爱你」之类的，自己往这里写。**这一列不写行为规矩**——规矩归手册。

## 种子 / 首次启动

- 第一次打开库时，`apply()` 会检一遍空表，把 `SEED_RULES`、`SEED_SPEAK` 等播种进去。
- 想重来：停掉 DSH，删掉 `~/.dsh/ring/selfmem.db`（连同 `-wal`、`-shm`），再启动。

## 加新的一层 / 新工具

- 层名在 `lib/layer.mjs`；记忆本体在 `lib/mem.mjs`；工具注册在 `index.js`（搜 `name: 'selfmem_`）。
- 改完跑一遍：`SELFMEM_EMBED=0 node --test bin/test-*.mjs`，全过再重启。
- 动之前先备份库：`node bin/selfmem.mjs backup`。

## 别做的

- 别手改注入出来的那块 `<selfmem>` 文本本身——它是每轮现算的。
- 不要把私事写进种子里（种子是随仓库分发出去的）。
