# 架构说明

> 目标：换人接手能看懂「一次问答到底经过了哪些层、出问题先查哪」。
> 本项目是单进程 Node 服务，没有数据库、没有消息队列、没有容器。

## 1. 请求链路（一次问答）

```
浏览器 web/
  │  POST /api/chat  { messages, threadId? }
  ▼
server/index.js
  ├─ 入队 queue.js（AGENT_CONCURRENCY，队列上限 50；满了直接 503 QUEUE_FULL）
  ├─ 会话恢复：threadStore.load(threadId) → rebuild() 得到 round / 已完成的工具结果
  ├─ 上下文装配
  │    ├─ 稳定前缀 buildStaticPrompt(hintsText())   ← 只随代码变，可命中上游缓存
  │    └─ 动态尾部：滚动摘要 memo + 偏好 hint + 槽位 + 城市参数卡 +（未定城市时）城市表
  ├─ 循环 runAgent：最多 6 轮
  │    ├─ llm.chatWithFailover(targets, …)  ← 降级链 + 令牌桶 + 429 冷却
  │    ├─ 模型要么回正文（收敛为 final），要么回 tool_calls
  │    ├─ tools.dispatch(name, args)         ← 分级/限额/清洗/缓存
  │    ├─ verify.js 数字核对（回答里的数字与工具结果不一致 → 重试或告警）
  │    └─ 空回答兜底重试一次
  └─ finally：metrics.record()（最近 200 条，内存） + usage.append()（按天 JSONL，落盘）
  ▼
SSE 事件流回前端
```

前端只消费事件，不解析内部结构；断流后凭 `threadId` 重连可续跑。

## 2. 分层职责

| 层 | 模块 | 职责 |
|---|---|---|
| 接入 | `index.js`、`web/` | HTTP、SSE、静态资源、CORS、配置接口 |
| 调度 | `queue.js`、`rateLimit.js` | 并发队列；令牌桶（rps/burst）+ 在飞并发上限 + 429 指数冷却 |
| 推理 | `llm.js`、`providers.js` | 流式调用、工具调用解析、模型降级链、usage 累计 |
| 上下文 | `prompt.js`、`context.js`、`slots.js`、`summarize.js`、`offload.js` | 稳定前缀、滚动摘要、参数槽位、大输出卸载 |
| 工具 | `tools/*`、`verify.js` | 自动发现的工具目录、参数清洗、结果核对 |
| 数据 | `rag/*`、`data/cities` | 城市真源、参数索引、规则索引、结果清单、覆盖度统计 |
| 运行期兜底 | `faults.js`、`threadStore.js`、`health.js`、`tasks.js` | 故障表、checkpoint、启动自检、异步任务 |
| 观测 | `metrics.js`、`usage.js`、`/api/metrics`、`scripts/usage-report.js` | 内存最近 200 条 + 按天落盘 + 日报 |

## 3. 工具调用治理顺序（`tools.dispatch`）

命中顺序即拦截顺序，任何一步不通过都返回**结构化错误**（`error/code/param/expected/got/hint`），模型据此自我纠正：

1. 工具存在性（不存在 → 抛错，属编程错误）
2. 分级：`levelOf` 取不到级别 → `NO_LEVEL`（不静默放行）
3. 执行类闸门：`execute` 且 `SANDBOX_ENABLED !== '1'` → `TOOL_BLOCKED`
4. 写类限额：`exportReport 5 / exportToFeishu 3 / rememberPref 5`（每次提问重置）
5. 路径清洗：绝对路径 / `..` / `.env`·`.git`·密钥目录 → `BAD_ARG`
6. 数值兜底：负数或 NaN → `BAD_ARG`
7. 城市自愈：中文名/别名/长名 → 真源 key；仍不认识 → `BAD_CITY`
8. 缓存：只读计算类同参 10 分钟命中（`TOOL_CACHE_TTL_MS`）
9. 执行 `run(args)`

## 4. SSE 事件协议

