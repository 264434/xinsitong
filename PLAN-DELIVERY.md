# 可交付级收口计划（不上线）

> 来源：`交付.md` 中「可交付级」门槛 = **功能完整 + 权限、验收、兜底、可回放、加角色不改代码**。
> 目标不是行业级，也不部署上线；目标是「换人接手仍能推进、出事能兜住、改东西不用动循环」。
>
> 执行纪律：
> 1. **严格按阶段顺序做，一次只做一段**，上一段验收全绿才进下一段
> 2. 每段结束必须：单测通过 + `node scripts/check.js` 全绿 + 一段实测证据
> 3. 每段输出都附「技术栈」，写清用了什么、为什么不用别的
> 4. 不引入 npm 依赖（项目硬约束：零依赖 Node）
> 5. 不扩范围：本计划外的功能一律不做，想加先改计划

---

## 阶段 1：装配化（唯一硬缺口）

**现状**：工具说明硬编码在 `server/prompt.js` 的工作方式段落里，新增工具必须同时改 prompt，违反「加角色不改代码」。

**改动**
1. `server/tools/index.js`：工具**按目录自动发现**（`readdirSync` + 校验 `schema`/`run`），删除手写 `ALL` 数组；辅助模块（`cityMap.js` 等）自动跳过
2. 新增 `hintsText()`：从每个工具的 `schema.function.description` 自动生成一行说明，供 prompt 拼接
3. `server/prompt.js`：工具名与用法改为**通用表述**（「规则查询工具」「提问工具」），工具清单由 `hintsText()` 运行时注入；静态前缀预算从 1200 字上调到 1500 字
4. `server/index.js`：`buildStaticPrompt(tools.hintsText())`

**验收**
- [x] 单测：临时目录放一个只有 `schema` + `run` 的工具文件 → 自动被发现、被 `hintsText()` 列出
- [x] 单测：缺 `level` 的工具仍被 `dispatch` 拒绝（`NO_LEVEL`）
- [x] 单测：缺 `run` 或 `schema` 的文件被跳过，不报错（含语法坏文件）
- [x] 实测：`rememberPref` 只加一个文件即被模型调用，`prompt.js` 零改动
- [x] 静态前缀仍可缓存：两次 `buildStaticPrompt(hints)` 完全一致（1640 字）

**技术栈**：Node `fs.readdirSync` + `require` 动态加载（不用 glob 包）；提示词拼接纯字符串（不用模板引擎）。

---

## 阶段 2：用户偏好持久化

**现状**：每次都要反问「按最低基数还是实际工资」，同一用户重复回答。

**改动**
1. `server/prefs.js`：`data/prefs.json`（单用户），字段 `{ socialBaseMode, housingFundRate, style, cities }`
2. 写入口：用户说「以后默认按最低基数」→ 工具 `rememberPref`（`write-local`，限额 5 次/轮）
3. 读出口：每轮把这些偏好拼进**动态尾部**（不碰静态前缀），并在 prompt 里声明「用户未明确说明时按此偏好」
4. `GET/POST /api/prefs` 供前端展示与修改

**验收**
- [x] 单测：写入 → 重新读取 → 值一致（文件持久化，7 例）
- [x] 单测：偏好只进动态段，`buildStaticPrompt` 输出不受影响
- [x] 实测：说「以后默认按最低基数」→ 调用 `rememberPref`；下一条新会话问「深圳月薪22000」→ 直接 `calcSalary`，不再反问基数
- [x] `GET/POST /api/prefs` 可用；`data/prefs.json` 已进 `.gitignore`

**技术栈**：JSON 文件原子写（`写临时文件 → rename`），不加数据库。

---

## 阶段 3：健康自检 + `/api/health`

**现状**：数据损坏或 key 缺失只在运行时暴露（表现为 500 或诡异数值）。

**改动**
1. `server/health.js`：启动校验 4 项——城市真源数量（≥330）、`eval/baseline.json` 存在且 20 条、`.env` 有可用 key、`data/` 可写
2. 失败 → 打印明确中文错误并 `exit 1`（不带着坏数据起服务）
3. `GET /api/health`：返回 `{ ok, checks:[{name, ok, detail}], version, uptime }`

**验收**
- [x] 单测：临时目录缺 cases → 校验返回 `ok:false` 且指出缺哪个文件（8 例）
- [x] 实测：`EVAL_CASES` 指向不存在文件 → 启动即报错 `exit 1`；正常时启动日志打印四项自检
- [x] `/api/health` 正常 200（cities=337 / baseline=20 / llm=3 目标 / storage 可写），异常 503

**技术栈**：纯 `fs` 校验 + 进程内计时（`process.uptime`）；无探针依赖。

---

## 阶段 4：execute 级准入闸门

**现状**：工具已分级，但没有「执行类」级别，也没有拦截逻辑；将来误加 shell 工具会直接生效。

**改动**
1. `LEVELS` 增加 `execute`；`dispatch` 遇到 `execute` 且 `SANDBOX_ENABLED !== '1'` → 直接返回 `TOOL_BLOCKED` 结构化错误
2. 错误文案说明：该能力需要沙箱，当前未启用

**验收**
- [x] 单测：`guardLevel('x','execute')` 返回 `TOOL_BLOCKED` 且不执行
- [x] 单测：`SANDBOX_ENABLED=1` 时放行（仅测试环境）
- [x] 现有工具级别不变，行为无回归（187 例全绿）

**技术栈**：环境变量开关 + 白名单查表；不引 Docker。

---

## 阶段 5：数据资产快照

**现状**：`data/` 是唯一不可重建资产（城市真源、结果清单、threads、exports），没有任何备份。

