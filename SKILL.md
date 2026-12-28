---
name: pta-homework
description: 用已登录的 Edge/Chrome（CDP）自动完成 PTA（拼题A/pintia.cn）题目集作业：启动或接管浏览器、索引题目与通过状态、抓题面、分组写解、填空/程序填空的行内输入、CodeMirror 注入提交、单选题保存、按通过图标验收。当用户要求「帮我做 PTA／拼题A 作业」「用 Edge 完成某题目集」「复习题集/提高题集全部通过」「批量提交函数/编程/填空/程序填空题」时加载使用。
---

# PTA 作业自动化（pta-homework）

把 PTA 题目集（函数题 / 编程题 / 填空题 / 程序填空题 / 单选题）从 0 做到全绿的可复刻流程。核心是**真实浏览器 + 真实账号 + 真实页面交互**：CDP 接管已登录的 Edge/Chrome，脚本负责索引、抓题面、提交、验收；模型负责写解。

## 0. 前置与边界

- Node ≥ 18，依赖 `playwright-core`：在技能目录或工作目录执行 `pnpm add playwright-core`。
- 浏览器：Edge 或 Chrome（脚本自动探测常见路径）。运行 `node scripts/pta.mjs doctor` 自检。
- 账号：**登录由用户在该浏览器窗口里手动完成**。脚本不碰验证码、不爆破接口、不导出 cookie 给别人。
- 只做用户指定的题目集；正在进行的考试/测验集没有明确指示不碰。
- 支持题型：编程题（type 7）、函数题（type 6）、填空题（type 4）、程序填空题（type 5）、单选题（type 2）。

## 1. 脚本命令（全部在本技能目录执行）

```bash
node scripts/pta.mjs doctor                       # 自检：依赖 / CDP / 浏览器
node scripts/pta.mjs launch                       # 启动带 9222 调试端口的 Edge/Chrome（独立 profile）
node scripts/pta.mjs sets                         # 列活跃题目集 -> 拿 setId
node scripts/pta.mjs index  <setId>               # 索引题目：题号/pid/标题/分数/是否通过
node scripts/pta.mjs fetch  <setId>               # 抓待做题面（已通过跳过；--all 强制重抓）
node scripts/pta.mjs dump   <setId> 2             # 打印单选页面全文，人工/模型读题用
node scripts/pta.mjs choice <setId> answers.json  # 提交单选（answers.json: {"<pid>": 0..3}）
node scripts/pta.mjs tasks  <setId>               # 由 solutions/ 生成待提交清单（6/7 为 .c，4/5 为 .json）
node scripts/pta.mjs submit <setId>               # 逐题提交（提交即走，不堵评测队列）
node scripts/pta.mjs verify <setId>               # 重新索引验收，列出未通过
```

环境变量：`PTA_WORK`（工作目录，默认当前目录；数据落 `./.pta/`，题解落 `./solutions/`）、`PTA_CDP`（默认 `http://127.0.0.1:9222`）。

## 2. 标准流程（照做即可）

**Step 1 — 接浏览器。** `doctor`；CDP 不通就 `launch`。首次用新 profile 没登录：让用户在刚弹出的浏览器窗口里手动登录一次 pintia.cn（登录后 cookie 持久化在该 profile，后续 15 天以上仍有效）。`sets` 能列出题目集就说明登录 OK。

**Step 2 — 定位题目集。** `sets` 输出每行 `<setId>\t<题目集名 关闭时间 ...>`。按名字匹配用户要的那个，记下 `setId`。

**Step 3 — 索引。** `index <setId>`。输出各 type 的「通过/总数」。`index` 会保存 `.pta/index-<setId>.json`，字段：`types.<type>.problems[] = {pid, no, title, score, passed}`。**`passed` 来自列表页的通过图标（`#pat-check-small`），是验收的唯一真相。**

**Step 4 — 抓题面。** `fetch <setId>`。题面存 `.pta/problems-<setId>.json`，key 为 `<type>:<pid>`，value 含 `text`（题目描述→限制，已裁掉编辑器）。
- type 4/5（填空/程序填空）的题面里每个空标成 `【空1】`、`【空2】`…… 按页面上 `input`/`textarea` 的 DOM 顺序编号。题目页一次性渲染所有题，脚本按卡片（容器 `id=<pid>`）逐个抓。
- 想重抓已通过题加 `--all`。单选 type 2 没有逐题页面，用 `dump <setId> 2` 看整页文本。

