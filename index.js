/**
 * 力扣刷题工作台 DSH 插件 - Host 侧入口
 *
 * 原则：原服务 server.js 与前端文件一律不改（core.js 是 ESM 移植副本，逻辑零改动）。
 * 插件只做三件"必须改"的事：
 *   1. 把同一套路由挂到 DSH webServer 前缀上（/leetcode 为入口，/p、/practice 让页面里的
 *      根路径绝对引用（/p/slug、/practice/css/...）在 iframe 内按原样工作。
 *   2. 两个 HTML 页在响应时注入一小段前缀修正脚本（页面里 fetch('/api/...') 指到 /leetcode），
 *      以及把"返回面板"的 window.location.href='/' 指回 /leetcode/。
 *      源文件保持原样，不落盘修改。
 *   3. 新增 POST /api/ai/chat：「问 DS」的模型通道，直接复用 DSH 已配置的模型（ctx.llm），
 *      题目信息与当前代码由 Host 自动拼进提示词，前端只负责收发。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { configureRoot, handleRequest, getRoot, getAssetRoot, clearCredential } from './lib/core.js';

export const name = 'leetcode-workbench';

export const inject = ['webServer'];

const PREFIX = '/leetcode';
const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));

// 响应期注入（源码不动）：
//   1. /api/* → /leetcode/api/*，让页面里的绝对路径在插件前缀下可用；
//   2. 记住「上次做到哪道题」，面板重开时能回到题目；
//   3. 在面板（iframe）里时，「返回面板」与仪表盘里的题目链接都交给父窗口处理，
//      这样做题页不会被销毁 —— 回到面板再回来，代码还在。
const PRELUDE = `<script>(function(){
var IN_PANEL = window.parent && window.parent !== window;
var of = window.fetch;
// 首次加载时偶发 Failed to fetch（本机并发/连接抖动），GET 失败自动重试一次，避免仪表盘三张卡一起显示「加载失败」
window.fetch = function(u, i){
  var s = ''; try { s = typeof u === 'string' ? u : (u && u.url) || ''; } catch (e) {}
  var hit = s.indexOf('/api/') === 0;
  if (hit) u = '${PREFIX}' + s;
  var pr = of.call(window, u, i);
  if (!hit) return pr;
  var method = (i && i.method) || 'GET';
  if (String(method).toUpperCase() !== 'GET') return pr;
  return pr.catch(function(err){
    return new Promise(function(r){ setTimeout(r, 350); }).then(function(){ return of.call(window, u, i); });
  });
};
function rec(){
  try {
    localStorage.setItem('lc-panel-last-path', location.pathname + location.search);
    var m = /^\\/p\\/([a-z0-9-]+)/i.exec(location.pathname);
    if (m) localStorage.setItem('lc-panel-last-problem', m[1]);
  } catch (e) {}
}
rec();
try { ['pushState','replaceState'].forEach(function(k){ var o = history[k]; history[k] = function(){ var r = o.apply(history, arguments); rec(); return r; }; }); } catch (e) {}
function post(msg){ try { window.parent.postMessage(msg, '*'); return true; } catch (e) { return false; } }
// 父窗口问「你加载的是哪个版本的前端」，用于发现面板里常驻的 iframe 已经过期
try {
  window.addEventListener('message', function(ev){
    var d = ev && ev.data;
    if (!d) return;
    if (d.t === 'lc-who') post({ t: 'lc-built', stamp: window.__LC_BUILD__ || '' });
    // 工具条「＋ 题单」按钮：让页面自己打开添加题单弹窗
    if (d.t === 'lc-open-plan' && typeof window.__lcOpenPlan === 'function') { try { window.__lcOpenPlan(); } catch (e) {} }
  });
  post({ t: 'lc-built', stamp: window.__LC_BUILD__ || '' });
} catch (e) {}
function back(ev){
  ev.preventDefault(); ev.stopPropagation();
  if (IN_PANEL && post({ t: 'lc-dash' })) return;
  location.href = '${PREFIX}/';
}
document.addEventListener('click', function(ev){
  var t = ev.target;
  if (!t || !t.closest) return;
  var a = t.closest('a');
  if (!a) return;
  var hr = a.getAttribute('href') || '';
  if (hr === '/' || hr === '') { back(ev); return; }
  if (IN_PANEL) {
    var m = /^\\/p\\/([a-z0-9-]+)/i.exec(hr);
    if (m) {
      ev.preventDefault(); ev.stopPropagation();
      post({ t: 'lc-open', slug: m[1] });
    }
  }
}, true);
// 页面就绪自检：把浏览器里真实的 DOM 状态写回 data/debug.log，用于排查「改了却没生效」
function pageReady(){
  try {
    fetch('/api/debug', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      event: 'page-ready',
      data: {
        path: location.pathname,
        build: (window.__LC_BUILD__ || '').slice(0, 24),
        addPlan: !!document.querySelector('#addPlanBtn'),
        rect: (function(){
          var b = document.querySelector('#addPlanBtn');
          if (!b) return null;
          var r = b.getBoundingClientRect();
          return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right) };
        })(),
        header: (function(){ var h = document.querySelector('.hctrl'); return h ? h.textContent.replace(/\\s+/g, ' ').trim().slice(0, 64) : ''; })(),
        w: window.innerWidth
      }
    }) });
  } catch (e) {}
}
try {
  if (document.readyState === 'complete') setTimeout(pageReady, 80);
  else window.addEventListener('load', function(){ setTimeout(pageReady, 80); });
} catch (e) {}
// 仪表盘前沿自愈：资源指纹变了就自动刷一次（每个新指纹只刷一次，最多 6 次）。
// 只对仪表盘生效——做题页里可能有没提交的代码/计时，绝不能自动刷。
try {
  if (location.pathname.indexOf('/p/') !== 0) {
    var lcReloads = 0, lcStamp = window.__LC_BUILD__ || '';
    setInterval(function(){
      if (lcReloads >= 6) return;
      fetch('${PREFIX}/api/build').then(function(r){ return r.json(); }).then(function(d){
        if (!d || !d.ok || !d.stamp || d.stamp === lcStamp) return;
        lcReloads++;
        lcStamp = d.stamp;
        var u = location.pathname === '/' ? '${PREFIX}/' : location.pathname;
        location.replace(u + (u.indexOf('?') >= 0 ? '&' : '?') + 't=' + Date.now());
      }).catch(function(){});
    }, 5000);
  }
} catch (e) {}
})();</script>`;

function send(res, code, obj) {
  const buf = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': buf.length,
    'cache-control': 'no-store',
  });
  res.end(buf);
}

/* 前端资源指纹：改动 public/ 或 practice/ 下的文件后，指纹会变。
   面板里的 iframe 是常驻的，不会自动重新加载，所以用它来判断「面板里跑的是不是最新前端」。 */
