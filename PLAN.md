# 补齐计划（按《交付：行业级 Harness Agent 搭建手册》）

> 依据：七点判定体检结果。第 4 点（硬权限）按用户要求**跳过**，不建审批闸门。
> 纪律：一次只做一阶段，验收通过再进下一阶段；每个阶段独立可回滚。
> 不做项见文末「明确不做」，避免过度设计。

---

## 现状体检结论

| # | 判定点 | 初始 | 现在 | 缺口 |
|---|---|---|---|---|
| 1 | 自主取上下文 | 通过 | 通过 | — |
| 2 | 工具结构化 | 部分 | **通过** | 阶段 6：分级 / 参数清洗 / 结构化错误 / 写类限额 |
| 3 | 验证有机制 | 部分 | **通过** | 阶段 5 评测集（基线回归 20/20 + 端到端通道） |
| 4 | 硬权限 | 跳过（用户指定） | 跳过 | — |
| 5 | 长任务持久化恢复 | 不通过 | **通过** | 阶段 1 checkpoint |
| 6 | 失败可记录可恢复 | 部分 | **通过** | 阶段 2 故障表 + 阶段 4 run 回放 |
| 7 | 模型无关 | 通过 | 通过 | — |

---

## 阶段 1：Checkpoint —— 会话可恢复

**目标**：断流 / 重启后能接着跑，已算出的工具结果不重算。

**现状**：`runAgent` 的 `history` 全在内存，`data/` 下无会话文件；进程一停全丢。

**改动**
1. 新增 `server/threadStore.js`
   - `append(threadId, evt)`：追加一行 JSONL 到 `data/threads/{threadId}.jsonl`
   - `load(threadId)`：读出全部事件
   - `rebuild(events)` → `{ history, round, status, lastCalc }`：重放成 messages
   - `prune(days)`：过期归档
   - 环境变量 `THREAD_DIR` 供单测隔离
2. `server/index.js`
   - `/api/chat` 接受 `threadId` / `resume`；无则生成 `th_xxxx`
   - SSE 首帧 `meta` 下发 `{ threadId, resumed }`
   - `runAgent` 内四个写入点：`user`（进入时）、`assistant_tool_call`（**调工具之前**）、`tool_result`（工具返回后）、`final` / `error`
   - 写盘一律 `try/catch`，磁盘异常不得阻断主流程
3. `.gitignore` 增加 `data/threads/`

**事件格式**
```
{"t":"user","ts":...,"text":"..."}
{"t":"assistant_tool_call","round":0,"calls":[{id,name,arguments}]}
{"t":"tool_result","round":0,"id":"call_a","result":{...精简投影...}}
{"t":"final","round":1,"content":"..."}
{"t":"done","ts":...} | {"t":"error","round":1,"status":502,"message":"..."} | {"t":"aborted","round":1}
```

**边界处理**
- 有 `assistant_tool_call` 无对应 `tool_result`：视为工具未完成，允许重调（现有工具参数缓存使成本≈0）
- 已有 `done`：不允许 resume，返回新 thread
- `error`/`aborted` 且无 `done`：允许 resume，从 `error.round` 继续

**验收**
- [x] 流式中途杀进程，带 `threadId` 重新请求能出答案（实测：`aborted#1` → resume → `final` + `done`）
- [x] 恢复后 `calcSalary` 调用次数不增加（实测：掐断前 1 次，续跑后仍 1 次）
- [x] 无 `threadId` 时行为与现状完全一致（`meta.resumed=false`，链路不变）
- [x] 单测 7 例：追加/重放/未完成工具/已完成拒绝 resume/目录隔离/损坏行容错/路径穿越
- [x] 已完成会话请求续跑 → 友好提示「该会话已完成，无需续跑」而非 400 报错

**已完成**（`server/threadStore.js` + `server/index.js` + `web/app.js` + `tests/threads.test.js`）
- 前端：`meta` 事件记住 `threadId`（sessionStorage），出错时出现「继续上次回答」按钮
- 已知限制：续跑轮的编号从 0 重新计，JSONL 里会出现重复 round 号（不影响重放）

---

## 阶段 2：故障表兜底

**目标**：每类已知故障都有中间件，用户看到中文提示而不是堆栈原文。

**现状**：只有限流（429 冷却）一条；其它异常直接把 `terminated`、`socket hang up` 之类抛给前端。

