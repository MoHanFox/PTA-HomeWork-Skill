#!/usr/bin/env node
/**
 * pta.mjs — PTA (pintia.cn) 题目集自动化流水线
 *
 * 用法（PTA_WORK 默认当前目录，PTA_CDP 默认 http://127.0.0.1:9222）：
 *   node scripts/pta.mjs doctor
 *   node scripts/pta.mjs launch [port]
 *   node scripts/pta.mjs sets
 *   node scripts/pta.mjs index <setId>
 *   node scripts/pta.mjs fetch <setId> [--all]
 *   node scripts/pta.mjs dump <setId> [type]
 *   node scripts/pta.mjs choice <setId> <answers.json>
 *   node scripts/pta.mjs tasks <setId>
 *   node scripts/pta.mjs submit <setId>
 *   node scripts/pta.mjs verify <setId>
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const CDP = process.env.PTA_CDP || 'http://127.0.0.1:9222';
const WORK = path.resolve(process.env.PTA_WORK || process.cwd());
const DATA_DIR = path.join(WORK, '.pta');
const SOL_DIR = path.join(WORK, 'solutions');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TYPE_LABEL = { 2: '单选题', 4: '填空题', 5: '程序填空题', 6: '函数题', 7: '编程题' };

const idxPath = (setId) => path.join(DATA_DIR, `index-${setId}.json`);
const probPath = (setId) => path.join(DATA_DIR, `problems-${setId}.json`);
const taskPath = (setId) => path.join(DATA_DIR, `tasks-${setId}.json`);
const resPath = (setId) => path.join(DATA_DIR, `results-${setId}.json`);
const solPath = (type, pid) => path.join(SOL_DIR, `${type}_${pid}.c`);

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(SOL_DIR, { recursive: true });
}

// 兼容 Windows PowerShell 写出的 UTF-8 BOM
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

async function loadPlaywright() {
  try { return await import('playwright-core'); } catch { /* fallthrough */ }
  try {
    const req = createRequire(path.join(WORK, 'package.json'));
    return req('playwright-core');
  } catch { /* fallthrough */ }
  throw new Error('缺少 playwright-core：在技能目录或工作目录执行 pnpm add playwright-core');
}

async function attach() {
  const { chromium } = await loadPlaywright();
  let browser;
  try {
    browser = await chromium.connectOverCDP(CDP);
  } catch (e) {
    throw new Error(`连不上 CDP ${CDP}。先执行 node scripts/pta.mjs launch。原因: ${e.message}`);
  }
  const ctx = browser.contexts()[0] ?? (await browser.newContext());
  const pages = ctx.pages();
  let page = pages.find((p) => p.url().includes('pintia.cn')) || pages[pages.length - 1] || (await ctx.newPage());
  await page.bringToFront().catch(() => {});
  return { browser, ctx, page };
}

/* ============================ 页面提取器 ============================ */

// 在页面上下文中执行：题目列表行 -> {pid,no,title,score,passed}
function rowExtractor() {
  const rows = [];
  for (const tr of [...document.querySelectorAll('tr')].slice(1)) {
    const tds = tr.querySelectorAll('td');
    if (tds.length < 4) continue;
    const use = tds[0].querySelector('use');
    const titleDiv = tds[2].querySelector('div[id]');
    if (!titleDiv) continue;
    const href = (use && (use.getAttribute('xlink:href') || use.getAttribute('href'))) || '';
    rows.push({
      pid: titleDiv.id,
      no: tds[1].innerText.trim(),
      title: tds[2].innerText.trim(),
      score: tds[3].innerText.trim(),
      passed: href.includes('check'),
    });
  }
  return rows;
}

// 类型 4/5（填空/程序填空）页面：每道题是一个卡片，输入框 data-e2e="blankProblemAnswerInputN"
// 在页面上下文中执行：返回 [{pid,no,title,score,passed}]
function fillCardExtractor() {
  const out = [];
  const seen = new Set();
  document.querySelectorAll('input[data-e2e^="blankProblemAnswerInput"]').forEach((inp) => {
    let el = inp;
    let id = null;
    for (let i = 0; i < 16 && el; i++) {
      if (!id && /^\d{15,}$/.test(el.id || '')) id = el.id;
      el = el.parentElement;
    }
    if (!id || seen.has(id)) return;
    seen.add(id);
    const card = document.getElementById(id);
    const text = card ? (card.innerText || '') : '';
    let no = '';
    if (card) {
      for (const e of card.querySelectorAll('*')) {
        if (e.children.length === 0 && /^\d+-\d+$/.test((e.textContent || '').trim())) { no = e.textContent.trim(); break; }
      }
    }
    const sm = text.match(/评测结果\s*\n\s*([^\n]+)/);
    const scm = text.match(/分数\s*(\d+)/);
    out.push({
      pid: id,
      no,
      title: '',
      score: scm ? scm[1] : '',
      passed: sm ? sm[1].trim() === '答案正确' : false,
    });
  });
  return out;
}