const STAMP_FILES = [
  'public/index.html', 'public/app.js', 'public/analytics.css', 'public/style.css',
  'public/tag-picker.js', 'practice/index.html', 'practice/js/app.js', 'practice/css/style.css',
];

function assetStamp() {
  const out = [];
  for (const rel of STAMP_FILES) {
    try { out.push(String(Math.round(fs.statSync(path.join(getAssetRoot(), rel)).mtimeMs))); }
    catch { out.push('0'); }
  }
  return out.join('.');
}

function serveHtml(res, file) {
  try {
    const stamp = '<script>window.__LC_BUILD__=' + JSON.stringify(assetStamp()) + ';</script>';
    const html = fs.readFileSync(file, 'utf8').replace(/<head>/i, (m) => m + stamp + PRELUDE);
    const buf = Buffer.from(html);
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': buf.length,
      'cache-control': 'no-store',
    });
    res.end(buf);
  } catch (e) {
    send(res, 500, { ok: false, error: e.message });
  }
}

/* ============================================================
 * 问 DS：提示词模板
 * ============================================================ */

const AI_SYSTEM_PROMPT = [
  '你叫 DS，是一名算法刷题教练，正在陪用户做力扣题目。',
  '',
  '回答要求：',
  '1. 用中文回答，先给结论再展开，默认控制在 400 字以内，除非用户要求深入。',
  '2. 默认只给思路、关键观察和步骤，不要直接抛出完整可提交的答案；用户明确要代码时再给。',
  '3. 代码用 Markdown 代码块并标注语言。数学与复杂度写成普通文本（如 O(n·target)、2^31-1、dp[i-x]），不要用 LaTeX 公式——这个界面不渲染公式。',
  '4. 不要复述题目原文，也不要整段复读用户贴出的代码。',
  '5. 用户的思路有错时，先指出错在哪一步（举反例最好），再给正确方向。',
  '6. 用户卡住时，从一个更小的子问题或一个具体例子切入，不要一口气讲完所有解法。',
].join('\n');

const DIFF_CN = { Easy: '简单', Medium: '中等', Hard: '困难' };

const LANG_SLUG = {
  'C++': 'cpp', Java: 'java', Python3: 'python3', Python: 'python', JavaScript: 'javascript',
  TypeScript: 'typescript', 'C#': 'csharp', C: 'c', Go: 'go', Kotlin: 'kotlin', Swift: 'swift',
  Rust: 'rust', Ruby: 'ruby', PHP: 'php', Dart: 'dart', Scala: 'scala', Elixir: 'elixir',
  Erlang: 'erlang', Racket: 'racket',
};

const DEFAULT_QUESTION = '先给我讲讲这道题的思路，不要直接给代码。';