**Step 5 — 写解。** 两种方式，按题量选：
- 少题（≤6）：自己读 `.pta/problems-<setId>.json` 写解文件。
- 多题（10~150）：开 subagent 分组并行（每组 6~8 题），给它们的简报模板见 `references/solver-brief.md`。它们只负责读题面 JSON 和写 `solutions/` 文件，提交由主 agent 统一做（浏览器不能并发用）。

| type | 题型 | 解文件 | 内容 |
| --- | --- | --- | --- |
| 7 | 编程题 | `solutions/7_<pid>.c` | 完整 `#include` + `int main(void)` + `return 0;` |
| 6 | 函数题 | `solutions/6_<pid>.c` | 只放函数实现（按「函数接口定义」），不要 main / include（除非题面要求）；个别题要求补全 main 剩余部分，看 `/* 请在这里填写答案 */` |
| 4 | 填空题 | `solutions/4_<pid>.json` | JSON 字符串数组，长度 = 题面 `【空N】` 个数，第 1 项对应【空1】 |
| 5 | 程序填空题 | `solutions/5_<pid>.json` | 同上，每个空写「该空应填的代码片段」（不要带空的分号位置以外的多余内容） |

例：题面有 `【空1】=fopen("output.txt",【空2】);` → `["fp", "\"r\""]`（`"\"r\""` 是字符串 `"r"`，JSON 里要转义）。

**Step 6 — 提交。** `tasks <setId>` 只列出「未通过 + 有解文件」的题（4/5/6/7），生成 `.pta/tasks-<setId>.json`（`kind: fill | code`）。`submit <setId>`：
- **code（6/7）**：打开题目 → 定位最后一个 `.cm-content`（真正的 CodeMirror 编辑器，题面样例代码块也是 `.cm-content`）→ click → Ctrl+A → Delete → `keyboard.insertText(code)` → 校验首行已写入 → 点「提交本题作答」→ 约 10 秒内读结果面板「状态/分数」→ 点「确认」。
- **fill（4/5）**：打开 `type/4|5` 整页 → 找到卡片 `[id="<pid>"]` → 在 `[class*="fillInTheBlankBody"]` 内按 DOM 顺序取 `input, textarea`（每个空一个）→ 逐个 `fill()` → 向上找最近的「提交本题作答」按钮 → 点击 → 读结果面板 → 点「确认」。
- 结果记 `.pta/results-<setId>.json`。提交即走，不等评测队列。

**Step 7 — 验收。** `verify <setId>` 重新索引，输出每种题型的通过数并列出未通过。未通过的题：看 `.pta/results-<setId>.json` 里的状态（编译错误/答案错误/格式错误/部分正确）或回到 `fetch` 的题面重写，然后重新 `tasks` + `submit`。

**Step 8 — 单选。** `dump <setId> 2` 读整页（每题的 A/B/C/D 都会出现），模型判断答案，写 `answers.json`（`{"<pid>": 0..3}`，0=A 1=B 2=C 3=D），跑 `choice <setId> answers.json`。脚本勾选单选并点「保存」；页面顶部「作答 / 题数」显示 `N/N` 即完成（单选没有「通过图标」，只显示作答数）。

**Step 9 — 汇报。** 按题型列 `通过/总数`，合计，以及题目集名、截止时间。全绿再收工。

## 3. 关键事实与坑（都是实际踩过的）

