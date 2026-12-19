# 薪事通 Harness Agent — 交接文档

> 更新时间：2026-12-12
> 项目根目录：`c:\Users\灵耀14\Documents\harness`

---

## 一、项目目标

基于桌面 `C:\Users\灵耀14\Desktop\薪事通`（纯函数算薪引擎），做一个 harness 框架的 AI Agent：
- 用户用自然语言描述薪资场景（"深圳 22K 按最低基数缴社保"）
- Agent 自动调 tool 计算 → 回写到原 Web UI 表单 → 出结果
- 参赛项目：「薪事通」薪资计算工具，社会公益方向，截止 2026-12-25

---

## 二、已完成（代码层面全部交付）

### 1. Harness 后端（`server/`）

| 文件 | 作用 | 状态 |
|---|---|---|
| `index.js` | Express 入口 + SSE `/api/chat` + 队列调度；转发 `round/thinking/delta/tool_start/tool_end/final` 流式事件 | ✅ |
| `llm.js` | OpenAI 兼容适配层（`chatOnce` 单次 / `chatStreamOnce` 流式 / `chatWithFailover` 重试降级） | ✅ |
| `providers.js` | 从 `.env` 装配降级目标链（智谱主模型 → 备用模型 → 跨厂商） | ✅ 新增 |
| `prompt.js` | system prompt（含城市 key 表） | ✅ |
| `queue.js` | 并发队列（concurrency=5, maxQueue=50） | ✅ 新增 |
| `rag/rulesIndex.js` | 9 条政策关键词倒排 | ✅ |
| `tools/calcSalary.js` | 月薪计算 tool | ✅ |
| `tools/calcProbation.js` | 试用期计算 tool | ✅ |
| `tools/calcBonus.js` | 年终奖 tool | ✅ |
| `tools/calcOvertime.js` | 加班费 tool | ✅ |
| `tools/calcSeverance.js` | 经济补偿金 tool | ✅ |
| `tools/lookupRule.js` | 政策查询 tool | ✅ |
| `tools/cityMap.js` | 城市名模糊映射（"深"→shenzhen） | ✅ |
| `tools/index.js` | tool 注册表 + dispatch | ✅ |

### 2. 前端（`web/`）

| 文件 | 作用 | 状态 |
|---|---|---|
| `index.html` | 整合后的页面（原 4-tab + 右侧聊天栏） | ✅ |
| `styles.css` | 原薪事通样式 + 聊天栏样式 | ✅ |
| `app.js` | 原薪事通前端逻辑（完整保留） | ✅ |
| `bridge.js` | tool args → DOM 回写桥接 | ✅ |
| `chat.js` | 仿 Trae 的流式渲染：思考块 + 工具卡片 + 逐字回答 + 停止生成 | ✅ 重写 |
| `chat-panel.css` | 面板 / 顶部 AI 入口 / 思考块与工具卡样式 | ✅ |

### 3. 子模块（`vendor/xinsitong/`）
- 从桌面整目录复制（engine.js / rules.js / cases.js / assets / three.min.js）
- engine/rules/cases 已验证可 require

### 4. 测试
- `tests/parseCases.test.js`：10/10 通过（cityMap + tool dispatch + 深圳 22K case 回归）
- `tests/stress.js`：20 并发压测脚本（队列行为验证通过）
- `tests/e2e.js`：真实 LLM 端到端自检（断言 SSE + tool 调用 + final 回答），已 PASS
- `tests/failover.test.js`：7/7 通过（429 重试、401 换目标、全挂汇总、超时重试、400 直失败、无目标、旧接口兼容）
- `tests/stream.test.js`：7/7 通过（内容流、推理流、tool_calls 分片合并、输出后中断不重试、未输出失败仍重试、非流式网关兼容、外部中止 499）
- 全量 `node --test tests/` → 24/24 通过

---

## 三、待办（下一步要做）

### P0 · 必做（端到端跑通）—— ✅ 已完成

1. **接入智谱 GLM-4.5-Flash**（免费档）
   - ✅ 默认 baseURL `https://open.bigmodel.cn/api/paas/v4/`，模型 `glm-4.5-flash`
   - ✅ 支持项目根目录 `.env`（`ZHIPU_API_KEY` / `LLM_MODEL` / `LLM_BASE_URL`），无需 dotenv 依赖
   - ✅ Key 只存服务端进程，`/api/config` 只返回 `hasKey`/`keySource`，前端拿不到明文；`.env` 已进 `.gitignore`
   - ✅ 真实端到端已验证：`node tests/e2e.js` → calcSalary 被调用 + final 回答正确
   - ⚠️ `glm-4.7-flash` 免费档长期 429（访问量过大），已改用 `glm-4.5-flash`

### P0.5 · 调用容错 —— ✅ 已完成

三级降级，解决「429 访问量过大」导致整轮对话失败：

