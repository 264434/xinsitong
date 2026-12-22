# 薪事通 · 337 城薪资与 Offer 计算器（含 AI 薪资助手）

面向大学生与求职者的薪资测算工具：把 offer 上孤零零的「月薪 X 元」翻译成真正能拿到手的钱，并给出五险一金/个税/年终奖/试用期/离职补偿的明细与政策依据。

- **在线完整版（含 AI 薪资助手）**：https://37pvplihtf62eukggrf.traesite.cn
- **GitHub Pages 静态备用版**：https://264434.github.io/xinsitong/
- **参赛赛道**：TRAE AI 全国大学生创造力大赛 · 社会公益（个人参赛）

## 功能

- 「薪事通宇宙」开场：Three.js 星空 + 337 城照片螺旋 3D 转场
- 算一算：五险一金、个税、首月实发、全年平均、个税逐月变化、风险概览
- 比一比：试用期 vs 转正、年终奖单独计税 vs 并入综合所得、加班费
- 查风险：低基数申报、试用期超长、专项扣除未填等，附法律条文原文
- 报告：一键生成可打印/另存的 A4 测算报告
- AI 薪资助手：一句话描述 offer，Agent 自动调工具、流式输出、多轮追问、断线续跑

## 仓库分支

| 分支 | 内容 |
| --- | --- |
| `main` | GitHub Pages 静态演示站（本 README 所在分支） |
| `source` | **完整源码**：`server/`（Harness Agent 后端）、`web/`（前端）、`vendor/xinsitong/`（计算内核）、`data/cities/`（337 城 JSON 真源）、`eval/`（评测集）、`tests/`（单元测试）、`scripts/`（评测/快照/口径合入等脚本） |

## 技术栈

- 前端：原生 HTML / CSS / JavaScript（无框架）、Three.js、SSE 流式渲染
- 后端：Node.js 20 + Express 4（唯一生产依赖），内置 fetch 直连智谱 GLM（主模型 `glm-4.5-flash`，降级链 `glm-4.5-flash → glm-4-flash → glm-4.6`）
- Agent：自研 Harness 架构——工具自动发现与 9 步治理、工具权限分级、参数清洗、写类限额、只读缓存、上下文稳定前缀 + 滚动摘要 + 大输出卸载、令牌桶 + 并发上限 + 429 指数冷却 + 模型降级链、空回答守卫、数字核对、checkpoint 续跑、10 条故障表、启动自检、观测指标与用量落盘
- 数据：`data/cities/*.json` 337 城唯一真源（含 `history` 版本链），`engineSync` 启动覆盖计算内核参数
- 测试：217 条 `node:test` 单测 + `eval/cases.json` 24 条评测（22 条带数值基线 + 2 条错误路径，零漂移通过）+ Playwright UI 测试
- 部署：公网 function-web（Node 20）+ GitHub Pages 静态备用

## 本地运行（在 `source` 分支）

```bash
git clone -b source https://github.com/264434/xinsitong.git
cd xinsitong
npm install
# 在根目录建 .env：ZHIPU_API_KEY=你的智谱key  LLM_MODEL=glm-4.5-flash
node server/index.js          # 启动，访问 http://127.0.0.1:3000
node scripts/check.js         # 单测 217 条 + 数值基线回归（不花钱）
```

## 开源说明

生产依赖仅 `express`（MIT）；开场 3D 使用 `three.min.js`（Three.js，MIT License）；其余代码与数据均为本项目自研/整理；城市口径来自各地公开政策文件整理。