// 题库目录（slug → 标题/难度/标签），按 mtime+size 缓存，避免每次问答重解析 1.9MB
let catalogCache = { key: '', value: null };
function readCatalogEntry(root, slug) {
  try {
    const file = path.join(root, 'data', 'problems.json');
    const st = fs.statSync(file);
    const key = st.mtimeMs + '|' + st.size;
    if (catalogCache.key !== key) {
      catalogCache = { key, value: JSON.parse(fs.readFileSync(file, 'utf8')).questions || {} };
    }
    return catalogCache.value[slug] || null;
  } catch {
    return null;
  }
}

const ENTITIES = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
function htmlToText(html) {
  if (!html) return '';
  return String(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|pre)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<sup[^>]*>(.*?)<\/sup>/gi, '^$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&(lt|gt|amp|quot|#39|nbsp);/g, (m) => ENTITIES[m] || m)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function clip(text, max) {
  const s = String(text || '');
  return s.length > max ? s.slice(0, max) + '\n…（已截断）' : s;
}

/** 首轮：把题目信息、示例、当前代码全部拼进第一条用户消息 */
function firstTurnPrompt({ entry, detail, lang, code, question }) {
  const nameCn = (entry && entry.translatedTitle) || '';
  const nameEn = (detail && detail.title) || (entry && entry.title) || '';
  const title = nameCn && nameEn && nameCn !== nameEn ? `${nameCn}（${nameEn}）` : (nameCn || nameEn);
  const id = (detail && detail.id) || (entry && entry.frontendId) || '';
  const diff = DIFF_CN[(entry && entry.difficulty) || ''] || '';
  const tags = ((entry && entry.tags) || []).map((t) => t.translatedName || t.name).filter(Boolean).join('、');
  const body = htmlToText((detail && detail.content) || '');
  const langSlug = LANG_SLUG[lang] || 'text';
  const parts = [];
  parts.push(`【题目】${id ? id + '. ' : ''}${title}${diff ? '（' + diff + '）' : ''}`);
  if (tags) parts.push(`【标签】${tags}`);
  if (body) parts.push(`【题目描述】\n${clip(body, 8000)}`);
  if (detail && detail.exampleTestcases) parts.push(`【示例输入】\n${clip(detail.exampleTestcases, 1200)}`);
  parts.push(`【我的代码 · ${lang}】\n\`\`\`${langSlug}\n${clip(code, 6000) || '（还没开始写）'}\n\`\`\``);
  parts.push(`【我的问题】\n${question || DEFAULT_QUESTION}`);
  return parts.join('\n\n');
}

/** 后续轮：history 原样传递，只在最新一条用户消息前附上「当前代码」（可能已改过） */
function followTurnPrompt({ lang, code, question }) {
  const langSlug = LANG_SLUG[lang] || 'text';
  const head = code && code.trim()
    ? `【我的代码 · ${lang}】（可能已修改）\n\`\`\`${langSlug}\n${clip(code, 6000)}\n\`\`\`\n\n`
    : '';
  return `${head}【我的问题】\n${question}`;
}

/**
 * 从题库目录 + 题目接口拼出模型请求的 messages（system 走单独字段）。
 *
 * 注意：assistant 轮必须是"完整 Message"——DSH 的请求历史里每条 assistant 消息都要带
 * id 与 source（source.kind='model' + 产出它的 provider/model）；只传 {role,content}
 * 会在适配器里崩在 source.replayState 上，表现就是第二轮开始"没有返回内容"。
 */
function buildMessages({ entry, detail, lang, code, history, provider, model }) {
  const turns = Array.isArray(history) ? history.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') : [];
  const messages = [];
  turns.forEach((m, i) => {
    const isLastUser = m.role === 'user' && i === turns.length - 1;
    let text = m.content;
    if (i === 0 && m.role === 'user') {
      text = firstTurnPrompt({ entry, detail, lang, code, question: m.content });
    } else if (isLastUser) {
      text = followTurnPrompt({ lang, code, question: m.content });
    }
    if (m.role === 'assistant') {
      messages.push({
        role: 'assistant',
        id: `ds-chat-${i}-${Math.random().toString(36).slice(2, 10)}`,
        content: [{ type: 'text', text }],
        source: { kind: 'model', provider, model },
      });
      return;
    }
    messages.push({ role: 'user', content: [{ type: 'text', text }] });
  });
  return messages;
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

/** 取题目详情：走插件自己的 problem 接口，保证与页面看到的一模一样（含中文题面） */
async function fetchProblemDetail(origin, slug) {
  try {
    const r = await fetch(`${origin}${PREFIX}/api/practice/problem?slug=${encodeURIComponent(slug)}`, {
      headers: { accept: 'application/json' },
    });
    if (!r.ok) return null;
    const d = await r.json();
    return d && d.ok ? d : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * 「问 DS」的模型配置（插件自己的 data/ai-config.json，不写 DSH 全局设置）
 * ------------------------------------------------------------------ */

function aiConfigPath() {
  return path.join(getRoot(), 'data', 'ai-config.json');
}

function readAiConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(aiConfigPath(), 'utf8'));
    if (!raw || typeof raw !== 'object') return {};
    const out = {};
    if (typeof raw.provider === 'string' && raw.provider) out.provider = raw.provider;
    if (typeof raw.model === 'string' && raw.model) out.model = raw.model;
    if (typeof raw.reasoningEffort === 'string' && raw.reasoningEffort) out.reasoningEffort = raw.reasoningEffort;
    return out;
  } catch {
    return {};
  }
}