| 事件 | 载荷 | 含义 |
|---|---|---|
| `meta` | `{threadId, runId, resumed}` | 会话标识，先于一切内容下发 |
| `queued` | `{position}` | 排队中 |
| `round` | `{r}` | 第 r 轮开始 |
| `thinking` / `delta` | `{r, t}` | 推理增量 / 正文增量 |
| `tool_start` | `{name, args}` | 工具开始（参数已清洗） |
| `tool_end` | `{name, result}` | 工具结束（可能含结构化错误） |
| `retry` | `{model, attempt, …}` | 降级重试 |
| `verify` | `{ok, mismatches, action}` | 数字核对结果 |
| `ask` | `{question, options}` | 需要用户选择（界面渲染按钮） |
| `final` | `{content, r}` | 该轮最终文本 |
| `done` | `{ok, rounds}` | 收尾（`ok:false` 时 `reason` 说明原因） |
| `error` | `{message, code, retryable, status}` | 已翻译成中文的失败 |

## 5. checkpoint 格式

`data/threads/<threadId>.jsonl`，一行一个事件，**只追加不改写**：

```json
{"ts":1765000000000,"t":"user","text":"深圳月薪22000…","runId":"run_xxx"}
{"ts":1765000000123,"t":"assistant_tool_call","round":0,"content":"","calls":[{"id":"call_1","name":"calcSalary","arguments":"{…}"}]}
{"ts":1765000000456,"t":"tool_result","round":0,"id":"call_1","result":{...}}
{"ts":1765000000789,"t":"verify","round":0,"ok":true,"checked":12}
{"ts":1765000000900,"t":"final","round":0,"content":"结论…"}
{"ts":1765000000911,"t":"done"}
```

- `threadStore.rebuild(events)` 还原 `{status, round}`，续跑时跳过已完成的工具调用（不重算、不重复导出）。
- `runId` 映射表（`threadStore.indexRun`）支持 `GET /api/runs/:runId` 回放：事件 + 指标 + 状态。
- 磁盘异常一律静默降级（返回 false），不阻断主流程。

## 6. 失败与兜底

| 场景 | 机制 | 用户看到 |
|---|---|---|
| 上游 429 | 令牌桶 + 并发闸 + 指数冷却，降级链换模型 | 「已自动切换线路，请稍等」 |
| 上游 5xx / 断流 | 故障表 `UPSTREAM_DOWN` + checkpoint 续跑 | 「可以点继续上次回答」 |
| 空回答 | 自动重试一次，仍空则 `EMPTY_ANSWER` | 同上 |
| 数字不一致 | `verify.js` 首次重试、二次告警 | 正文数字以工具结果为准 |
| 工具参数非法 | 结构化错误回灌模型，最多 6 轮 | 正常给出解释或反问 |
| 导出/批量慢 | `tasks.js` 入队，`taskId` 轮询；进程重启未完成任务标 `interrupted` | 「仍在进行，用 taskId 查」 |
| 数据损坏/Key 缺失 | `health.js` 启动自检不通过 → `exit 1` | 启动日志 + `/api/health` 503 |
| 误删数据 | `snapshot.js` / `restore.js`（sha256 校验，不一致整体拒绝） | 命令行 |

故障表共 10 条（`faults.js`）：`MAX_ROUNDS / QUEUE_FULL / EMPTY_ANSWER / RATE_LIMIT / AUTH / BAD_REQUEST / CANCEL / TIMEOUT / UPSTREAM_DOWN / UNKNOWN`，每条都有 `retryable` 标记。

## 7. 数据真源与派生

```
data/cities/<key>.json   ← 唯一权威口径（history 版本链，只追加）
        │  engineSync.apply() 启动覆盖
        ▼
vendor/xinsitong/engine.js  计算内核参数表
        │  rag/paramsIndex、cityStore、coverage
        ▼
prompt 城市参数卡 / lookupParams / 覆盖度统计
```

- 口径变更：同步抓取 → `sync/publish.js` 判定（幅度 >30% 或 tier A 进待审）→ `approve-city --key` 合入（`history` 追加 + `effectiveFrom` + `confidence=official`）→ 重建 registry 与数值基线。
- 数字基线：`eval/cases.json` 每条用例带 `baseline` 数值数组，`scripts/eval.js` 零漂移才算通过。

## 8. 评测与观测

| 通道 | 命令 | 判定 |
|---|---|---|
| 单测 | `node --test tests/`（217 例） | 全绿 |
| 基线回归 | `node scripts/eval.js` | 22 条带基线用例数值零漂移 |
| 端到端 | `node scripts/eval.js --live` | 工具与参数命中率 ≥ 80%，多轮/错误路径各有 ≥2 条 |
| 观测 | `/api/metrics`、`/api/queue`、`/api/health`、`scripts/usage-report.js` | 最近 200 条内存指标 + 按天落盘 |
