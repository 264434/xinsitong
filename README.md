# 薪事通 Harness（可交付版）

把 offer 上的数字翻译成「真正到手多少钱」：五险一金、个税、年终奖、加班费、试用期、离职补偿，覆盖 337 个城市真源口径。
本项目是 **单机、单用户、不上线** 的交付形态：功能完整 + 权限闸门 + 可验收 + 兜底 + 可回放 + 加工具不改循环。

## 快速开始

```bash
# 1. 依赖（只有 express；零额外库）
npm install

# 2. 配置模型 Key：项目根目录建 .env
#    ZHIPU_API_KEY=你的智谱key
#    LLM_MODEL=glm-4.5-flash

# 3. 启动（启动即自检，数据/Key/磁盘不合格会直接退出）
node server/index.js
# 或者
npm start
```

打开 http://127.0.0.1:3000 。API Key 只留在本机进程，接口永不回传明文。

## 一条命令验证

```bash
node scripts/check.js          # 单元测试 + 数值基线回归（不花钱，约十几秒）
node scripts/check.js --live   # 再加 24 条端到端（真实模型调用，会消耗额度）
npm test                       # 只跑单测
```

退出码 0 = 全绿，可直接挂提交钩子。基线回归零漂移才是通过（容差 2%）。

## 目录结构

| 路径 | 作用 |
|---|---|
| `server/index.js` | HTTP 入口、SSE 事件、工具循环、checkpoint、用量落盘 |
| `server/prompt.js` | 稳定前缀（可命中上游缓存）+ 城市表按需注入 |
| `server/tools/` | 工具目录：**放一个文件就是一个工具**（自动发现 + 自动生成说明） |
| `server/llm.js` `providers.js` | 降级链、流式解析、usage 统计 |
| `server/queue.js` `rateLimit.js` | 并发队列 + 令牌桶 + 429 指数冷却 |
| `server/threadStore.js` `verify.js` `faults.js` | checkpoint 续跑、数字核对、故障表（中文文案） |
| `server/prefs.js` `tasks.js` `usage.js` `health.js` | 偏好、异步任务、用量、自检 |
| `server/rag/` | 城市真源、参数索引、规则索引、结果清单 |
| `data/cities/*.json` | **城市口径真源**（唯一权威，含 history 版本链） |
| `eval/cases.json` | 评测集：单轮 / 多轮（multi）/ 错误路径（bad），带数值基线 |
| `scripts/` | 评测、快照、还原、口径合入、用量日报、各类数据管道 |
| `tests/` | `node:test` 单测（217 例） |

## 关键约定（改东西前先看这几条）

1. **加工具不改代码**：在 `server/tools/` 新增一个导出 `{ schema, run, level }` 的文件即可被发现，工具说明从 `schema.function.description` 自动生成；漏写 `level` 会被 `dispatch` 结构化拒绝。
2. **静态前缀不许进动态内容**：`buildStaticPrompt()` 只随代码变化，城市表/槽位/偏好都拼在 system 尾部。含工具清单的静态前缀预算 1700 字（当前 1675）。
3. **限流三层**：令牌桶 `LLM_RPS=8 / LLM_BURST=12` → 上游并发 `LLM_MAX_CONCURRENCY=2`（实测 3 路就开始 1302）→ 429 指数冷却 5s 起、封顶 30s。
4. **工具分级**：`readonly / write-local / write-external / execute`（execute 必须有 `SANDBOX_ENABLED=1` 才放行）；路径参数禁止绝对路径与 `..`；写类工具有每轮上限。
5. **数字只信真源**：城市参数一律读 `data/cities`，计算内核启动时由 `engineSync` 覆盖；口径变更只追加 `history`，不覆盖历史版本。
6. **失败要对人话、能续跑**：技术异常统一进 `faults.js` 故障表；`data/threads/*.jsonl` 是 checkpoint，可凭 `runId` 回放。

## 常用命令

| 命令 | 用途 |
|---|---|
| `node scripts/eval.js` | 数值基线回归（工具直算） |
| `node scripts/eval.js --live --only=m01,m02` | 端到端指定用例 |
| `node scripts/eval.js --update` | 口径升级后重算基线（改完人工看差异） |
| `node scripts/snapshot.js` | `data/` 快照到 `data/backups/<时间戳>/`（带 sha256 清单，保留 5 份） |
| `node scripts/restore.js [--from <目录>] [--dry-run]` | 校验后还原，hash 不一致整体拒绝 |
| `node scripts/approve-city.js --list` | 看待审口径队列 |
| `node scripts/approve-city.js --key shenzhen --by 张三` | 合入待审变更并重建 registry 与基线 |
| `node scripts/usage-report.js --days 7` | 用量日报（调用数 / 429 / 平均耗时 / 成本） |
| `node scripts/validate-cities.js` | 城市真源校验 |

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `ZHIPU_API_KEY` / `LLM_API_KEY` | 空 | 模型 Key（必需） |
| `LLM_MODEL` | `glm-4.5-flash` | 主模型，降级链 glm-4.5-flash → glm-4-flash → glm-4.6 |
| `AGENT_CONCURRENCY` | 5 | 单进程问答并发 |
| `LLM_RPS` / `LLM_BURST` / `LLM_MAX_CONCURRENCY` | 8 / 12 / 2 | 限流参数 |
| `LLM_QUEUE_WAIT_MS` / `LLM_COOLDOWN_MS` | 30000 / 5000 | 排队等待上限 / 冷却基数 |
| `FEISHU_APP_ID` / `FEISHU_APP_SECRET` / `FEISHU_FOLDER_TOKEN` | 空 | 飞书导出（不配则提示改用本地报告） |
| `EXPORT_WAIT_MS` | 15000 | 导出同步等待窗口，超时转 taskId 轮询 |
| `USAGE_PRICE_INPUT` / `USAGE_PRICE_OUTPUT` | 0 | 元/千 token，配了才在日报里算成本 |
| `SANDBOX_ENABLED` | 未设 | 仅执行类工具需要 |
| `HEALTH_SKIP` | 未设 | 排障时跳过启动自检（仅临时用） |

## 数据与备份

- 真源：`data/cities/*.json`（版本链）、`data/city-registry.json`、`data/province-policy.json`
- 运行期产物（已 gitignore）：`data/results`、`data/threads`、`data/tasks`、`data/usage`、`data/offload`、`data/exports`、`data/backups`
- 口径变更流程：同步抓取 → 高风险变更进 `data/pending-review.json` 待审 → `approve-city --key` 人工合入 → 自动重建 registry 与基线

## 明确不做

多实例 / K8s / 告警 SLO / 灰度、审计日志与密钥轮换、多租户配额、Docker 沙箱、数据库 / Redis / 消息队列、向量检索。
原因：单机单用户、不上线，文件与内存足够，且要守住最小依赖。

更细的请求链路、分层职责、事件协议与故障表见 [docs/architecture.md](docs/architecture.md)。