1. **Chromium 136+ / Edge 159 默认 profile 禁用远程调试**：`--remote-debugging-port` 指向默认 user-data-dir 时端口不开。必须独立 profile（`launch` 已用 `<work>/edge-profile`）。所以第一次会没有登录态，让用户在新窗口手动登录即可。不要把用户原来的 Edge 全关掉来"迁移 cookie"，迁移通常不被接受（cookie 加密/绑定）；手动登录一次最省事。
2. **评测队列会堵**：提交后面板显示「等待评测 / 正在评测」是排队不是失败。不要逐题等结果，提交完走人，最后 `verify` 看通过图标。失败才重做。
3. **结果面板解析**：`document.body.innerText` 中取最后一次出现的 `提交结果` 之后的内容，`状态\n<文字>`、`分数\n<得>/<总>`。关闭按钮是「确认」。
4. **写入 CodeMirror**：CM6 的 `cmView` 拿不到 EditorView（`cmView` 是 `cmTile`）。可靠做法：`locator('.cm-content').last()` → `click()` → `page.keyboard.press('Control+A')` → `Delete` → `page.keyboard.insertText(code)`。写完读 `innerText` 验证首行在。不要用 `.first()`——题面的输入/输出样例也是 `.cm-content`（页面里常有两三个），点错了会全选页面文本。
5. **函数题判分**：只提交接口函数；裁判程序会拼接你的代码。函数里能调用的 libc 头由裁判样例决定；如果题面样例没 include 却用了 `scanf/getchar`，提交片段需要自己带 `#include <stdio.h>`。
6. **输出格式地狱**：逐个字符核对空格、逗号、`%5d`、末尾换行、中文全角符号、`None`/`NONE` 大小写、英文复数 `s` 有无。能用本地 gcc 的，按题面样例逐字节比对（Windows 下把 CRLF 归一化成 LF 再比）。
7. **单选题**：`input[type=radio][name="<pid>"]` 的 A/B/C/D 顺序对应下标 0..3；改完必须点「保存」。`locator.check()` 偶尔报 "Clicking the checkbox did not change its state"——用 `click({force:true})` 后 `isChecked()` 确认。保存后顶部「作答/题数」应变成 N/N。
8. **题面里的公式可能丢图**：分段函数等题目可能只有文字说明没有公式，必须用样例输入输出反推（例：`f(10)=3.16, f(-0.5)=-2.75` 对应 `sqrt(x)` 和 `(x+1)^2+2x+1/x`）。
9. **题号不连续/重复**：PTA 列表题号可能跳号（缺 7-43）或重号（两个 6-10）。用 `pid` 做唯一键，不要用题号。
10. **提交计数**：列表页「作答 N/总数」和「通过图标」是两回事——作答不等于通过；验收只看图标。
11. **错误恢复**：某题 `WRITE_FAIL`/`NO_SUBMIT_BTN` 通常是页面没加载完或编辑器选中出错，重跑 `submit` 即可（`tasks` 会重新生成，已通过题自动跳过）。
12. **不要用接口爆破**：全流程走页面交互；PTA 有提交频率限制与风控，逐题 4~6 秒的节奏足够快且安全。
13. **填空/程序填空是"行内输入框"**：题面整页一次渲染多题（不是每题一页），每题一个卡片容器 `id=<pid>`；空是卡片内 `[class*="fillInTheBlankBody"]` 里的 `input`（多行空是 `textarea`）。**`data-e2e="blankProblemAnswerInputN"` 只覆盖前 5 个空**，第 6 个起没有该属性——按 DOM 顺序数所有 `input, textarea`，别按 data-e2e 数量判断空数。
14. **卡片里还有上次提交回显**：`评测结果` 区块（以及关闭后的只读页）会再次渲染同样的输入框，看起来像重复的空。只取 `[class*="fillInTheBlankBody"]`（题干主体）里的控件，别在整张卡片上 `querySelectorAll('input')`。题面提取脚本已按这个范围做，并且会剥掉 CodeMirror 行号栏。
15. **填空输入禁用 = 题目集已结束/只读**：`INPUT_DISABLED` 表示页面 `disabled`（关闭的集不能作答，脚本会直接返回不改页面）。要提交必须题目集开放。填空没有 `main`，别把答案写成完整程序；每个空填的是题面 `【空N】` 位置的片段，前后空格与分号位置以题面为准（有题面明确要求"不允许出现空格字符"）。

## 4. 示例（一次完整任务）

```bash
# 技能目录
node scripts/pta.mjs doctor
node scripts/pta.mjs launch
node scripts/pta.mjs sets
#   输出: 2133437927020687360  26级统考期末复习题级-提高 开放 12-21 ... 关闭 2027-01-16
node scripts/pta.mjs index 2133437927020687360
node scripts/pta.mjs fetch 2133437927020687360
#   -> .pta/problems-2133437927020687360.json（30 条）
#   -> 自己或 subagent 写 solutions/6_<pid>.c 与 solutions/7_<pid>.c
#   -> 含填空/程序填空时写 solutions/4_<pid>.json 或 5_<pid>.json（字符串数组）
node scripts/pta.mjs tasks 2133437927020687360
node scripts/pta.mjs submit 2133437927020687360
node scripts/pta.mjs verify 2133437927020687360
#   -> 函数题 16/16, 编程题 14/14
```

## 5. 参考文件

- `references/site-map.md` — PTA 页面结构与选择器速查（URL、DOM、状态文本）。
- `references/troubleshooting.md` — 故障排查（CDP 连不上、编辑器、评测排队、单选、未通过题）。
- `references/solver-brief.md` — 派给 subagent 的题解编写简报模板（可直接复用）。