1. **同模型退避重试**：429/5xx/超时 → 1.2s / 2.4s（±25% 抖动）重试
2. **同厂商模型降级**：`LLM_MODEL_FALLBACKS`（默认 `glm-4-flash,glm-4.6`）
3. **跨厂商兜底**：填 `SILICONFLOW_API_KEY` 后追加 `Qwen/Qwen2.5-7B-Instruct`

- 错误分类：401/403 与「模型不存在」直接换目标不重试；其它 400 直接失败不降级
- 总预算 90s，超时即放弃并给出汇总错误（列出所有尝试过的模型）
- 前端收到 SSE `retry` 事件，聊天栏显示「⏳ 模型繁忙，x 秒后第 n 次重试」
- 故障演练已验证：主模型设 `glm-4.7-flash` 时自动降级到 `glm-4.5-flash` 并正常出答案
- 方案文档：[model_failover_plan.md](file:///c:/Users/灵耀14/Documents/harness/.trae/documents/model_failover_plan.md)

### P0.6 · Trae 风格流式面板 —— ✅ 已完成

让右侧 Agent 面板像 Trae 自己一样「边想边写」：

1. **后端流式**：`llm.js` 新增 `chatStreamOnce`（`stream:true`，逐块解析 SSE，累计 `content` / `reasoning_content`，`tool_calls` 按 `index` 分片合并，含函数名被切片的兼容）；`chatWithFailover` 支持 `stream/onDelta/onThinking/signal`
2. **不重复输出**：一旦已经吐出可见内容就不再重试/降级；用户点「停止」时抛 499 直接终止
3. **SSE 事件**：`round` / `thinking`（推理增量）/ `delta`（正文增量）/ `tool_start` / `tool_end` / `retry` / `final` / `done`（旧客户端仍可用 `final`）
4. **前端**：思考块（流式展开 → 完成后折叠为「已思考 x 秒」，可点开回看）、工具卡片（运行中 spinner → 完成后 ✓，可展开参数/结果）、回答逐字流式 + 光标、Markdown 渲染（标题/列表/表格/代码）、自动跟随滚动（上滑暂停 + 「↓ 回到最新」）、生成中显示「停止」
5. 验证：`node --test tests/` 24/24；`node tests/e2e.js` 真机 PASS（tool→final 全通）；Chrome headless 冒烟确认思考块/工具卡/回答 DOM 与 Markdown 渲染正常

### P0.7 · 「明亮专业财务」视觉层 —— ✅ 已完成（2026-12-13）

把原本「深色玻璃 + 渐变光斑」的 Demo 观感收敛成一份可信的薪酬报告，并让右侧 Agent 面板与主体同源。

1. **新增 `web/finance-theme.css`**（在 `styles.css` / `chat-panel.css` 之后加载）：覆盖令牌与组件，`vendor/xinsitong/styles.css` 零改动
2. **默认浅色**：白 / 近白底、深墨字（17:1）、青绿唯一强调、暖金仅提醒；深色主题保留且令牌一一对应（`html[data-theme]`）
3. **装饰收敛**：blob 光斑 → 静态极淡渐变；玻璃模糊全部去掉；阴影 4 级 → 2 级（+ 描边）；圆角统一 18/14/10 → 12/10/8；按钮去掉渐变与扫光
4. **数字优先**：金额与表格因子统一 `tabular-nums`；「首月实发」改为白卡报告式大数字（46px + 顶部 3px 青绿内阴影 + 三等分 meta 细线）
5. **面板同源**：`chat-panel.css` 30+ 处写死深色改为令牌驱动，浅色页浅色面板 / 深色页深色面板；空态窄+矮、思考块、工具卡、用户气泡、流式光标全部跟随主题
6. **布局修复**：≥1201px 为 368px 固定面板预留 400px 版心（原来面板盖住内容约 120px）；≤900px 底部面板留 45vh 内边距；390px 表格不再撑破卡片、教育条不再出现 360px 空白带
7. **可访问性**：全站统一 `:focus-visible` 环；3 个只有 placeholder 的输入补可见 `<label>`；移动端点击区 ≥44px
8. **打印即报告**：`@media print` 隐藏面板 / 顶部入口 / tabs，白底黑字，表头重复、行不跨页
9. 验收：`node --test tests/` 24/24、`node tests/e2e.js` PASS、`copy-lint` 0 FAIL；改前 / 改后截图与逐项改动见 `.trae/worklog/2026-12-13/worklog.md`，规格见 `.trae/specs/polish-xinsitong-finance-ui/`
10. **桌面版已同步**：`C:\Users\灵耀14\Desktop\薪事通\` 复制了 `finance-theme.css`、`index.html` 引入该样式并改默认浅色、`app.js` 去掉 hero 的硬编码深色；面板预留用 `body:has(aside.agent-panel)` 条件生效，两个版本共用一份 CSS。以后改主题只需覆盖桌面目录里那份 `finance-theme.css`

### P1 · 体验优化

2. **Tool 结果压缩**：现在把完整 `compute()` 返回回灌 LLM，改成只回 summary 字段，省 60-80% token
3. **localStorage 用户偏好**：记住上次算的城市、公积金比例、专项附加扣除，下次自动填

### P2 · 演示打磨

4. **Demo 模式**：没配 Key 时用 mock 数据演示（`.trae/documents/demo_mode_plan.md` 已有计划）
5. **部署**：考虑用 deployment 插件部署到公网（给评委访问）

---

## 四、如何启动

```powershell
cd c:\Users\灵耀14\Documents\harness
node server/index.js
# 浏览器打开 http://127.0.0.1:3000
```

注意：用 `127.0.0.1` 不是 `localhost`（校园网 DNS 可能劫持 localhost）。

### 直接双击桌面版薪事通也能用（一行接入）

桌面 `C:\Users\灵耀14\Desktop\薪事通\index.html` 的 `</body>` 前已加入：

```html
<script src="http://127.0.0.1:3000/agent-embed.js"></script>
```

- [agent-embed.js](file:///c:/Users/灵耀14/Documents/harness/web/agent-embed.js) 会自动注入「顶部 AI 入口 + 右侧聊天栏」并加载 bridge/chat
- 服务端已开放 CORS（允许 `Origin: null`），所以 `file://` 页面也能调 `http://127.0.0.1:3000/api/*`
- 前提：`node server/index.js` 必须处于运行状态；桌面版 index.html 会先跳 `intro.html` 开场，点进主页面后才注入
- **开场页只播一次**：桌面版首页改为问后端 `GET /api/visited`（持久化在 `data/state.json`，用过即 `seen:true`），已用过就直接留在工作界面；首次进入仍走 `intro.html`，从开场页进来带 `?seen=1` 会反向标记已访问
- 已用 Chrome headless 校验：`index.html?seen=1` 渲染后 DOM 中存在 `#aiHero`、`.agent-panel` 与 `/chat.js`

---

## 五、已知坑

1. **校园网拦截**：你电脑在 10.13.34.127（WLAN），校园网开 AP 隔离 + 封非标准端口。用回环地址 `127.0.0.1` 可绕过。
2. **HTML 注入坑**：之前用 PowerShell 字符串替换删 intro script 块时没删干净，导致 `<link>` 标签被吞，页面裸奔。已用行号精确切割修复。**后续改 HTML 用 Edit 工具精确替换，不要用 PowerShell 字符串操作**。
3. **cases.js 导出**：实际是 `{list(), get()}`，不是 `CASES` 数组。
4. **真实 LLM 已接通**：模型 `glm-4.5-flash`，Key 在 `.env`。若换模型注意：免费档高峰期会 429，`glm-4.6` / `glm-4-flash` / `glm-4-air` 实测可用。
5. **`.env` 必填**：换机器或更新代码后要确认 `.env` 存在，否则启动日志会提示未检测到 `ZHIPU_API_KEY`。
6. **SSE 断连检测必须监听 `res` 而不是 `req`**：Node 里 `req.on('close')` 在请求体读完后立刻触发，会让 Agent 一开局就被 abort（表现为「一个事件都收不到」）。正确写法是 `res.on('close', () => { if (!res.writableEnded) ctrl.abort(); })`。

---

## 六、关键文件直达

- [实施计划](file:///c:/Users/灵耀14/Documents/harness/.trae/documents/xinsitong_agent_harness_plan.md)
- [UI 整合计划](file:///c:/Users/灵耀14/Documents/harness/.trae/documents/integrate_ui_plan.md)
- [Demo 模式计划](file:///c:/Users/灵耀14/Documents/harness/.trae/documents/demo_mode_plan.md)
- [服务入口](file:///c:/Users/灵耀14/Documents/harness/server/index.js)
- [LLM 适配层](file:///c:/Users/灵耀14/Documents/harness/server/llm.js)
- [并发队列](file:///c:/Users/灵耀14/Documents/harness/server/queue.js)
- [聊天 UI](file:///c:/Users/灵耀14/Documents/harness/web/index.html)
- [桥接层](file:///c:/Users/灵耀14/Documents/harness/web/bridge.js)
- [回归测试](file:///c:/Users/灵耀14/Documents/harness/tests/parseCases.test.js)
- [压测脚本](file:///c:/Users/灵耀14/Documents/harness/tests/stress.js)

---

## 七、新会话开局提示词（复制给新号）

> 我在 `c:\Users\灵耀14\Documents\harness` 做了一个基于薪事通的 harness Agent，代码已全部完成但未接真实 LLM。请先读 `HANDOFF.md`，然后帮我接入智谱 GLM-4-Flash 免费 API，跑通端到端对话。