// 类型 4/5 题面提取：把每个空替换成【空N】，保留代码行
function fillStatementExtractor(pid) {
  const card = document.getElementById(pid);
  if (!card) return '';
  // 只取题面主体（描述 + 行内填空代码），排除「评测结果」里上次提交的回显
  const body = card.querySelector('[class*="fillInTheBlankBody"]') || card;
  const out = [];
  let blankCount = 0;
  const mark = () => `【空${++blankCount}】`;
  const blockTags = new Set(['DIV', 'P', 'LI', 'PRE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
  const walk = (node) => {
    if (node.nodeType === 3) { out.push(node.textContent); return; }
    if (node.nodeType !== 1) return;
    const el = node;
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') { out.push(mark()); return; }
    // 输入框外层 span 里还带"1 分"分值，整块替换成空标记
    const direct = el.querySelector && el.querySelector(':scope > input, :scope > textarea');
    if (direct) { out.push(mark()); return; }
    if (['BUTTON', 'SVG', 'SCRIPT', 'STYLE'].includes(el.tagName)) return;
    if (el.classList && (el.classList.contains('cm-gutters') || el.classList.contains('cm-gutter') || el.classList.contains('cm-lineNumbers'))) return;
    if (el.classList && el.classList.contains('cm-line')) {
      for (const ch of el.childNodes) walk(ch);
      out.push('\n');
      return;
    }
    for (const ch of el.childNodes) walk(ch);
    if (blockTags.has(el.tagName)) out.push('\n');
  };
  walk(body);
  let text = out.join('');
  text = text.replace(/^\s*\d+\s*分\s*$/gm, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return text;
}

function cleanStatement(raw) {
  let t = String(raw || '');
  const s = t.indexOf('题目描述');
  if (s >= 0) t = t.slice(s);
  const e = t.indexOf('提交本题作答');
  if (e >= 0) t = t.slice(0, e);
  // 去掉编辑器区域（语言选择器 + 样例代码行）
  const lang = t.search(/\n(?:C \(gcc\)|C\+\+ \(g\+\+\)|Python[^\n]*|Java[^\n]*)\n/);
  if (lang > 0) t = t.slice(0, lang);
  t = t.replace(/^(上一题|下一题|全屏浏览|切换布局|题目描述)\s*$/gm, '');
  return t.replace(/\n{3,}/g, '\n\n').trim();
}

/* ============================ 命令 ============================ */

async function cdpVersion() {
  try {
    const r = await fetch(`${CDP}/json/version`);
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

function findBrowser() {
  const candidates = {
    win32: [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ],
    darwin: [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ],
    linux: [
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
    ],
  }[process.platform] || [];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

async function cmdDoctor() {
  const { chromium } = await loadPlaywright();
  console.log('playwright-core:', chromium ? 'ok' : 'missing');
  console.log('CDP:', CDP);
  const v = await cdpVersion();
  console.log(v ? `browser: ${v.Browser}` : 'CDP 未连接（运行 node scripts/pta.mjs launch）');
  console.log('browser exe:', findBrowser() || 'not found');
  console.log('work dir:', WORK);
  ensureDirs();
  console.log('data dir:', DATA_DIR);
  console.log('solutions:', SOL_DIR);
}

async function cmdLaunch(portArg) {
  const port = Number(portArg) || 9222;
  const exe = findBrowser();
  if (!exe) throw new Error('未找到 Edge/Chrome 可执行文件，请手工启动并带 --remote-debugging-port');
  const profile = path.join(WORK, 'edge-profile');
  fs.mkdirSync(profile, { recursive: true });
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--remote-allow-origins=*',
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ];
  const child = spawn(exe, args, { detached: true, stdio: 'ignore' });
  child.unref();
  await sleep(3000);
  const cdp = process.env.PTA_CDP || `http://127.0.0.1:${port}`;
  const r = await fetch(`${cdp}/json/version`).then((x) => x.json()).catch(() => null);
  console.log(r ? `CDP ready: ${cdp} (${r.Browser})` : `CDP 未就绪。请确认没有其他实例占用 profile，或端口被占。`);
  console.log('profile:', profile);
  console.log('提示：首次使用该 profile 需要在浏览器窗口里登录 PTA；登录一次后 cookie 会持久化。');
}

async function cmdSets() {
  const { browser, page } = await attach();
  await page.goto('https://pintia.cn/problem-sets/active', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await sleep(4000);
  const items = await page.evaluate(() => {
    const seen = new Map();
    for (const a of document.querySelectorAll('a[href*="/problem-sets/"]')) {
      const m = a.getAttribute('href').match(/\/problem-sets\/(\d+)/);
      if (!m) continue;
      const text = (a.innerText || '').replace(/\s+/g, ' ').trim();
      if (text && m[1] !== 'active' && !seen.has(m[1])) seen.set(m[1], text);
    }
    return [...seen.entries()].map(([id, text]) => ({ id, text }));
  });
  for (const it of items) console.log(`${it.id}\t${it.text.slice(0, 140)}`);
  if (!items.length) console.log('未拿到题目集（可能未登录）：请在浏览器窗口登录 pintia.cn 后重试。');
  await browser.close().catch(() => {});
}

async function doIndex(setId) {
  const { browser, page } = await attach();
  const base = `https://pintia.cn/problem-sets/${setId}/exam/problems`;
  await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await sleep(4000);
  const typesFound = await page.evaluate(() => {
    const s = new Set();
    document.querySelectorAll('a[href*="/exam/problems/type/"]').forEach((a) => {
      const m = a.getAttribute('href').match(/\/type\/(\d+)/);
      if (m) s.add(Number(m[1]));
    });
    return [...s].sort((a, b) => a - b);
  });
  const header = await page.evaluate(() => (document.body.innerText || '').split('\n').slice(0, 40).join('\n'));
  const types = {};
  for (const type of typesFound) {
    await page.goto(`${base}/type/${type}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    await sleep(3500);
    let rows;
    if (type === 4 || type === 5) {
      rows = await page.evaluate(fillCardExtractor);
    } else {
      rows = await page.evaluate(rowExtractor);
      if (type !== 2) {
        for (let g = 0; g < 8; g++) {
          const next = page.locator('button:has-text("下一页")').first();
          if (!(await next.count())) break;
          if (await next.isDisabled().catch(() => true)) break;
          await next.click({ timeout: 3000 }).catch(() => {});
          await sleep(2000);
          const more = await page.evaluate(rowExtractor);
          if (more.length <= rows.length) break;
          rows = more;
        }
      }
    }
    types[type] = { label: TYPE_LABEL[type] || `type-${type}`, problems: rows };
    console.log(`  type ${type} ${TYPE_LABEL[type] || ''}: ${rows.filter((r) => r.passed).length}/${rows.length} 通过`);
  }
  const data = { setId, updatedAt: new Date().toISOString(), header, types };
  ensureDirs();
  fs.writeFileSync(idxPath(setId), JSON.stringify(data, null, 2), 'utf8');
  await browser.close().catch(() => {});
  return data;
}

async function cmdIndex(setId) {
  const data = await doIndex(setId);
  console.log(`saved: ${idxPath(setId)}`);
  return data;
}

async function cmdFetch(setId, all) {
  ensureDirs();
  if (!fs.existsSync(idxPath(setId))) throw new Error(`没有索引：先执行 node scripts/pta.mjs index ${setId}`);
  const idx = readJson(idxPath(setId));
  const store = fs.existsSync(probPath(setId)) ? readJson(probPath(setId)) : {};
  const { browser, page } = await attach();
  for (const [typeKey, t] of Object.entries(idx.types)) {
    const type = Number(typeKey);
    if (type === 2) { console.log('跳过单选（用 dump ' + setId + ' 2 + choice 处理）'); continue; }
    if (type === 4 || type === 5) {
      // 填空/程序填空：整页一次渲染所有题目，按卡片抓
      await page.goto(`https://pintia.cn/problem-sets/${setId}/exam/problems/type/${type}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      await sleep(3500);
      for (const p of t.problems) {
        if (!all && p.passed) continue;
        const key = `${type}:${p.pid}`;
        if (store[key] && store[key].text && !all) continue;
        const text = await page.evaluate(fillStatementExtractor, p.pid);
        const url = `https://pintia.cn/problem-sets/${setId}/exam/problems/type/${type}?problemSetProblemId=${p.pid}`;
        store[key] = { type, pid: p.pid, no: p.no, title: p.title, score: p.score, url, text };
        fs.writeFileSync(probPath(setId), JSON.stringify(store, null, 2), 'utf8');
        console.log(`fetched ${p.no} (${text.length}字, ${(text.match(/【空\d+】/g) || []).length}空)`);
      }
      continue;
    }
    for (const p of t.problems) {
      if (!all && p.passed) continue;
      const key = `${type}:${p.pid}`;
      if (store[key] && store[key].text && !all) continue;
      const url = `https://pintia.cn/problem-sets/${setId}/exam/problems/type/${type}?problemSetProblemId=${p.pid}`;
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      await sleep(3200);
      const raw = await page.evaluate(() => document.body.innerText || '');
      const text = cleanStatement(raw);
      store[key] = { type, pid: p.pid, no: p.no, title: p.title, score: p.score, url, text };
      fs.writeFileSync(probPath(setId), JSON.stringify(store, null, 2), 'utf8');
      console.log(`fetched ${p.no} ${p.title} (${text.length}字)`);
    }
  }
  console.log(`total: ${Object.keys(store).length} -> ${probPath(setId)}`);
  await browser.close().catch(() => {});
}

async function cmdDump(setId, typeArg) {
  const type = Number(typeArg) || 2;
  const { browser, page } = await attach();
  await page.goto(`https://pintia.cn/problem-sets/${setId}/exam/problems/type/${type}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await sleep(4500);
  console.log(await page.evaluate(() => document.body.innerText || ''));
  await browser.close().catch(() => {});
}

async function cmdChoice(setId, answersFile) {
  if (!answersFile) throw new Error('用法: node scripts/pta.mjs choice <setId> <answers.json>');
  const answers = readJson(answersFile);
  const { browser, page } = await attach();
  await page.goto(`https://pintia.cn/problem-sets/${setId}/exam/problems/type/2`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await sleep(4500);
  for (const [pid, idx] of Object.entries(answers)) {
    const radios = page.locator(`input[type="radio"][name="${pid}"]`);
    const n = await radios.count();
    if (!n) { console.log(pid, 'not found'); continue; }
    if (Number(idx) >= n) { console.log(pid, 'index out of range', n); continue; }
    const r = radios.nth(Number(idx));
    await r.scrollIntoViewIfNeeded().catch(() => {});
    await r.click({ force: true }).catch(() => {});
    await sleep(200);
    const checked = await r.isChecked().catch(() => false);
    console.log(pid, String.fromCharCode(65 + Number(idx)), checked ? 'checked' : 'NOT CHECKED');
  }
  const save = page.locator('button:has-text("保存")').first();
  if (await save.count()) {
    await save.click();
    await sleep(2500);
  }
  const head = await page.evaluate(() => (document.body.innerText || '').split('Toggle Sidebar')[0]);
  console.log('--- overview ---');
  console.log(head.slice(0, 200));
  await browser.close().catch(() => {});
}

async function cmdTasks(setId) {
  ensureDirs();
  if (!fs.existsSync(idxPath(setId))) throw new Error(`没有索引：先执行 node scripts/pta.mjs index ${setId}`);
  const idx = readJson(idxPath(setId));
  const tasks = [];
  for (const [typeKey, t] of Object.entries(idx.types)) {
    const type = Number(typeKey);
    if (type !== 4 && type !== 5 && type !== 6 && type !== 7) continue;
    const fill = type === 4 || type === 5;
    for (const p of t.problems) {
      if (p.passed) continue;
      const file = fill ? path.join(SOL_DIR, `${type}_${p.pid}.json`) : solPath(type, p.pid);
      if (!fs.existsSync(file)) continue;
      tasks.push({ key: `${type}:${p.pid}`, type, pid: p.pid, no: p.no, title: p.title, file, kind: fill ? 'fill' : 'code' });
    }
  }
  fs.writeFileSync(taskPath(setId), JSON.stringify(tasks, null, 2), 'utf8');
  console.log(`tasks: ${tasks.length} -> ${taskPath(setId)}`);
  for (const t of tasks) console.log(`  ${t.type}/${t.no} ${t.title}`);
}

async function submitOne(page, setId, t) {
  const code = fs.readFileSync(t.file, 'utf8');
  const url = `https://pintia.cn/problem-sets/${setId}/exam/problems/type/${t.type}?problemSetProblemId=${t.pid}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(1800);
  const editors = page.locator('.cm-content');
  if ((await editors.count()) < 1) throw new Error('no .cm-content editor');
  const ed = editors.last();
  await ed.click({ position: { x: 100, y: 10 } });
  await sleep(200);
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.keyboard.insertText(code);
  await sleep(450);
  const written = await ed.innerText();
  const firstLine = code.split('\n').map((s) => s.trim()).find(Boolean) || '';
  if (firstLine && !written.includes(firstLine.slice(0, 12))) {
    return { status: 'WRITE_FAIL', detail: written.slice(0, 120) };
  }
  const btn = page.locator('button:has-text("提交本题作答")');
  if (!(await btn.count())) return { status: 'NO_SUBMIT_BTN' };
  await btn.click();
  let status = 'SUBMITTED';
  let score = '?';
  for (let i = 0; i < 8; i++) {
    await sleep(1200);
    const body = await page.evaluate(() => document.body.innerText || '');
    const pos = body.lastIndexOf('提交结果');
    if (pos < 0) continue;
    const panel = body.slice(pos);
    const sm = panel.match(/状态\s*\n\s*([^\n]+)/);
    const cm = panel.match(/分数\s*\n\s*(\d+)\s*\/\s*(\d+)/);
    if (sm) status = sm[1].trim();
    if (cm) score = `${cm[1]}/${cm[2]}`;
    break;
  }
  const ok = page.locator('button:has-text("确认")').first();
  if (await ok.count()) await ok.click({ timeout: 2500 }).catch(() => {});
  return { status, score };
}

function readFillAnswers(file) {
  const raw = fs.readFileSync(file, 'utf8');
  let v = JSON.parse(String(raw).replace(/^\uFEFF/, ''));
  if (v && !Array.isArray(v) && Array.isArray(v.answers)) v = v.answers;
  if (!Array.isArray(v)) throw new Error('填空答案文件必须是 JSON 字符串数组，或 {"answers":[...]}');
  return v.map((x) => String(x));
}

async function submitFillOne(page, setId, t) {
  const answers = readFillAnswers(t.file);
  const card = page.locator(`[id="${t.pid}"]`);
  if (!(await card.count())) return { status: 'CARD_NOT_FOUND' };
  const bodyCount = await card.locator('[class*="fillInTheBlankBody"]').count();
  const scope = bodyCount ? card.locator('[class*="fillInTheBlankBody"]').first() : card;
  const inputs = scope.locator('input, textarea');
  const n = await inputs.count();
  if (n !== answers.length) return { status: 'ANSWER_COUNT_MISMATCH', detail: `inputs=${n} answers=${answers.length}` };
  for (let i = 0; i < n; i++) {
    const inp = inputs.nth(i);
    if (await inp.isDisabled().catch(() => false)) return { status: 'INPUT_DISABLED' };
    await inp.scrollIntoViewIfNeeded().catch(() => {});
    await inp.click({ force: true }).catch(() => {});
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await inp.fill(answers[i]);
    await sleep(120);
  }
  for (let i = 0; i < n; i++) {
    const v = await inputs.nth(i).inputValue().catch(() => '');
    if (v !== answers[i]) return { status: 'WRITE_FAIL', detail: `blank ${i + 1}: ${JSON.stringify(v).slice(0, 80)}` };
  }
  // 从卡片向上找最近的「提交本题作答」按钮
  const marked = await page.evaluate((pid) => {
    const card = document.getElementById(pid);
    if (!card) return false;
    let p = card;
    for (let i = 0; i < 20 && p; i++) {
      const btns = [...p.querySelectorAll('button')].filter((b) => (b.innerText || '').includes('提交本题作答'));
      if (btns.length) { btns[0].setAttribute('data-pta-target', pid); return true; }
      p = p.parentElement;
    }
    return false;
  }, t.pid);
  if (!marked) return { status: 'NO_SUBMIT_BTN' };
  await page.locator(`button[data-pta-target="${t.pid}"]`).click();
  let status = 'SUBMITTED';
  let score = '?';
  for (let i = 0; i < 8; i++) {
    await sleep(1200);
    const body = await page.evaluate(() => document.body.innerText || '');
    const pos = body.lastIndexOf('提交结果');
    if (pos < 0) continue;
    const panel = body.slice(pos);
    const sm = panel.match(/状态\s*\n\s*([^\n]+)/);
    const cm = panel.match(/分数\s*\n\s*(\d+)\s*\/\s*(\d+)/);
    if (sm) status = sm[1].trim();
    if (cm) score = `${cm[1]}/${cm[2]}`;
    break;
  }
  const ok = page.locator('button:has-text("确认")').first();
  if (await ok.count()) await ok.click({ timeout: 2500 }).catch(() => {});
  return { status, score };
}

async function cmdSubmit(setId) {
  if (!fs.existsSync(taskPath(setId))) throw new Error(`没有任务清单：先执行 node scripts/pta.mjs tasks ${setId}`);
  const tasks = readJson(taskPath(setId));
  for (const t of tasks) {
    if (t.file && !path.isAbsolute(t.file)) t.file = path.resolve(WORK, t.file);
  }
  const results = fs.existsSync(resPath(setId)) ? readJson(resPath(setId)) : {};
  const { browser, page } = await attach();
  let currentFillType = null;
  for (const t of tasks) {
    process.stdout.write(`[${t.no}] ${(t.title || '').slice(0, 24)} ... `);
    try {
      let r;
      if (t.type === 4 || t.type === 5) {
        if (currentFillType !== t.type) {
          await page.goto(`https://pintia.cn/problem-sets/${setId}/exam/problems/type/${t.type}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
          await sleep(3500);
          currentFillType = t.type;
        }
        r = await submitFillOne(page, setId, t);
      } else {
        currentFillType = null;
        r = await submitOne(page, setId, t);
      }
      results[t.key] = { ...r, ts: Date.now() };
      console.log(r.status, r.score);
    } catch (e) {
      results[t.key] = { status: 'ERROR', detail: String(e.message).slice(0, 160), ts: Date.now() };
      console.log('ERROR', String(e.message).slice(0, 100));
    }
    fs.writeFileSync(resPath(setId), JSON.stringify(results, null, 2), 'utf8');
  }
  console.log(`done: ${tasks.length}`);
  await browser.close().catch(() => {});
}

async function cmdVerify(setId) {
  const data = await doIndex(setId);
  let all = true;
  for (const [typeKey, t] of Object.entries(data.types)) {
    const bad = t.problems.filter((p) => !p.passed);
    console.log(`${TYPE_LABEL[typeKey] || typeKey}: ${t.problems.length - bad.length}/${t.problems.length} 通过`);
    for (const p of bad) { all = false; console.log(`   未通过: ${p.no} ${p.pid} ${p.title}`); }
  }
  if (all) console.log('ALL PASSED');
}

/* ============================ CLI ============================ */
const [cmd, a1, a2, ...rest] = process.argv.slice(2);
const usage = `用法:
  node scripts/pta.mjs doctor
  node scripts/pta.mjs launch [port]
  node scripts/pta.mjs sets
  node scripts/pta.mjs index <setId>
  node scripts/pta.mjs fetch <setId> [--all]
  node scripts/pta.mjs dump <setId> [type]
  node scripts/pta.mjs choice <setId> <answers.json>
  node scripts/pta.mjs tasks <setId>
  node scripts/pta.mjs submit <setId>
  node scripts/pta.mjs verify <setId>`;

try {
  if (!cmd || cmd === 'help' || cmd === '-h' || cmd === '--help') {
    console.log(usage);
  } else if (cmd === 'doctor') {
    await cmdDoctor();
  } else if (cmd === 'launch') {
    await cmdLaunch(a1);
  } else if (cmd === 'sets') {
    await cmdSets();
  } else if (cmd === 'index') {
    await cmdIndex(a1);
  } else if (cmd === 'fetch') {
    await cmdFetch(a1, process.argv.includes('--all'));
  } else if (cmd === 'dump') {
    await cmdDump(a1, a2);
  } else if (cmd === 'choice') {
    await cmdChoice(a1, a2);
  } else if (cmd === 'tasks') {
    await cmdTasks(a1);
  } else if (cmd === 'submit') {
    await cmdSubmit(a1);
  } else if (cmd === 'verify') {
    await cmdVerify(a1);
  } else {
    console.log(usage);
    process.exitCode = 2;
  }
} catch (e) {
  console.error('ERROR:', e.message);
  process.exitCode = 1;
}