function writeAiConfig(patch) {
  const next = { ...readAiConfig(), ...patch };
  for (const k of Object.keys(next)) if (next[k] === null || next[k] === '') delete next[k];
  try {
    fs.mkdirSync(path.dirname(aiConfigPath()), { recursive: true });
    fs.writeFileSync(aiConfigPath(), `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  } catch { /* 落盘失败不致命，下次仍按默认走 */ }
  return next;
}

/**
 * 用户没显式选推理等级时给一个「会思考」的默认值。
 * 优先模型自带的 defaultEffort，其次挑最高一档（high > medium > low），没有等级就返回 undefined。
 */
async function autoEffort(llm, provider, model) {
  if (!llm || !provider || !model || typeof llm.resolveModelInfo !== 'function') return undefined;
  try {
    const info = await llm.resolveModelInfo(provider, model);
    const reasoning = (info && info.reasoning) || {};
    const efforts = reasoning.efforts || [];
    if (!efforts.length) return undefined;
    if (reasoning.defaultEffort && efforts.some((e) => e.id === reasoning.defaultEffort)) return reasoning.defaultEffort;
    const order = ['high', 'xhigh', 'max', 'medium', 'low'];
    for (const id of order) if (efforts.some((e) => e.id === id)) return id;
    return undefined;
  } catch {
    return undefined;
  }
}

/** 解析出本次要用的 provider / model：插件里存过的配置 > 用户在 DSH 里选的默认模型 */
async function resolveModel(ctx) {
  const saved = readAiConfig();
  const llm = ctx.get('llm');
  let picked = null;
  if (saved.provider && saved.model) {
    picked = { provider: saved.provider, model: saved.model, reasoningEffort: saved.reasoningEffort, from: 'saved' };
  } else {
    try {
      const selection = ctx.get('agentDefaultModel');
      if (selection) {
        const cur = selection.currentSelection();
        if (cur && cur.provider && cur.model) picked = { provider: cur.provider, model: cur.model, reasoningEffort: cur.reasoningEffort, from: 'default' };
      }
    } catch { /* 退回下面的探测 */ }
  }
  if (!picked && llm) {
    try {
      const providers = llm.listProviders();
      for (const p of providers) {
        const name = p.id || p.provider || p.name;
        const list = await llm.listModels(name);
        if (list && list.length) { picked = { provider: name, model: list[0].id || list[0].model || list[0].name, from: 'first' }; break; }
      }
    } catch { /* 忽略 */ }
  }
  if (!picked) return null;
  if (!picked.reasoningEffort) {
    const auto = await autoEffort(llm, picked.provider, picked.model);
    if (auto) { picked.reasoningEffort = auto; picked.effortAuto = true; }
  }
  return picked;
}

/** 收集可选的 provider/model（供前端下拉框） */
async function listModelChoices(llm) {
  const providers = [];
  let raw = [];
  try { raw = llm.listProviders() || []; } catch { raw = []; }
  for (const p of raw) {
    const name = p.id || p.provider || p.name;
    if (!name) continue;
    let models = [];
    try { models = (await llm.listModels(name)) || []; } catch { models = []; }
    providers.push({
      provider: name,
      label: p.name || name,
      models: models.map((m) => ({ id: m.id || m.model || m.name, name: m.name || m.id || m.model || m.name })).filter((m) => m.id),
    });
  }
  return providers;
}

/** 某个 provider/model 支持的推理等级 */
async function resolveEfforts(llm, provider, model) {
  if (!provider || !model || typeof llm.resolveModelInfo !== 'function') return { efforts: [], defaultEffort: undefined };
  try {
    const info = await llm.resolveModelInfo(provider, model);
    const efforts = (info && info.reasoning && info.reasoning.efforts) || [];
    return {
      efforts: efforts.map((e) => ({ id: e.id, name: e.name || e.id, description: e.description })),
      defaultEffort: info && info.reasoning ? info.reasoning.defaultEffort : undefined,
    };
  } catch {
    return { efforts: [], defaultEffort: undefined };
  }
}

/** GET /api/ai/config：可选模型清单 + 当前选择；带 provider/model 时附带该模型的推理等级 */
async function handleAiConfigGet(ctx, res, url) {
  const llm = ctx.get('llm');
  if (!llm) return send(res, 503, { ok: false, error: '当前 DSH 没有可用的模型服务（ctx.llm）' });
  const current = await resolveModel(ctx);
  const qp = url.searchParams;
  const qProvider = qp.get('provider') || (current && current.provider);
  const qModel = qp.get('model') || (current && current.model);
  const providers = await listModelChoices(llm);
  const { efforts, defaultEffort } = await resolveEfforts(llm, qProvider, qModel);
  const saved = readAiConfig();
  return send(res, 200, {
    ok: true,
    saved,
    current,
    providers,
    efforts,
    defaultEffort: defaultEffort || null,
    effortsFor: qProvider && qModel ? { provider: qProvider, model: qModel } : null,
  });
}

/** POST /api/ai/config：保存插件内选择（provider / model / reasoningEffort） */
async function handleAiConfigPost(ctx, req, res) {
  let body;
  try { body = await readBody(req); } catch (e) { return send(res, 400, { ok: false, error: '请求体解析失败: ' + e.message }); }
  const patch = {};
  if (typeof body.provider === 'string') patch.provider = body.provider.trim();
  if (typeof body.model === 'string') patch.model = body.model.trim();
  if (typeof body.reasoningEffort === 'string') patch.reasoningEffort = body.reasoningEffort.trim();
  if (body.reset === true) {
    const saved = writeAiConfig({ provider: null, model: null, reasoningEffort: null });
    return send(res, 200, { ok: true, saved });
  }
  if (!patch.provider && !patch.model && !Object.prototype.hasOwnProperty.call(patch, 'reasoningEffort')) {
    return send(res, 400, { ok: false, error: '缺少 provider/model/reasoningEffort' });
  }
  // 校验推理等级是否属于该模型（不合法就明确报错，避免请求期 UNSUPPORTED_REASONING_EFFORT）
  const llm = ctx.get('llm');
  const effProvider = patch.provider || readAiConfig().provider;
  const effModel = patch.model || readAiConfig().model;
  if (Object.prototype.hasOwnProperty.call(patch, 'reasoningEffort') && patch.reasoningEffort && llm) {
    const { efforts } = await resolveEfforts(llm, effProvider, effModel);
    if (efforts.length && !efforts.some((e) => e.id === patch.reasoningEffort)) {
      return send(res, 400, { ok: false, error: `模型 ${effModel} 不支持推理等级 ${patch.reasoningEffort}`, efforts });
    }
  }
  // 换模型时若旧等级不被支持，顺手清掉，避免带着不兼容的等级发请求
  if ((patch.provider || patch.model) && llm) {
    const saved = readAiConfig();
    if (saved.reasoningEffort && !patch.reasoningEffort) {
      const { efforts } = await resolveEfforts(llm, patch.provider || saved.provider, patch.model || saved.model);
      if (efforts.length && !efforts.some((e) => e.id === saved.reasoningEffort)) patch.reasoningEffort = '';
    }
  }
  const saved = writeAiConfig(patch);
  return send(res, 200, { ok: true, saved });
}

/** POST /api/ai/chat：SSE 流式返回（data: {"type":"delta","text":"…"}） */
async function handleAiChat(ctx, req, res) {
  let body;
  try {
    body = await readBody(req);
  } catch (e) {
    return send(res, 400, { ok: false, error: '请求体解析失败: ' + e.message });
  }
  const slug = String(body.slug || '').trim();
  const lang = String(body.lang || 'C++');
  const code = String(body.code || '');
  const history = Array.isArray(body.messages) ? body.messages : [];
  if (!slug) return send(res, 400, { ok: false, error: '缺少 slug' });
  if (!history.length) return send(res, 400, { ok: false, error: '缺少 messages' });

  const llm = ctx.get('llm');
  if (!llm) return send(res, 503, { ok: false, error: '当前 DSH 没有可用的模型服务（ctx.llm）' });
  const target = await resolveModel(ctx);
  if (!target) return send(res, 503, { ok: false, error: '未找到可用的模型，请先在 DSH 里选择模型' });

  const root = getRoot();
  const entry = readCatalogEntry(root, slug);
  const detail = await fetchProblemDetail(ctx.webServer.getOrigin(), slug);
  const messages = buildMessages({ entry, detail, lang, code, history, provider: target.provider, model: target.model });

  const ac = new AbortController();
  req.on('close', () => ac.abort());

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  const write = (obj) => { try { res.write('data: ' + JSON.stringify(obj) + '\n\n'); } catch { /* 连接已断 */ } };
  write({ type: 'meta', provider: target.provider, model: target.model, reasoningEffort: target.reasoningEffort || '', effortAuto: !!target.effortAuto });

  let reason = '';
  const debug = !!body.debug;
  try {
    for await (const chunk of llm.stream({
      provider: target.provider,
      model: target.model,
      ...(target.reasoningEffort === undefined ? {} : { reasoningEffort: target.reasoningEffort }),
      system: AI_SYSTEM_PROMPT,
      messages,
      maxTokens: 4096,
      signal: ac.signal,
    })) {
      if (chunk.type === 'text-delta') write({ type: 'delta', text: chunk.text });
      else if (chunk.type === 'reasoning-delta') write({ type: 'reasoning', text: chunk.text });
      else if (chunk.type === 'finish') reason = typeof chunk.reason === 'string' ? chunk.reason : (debug ? JSON.stringify(chunk.reason || '') : '');
      else if (chunk.type === 'error') {
        reason = JSON.stringify(chunk.failure || chunk).slice(0, 400);
        write({ type: 'error', message: (chunk.failure && chunk.failure.message) || '模型返回错误' });
      } else if (debug) write({ type: 'raw', kind: chunk.type, dump: JSON.stringify(chunk).slice(0, 400) });
    }
    if (!ac.signal.aborted) write({ type: 'done', reason });
  } catch (e) {
    if (!ac.signal.aborted) write({ type: 'error', message: e && e.message ? e.message : String(e) });
  }
  try { res.end(); } catch { /* 已关闭 */ }
}

/* ================= 登录：从浏览器自动获取力扣 Cookie =================
 * 力扣没有登录接口，登录态只能是 Cookie（csrftoken + LEETCODE_SESSION）。
 * 直接读 Edge/Chrome 的 Cookies 库不可行：Chrome 127+ 用 App-Bound Encryption（v20），
 * 且浏览器运行时库文件被独占锁 —— 无浏览器自身服务/管理员权限解不开。
 * 所以走「独立 profile + 调试端口」：用插件自己的 user-data-dir 开一个登录窗，
 * 用户在里面登录一次，插件通过 CDP 的 Network.getAllCookies 读明文 Cookie，
 * 验证通过后写入 data/config.json。不碰默认浏览器、不装扩展、不要管理员权限。 */
const BROWSER_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const BROWSER_LOGIN_POLL_MS = 1500;

let browserLogin = {
  state: 'idle', // idle | starting | waiting | ok | error
  message: '',
  username: '',
  browser: '',
  port: 0,
  child: null,
  timer: null,
  startedAt: 0,
};

function findBrowserExe() {
  const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
  const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  const cands = [
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    local ? path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ].filter(Boolean);
  for (const exe of cands) {
    try { if (fs.existsSync(exe)) return exe; } catch { /* 忽略 */ }
  }
  return '';
}

/** 一次性 CDP 调用（打开 WS → 发一条命令 → 关掉） */
function cdpOnce(wsUrl, method, params, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    let ws = null;
    let done = false;
    const finish = (fn, arg) => {
      if (done) return;
      done = true;
      clearTimeout(to);
      try { if (ws) ws.close(); } catch { /* 忽略 */ }
      fn(arg);
    };
    const to = setTimeout(() => finish(reject, new Error('CDP 超时')), timeoutMs);
    try { ws = new WebSocket(wsUrl); } catch (e) { return finish(reject, e); }
    ws.onopen = () => {
      try { ws.send(JSON.stringify({ id: 1, method, params: params || {} })); } catch (e) { finish(reject, e); }
    };
    ws.onmessage = (ev) => {
      let msg = null;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ''); } catch { return; }
      if (!msg || msg.id !== 1) return;
      if (msg.error) finish(reject, new Error(msg.error.message || 'CDP 错误'));
      else finish(resolve, msg.result);
    };
    ws.onerror = () => finish(reject, new Error('CDP 连接失败'));
  });
}

/** 等浏览器把调试端口写进 profile 下的 DevToolsActivePort */
async function readDevToolsPort(dir, ms = 25000) {
  const file = path.join(dir, 'DevToolsActivePort');
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const port = Number(String(fs.readFileSync(file, 'utf8')).split('\n')[0]);
      if (port > 0) return port;
    } catch { /* 还没写出来 */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('浏览器调试端口未就绪');
}

async function readBrowserCookies(port) {
  const r = await fetch(`http://127.0.0.1:${port}/json/list`);
  const list = await r.json();
  const targets = Array.isArray(list) ? list : [];
  const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || targets.find((t) => t.webSocketDebuggerUrl);
  if (!page) return [];
  const res = await cdpOnce(page.webSocketDebuggerUrl, 'Network.getAllCookies');
  return res && Array.isArray(res.cookies) ? res.cookies : [];
}

/** 把 leetcode.cn 的 Cookie 拼成请求头串；没有登录态就返回空串 */
function leetcodeCookieString(cookies) {
  const picked = cookies.filter((c) => {
    const d = String(c.domain || '').replace(/^\./, '');
    return d === 'leetcode.cn' || d.endsWith('.leetcode.cn');
  });
  const session = picked.find((c) => c.name === 'LEETCODE_SESSION' && c.value && c.value.length > 8);
  if (!session) return '';
  return picked.map((c) => `${c.name}=${c.value}`).join('; ');
}

function killBrowser(child) {
  if (!child) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill('SIGTERM');
    }
  } catch { /* 忽略 */ }
}