**改动**
1. `scripts/snapshot.js`：复制 `data/` 到 `data/backups/YYYYMMDD-HHmmss/`，生成 `manifest.json`（每个文件 sha256）
2. `scripts/restore.js --from <目录>`：校验 hash 后还原，不一致就拒绝
3. 保留最近 5 份，超出自动清理

**验收**
- [x] 单测：快照 → 删一个文件 → 还原 → hash 一致
- [x] 单测：manifest 被篡改 → 还原被拒绝
- [x] 实测：`node scripts/snapshot.js` 后目录结构正确，`data/backups/` 已进 `.gitignore`

**技术栈**：`node:crypto` 的 sha256 + `fs.cpSync`；不引 archiver。

---

## 阶段 6：评测扩展（多轮 + 错误路径）

**现状**：20 条评测全是「单轮正常路径」。

**改动**
1. `eval/cases.json` 增加 `kind`：`multi`（两轮追问）、`bad`（非法参数 / 不存在的城市）
2. `scripts/eval.js --live` 支持多轮：第一轮期望 `ask`，第二轮带答案继续，断言最终工具与参数
3. 错误路径断言：必须返回结构化错误或反问，不得抛 500

**验收**
- [x] 单测：多轮用例的第二轮能正确拼接历史
- [x] 实测：`--live` 跑通 `multi` 与 `bad` 各 ≥2 条（m01/m02/e01/e02 4/4）
- [x] 正确率门槛仍以 80% 判定，退出码语义不变

**技术栈**：沿用现有 SSE 直连客户端（`http` 模块），不引 Playwright/Supertest。

---

## 阶段 7：异步长任务

**现状**：导出飞书、批量测算同步阻塞，上游一慢就吃满 150s 预算。

**改动**
1. `server/tasks.js`：内存 + `data/tasks/*.json` 双写，状态 `queued/running/done/failed`
2. 新增 `POST /api/tasks`（提交）、`GET /api/tasks/:id`（轮询）
3. `exportToFeishu`、批量测算改为入队，立即返回 `taskId`

**验收**
- [x] 单测：任务状态机流转正确，失败保留错误信息
- [x] 单测：进程重启后从文件恢复未完成任务（标记 `interrupted`）
- [x] 实测：提交导出任务 → 立刻拿到 `taskId` → 轮询到 `done` 并能取到 url

**技术栈**：进程内 `Map` + `setImmediate` 调度 + JSON 落盘；不引 Redis/BullMQ。

---

## 阶段 8：城市口径治理闭环

**现状**：`data/pending-review.json` 只写不读，口径升级无法追溯。

**改动**
1. `scripts/approve-city.js --key <cityKey>`：把待审条目合入 `data/cities/`，写 `history` 与 `effectiveFrom`
2. 合入后自动重建 registry 与基线（调用现有 sync 管道）

**验收**
- [x] 单测：合入后城市文件 `history` 多一条、registry 数量不变
- [x] 单测：未在 pending 里的 key 合入时报错
- [x] 实测：`approve-city` 一条 → `lookupParams` 返回新值

**技术栈**：复用 `scripts/sync/*` 与 `cityStore`；不新增管道。

---

## 阶段 9：用量落盘 + 日报

**现状**：token 与调用次数只存在内存 metrics，重启即丢。

**改动**
1. `server/usage.js`：每个 run 追加 `data/usage/YYYY-MM-DD.jsonl`（`{runId, tokens, calls, rounds, retries, rateLimited, ms}`）
2. `scripts/usage-report.js`：按日聚合，输出调用数 / 429 次数 / 平均耗时 / 估算成本

**验收**
- [x] 单测：追加与聚合正确（含跨日）
- [x] 实测：跑 3 次问答后报表条数与真实调用一致

**技术栈**：JSONL 追加写 + 纯 JS 聚合；不引 logging 框架。

---

## 阶段 10：交接文档

**现状**：无 README；新人不知道 `node server/index.js`、`node scripts/check.js`。

**改动**
1. `README.md`：启动、测试、目录结构、关键约定（零依赖、静态前缀预算、限流参数）
2. `docs/architecture.md`：请求链路、六层映射、故障表、checkpoint 格式

**验收**
- [x] 按 README 从零启动成功（新目录 `git clone` + 填 `.env` + 起服务）
- [x] `node scripts/check.js` 在文档里一条命令可验证

**技术栈**：纯 Markdown，无文档生成器。

---

## 明确不做（要么上线才需要，要么与零依赖冲突）

| 项 | 原因 |
|---|---|
| 审批闸门 | 用户已指定跳过 |
| 多实例 / K8s / 告警 SLO / 灰度 | 不上线 |
| 审计日志 / 密钥轮换 / 多租户配额 | 单机单用户 |
| Docker 沙箱 | 无执行类工具（阶段 4 只做准入闸门） |
| 数据库 / Redis / 消息队列 | 文件足够，零依赖约束 |
| 向量检索 | 参数索引已够用，城市数是有限集 |

---

## 里程碑判定

全部 10 段完成后，「可交付级」五项门槛的自检结果应为：

| 门槛 | 判定依据 |
|---|---|
| 功能完整 | 337 城 + 6 计算工具 + 导出 + 偏好记忆 |
| 权限 | 分级 + 参数清洗 + 限额 + execute 闸门 + 健康自检 |
| 验收 | 166+ 单测、基线回归、多轮与错误路径端到端、一条命令全跑 |
| 兜底 | 故障表 9 类 + 限流三层 + 可续跑 + 快照备份 + 异步任务 |
| 可回放 | runId + checkpoint + `/api/runs/:id` + 用量记录 |
| 加角色不改代码 | 工具目录自动发现 + 说明自动生成 |
