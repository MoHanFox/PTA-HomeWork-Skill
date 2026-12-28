# 派给 subagent 的题解编写简报（模板）

> 主线 agent 抓完题面后，把下面这段按需替换 `{...}` 直接派给 subagent。每组 6~8 题，最多同时 4 组。subagent 只写文件，不碰浏览器。

```
你是 C 语言题解写手。工作目录 {WORK}

任务：为 PTA 题目集「{SET_NAME}」的 {TYPE_LABEL}（题号 {FROM_NO} 到 {TO_NO}，共 {N} 道）写可通过评测的 C 代码。

步骤：
1. 读取 {WORK}/.pta/problems-{SET_ID}.json（UTF-8 JSON）。key 形如 "{TYPE}:<pid>"，value 含字段 tag/type/pid/no/title/score/text（text 是完整题面，含接口定义、裁判样例、输入输出样例）。
2. 过滤 type === {TYPE}，取题号 {FROM_NO} 到 {TO_NO} 的 {N} 条。
3. 每条写一个文件：{WORK}/solutions/{TYPE}_<pid>.c

关键：{TYPE==6 时的说明：}这是"函数题"。PTA 上只提交被要求的函数实现，不要写 main，不要写 #include（除非题面明确要求）。题面给「函数接口定义」和「裁判测试程序样例」，只实现接口定义里声明的函数（以及内部需要的辅助函数，用 static 避免重名）。文件里只含函数定义。若题面要求"补全主函数剩余部分"，按样例里 /* 请在这里填写答案 */ 的位置补 main 剩余部分。
{TYPE==7 时的说明：}这是"编程题"：完整含 #include <stdio.h> 和 int main(void) 与 return 0;。

代码要求：
- 标准 C（gcc，C99 可用）。
- 输出格式逐字符匹配题面：空格、标点、换行、小数位、前导零。
- 数组/字符串题注意边界、'\0'、长度；整数除法/浮点除法；多组输入 EOF 循环；整行读入用 fgets 去掉换行。
- 不要注释、不要调试输出、不要打印提示语。
- 能本地 gcc 编译就用题面的「裁判测试程序样例 + 你的文件」拼接编译，按输入输出样例逐字节验证（Windows 下 CRLF 归一化成 LF 再比）。

全部完成后汇报：写了哪些文件、哪些题拿不准（题号+原因）。不要修改 problems-{SET_ID}.json，不要碰其他 type 的文件。
```

## 填空题 / 程序填空题简报模板（type 4 / 5）

```
你是 C 语言题解写手。工作目录 {WORK}

任务：为 PTA 题目集「{SET_NAME}」的 {填空题|程序填空题}（题号 {FROM_NO} 到 {TO_NO}，共 {N} 道）写答案。

步骤：
1. 读 {WORK}/.pta/problems-{SET_ID}.json，过滤 type === {4|5}，text 里每个空标成【空1】【空2】…。
2. 每道题写 {WORK}/solutions/{4|5}_<pid>.json，内容为 JSON 字符串数组，第 i 项对应【空i】应填的代码片段（原样文本，不要带题面里已有的前缀/后缀）。
   例：代码为 【空1】=fopen("output.txt",【空2】);  → ["fp", "\"r\""]
3. 需要自己补全整段上下文的（如 4-1 的循环体），根据题面代码语义推断每个空。
4. 检查数组长度 === 题面【空N】的最大编号；不要多写、不要少写。
5. 写完后用 node -e "JSON.parse(require('fs').readFileSync('<file>'))" 校验每个 JSON 文件语法。

完成后汇报：文件列表、空数、拿不准的题。不要改 problems JSON，不要碰其他 type 的文件。
```

## 主线 agent 在 subagent 返回后要做的事

1. `test -f solutions/<type>_<pid>.c` 核对文件齐全（文件名 `<type>_<pid>.c`）。
2. `node scripts/pta.mjs tasks <setId>` 生成任务清单。
3. `node scripts/pta.mjs submit <setId>` 提交。
4. `node scripts/pta.mjs verify <setId>` 验收；未通过的回炉重写。