function resetBrowserLogin(state, message, username) {
  if (browserLogin.timer) { clearInterval(browserLogin.timer); browserLogin.timer = null; }
  killBrowser(browserLogin.child);
  browserLogin = {
    state,
    message: message || '',
    username: username || '',
    browser: browserLogin.browser,
    port: 0,
    child: null,
    timer: null,
    startedAt: browserLogin.startedAt,
  };
}

function browserLoginSnapshot() {
  return {
    ok: true,
    state: browserLogin.state,
    message: browserLogin.message,
    username: browserLogin.username,
    browser: browserLogin.browser,
  };
}

async function startBrowserLogin(ctx) {
  if (browserLogin.state === 'starting' || browserLogin.state === 'waiting') {
    return { ok: true, state: browserLogin.state, message: browserLogin.message, browser: browserLogin.browser };
  }
  const exe = findBrowserExe();
  if (!exe) return { ok: false, error: '没有找到 Edge 或 Chrome，请手动粘贴 Cookie' };
  const dir = path.join(getRoot(), 'browser-profile');
  fs.mkdirSync(dir, { recursive: true });
  try { fs.rmSync(path.join(dir, 'DevToolsActivePort'), { force: true }); } catch { /* 忽略 */ }

  let child = null;
  try {
    child = spawn(exe, [
      `--user-data-dir=${dir}`,
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=Translate',
      '--disk-cache-size=10485760',
      '--window-size=1080,820',
      'https://leetcode.cn/accounts/login/',
    ], { stdio: 'ignore', detached: false });
  } catch (e) {
    return { ok: false, error: '启动浏览器失败：' + (e.message || e) };
  }

  browserLogin = {
    state: 'starting',
    message: '正在打开登录窗口…',
    username: '',
    browser: path.basename(exe).replace(/\.exe$/i, ''),
    port: 0,
    child,
    timer: null,
    startedAt: Date.now(),
  };

  child.on('exit', () => {
    if (browserLogin.state === 'starting' || browserLogin.state === 'waiting') {
      resetBrowserLogin('error', '登录窗口已关闭');
    }
  });

  const origin = ctx.webServer.getOrigin();
  (async () => {
    let port = 0;
    try {
      port = await readDevToolsPort(dir);
    } catch (e) {
      if (browserLogin.state !== 'ok') resetBrowserLogin('error', '登录窗口没起来：' + (e.message || e));
      return;
    }
    browserLogin.port = port;
    browserLogin.state = 'waiting';
    browserLogin.message = '请在登录窗口里登录力扣，登录后会自动读取';
    browserLogin.timer = setInterval(async () => {
      if (browserLogin.state !== 'waiting') return;
      if (Date.now() - browserLogin.startedAt > BROWSER_LOGIN_TIMEOUT_MS) {
        resetBrowserLogin('error', '等了太久没登录，已关闭登录窗口，请重试');
        return;
      }
      try {
        const cookie = leetcodeCookieString(await readBrowserCookies(browserLogin.port));
        if (!cookie) return;
        const r = await fetch(`${origin}${PREFIX}/api/cookie`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin },
          body: JSON.stringify({ cookie }),
        });
        const j = await r.json().catch(() => null);
        if (j && j.ok) {
          resetBrowserLogin('ok', '登录成功', j.username || '');
        } else if (j && j.error) {
          browserLogin.message = '读到 Cookie 但验证未通过：' + j.error + '（继续登录后会自动重试）';
        }
      } catch { /* 下一轮再试 */ }
    }, BROWSER_LOGIN_POLL_MS);
  })();

  return { ok: true, state: 'starting', message: browserLogin.message, browser: browserLogin.browser };
}