| # | 故障 | 触发条件 | 动作 | 用户可见 |
|---|---|---|---|---|
| 1 | 上游 429 | `status===429` | 全局冷却 + 换目标 | 「模型繁忙，已切换线路（第 N 次）」 |
| 2 | 上游断流 | 流已开始后读失败 | 不重试（防半截答案），落 `error` | 「回答中断，可点继续」 |
| 3 | 工具抛错 | `dispatch` throw | 转 `{error}` 回灌模型，最多 2 次 | 「参数有误，正在调整」 |
| 4 | 参数非法 | 解析/校验失败 | 结构化错误含「哪个参数/期望/怎么改」 | 同上 |
| 5 | 超轮数 | `round===MAX_ROUNDS` | 收尾并提示精简 | 「已达到最大推理轮数」 |
| 6 | 导出失败 | 飞书/文件写失败 | 保留中间结果 | 「导出失败，但结果已在页面上」 |
| 7 | 磁盘写失败 | `threadStore.append` 异常 | 静默降级（仅日志） | 无感 |

**改动**：新增 `server/faults.js`（映射表 + `toUserText(err)`）；`index.js` 的 catch 统一过一遍；前端识别新 `event: error`。

**验收**
- [x] 7 类故障各有一条注入测试（`tests/faults.test.js` 8 例），断言文案不含技术栈原文
- [x] 每类都有对应中间件，无「仅记日志」的空实现
- [x] 技术原文只落 checkpoint（`error.message`），前端只拿人话 + `code` + `retryable`

**已完成**（`server/faults.js` + `server/index.js` 接线）
- 归类顺序：先按 `code`（MAX_ROUNDS / QUEUE_FULL），再按 status（429 / 401 / 400 / 499 / 504 / 5xx），最后 UNKNOWN
- 夹带中文但含技术原文（如「流式读取失败：terminated」）也会被替换，不外泄

---

## 阶段 3：不丢信息（摘要存档 + 大输出 offload）

**目标**：压缩与截断都不销毁原文。

**现状**
- `summarize.js` 就地压掉旧消息，原文不留
- `context.projectTool` 超长直接截断并标 `truncated: true`，信息永久丢失

**改动**
1. 摘要前 dump：`data/archives/{threadId}.json`
2. 新增 `data/offload/{hash}.json`；超阈值（默认 20K token / 60K 字符）落盘，上下文只留「路径 + 前 300 字 + 总长度」
3. 新增只读工具 `readOffload({path, offset, limit})`，分片回读

**验收**
- [x] 压缩后原文可检索到（`archive.save/list/read`，与压缩同一次调用触发）
- [x] 大输出场景下 prompt 体积下降，且模型能回读完整内容（`offloaded:true` + `readOffload(id)` 分片）
- [x] offload 文件有清理策略（`prune(days)`，默认 3 天；存档默认 30 天）
- [x] 写盘失败自动退化回截断，不阻断主流程

**已完成**（`server/offload.js` + `server/archive.js` + `server/tools/readOffload.js`）
- 卸载 id 用内容哈希，同内容只存一份；只接受 `of_xxxxxxxxxxxxxxxx`，不接受路径
- `readOffload` 默认 4000 字/次，上限 20000，返回 `next` 供翻页
- `summarize.js` 新增 `onDrop` 钩子：摘要前触发存档，摘要失败也能追原文

---

## 阶段 4：run_id 事件关联与回放

**目标**：任一失败可凭一次对话定位到具体轮次与工具。

**现状**：`metrics.record` 只有耗时/token，串不起链路。

**改动**
- `runAgent` 生成 `runId`，写进 metrics、thread 事件、SSE `meta`
- 新增 `GET /api/runs/:runId` → 合并 thread 事件 + 指标，返回可回放结构

**验收**
- [x] 一次失败能按 `runId` 拿到「第几轮、哪个工具、什么参数、什么错误」（实测 `/api/runs/:runId` 返回完整事件序列）
- [x] 指标与事件能按 `runId` 对齐（`metrics.get(runId)` 与 SSE `meta.runId` 同值）

**已完成**（`metrics.get` + `threadStore.indexRun/findRun` + `GET /api/runs/:runId`）
- `meta` 同时下发 `threadId` 与 `runId`；run 索引上限 500 条，过期自动淘汰
- 回放结构：`{ runId, threadId, metrics, status, round, events }`；不存在返回 404

---

## 阶段 5：评测集

**目标**：非确定性输出有正确率回归门槛。

**做法**
- `eval/cases.json`：20 条固定任务，覆盖 5 个计算工具（测算 12 / 试用期 2 / 年终奖 2 / 加班 2 / 经济补偿 2），含「按最低基数/实际工资/指定公积金比例/专项附加扣除」与 `cn530100` 这类真源 key
- `scripts/eval.js`：
  - 默认 **基线回归**：直接跑工具，比对「结果里所有数字的升序数组」，容差 0.02；不花上游调用，可进 CI
  - `--update`：口径升级后重算基线，输出变化条数，改完人工核对
  - `--live`：走真实 Agent，断言「是否调对工具 + 关键参数是否一致 + 有无反问/报错」，默认门槛 80%
