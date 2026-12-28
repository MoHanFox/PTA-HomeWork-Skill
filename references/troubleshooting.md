# 故障排查

## CDP 连不上（`fetch failed` / `ECONNREFUSED 127.0.0.1:9222`）

1. 确认有浏览器带 `--remote-debugging-port=9222` 在跑：`curl http://127.0.0.1:9222/json/version`。
2. Windows Edge 默认 profile 会拒绝开调试端口（Chromium 136+ 行为）。必须用独立 profile：
   ```
   msedge.exe --remote-debugging-port=9222 --user-data-dir="<work>\edge-profile" --remote-allow-origins=* --no-first-run --no-default-browser-check about:blank
   ```
   脚本的 `launch` 已经这么干。
3. 端口被占：换端口 `node scripts/pta.mjs launch 9333`，并设置 `PTA_CDP=http://127.0.0.1:9333`。
4. 之前开的 Edge 占着同一个 profile 没退干净：关掉该窗口/进程再 launch。

## 登录态丢失

- 独立 profile 第一次就是未登录：让用户在浏览器窗口里手动登录 pintia.cn。登录后 cookie 存在 `<work>/edge-profile/Default/Network/Cookies`，重启不丢。
- 从原 profile 拷贝 `Local State` + `Default\Network\Cookies*` 到新 profile 通常不生效（加密/绑定），别在这上面耗时间，让用户点一次登录最快。
- `sets` 输出为空或 `probe` 首页显示「登录」= 未登录。

## 编辑器写不进去 / 全选了页面

- 症状：`page.keyboard.press('Control+A')` 后整个题面被高亮，编辑器还是空的。
- 原因：点到了题面里的样例 CodeMirror（`.cm-content` 的第一个），而不是真正的编辑器（最后一个）。
- 修复：`page.locator('.cm-content').last()`。主编辑器在页面右侧栏，包围盒通常 ~379×1279，样例块只有 ~228×40。
- 仍不行：点击 `page.locator('.cm-content').last()` 后用 `position:{x:100,y:10}` 避开行号区；写入后读 `innerText` 校验。

## 提交后看不到「提交结果」

- 先等 1.2 秒×8 次；如果仍没有，可能提交按钮没点到（按钮在页面底部），或网络慢。重跑即可。
- `WRITE_FAIL`：写入校验失败，检查 `.cm-content` 数量与点击位置。
- `NO_SUBMIT_BTN`：页面没加载完，或者题型不是 6/7。

## 评测卡在「等待评测」/「正在评测」

- 正常排队。`submit` 看到面板就记录并点「确认」离开。
- 最后 `verify` 重新抓列表图标；通过的显示 `#pat-check-small`。
- 若 `verify` 后某题仍无通过图标：查 `.pta/results-<setId>.json` 该题 `status`（可能是答案错误/部分正确），改代码后重新 `tasks`+`submit`（已通过题会自动跳过）。

## 提交后「答案错误/部分正确/格式错误」

- 常见原因：多余空格、少了末尾换行、`%5d` 宽度、`%.1f` 精度、中文标点、大小写（`None`/`NONE`）、空输入的输出。
- 能本地 gcc 就本地按题面样例逐字节比对（Windows 程序输出 CRLF，先归一化成 LF 再比）。
- 函数题重看签名：返回类型、参数顺序、是否 `const`、是否要修改原数组。
- 边界：n=0/1、负数、多组输入 EOF、最大规模（N=10000 等）溢出与超时。

## 单选题

- `NOT CHECKED`：`locator.check()` 有时被 React 状态吞掉。用 `radios.nth(idx).click({force:true})` 再 `isChecked()` 确认；若仍失败，用 `label` 点击或 `page.evaluate` 触发 change。
- 保存后顶部「作答/题数」若仍不是 N/N，重跑 `choice`（脚本会重新点一遍并保存）。
- 单选没有通过图标，只能确认已作答；答案正确性靠模型判断。

## 填空题 / 程序填空题（type 4/5）

- `ANSWER_COUNT_MISMATCH`：`solutions/<type>_<pid>.json` 的数组长度 ≠ 页面空数。题面里的 `【空N】` 个数就是空数；注意卡片包含「评测结果」回显输入框——脚本已限定 `[class*="fillInTheBlankBody"]` 内取 `input, textarea`，如果你手写脚本别用全卡片。
- `INPUT_DISABLED`：题目集已结束/只读（输入框 disabled、无提交按钮）。找开放的集再做。
- `NO_SUBMIT_BTN`：卡片附近没有「提交本题作答」。检查题目集是否关闭、页面是否加载完。
- `WRITE_FAIL`：某个空写入后值不匹配。确认答案字符串与题面要求一致（引号/转义/空格）；`fill()` 设置的是 React 受控值，通常可靠。
- 题面里出现 `【空N】` 的编号就是答案数组下标 N-1；超过 5 个空时不要依赖 `data-e2e="blankProblemAnswerInputN"`（它只有 0..4）。
- 单选题和填空题在列表页的通过状态不同：单选看顶部「作答/题数」，填空/程序填空卡片里有「评测结果 <状态>」，脚本按 `答案正确` 判定 `passed`。

## 未通过题的复查流程

```bash
node scripts/pta.mjs verify <setId>
# 看哪些题没通过
node scripts/pta.mjs fetch <setId> --all      # 重新抓这些题的题面（可选）
# 改 solutions/<type>_<pid>.c
node scripts/pta.mjs tasks <setId>
node scripts/pta.mjs submit <setId>
node scripts/pta.mjs verify <setId>
```

## 数据文件

- `.pta/index-<setId>.json`：题目索引（验收真相来源）。
- `.pta/problems-<setId>.json`：题面缓存，可安全删除后重抓。
- `.pta/tasks-<setId>.json`：待提交任务（只含函数/编程，未通过且已有解文件）。
- `.pta/results-<setId>.json`：每题的提交状态与分数（`<type>:<pid>` 为 key）。
- `solutions/<type>_<pid>.c`：题解文件。