// 资源根：插件包自身（内含 public/ 与 practice/）。开发布局下插件目录在项目里、
// 项目根才有这两个目录时优先用项目根，这样改前端文件不用同步副本。
function resolveAssetRoot() {
  const has = (dir) => fs.existsSync(path.join(dir, 'public')) && fs.existsSync(path.join(dir, 'practice'));
  const parent = path.resolve(PLUGIN_DIR, '..');
  if (has(parent)) return parent;
  if (has(PLUGIN_DIR)) return PLUGIN_DIR;
  return parent;
}

// 数据根：config.root > 开发布局（项目根有 data/）> DSH_HOME/.dsh-deepleet > 用户目录下 .dsh-deepleet
// 数据里有登录凭证与 1.9MB 题库缓存，绝不放进插件包。
function resolveDataRoot(config) {
  if (config && typeof config.root === 'string' && config.root) return path.resolve(config.root);
  const parent = path.resolve(PLUGIN_DIR, '..');
  if (fs.existsSync(path.join(parent, 'public')) && fs.existsSync(path.join(parent, 'data'))) return parent;
  const home = process.env.DSH_HOME || process.env.DSH_PROFILE_HOME || '';
  if (home) return path.join(path.resolve(home), 'leetcode-data');
  return path.join(os.homedir(), '.dsh-deepleet');
}