- `tests/eval.test.js`：保证闸门本身没坏（漂移必被抓、用例齐备、20 条都能算出结果）

**验收**
- [x] 有基线通过率，改动后能对比（基线回归 20/20；`--update` 会打印变化条数）
- [x] 不依赖人工肉眼判分（数值数组比对 + 参数逐字段比对）
- [x] 通过率高/低于门槛时退出码区分（0 / 1），可直接当回归闸门

---

## 阶段 6：工具结构化补完（七点第 2 点）

**目标**：工具分级、参数清洗、结构化错误、写类限额四件补齐，把第 2 点从「部分」推到「通过」。

**改动**（`server/tools/index.js`）
1. `LEVELS`：11 个工具全部标注 `readonly / write-local / write-external`；**漏标 dispatch 直接返回 `NO_LEVEL`**，不静默放行
2. `sanitize()`：只对路径语义参数生效，拦绝对路径、`..` 穿越、`.env/.git/密钥目录`，普通文本参数不误伤
3. 结构化错误统一形状 `{ error, code, param, expected, got, hint }`：`BAD_ARG / NO_LEVEL / TOOL_LIMIT / BAD_CITY`
4. `WRITE_LIMIT`：`exportToFeishu` 3 次、`exportReport` 5 次，每次提问由 `beginRun()` 重置；超限返回 `TOOL_LIMIT` 并提示直接用已有结果
5. 未知城市不再让模型原地试错：直接给「真源 key 样例 + 先用 lookupParams 查」的下一步

**顺带修掉评测暴露的两个真 bug**
- `llm.js`：预算不足时原来 `throw` 掉整条降级链 → 改成 `break` 换下一个目标；总预算 90s → 150s
- `index.js`：空回答守卫——本该调工具的一轮若只吐了几字（实测「\n我来」），首轮重试一次，再不行抛 `EMPTY_ANSWER`（可续跑）

**验收**
- [x] 分级完备：单测断言「每个工具都有合法级别、无多余条目」
- [x] 三类坏路径全拦截且返回结构化错误（绝对路径 / `..` / 敏感目录）
- [x] 未标注级别、超写作次数、未知城市都有明确 `code` + `hint`
- [x] 单测 156/156；基线回归 20/20；端到端 20 条逐条复测通过



## 阶段 7：验证补完（数字核对 + 统一入口）

**目标**：补上「答案本身是否可信」这一环——工具算对了、正文写错了，也要能发现。

**改动**
1. `server/verify.js`：从正文抽金额（支持千分位、`¥`、`万`），与「工具结果 + 工具入参」的数字集合比对
   - 容差：普通金额 0.5%，`万` 表述 3%（容忍「约 2.07 万」）
   - 年份（1900–2100）不当作金额，避免「2026 年」误报
   - 只在有工具结果时启用
2. `server/index.js`：`final` 前拦截——不一致则发 `verify` 事件并追加修正提示重写该轮（一次）；仍不一致则放行但标 `warn`
3. `scripts/check.js`：一条命令跑完「单测 + 基线回归（+ `--live`）」，任一步失败返回非 0
4. `web/app.js`：渲染 `verify` 事件（通过 / 重写 / 仍有偏差）

**验收**
- [x] 正文写错金额必被抓（单测：`20352.59` vs `20652.59`）
- [x] 不误报：四舍五入、千分位、`约 2.07 万`、用户给的月薪、年份
- [x] 无工具结果时跳过核对
- [x] 实测：真实问答 checkpoint 出现 `{"t":"verify","round":1,"ok":true,"checked":6}`
- [x] `node scripts/check.js` 一条命令全绿

---

## 明确不做

| 项 | 原因 |
|---|---|
| 审批闸门（第 4 点） | 用户指定跳过 |
| 多租户 / 配额 / 成本归集 | 单机自用 |
| MongoDB / Redis / LangGraph | 与零依赖硬约束冲突 |
| 分布式锁 / Worker 分离 | 无多机并发场景 |
| 子智能体工厂 / YAML 装配 | 无多角色协作需求 |
| 沙箱容器 | 本地单机，工具本身不执行不可信代码 |

---

## 执行顺序

1. 阶段 1 checkpoint → 单测 → 实测断流恢复 ✅
2. 阶段 2 故障表 → 注入测试 ✅
3. 阶段 3 offload + 存档 ✅
4. 阶段 4 run_id ✅
5. 阶段 5 评测集 ✅
6. 阶段 6 工具结构化补完 ✅
7. 阶段 7 验证补完（数字核对 + check.js）✅

**回归命令**
```
node scripts/check.js        # 一条命令：单测 + 数值基线回归
node scripts/check.js --live # 再叠加 20 条端到端正确率
```
