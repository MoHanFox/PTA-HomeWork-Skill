# PTA-HomeWork-Skill

> 一个给 AI Agent 用的 PTA（拼题A / pintia.cn）作业自动化 skill：**CDP 接管已登录的 Edge/Chrome → 索引题目 → 抓题面 → 分组写解 → 注入提交 → 按通过图标验收**。文件题、编程题、单选题都能跑通。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

## 这是什么

这是一套「技能包」（SKILL.md + 脚本 + 参考文档），让任何支持 skill 的 Agent（DSH / Claude Code / Codex 等）能一键复刻完整的 PTA 作业流程。核心思路：

- **不碰接口风控**：全程走真实页面交互（Playwright over CDP），跟人手动做题的请求一样。
- **登录态复用**：在你自己的浏览器里登录一次，Agent 后续都在同一个 profile 里操作。
- **提交即走**：PTA 评测队列会排队，不等结果；最后回题目列表看「通过图标」验收。
- **模型只负责写代码**：脚本负责所有浏览器动作和状态判断。

## 能力范围

| 题型 | 支持 | 说明 |
| --- | --- | --- |
| 函数题（type 6） | ✅ | 只提交函数实现，自动拼接裁判程序 |
| 编程题（type 7） | ✅ | 完整 C 代码，支持任意语言（默认 C (gcc)） |
| 填空题（type 4） | ✅ | 行内 `input/textarea` 填空，答案 JSON 数组批量写入 |
| 程序填空题（type 5） | ✅ | 同上，填空位置在程序代码里 |
| 单选题（type 2） | ✅ | 整页读取题干 → Agent 判断答案 → 批量勾选 + 保存 |

## 前置条件

- **Node.js ≥ 18**
- **Edge 或 Chrome**（脚本自动探测 Windows / macOS / Linux 常见路径）
- 依赖 `playwright-core`（不会下载浏览器，直接驱动本机浏览器）
- 一个已登录的 PTA 账号（由你在浏览器窗口里手动登录）

## 安装

```bash
# 1. 克隆到技能目录（二选一）
git clone https://github.com/MoHanFox/PTA-HomeWork-Skill.git ~/.dsh/skills/pta-homework
# 或项目级：git clone ... <你的项目>/.dsh/skills/pta-homework

# 2. 安装依赖
cd <你的工作目录>
pnpm add playwright-core
```

## 快速开始

在**工作目录**（题解和数据落这里）执行：

```bash
# 1. 自检
node <skill>/scripts/pta.mjs doctor

# 2. 启动带 9222 调试端口的浏览器（首次需要在弹出的窗口里手动登录 pintia.cn）
node <skill>/scripts/pta.mjs launch

# 3. 列出你的活跃题目集，拿到 setId
node <skill>/scripts/pta.mjs sets

# 4. 索引题目 + 抓题面
node <skill>/scripts/pta.mjs index <setId>
node <skill>/scripts/pta.mjs fetch <setId>

# 5. 写解：
#    solutions/6_<pid>.c / 7_<pid>.c  函数题 / 编程题（C 源码）
#    solutions/4_<pid>.json / 5_<pid>.json  填空题 / 程序填空题（JSON 字符串数组，按空顺序）
#    可以自己写，也可以让 Agent 开 subagent 分组写（见 references/solver-brief.md）

# 6. 生成任务并提交
node <skill>/scripts/pta.mjs tasks  <setId>
node <skill>/scripts/pta.mjs submit <setId>

# 7. 验收（看通过图标，不是看「等待评测」）
node <skill>/scripts/pta.mjs verify <setId>

# 8. 单选题（可选）
node <skill>/scripts/pta.mjs dump <setId> 2        # 读整页题干
# 写 answers.json：{"<pid>": 0, ...}（0=A 1=B 2=C 3=D）
node <skill>/scripts/pta.mjs choice <setId> answers.json
```

## 命令参考

| 命令 | 作用 |
| --- | --- |
| `doctor` | 自检 playwright-core / CDP 端口 / 浏览器路径 |
| `launch [port]` | 启动独立 profile 的 Edge/Chrome，开启远程调试 |
| `sets` | 列出活跃题目集（setId + 名称 + 时间） |
| `index <setId>` | 索引题号 / pid / 标题 / 分数 / 是否通过 → `.pta/index-<setId>.json` |
| `fetch <setId> [--all]` | 抓待做题面 → `.pta/problems-<setId>.json`（已通过跳过） |
| `dump <setId> [type]` | 打印某题型页面全文（单选或排查用） |
| `choice <setId> answers.json` | 提交单选题答案并保存 |
| `tasks <setId>` | 由 `solutions/` 生成待提交清单 → `.pta/tasks-<setId>.json` |
| `submit <setId>` | 逐题注入代码、提交、抓结果、点确认 |
| `verify <setId>` | 重新索引，列出未通过题目 |

环境变量：`PTA_WORK`（工作目录，默认 cwd）、`PTA_CDP`（默认 `http://127.0.0.1:9222`）。

## 数据布局

```
<工作目录>/
├── .pta/
│   ├── index-<setId>.json      # 题目索引（通过状态的真相来源）
│   ├── problems-<setId>.json   # 题面缓存
│   ├── tasks-<setId>.json      # 待提交任务
│   └── results-<setId>.json    # 提交状态记录
├── solutions/
│   ├── 4_<pid>.json            # 填空题答案（JSON 字符串数组）
│   ├── 5_<pid>.json            # 程序填空题答案（JSON 字符串数组）
│   ├── 6_<pid>.c               # 函数题解答
│   └── 7_<pid>.c               # 编程题解答
└── edge-profile/               # 浏览器独立 profile（登录态持久化）
```

## 踩过的坑（都写进 SKILL.md 了）

1. **Edge 159 / Chromium 136+ 默认 profile 禁用远程调试** — 必须用独立 `--user-data-dir`，首次手动登录一次。
2. **评测队列会堵** — 「等待评测 / 正在评测」是排队不是失败；提交后直接下一题，最后看通过图标。
3. **CodeMirror 编辑器是最后一个 `.cm-content`** — 题面里的样例代码块也是 `.cm-content`，点第一个会全选页面文本。
4. **函数题只交函数实现** — 但个别题要求补全 `main` 剩余部分（看题面 `/* 请在这里填写答案 */`）。
5. **输出格式精确到空格和换行** — 能用本地 gcc 就按样例逐字节验证。
6. **题号会跳号/重号** — 一律用 `pid` 做唯一键。
7. **单选没有通过图标** — 只看「作答/题数」是否 N/N。

## 与 Agent 配合

把 `SKILL.md` 交给 Agent（DSH 会自动发现 `.dsh/skills/<name>/SKILL.md`），然后说：

> 按 pta-homework 技能，完成 PTA 题目集「26级统考期末复习题级-提高」

Agent 会按 SKILL.md 的 9 步执行；题量大时它会用 subagent 分组写解（简报模板在 `references/solver-brief.md`），提交由主线统一做。

## 许可

[MIT](LICENSE)