export function apply(ctx, config) {
  const assetRoot = resolveAssetRoot();
  const dataRoot = resolveDataRoot(config);
  configureRoot({ assetRoot, dataRoot }, {
    error: (...args) => console.error('[leetcode-workbench]', ...args),
  });
  fs.mkdirSync(path.join(dataRoot, 'data'), { recursive: true });

  const handler = async (req, res, mountPrefix) => {
    const origin = req.headers.origin;
    if (origin && origin !== ctx.webServer.getOrigin()) {
      return send(res, 403, { ok: false, error: 'E_ORIGIN' });
    }
    try {
      const pathname = new URL(req.url, 'http://localhost').pathname;
      const p = mountPrefix === PREFIX
        ? (pathname === PREFIX ? '/' : pathname.slice(PREFIX.length) || '/')
        : pathname;
      // 「问 DS」：模型通道（插件新增，原服务没有这个接口）
      if (mountPrefix === PREFIX && p === '/api/ai/chat') {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method not allowed' });
        return await handleAiChat(ctx, req, res);
      }
      // 「问 DS」：模型 / 推理等级配置
      if (mountPrefix === PREFIX && p === '/api/ai/config') {
        const url = new URL(req.url, 'http://localhost');
        if (req.method === 'GET') return await handleAiConfigGet(ctx, res, url);
        if (req.method === 'POST') return await handleAiConfigPost(ctx, req, res);
        return send(res, 405, { ok: false, error: 'method not allowed' });
      }
      // 登录：打开独立登录窗 + 从浏览器读 Cookie（原服务只有手动粘贴 + 扩展两条路）
      if (mountPrefix === PREFIX && p === '/api/login/browser/start') {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method not allowed' });
        return send(res, 200, await startBrowserLogin(ctx));
      }
      if (mountPrefix === PREFIX && p === '/api/login/browser/poll') {
        if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'method not allowed' });
        return send(res, 200, browserLoginSnapshot());
      }
      if (mountPrefix === PREFIX && p === '/api/login/browser/cancel') {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method not allowed' });
        resetBrowserLogin('idle', '');
        return send(res, 200, { ok: true });
      }
      // 退出登录 / 切换账号：清掉本机保存的 Cookie（已同步的提交记录保留）
      if (mountPrefix === PREFIX && p === '/api/logout') {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method not allowed' });
        try {
          await readBody(req, 64 * 1024);
        } catch { /* 没 body 也允许 */ }
        const prev = clearCredential();
        resetBrowserLogin('idle', '');
        return send(res, 200, { ok: true, username: prev || '' });
      }
      // 诊断：当前用的资源根与数据根（排查"数据放哪了/页面从哪加载"）
      if (mountPrefix === PREFIX && p === '/api/which') {
        return send(res, 200, { ok: true, assetRoot: getAssetRoot(), dataRoot: getRoot() });
      }
      // 前端资源指纹（面板据此判断 iframe 是否已过期）
      if (mountPrefix === PREFIX && p === '/api/build') {
        return send(res, 200, { ok: true, stamp: assetStamp() });
      }
      // 前端诊断日志（排查「切回面板丢失做题现场」这类客户端问题）
      if (mountPrefix === PREFIX && p === '/api/debug') {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method not allowed' });
        try {
          const body = await readBody(req, 256 * 1024);
          const text = (typeof body === 'string' ? body : JSON.stringify(body)).slice(0, 4000);
          fs.appendFileSync(path.join(getRoot(), 'data', 'debug.log'), new Date().toISOString() + ' ' + text + '\n');
        } catch { /* 诊断失败不影响功能 */ }
        res.writeHead(204, { 'cache-control': 'no-store' });
        return res.end();
      }
      // /leetcode/p/<slug> 这种带前缀的做题页地址，页面里的 slug 解析会把前缀算进题名
      // （表现为「题目不存在：/leetcode/p/xxx」），统一 302 到根路径 /p/<slug>。
      if (mountPrefix === PREFIX && (p === '/p' || p.startsWith('/p/'))) {
        const q = (req.url || '').indexOf('?');
        const tail = q >= 0 ? req.url.slice(q) : '';
        res.writeHead(302, { location: p + tail, 'cache-control': 'no-store' });
        return res.end();
      }
      // 两个 HTML 页：响应期注入前缀修正脚本（源文件不动）
      if (req.method === 'GET' && (p === '/' || p === '/p' || p.startsWith('/p/'))) {
        return serveHtml(res, p === '/' ? path.join(getAssetRoot(), 'public', 'index.html') : path.join(getAssetRoot(), 'practice', 'index.html'));
      }
      await handleRequest(req, res, p);
    } catch (e) {
      send(res, 500, { ok: false, error: e.message });
    }
  };

  for (const mount of [PREFIX, '/p', '/practice']) {
    ctx.effect(() => ctx.webServer.register({
      kind: 'prefix',
      path: mount,
      handler: (req, res) => handler(req, res, mount),
    }));
  }

  // 插件卸载/重载时把登录窗收掉，避免留下孤儿浏览器进程
  ctx.effect(() => () => resetBrowserLogin('idle', ''));
}
