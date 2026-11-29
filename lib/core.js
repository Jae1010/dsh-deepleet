/**
 * 力扣刷题统计 - 核心服务（DSH 插件 Host 侧）
 * 由原 server.js 移植：零依赖，从 leetcode.cn 拉取提交记录与题库目录。
 * 数据保存在 <root>/data/ 目录（含登录凭证，请勿外传该目录）。
 * root 由插件 apply() 通过 configureRoot() 注入（默认是插件目录的上一级，即原服务目录）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
// 资源根（公共页面、practice 页面、内置题单、VERSION，随包分发，只读）
// 与数据根（data/ 下的凭证、提交记录、题库缓存，可写、不进包）分开：
// 开发时两者都是原服务目录；发布安装后资源在包目录内，数据落在 DSH_HOME 下。
let ASSET_ROOT = path.resolve(PLUGIN_DIR, '..');
let DATA_ROOT = path.resolve(PLUGIN_DIR, '..');
let PUBLIC_DIR = path.join(ASSET_ROOT, 'public');
let DATA_DIR = path.join(DATA_ROOT, 'data');
let BUILTIN_PLANS_FILE = path.join(ASSET_ROOT, 'builtin-plans.json');
let APP_VERSION = 'dev';
let FILES = {};
let BUILTIN_PLANS = {};
let logger = null;

/**
 * 配置资源根与数据根。
 * @param {string | { assetRoot?: string, dataRoot?: string }} root 字符串时等价于同时指定两者
 * @param {{ error?: Function } | null} log 日志
 */
export function configureRoot(root, log) {
  const opts = typeof root === 'string' || root == null ? { assetRoot: root, dataRoot: root } : root;
  ASSET_ROOT = path.resolve(opts.assetRoot || path.resolve(PLUGIN_DIR, '..'));
  DATA_ROOT = path.resolve(opts.dataRoot || opts.assetRoot || path.resolve(PLUGIN_DIR, '..'));
  PUBLIC_DIR = path.join(ASSET_ROOT, 'public');
  DATA_DIR = path.join(DATA_ROOT, 'data');
  BUILTIN_PLANS_FILE = path.join(ASSET_ROOT, 'builtin-plans.json');
  APP_VERSION = (() => {
    try { return fs.readFileSync(path.join(ASSET_ROOT, 'VERSION'), 'utf8').trim(); } catch { return 'dev'; }
  })();
  FILES = {
    config: path.join(DATA_DIR, 'config.json'),
    submissions: path.join(DATA_DIR, 'submissions.json'),
    problems: path.join(DATA_DIR, 'problems.json'),
    plans: path.join(DATA_DIR, 'plans.json'),
    meta: path.join(DATA_DIR, 'meta.json'),
  };
  BUILTIN_PLANS = (readJson(BUILTIN_PLANS_FILE, {}).plans) || {};
  logger = log || null;
  migrateBuiltInPlans();
}
const SITE = 'https://leetcode.cn';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const PAGE_LIMIT = 40;
const MAX_PAGES = 1000;
// 提交列表接口限流较狠：请求过快会返回不含 submissions_dump 的空响应（并非到底），必须放慢并重试
const REQUEST_GAP_MS = 1500;
// 题库目录（题目难度/标签/slug）变化极慢，缓存 30 天，日常增量同步不再全量重拉；
// 若做了目录里还没有的新题，resolve 阶段发现标题匹配不上会自动刷新目录兜底。
const CATALOG_TTL_MS = 30 * 24 * 3600 * 1000;
const PLAN_TTL_MS = 7 * 24 * 3600 * 1000; // 题单详情缓存 7 天
const DEFAULT_PLANS = ['programming-skills', 'top-100-liked', 'code-thinking'];
// 各版本新增的内置题单：迁移时只补上比当前安装更新的那批
const BUILTIN_PLAN_RELEASES = [
  { version: 1, slugs: ['code-thinking'] },
  { version: 2, slugs: ['lingshen-le1700', 'lingshen-unrated', 'lingshen-gt1700'] },
];
const BUILTIN_PLANS_VERSION = BUILTIN_PLAN_RELEASES[BUILTIN_PLAN_RELEASES.length - 1].version;

// ---------- 小工具 ----------

// 按 mtime+size 缓存 JSON 解析结果：problems.json 约 1.9MB，每次 /api/data 都重读会明显拖慢
const jsonCache = new Map();
function readJson(file, fallback) {
  try {
    const st = fs.statSync(file);
    const key = st.mtimeMs + '|' + st.size;
    const hit = jsonCache.get(file);
    if (hit && hit.key === key) return hit.value;
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    jsonCache.set(file, { key, value });
    return value;
  } catch { return fallback; }
}
function writeJson(file, obj) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 新增内置题单时为已有安装执行一次迁移；用户迁移后主动移除题单不会被再次添加。
function migrateBuiltInPlans() {
  const config = readJson(FILES.config, {});
  const from = config.builtinPlansVersion || 0;
  if (from >= BUILTIN_PLANS_VERSION) return;
  const added = BUILTIN_PLAN_RELEASES
    .filter((r) => r.version > from)
    .flatMap((r) => r.slugs)
    .filter((slug) => BUILTIN_PLANS[slug]);
  const current = Array.isArray(config.plans) ? config.plans : DEFAULT_PLANS;
  config.plans = [...new Set([...current, ...added])];
  config.builtinPlansVersion = BUILTIN_PLANS_VERSION;
  writeJson(FILES.config, config);
}

async function withRetry(fn, tries = 4) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) {
      lastErr = e;
      if (e && e.fatal) throw e;
      await sleep(2500 * (i + 1)); // 被限流时退避等待
    }
  }
  throw lastErr;
}

function baseHeaders(cookie) {
  const m = /(?:^|;\s*)csrftoken=([^;]+)/.exec(cookie || '');
  return {
    ...(cookie ? { cookie } : {}),   // 未登录时不要发空 Cookie 头，力扣按匿名请求处理
    'user-agent': UA,
    referer: SITE + '/',
    origin: SITE,
    ...(m ? { 'x-csrftoken': decodeURIComponent(m[1]) } : {}),
  };
}

// ---------- 力扣接口 ----------

async function gql(cookie, query, variables, signal) {
  const res = await fetch(SITE + '/graphql/', {
    method: 'POST',
    headers: { ...baseHeaders(cookie), 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch {
    const err = new Error(`力扣接口返回异常（HTTP ${res.status}），登录状态可能已失效`);
    if (res.status === 403 || res.status === 401) err.fatal = true;
    throw err;
  }
  if (json.errors && json.errors.length) {
    throw new Error('力扣接口错误: ' + json.errors.map((e) => e.message).join('; '));
  }
  return json.data;
}

async function fetchUserStatus(cookie) {
  const data = await gql(cookie, 'query { userStatus { isSignedIn username } }', {}, AbortSignal.timeout(10000));
  if (!data || !data.userStatus || typeof data.userStatus.isSignedIn !== 'boolean') {
    throw new Error('力扣未返回登录状态');
  }
  return data.userStatus;
}

// --- 提交记录（REST 优先，GraphQL 兜底；两者都不含题目 slug，slug 由题库目录按标题解析） ---

function normalizeRestSubmission(s) {
  return {
    id: String(s.id),
    slug: s.title_slug || null,
    title: s.title || '',
    status: s.status_display || '',
    lang: s.lang || '',
    ts: Number(s.timestamp) || 0,
  };
}

async function fetchSubmissionPageREST(cookie, offset, lastKey) {
  const u = `${SITE}/api/submissions/?offset=${offset}&limit=${PAGE_LIMIT}&lastkey=${encodeURIComponent(lastKey || '')}`;
  const res = await fetch(u, { headers: baseHeaders(cookie) });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch {
    const err = new Error(`提交列表接口返回异常（HTTP ${res.status}），登录状态可能已失效`);
    if (res.status === 403 || res.status === 401) err.fatal = true;
    throw err;
  }
  if (res.status === 401) {
    const err = new Error('力扣登录状态已失效，请在设置中重新登录');
    err.fatal = true;
    throw err;
  }
  if (res.status === 403) {
    const err = new Error('力扣拒绝了本次访问（HTTP 403），请重新登录；若仍失败，请稍后再试');
    err.fatal = true;
    throw err;
  }
  if (res.status === 429) {
    throw new Error('提交列表请求过于频繁（HTTP 429），稍后重试');
  }
  // 限流时会返回不含 submissions_dump 的响应体，抛错交给 withRetry 退避重试，
  // 否则会被误判为“没有更多数据”而丢失历史提交
  if (!('submissions_dump' in json)) {
    throw new Error(`提交列表返回异常（HTTP ${res.status}），稍后重试`);
  }
  return {
    submissions: json.submissions_dump.map(normalizeRestSubmission),
    hasNext: !!json.has_next,
    lastKey: json.last_key || null,
  };
}

const GQL_SUBMISSIONS = `query submissionList($offset: Int!, $limit: Int!, $lastKey: String) {
  submissionList(offset: $offset, limit: $limit, lastKey: $lastKey) {
    lastKey
    hasNext
    submissions { id title statusDisplay lang timestamp }
  }
}`;

async function fetchSubmissionPageGQL(cookie, offset, lastKey) {
  const data = await gql(cookie, GQL_SUBMISSIONS, { offset, limit: PAGE_LIMIT, lastKey });
  const list = data && data.submissionList;
  if (!list) throw new Error('submissionList 返回为空');
  return {
    submissions: (list.submissions || []).map((s) => ({
      id: String(s.id),
      slug: null,
      title: s.title || '',
      status: s.statusDisplay || '',
      lang: s.lang || '',
      ts: Number(s.timestamp) || 0,
    })),
    hasNext: !!list.hasNext,
    lastKey: list.lastKey || null,
  };
}

let submissionApi = null; // 'rest' | 'gql'
async function fetchSubmissionPage(cookie, offset, lastKey) {
  if (submissionApi === 'rest') return fetchSubmissionPageREST(cookie, offset, lastKey);
  if (submissionApi === 'gql') return fetchSubmissionPageGQL(cookie, offset, lastKey);
  try {
    const page = await fetchSubmissionPageREST(cookie, offset, lastKey);
    submissionApi = 'rest';
    return page;
  } catch (e) {
    if (e.fatal) throw e;
    const page = await fetchSubmissionPageGQL(cookie, offset, lastKey);
    submissionApi = 'gql';
    return page;
  }
}

// --- 题库目录：一次拉全，包含 中文标题 / slug / 难度 / 标签 ---

const GQL_PROBLEMSET = `query problemsetQuestionList($categorySlug: String, $skip: Int, $limit: Int, $filters: QuestionListFilterInput) {
  problemsetQuestionList(categorySlug: $categorySlug, skip: $skip, limit: $limit, filters: $filters) {
    hasMore
    questions {
      difficulty
      frontendQuestionId
      title
      titleCn
      titleSlug
      topicTags { name nameTranslated slug }
    }
  }
}`;

const DIFF_MAP = { EASY: 'Easy', MEDIUM: 'Medium', HARD: 'Hard' };

// 会员题集合：problemsetQuestionList 的 QuestionLightNode 没有 isPaidOnly 字段，
// 改从 /api/problems/all/ 取（每项 stat.question__title_slug + paid_only），一次请求拿全量。
async function fetchPaidSet(cookie) {
  const res = await fetch(SITE + '/api/problems/all/', { headers: baseHeaders(cookie) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  const pairs = Array.isArray(data && data.stat_status_pairs) ? data.stat_status_pairs : [];
  const set = new Set();
  for (const p of pairs) {
    const st = p && p.stat;
    if (p && p.paid_only && st && st.question__title_slug) set.add(st.question__title_slug);
  }
  return set;
}

async function fetchCatalog(cookie, onProgress) {
  const questions = {};
  let paidSet = null;
  try {
    paidSet = await withRetry(() => fetchPaidSet(cookie));
  } catch (e) {
    logger?.error?.('fetchPaidSet failed: ' + (e && e.message));
  }
  let skip = 0;
  const limit = 100;
  for (let page = 0; page < 200; page++) {
    const data = await withRetry(() => gql(cookie, GQL_PROBLEMSET, { categorySlug: '', skip, limit, filters: {} }));
    const node = data && data.problemsetQuestionList;
    const qs = (node && node.questions) || [];
    for (const q of qs) {
      if (!q.titleSlug) continue;
      questions[q.titleSlug] = {
        slug: q.titleSlug,
        frontendId: q.frontendQuestionId || '',
        title: q.title || '',
        translatedTitle: q.titleCn || q.title || '',
        difficulty: DIFF_MAP[q.difficulty] || q.difficulty || 'Unknown',
        isPaidOnly: paidSet ? paidSet.has(q.titleSlug) : false,
        tags: (q.topicTags || []).map((t) => ({
          slug: t.slug, name: t.name, translatedName: t.nameTranslated || t.name,
        })),
      };
    }
    if (onProgress) onProgress(Object.keys(questions).length);
    if (!node || !node.hasMore || qs.length === 0) break;
    skip += limit;
    await sleep(250);
  }
  return questions;
}

// 标题 -> 候选 slug 集合。力扣有大量中文同名题（如 242 与 LCR 032 都叫「有效的字母异位词」），
// 提交列表接口只给中文标题，故同名标题会对应多个 slug，无法仅凭标题区分。
function buildTitleIndex(questions) {
  const map = new Map();
  const add = (t, slug) => {
    if (!t) return;
    if (!map.has(t)) map.set(t, new Set());
    map.get(t).add(slug);
  };
  for (const q of Object.values(questions)) { add(q.title, q.slug); add(q.translatedTitle, q.slug); }
  return map;
}

// 第一步：能用标题唯一确定的直接定 slug；同名题清空 slug 并收集起来，交给详情接口逐条精确解析。
// slugSrc='detail' 表示已由提交详情确认，最可信，永不回退为标题猜测。
function resolveByTitle(submissions, titleMap) {
  const ambiguous = [];
  let unresolved = 0;
  for (const s of submissions) {
    if (s.slugSrc === 'detail' && s.slug) continue; // 已精确确认
    const cands = titleMap.get(s.title);
    if (!cands || cands.size === 0) { s.slug = s.slug || null; if (!s.slug) unresolved++; continue; }
    if (cands.size === 1) { s.slug = [...cands][0]; s.slugSrc = 'title'; continue; }
    // 同名题：标题匹配不可信，清空等详情核对
    s.slug = null; delete s.slugSrc;
    ambiguous.push(s);
  }
  return { ambiguous, unresolved };
}

const GQL_SUBMISSION_DETAIL = `query submissionDetail($submissionId: ID!) {
  submissionDetail(submissionId: $submissionId) { question { titleSlug } }
}`;

// 按提交 id 查真实题目 slug（用于同名题精确归属）
async function fetchSubmissionSlug(cookie, id) {
  const data = await gql(cookie, GQL_SUBMISSION_DETAIL, { submissionId: String(id) });
  const q = data && data.submissionDetail && data.submissionDetail.question;
  return q ? q.titleSlug : null;
}

// --- 题单（官方 studyplan）---

const GQL_STUDY_PLAN = `query studyPlanV2Detail($planSlug: String!) {
  studyPlanV2Detail(planSlug: $planSlug) {
    slug
    name
    questionNum
    planSubGroups { name questionNum questions { titleSlug difficulty } }
  }
}`;

async function fetchPlanDetail(cookie, planSlug) {
  const data = await gql(cookie, GQL_STUDY_PLAN, { planSlug });
  const p = data && data.studyPlanV2Detail;
  if (!p) return null;
  return {
    slug: p.slug,
    name: p.name,
    questionNum: p.questionNum || 0,
    groups: (p.planSubGroups || []).map((g) => ({
      name: g.name,
      questionNum: g.questionNum || (g.questions || []).length,
      questions: (g.questions || []).map((q) => ({ slug: q.titleSlug, difficulty: DIFF_MAP[q.difficulty] || q.difficulty })),
    })),
    fetchedAt: Date.now(),
  };
}

/* 提示的中文翻译：力扣 GraphQL 的 problemsetQuestionHints 带 translationList，
   question.hints 只有英文原文。取中文，失败则回落到英文。 */
const ZH_HINTS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const zhHintsCache = new Map();
const GQL_QUESTION_HINTS = `query problemsetQuestionHints($questionSlug: String!) { problemsetQuestionHints(questionSlug: $questionSlug) { content translationList { lang content } } }`;

async function fetchZhHints(cookie, slug) {
  const hit = zhHintsCache.get(slug);
  if (hit && Date.now() - hit.at < ZH_HINTS_TTL_MS) return hit.hints;
  const data = await gql(cookie, GQL_QUESTION_HINTS, { questionSlug: slug });
  const list = data && data.problemsetQuestionHints;
  if (!Array.isArray(list) || !list.length) return null;
  const hints = list.map((h) => {
    const zh = (h.translationList || []).find((t) => t && t.lang === 'ZH_CN');
    return (zh && zh.content) || h.content || '';
  }).filter(Boolean);
  if (!hints.length) return null;
  zhHintsCache.set(slug, { at: Date.now(), hints });
  return hints;
}

/* ---------- 力扣收藏夹 ----------
   QuestionNode 上没有「是否已收藏」字段，只能读收藏夹成员来判断：
   collectionFavoriteLists 拿收藏夹，startToPracticeQuestion 拿夹内题目。 */
const FAV_TTL_MS = 60 * 1000;
const favListsCache = new Map();   // cookie 指纹 -> { at, lists }
const favQuestionsCache = new Map(); // favoriteSlug -> { at, questions }

const GQL_FAVORITE_LISTS = `query collectionFavoriteLists {
  myCreatedFavoriteList { favorites { name slug questionNumber favoriteType isPublicFavorite } }
  myCollectedFavoriteList { favorites { name slug questionNumber creator { userSlug realName } } }
}`;

const FAV_FILTERS_V2 = {
  filterCombineType: 'ALL',
  statusFilter: { questionStatuses: [], operator: 'IS' },
  difficultyFilter: { difficulties: [], operator: 'IS' },
  languageFilter: { languageSlugs: [], operator: 'IS' },
  topicFilter: { topicSlugs: [], operator: 'IS' },
  acceptanceFilter: {},
  frequencyFilter: {},
  frontendIdFilter: {},
  lastSubmittedFilter: {},
  publishedFilter: {},
  companyFilter: { companySlugs: [], operator: 'IS' },
  positionFilter: { positionSlugs: [], operator: 'IS' },
  positionLevelFilter: { positionLevelSlugs: [], operator: 'IS' },
  contestPointFilter: { contestPoints: [], operator: 'IS' },
  premiumFilter: { premiumStatus: [], operator: 'IS' },
};

const GQL_FAVORITE_QUESTION_LIST = `query favoriteQuestionList($favoriteSlug: String!, $filtersV2: QuestionFilterInput, $sortBy: QuestionSortByInput, $limit: Int, $skip: Int, $version: String = "v2") {
  favoriteQuestionList(favoriteSlug: $favoriteSlug, filtersV2: $filtersV2, sortBy: $sortBy, limit: $limit, skip: $skip, version: $version) {
    questions { difficulty questionFrontendId status title titleSlug translatedTitle paidOnly isInMyFavorites }
    totalLength hasMore
  }
}`;

/* 收藏 / 取消收藏：官网用的是 V2 这一对（名字取自力扣 cn-frontendx 前端 bundle）
   - addQuestionToDefaultFavoriteV2(questionSlug)              收进「我的收藏」（默认夹），即官网星标的行为
   - removeQuestionFromFavoriteV2(favoriteSlug, questionSlug)  必须带收藏夹 slug；
     旧的 removeQuestionFromFavorite(questionSlug) 已经不好用了，只会回「发生未知错误，请联系管理员。」 */
const GQL_ADD_FAVORITE = `mutation addQuestionToDefaultFavoriteV2($questionSlug: String!) { addQuestionToDefaultFavoriteV2(questionSlug: $questionSlug) { ok error } }`;
const GQL_REMOVE_FAVORITE = `mutation removeQuestionFromFavoriteV2($favoriteSlug: String!, $questionSlug: String!) { removeQuestionFromFavoriteV2(favoriteSlug: $favoriteSlug, questionSlug: $questionSlug) { ok error } }`;

function favKey(cookie) {
  return String(cookie || '').slice(-24);
}

async function fetchFavoriteLists(cookie) {
  const key = favKey(cookie);
  const hit = favListsCache.get(key);
  if (hit && Date.now() - hit.at < FAV_TTL_MS) return hit.lists;
  const data = await gql(cookie, GQL_FAVORITE_LISTS, {});
  const created = (((data || {}).myCreatedFavoriteList || {}).favorites || []).map((f) => ({
    name: f.name || '', slug: f.slug || '', total: Number(f.questionNumber) || 0, owned: true,
  }));
  const collected = (((data || {}).myCollectedFavoriteList || {}).favorites || []).map((f) => ({
    name: f.name || '', slug: f.slug || '', total: Number(f.questionNumber) || 0,
    owned: false, creator: (f.creator && (f.creator.realName || f.creator.userSlug)) || '',
  }));
  const lists = [...created, ...collected].filter((l) => l.slug);
  favListsCache.set(key, { at: Date.now(), lists });
  return lists;
}

async function fetchFavoriteQuestions(cookie, favoriteSlug) {
  const hit = favQuestionsCache.get(favoriteSlug);
  if (hit && Date.now() - hit.at < FAV_TTL_MS) return hit.questions;
  const all = [];
  const PAGE = 100;
  for (let skip = 0; skip < 1000; skip += PAGE) {
    const data = await gql(cookie, GQL_FAVORITE_QUESTION_LIST, {
      favoriteSlug,
      filtersV2: FAV_FILTERS_V2,
      sortBy: { sortField: 'CUSTOM', sortOrder: 'ASCENDING' },
      limit: PAGE,
      skip,
      version: 'v2',
    });
    const page = (data && data.favoriteQuestionList) || {};
    const questions = Array.isArray(page.questions) ? page.questions : [];
    for (const q of questions) {
      if (!q || !q.titleSlug) continue;
      all.push({
        slug: q.titleSlug,
        num: String(q.questionFrontendId || ''),
        title: q.title || '',
        zh: q.translatedTitle || '',
        difficulty: q.difficulty || '',
        paid: !!q.paidOnly,
        status: q.status || '',
        faved: !!q.isInMyFavorites,
      });
    }
    if (!page.hasMore || !questions.length) break;
  }
  favQuestionsCache.set(favoriteSlug, { at: Date.now(), questions: all });
  return all;
}

function clearFavCache() {
  favListsCache.clear();
  favQuestionsCache.clear();
}

/* ---------- 竞赛（周赛 / 双周赛） ---------- */
const GQL_ALL_CONTESTS = `query { allContests { title titleSlug startTime } }`;
const CONTEST_TTL_MS = 10 * 60 * 1000;
const DEFAULT_CONTEST_DURATION = 5400;   // 90 分钟，力扣周赛固定
let contestCache = { at: 0, data: null };

async function fetchContestInfo(cookie, slug) {
  const r = await fetch(SITE + '/contest/api/info/' + encodeURIComponent(slug) + '/', { headers: baseHeaders(cookie) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  const c = j.contest || {};
  return {
    slug: c.title_slug || slug,
    title: c.title || '',
    startTime: c.start_time || 0,
    duration: c.duration || DEFAULT_CONTEST_DURATION,
    userNum: typeof j.user_num === 'number' ? j.user_num : null,
    registered: !!j.registered,
    premium: !!j.containsPremium,
  };
}

/* 未来（含正在进行的）+ 最近几场已结束的；只为未来场次补单场详情 */
async function fetchContests(cookie, force) {
  const now = Date.now();
  if (!force && contestCache.data && now - contestCache.at < CONTEST_TTL_MS) return contestCache.data;
  const data = await gql(cookie, GQL_ALL_CONTESTS, {});
  const list = (data.allContests || [])
    .map((c) => ({ title: c.title, slug: c.titleSlug, startTime: c.startTime }))
    .filter((c) => c.slug && c.startTime);
  const secNow = Math.floor(now / 1000);
  const upcoming = list
    .filter((c) => c.startTime + DEFAULT_CONTEST_DURATION > secNow)
    .sort((a, b) => a.startTime - b.startTime)
    .slice(0, 4);
  const past = list
    .filter((c) => c.startTime + DEFAULT_CONTEST_DURATION <= secNow)
    .sort((a, b) => b.startTime - a.startTime)
    .slice(0, 5);

  const detailed = [];
  for (const c of upcoming) {
    let info = null;
    try { info = await fetchContestInfo(cookie, c.slug); } catch (e) {
      logger?.error?.('fetchContestInfo failed: ' + ((e && e.message) || e));
    }
    detailed.push(info ? { ...c, ...info, title: info.title || c.title } : { ...c, duration: DEFAULT_CONTEST_DURATION });
  }

  const payload = { ok: true, updatedAt: now, now: secNow, upcoming: detailed, past };
  contestCache = { at: now, data: payload };
  return payload;
}


function enabledPlanSlugs() {
  const config = readJson(FILES.config, {});
  return Array.isArray(config.plans) ? config.plans : DEFAULT_PLANS;
}

function readPlanCache() {
  const cache = readJson(FILES.plans, {});
  return { ...(cache.plans || {}), ...BUILTIN_PLANS };
}

function writePlanCache(plans) {
  const remotePlans = Object.fromEntries(
    Object.entries(plans).filter(([slug]) => !BUILTIN_PLANS[slug])
  );
  writeJson(FILES.plans, { plans: remotePlans });
}

// "YYYY-MM-DD" -> 当天 0 点的本地毫秒时间戳（服务端与前端同机，时区一致）
function parseLocalDate(input) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(input || '').trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return dt.getTime();
}

// 轮次修正：planRounds[slug] = { round?, startedAt? }，覆盖由 planRestarts 推出的默认值
function readRoundMeta(config, slug) {
  const all = config.planRounds || {};
  const meta = all[slug];
  return meta && typeof meta === 'object' ? meta : {};
}

function writeRoundMeta(config, slug, meta) {
  config.planRounds = config.planRounds || {};
  const clean = {};
  if (Number.isFinite(meta.round) && meta.round >= 1) clean.round = Math.floor(meta.round);
  if (Number.isFinite(meta.startedAt) && meta.startedAt > 0) clean.startedAt = meta.startedAt;
  if (Object.keys(clean).length) config.planRounds[slug] = clean;
  else delete config.planRounds[slug];
}

// 从用户输入（slug 或题单页 URL）提取 slug
function parsePlanSlug(input) {
  const s = String(input || '').trim();
  const m = /studyplan\/([a-z0-9-]+)/i.exec(s);
  if (m) return m[1].toLowerCase();
  return /^[a-z0-9-]+$/i.test(s) ? s.toLowerCase() : null;
}

// 退出登录：只清掉凭证（Cookie 与账号名），已同步的提交记录仍然保留
export function clearCredential() {
  const config = readJson(FILES.config, {});
  delete config.cookie;
  writeJson(FILES.config, config);
  const meta = readJson(FILES.meta, {});
  const prev = meta.username || '';
  meta.username = '';
  writeJson(FILES.meta, meta);
  return prev;
}

function saveCredential(cookie, username) {
  const config = readJson(FILES.config, {});
  config.cookie = cookie;
  writeJson(FILES.config, config);
  const meta = readJson(FILES.meta, {});
  meta.username = username || '';
  writeJson(FILES.meta, meta);
}

// ---------- 同步任务 ----------

let syncState = {
  running: false,
  phase: 'idle', // idle | catalog | submissions | resolve | done | error
  message: '',
  added: 0,
  error: null,
};

async function runSync() {
  const config = readJson(FILES.config, {});
  if (!config.cookie) throw new Error('尚未登录');
  syncState = { running: true, phase: 'catalog', message: '正在检查题库目录…', added: 0, error: null };

  // 1. 题库目录（过期则刷新）
  let catalog = readJson(FILES.problems, null);
  let catalogFresh = false;
  const refreshCatalog = async () => {
    syncState.phase = 'catalog';
    const questions = await fetchCatalog(config.cookie, (n) => {
      syncState.message = `正在更新题库目录…已获取 ${n} 题`;
    });
    catalog = { fetchedAt: Date.now(), questions };
    writeJson(FILES.problems, catalog);
    catalogFresh = true;
  };
  if (!catalog || !catalog.questions || (Date.now() - (catalog.fetchedAt || 0)) > CATALOG_TTL_MS) {
    await refreshCatalog();
  }

  // 2. 拉取提交记录。历史版本曾把限流误判为“到底”导致漏数据，
  //    因此在完成过一次完整拉取（meta.fullSyncV2）之前不做增量截断
  syncState.phase = 'submissions';
  syncState.message = '正在拉取提交记录…';
  const meta0 = readJson(FILES.meta, {});
  const existing = readJson(FILES.submissions, []);
  const byId = new Map(existing.map((s) => [s.id, s]));
  const incremental = byId.size > 0 && meta0.fullSyncV2 === true;
  let offset = 0, lastKey = null, pages = 0, stop = false;
  while (!stop && pages < MAX_PAGES) {
    const page = await withRetry(() => fetchSubmissionPage(config.cookie, offset, lastKey));
    pages++;
    let hitKnown = false;
    for (const s of page.submissions) {
      if (byId.has(s.id)) { hitKnown = true; continue; }
      byId.set(s.id, s);
      syncState.added++;
    }
    syncState.message = `正在拉取提交记录…已获取 ${pages} 页，新增 ${syncState.added} 条`;
    // 列表按时间倒序：完整拉取过一次之后，遇到已知提交即可停止（更早的都已同步）
    if ((incremental && hitKnown) || !page.hasNext || page.submissions.length === 0) stop = true;
    offset += PAGE_LIMIT;
    lastKey = page.lastKey;
    if (!stop) await sleep(REQUEST_GAP_MS);
  }

  // 3. 解析题目 slug：先按标题（唯一即定），同名题再逐条查提交详情精确归属
  syncState.phase = 'resolve';
  syncState.message = '正在匹配题目信息…';
  const all = [...byId.values()].sort((a, b) => b.ts - a.ts);
  let { ambiguous, unresolved } = resolveByTitle(all, buildTitleIndex(catalog.questions));
  // 有标题在目录里找不到（新题上线而目录旧），强制刷新目录再试一次
  if (unresolved > 0 && !catalogFresh) {
    await refreshCatalog();
    ({ ambiguous, unresolved } = resolveByTitle(all, buildTitleIndex(catalog.questions)));
  }
  // 同名题：逐条查提交详情拿真实 slug（结果记为 detail，永久缓存，增量时不再重复查）
  if (ambiguous.length) {
    let done = 0;
    for (const s of ambiguous) {
      try {
        // 详情接口限流时会返回空（question=null），视作可重试而非放弃
        const slug = await withRetry(async () => {
          const sl = await fetchSubmissionSlug(config.cookie, s.id);
          if (!sl) throw new Error('详情暂无返回（可能被限流）');
          return sl;
        }, 4);
        s.slug = slug; s.slugSrc = 'detail';
      } catch (e) {
        logger?.error(`提交详情解析失败 id=${s.id}: ${e.message}`);
      }
      done++;
      syncState.message = `正在核对同名题目…${done}/${ambiguous.length}`;
      if (done % 5 === 0) writeJson(FILES.submissions, all); // 增量落盘，中断可续
      await sleep(REQUEST_GAP_MS);
    }
    unresolved = all.filter((s) => !s.slug).length;
  }
  writeJson(FILES.submissions, all);

  // 4. 刷新已启用题单的详情（新启用 / 过期的才拉）
  syncState.phase = 'plans';
  const planCache = readPlanCache();
  for (const slug of enabledPlanSlugs()) {
    const cached = planCache[slug];
    if (cached && (cached.builtIn || (Date.now() - (cached.fetchedAt || 0)) < PLAN_TTL_MS)) continue;
    syncState.message = `正在更新题单「${slug}」…`;
    try {
      const detail = await withRetry(() => fetchPlanDetail(config.cookie, slug), 2);
      if (detail) planCache[slug] = detail;
    } catch (e) {
      logger?.error(`题单拉取失败 ${slug}: ${e.message}`);
    }
    await sleep(400);
  }
  writePlanCache(planCache);

  const meta = readJson(FILES.meta, {});
  meta.lastSync = Date.now();
  meta.fullSyncV2 = true; // 已完成一次完整拉取，后续可增量
  writeJson(FILES.meta, meta);

  syncState.running = false;
  syncState.phase = 'done';
  syncState.message = `同步完成：新增 ${syncState.added} 条提交，共 ${all.length} 条` +
    (unresolved ? `（${unresolved} 条未能匹配到题目）` : '');
}

function startSync() {
  if (syncState.running) return;
  runSync().catch((e) => {
    logger?.error('同步失败:', e);
    syncState.running = false;
    syncState.phase = 'error';
    syncState.error = e.message;
    syncState.message = '同步失败: ' + e.message;
  });
}

// ---------- HTTP 服务 ----------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, code, obj) {
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 5e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

// DSH 插件入口：p 为去掉 /leetcode 前缀后的 pathname，req/res 为 Node 原生对象。
// 返回 true 表示已处理；false 表示未命中路由（调用方可走静态资源逻辑）。
export async function handleRequest(req, res, p) {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (p === '/api/status' && req.method === 'GET') {
      const config = readJson(FILES.config, {});
      const meta = readJson(FILES.meta, {});
      const subs = readJson(FILES.submissions, []);
      return sendJson(res, 200, {
        appVersion: APP_VERSION,
        hasCookie: !!config.cookie,
        username: meta.username || null,
        lastSync: meta.lastSync || null,
        submissionCount: subs.length,
        sync: syncState,
      });
    }
    if (p === '/api/auth/status' && req.method === 'GET') {
      const config = readJson(FILES.config, {});
      if (!config.cookie) return sendJson(res, 200, { state: 'signed_out' });
      try {
        const status = await fetchUserStatus(config.cookie);
        return sendJson(res, 200, status.isSignedIn
          ? { state: 'signed_in', username: status.username || '' }
          : { state: 'expired' });
      } catch (e) {
        return sendJson(res, 200, { state: 'unknown' });
      }
    }
    if (p === '/api/data' && req.method === 'GET') {
      const catalog = readJson(FILES.problems, {});
      const planCache = readPlanCache();
      const config = readJson(FILES.config, {});
      const restarts = config.planRestarts || {};
      const plans = enabledPlanSlugs()
        .map((s) => planCache[s])
        .filter(Boolean)
        .map((d) => ({
          ...d,
          restarts: restarts[d.slug] || [],
          roundMeta: readRoundMeta(config, d.slug),
        }));
      const payload = {
        submissions: readJson(FILES.submissions, []),
        problems: catalog.questions || {},
        plans,
        meta: readJson(FILES.meta, {}),
      };
      // 2MB 的大响应：给 ETag，页面上重复打开面板时可走 304，避免每次全量重传
      const sig = [FILES.problems, FILES.submissions, FILES.meta, FILES.config, FILES.plans]
        .map((f) => { try { const s = fs.statSync(f); return s.size + ':' + Math.round(s.mtimeMs); } catch { return '0'; } })
        .join('|');
      const etag = 'W/"d' + Buffer.from(sig).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 30) + '"';
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { etag, 'cache-control': 'no-cache' });
        return res.end();
      }
      const body = JSON.stringify(payload);
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-cache',
        etag,
        'content-length': Buffer.byteLength(body),
      });
      return res.end(body);
    }
    // 重刷：记录一个重刷时间点，该题单进度从此刻重新计数（提交历史不受影响）
    if (p === '/api/plans/restart' && req.method === 'POST') {
      const body = await readBody(req);
      const slug = parsePlanSlug(body.slug);
      if (!slug) return sendJson(res, 400, { ok: false, error: '题单不存在' });
      const config = readJson(FILES.config, {});
      config.planRestarts = config.planRestarts || {};
      config.planRestarts[slug] = config.planRestarts[slug] || [];
      config.planRestarts[slug].push(Date.now());
      // 若此前手工修正过轮次，新一轮在修正值上 +1；起始日回落到本次重刷时间
      const meta = readRoundMeta(config, slug);
      if (Number.isFinite(meta.round)) writeRoundMeta(config, slug, { round: meta.round + 1 });
      else writeRoundMeta(config, slug, {});
      writeJson(FILES.config, config);
      const round = readRoundMeta(config, slug).round || config.planRestarts[slug].length + 1;
      return sendJson(res, 200, { ok: true, round });
    }
    // 取消最近一次重刷，回到上一轮的计数
    if (p === '/api/plans/restart-cancel' && req.method === 'POST') {
      const body = await readBody(req);
      const slug = parsePlanSlug(body.slug);
      const config = readJson(FILES.config, {});
      if (config.planRestarts && Array.isArray(config.planRestarts[slug])) {
        config.planRestarts[slug].pop();
        const meta = readRoundMeta(config, slug);
        if (Number.isFinite(meta.round)) writeRoundMeta(config, slug, { round: Math.max(1, meta.round - 1) });
        else writeRoundMeta(config, slug, {});
        writeJson(FILES.config, config);
      }
      return sendJson(res, 200, { ok: true });
    }
    // 手工修正轮次编号与本轮起始日
    if (p === '/api/plans/round' && req.method === 'POST') {
      const body = await readBody(req);
      const slug = parsePlanSlug(body.slug);
      if (!slug || !enabledPlanSlugs().includes(slug)) {
        return sendJson(res, 400, { ok: false, error: '题单不存在' });
      }
      const round = Number(body.round);
      if (!Number.isFinite(round) || round < 1 || round > 999) {
        return sendJson(res, 400, { ok: false, error: '轮次请填 1 ~ 999 的整数' });
      }
      const config = readJson(FILES.config, {});
      const meta = { ...readRoundMeta(config, slug) };
      // 起始日：body 里没这个字段 = 不改动；给了空值 = 清除（回落到重刷时间／最早一次 AC）
      if (Object.prototype.hasOwnProperty.call(body, 'startedAt')) {
        if (body.startedAt) {
          const ts = parseLocalDate(body.startedAt);
          if (ts === null) return sendJson(res, 400, { ok: false, error: '起始日期格式不对' });
          if (ts > Date.now()) return sendJson(res, 400, { ok: false, error: '起始日期不能晚于今天' });
          meta.startedAt = ts;
        } else {
          delete meta.startedAt;
        }
      }
      // 轮次与默认推算值一致时不落盘，保持配置干净
      const restarts = (config.planRestarts || {})[slug] || [];
      if (Math.floor(round) === restarts.length + 1) delete meta.round;
      else meta.round = Math.floor(round);
      writeRoundMeta(config, slug, meta);
      writeJson(FILES.config, config);
      return sendJson(res, 200, { ok: true, round: Math.floor(round) });
    }
    if (p === '/api/plans/add' && req.method === 'POST') {
      const body = await readBody(req);
      const slug = parsePlanSlug(body.slug);
      if (!slug) return sendJson(res, 400, { ok: false, error: '无法识别题单，请输入题单页链接或 slug' });
      const config = readJson(FILES.config, {});
      const planCache = readPlanCache();
      if (!planCache[slug]) {
        if (!config.cookie) return sendJson(res, 400, { ok: false, error: '请先登录力扣账号' });
        try {
          const detail = await fetchPlanDetail(config.cookie, slug);
          if (!detail) return sendJson(res, 404, { ok: false, error: `没有找到题单「${slug}」，请检查链接` });
          planCache[slug] = detail;
          writePlanCache(planCache);
        } catch (e) {
          return sendJson(res, 400, { ok: false, error: '题单获取失败: ' + e.message });
        }
      }
      const slugs = enabledPlanSlugs();
      if (!slugs.includes(slug)) {
        config.plans = [...slugs, slug];
        writeJson(FILES.config, config);
      }
      return sendJson(res, 200, { ok: true, plan: planCache[slug] });
    }
    if (p === '/api/plans/remove' && req.method === 'POST') {
      const body = await readBody(req);
      const slug = parsePlanSlug(body.slug);
      const config = readJson(FILES.config, {});
      config.plans = enabledPlanSlugs().filter((s) => s !== slug);
      writeJson(FILES.config, config);
      return sendJson(res, 200, { ok: true });
    }

    // ---------- 刷题页路由 ----------
    if (p.startsWith('/p/')) {
      const fileP = path.join(ASSET_ROOT, 'practice', 'index.html');
      try {
        const buf = fs.readFileSync(fileP);
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(buf);
      } catch (e) {
        res.writeHead(404); return res.end('Not Found');
      }
    }

    // ---------- 刷题 API ----------
    if (p === '/api/practice/health' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, credentials: !!readJson(FILES.config, {}).cookie, base: SITE });
    }

    // ---------- 本地判题（JS 语言，无凭据，纯本地执行）----------
    if (p === '/api/run' && req.method === 'POST') {
      const body = await readBody(req);
      const code = String(body.typed_code || body.code || '');
      const lang = String(body.lang || 'js');
      const tests = Array.isArray(body.tests) ? body.tests : [];
      const fnName = String(body.fnName || '');
      const results = [];
      const os = await import('node:os');
      const { execSync } = await import('node:child_process');

      for (const tc of tests) {
        const inp = String(tc.input || '');
        const expected = String(tc.expected || '');
        const args = Array.isArray(tc.args) ? tc.args : [];
        let actual = 'ERROR';
        let error = null;

        try {
          if (lang === 'js' || lang === 'JavaScript') {
            const wrapper = [code,
              "const __args = " + JSON.stringify(args) + ";",
              "try {",
              "  let fn = (typeof " + fnName + " === 'function') ? " + fnName + " : null;",
              "  if (!fn) throw new Error('未找到 ' + " + JSON.stringify(fnName) + " + ' 函数');",
              "  const __r = fn(...__args);",
              "  process.stdout.write('__R__' + JSON.stringify(__r) + '__E__');",
              "} catch (e) {",
              "  process.stderr.write(e.message || String(e));",
              "  process.exit(1);",
              "}"
            ].join(String.fromCharCode(10));
            const tmp = path.join(os.tmpdir(), 'lc_' + Date.now() + '_' + Math.random().toString(36).slice(2) + '.js');
            fs.writeFileSync(tmp, wrapper);
            try {
              const out = execSync('"' + process.execPath + '" "' + tmp + '"', { encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] });
              actual = out.includes('__R__') ? out.split('__R__')[1].split('__E__')[0] : out.trim();
            } catch (e) {
              error = String(e.stderr || e.message || '').trim();
            }
            try { fs.unlinkSync(tmp); } catch {}
          } else if (lang === 'Python3' || lang === 'python3') {
            const wrapper = [code,
              "import json, sys",
              "__args = " + JSON.stringify(args),
              "try:",
              "    __r = Solution()." + fnName + "(*__args)",
              "    print('__R__' + json.dumps(__r) + '__E__')",
              "except Exception as e:",
              "    print(e, file=sys.stderr)",
              "    sys.exit(1)"
            ].join(String.fromCharCode(10));
            const tmp = path.join(os.tmpdir(), 'lc_' + Date.now() + '_' + Math.random().toString(36).slice(2) + '.py');
            fs.writeFileSync(tmp, wrapper);
            try {
              const out = execSync('python "' + tmp + '"', { encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] });
              actual = out.includes('__R__') ? out.split('__R__')[1].split('__E__')[0] : out.trim();
            } catch (e) {
              error = String(e.stderr || e.message || '').trim();
            }
            try { fs.unlinkSync(tmp); } catch {}
          } else if (lang === 'C++' || lang === 'cpp' || lang === 'C++') {
            error = '本地环境未安装 g++，无法判题 C++ 代码（建议切换为 JavaScript 或 Python3）';
          } else if (lang === 'Java') {
            error = '本地环境未安装 javac，无法判题 Java 代码（建议切换为 JavaScript 或 Python3）';
          } else {
            error = '暂不支持 ' + lang + ' 语言的本地判题';
          }
        } catch (e) {
          error = String(e.message || e);
        }

        const pass = !error && expected !== '' && (String(actual) === expected || String(actual).trim() === expected.trim() || JSON.stringify(JSON.parse(actual)) === JSON.stringify(JSON.parse(expected.replace(/^"|"$/g, ''))) );
        results.push({ name: tc.name || '', input: inp, expected, actual: error ? 'ERROR' : actual, pass, error });
      }
      return sendJson(res, 200, { results });
    }

if (p === '/api/practice/run' && req.method === 'POST') {
      const body = await readBody(req);
      const slug = String(body.slug || '');
      const lang = String(body.lang || 'javascript');
      const typed_code = String(body.typed_code || body.code || '');
      const question_id = String(body.question_id || '');
      const tests = Array.isArray(body.tests) ? body.tests : [];
      const config = readJson(FILES.config, {});
      if (!config.cookie) {
        return sendJson(res, 401, { detail: '未配置力扣 Cookie，无法运行代码。请在看板右上角「登录力扣」粘贴 Cookie 后重试。' });
      }
      // 走力扣官方 submit + check 接口（与提交同一套链路，无需本地安装任何语言环境）
      const m = /(?:^|;\s*)csrftoken=([^;]+)/.exec(config.cookie || '');
      const headers = { cookie: config.cookie, 'user-agent': UA, referer: SITE + '/', origin: SITE, 'content-type': 'application/json', ...(m ? { 'x-csrftoken': decodeURIComponent(m[1]) } : {}) };
      let sid = null;
      try {
        const submitRes = await fetch(`${SITE}/problems/${slug}/submit/`, { method: 'POST', headers, body: JSON.stringify({ lang, question_id, typed_code }) });
        try { sid = (await submitRes.json()).submission_id; } catch { sid = null; }
      } catch (e) {
        return sendJson(res, 502, { detail: '官方运行请求失败: ' + e.message });
      }
      if (!sid) return sendJson(res, 400, { detail: '官方运行被拒绝，检查登录状态或语言参数' });
      const checkUrl = `${SITE}/submissions/detail/${sid}/check/`;
      const start = Date.now();
      let official = null;
      while (Date.now() - start < 30000) {
        await sleep(1200);
        try {
          const chk = await fetch(checkUrl, { headers });
          const d = await chk.json();
          if (d.state === 'SUCCESS') { official = d; break; }
        } catch {}
      }
      if (!official) return sendJson(res, 408, { detail: '官方运行超时（30s）', submission_id: sid });
      // 将官方结果拆解为每个用例的展示格式（力扣官方返回整体通过/不通过）
      const allPass = official.status_msg === 'Accepted';
      const errText = allPass ? null : (official.status_msg === 'Wrong Answer' ? '解答错误' : (official.status_msg || '未通过'));
      const results = tests.map(tc => ({
        name: tc.name || '',
        input: String(tc.input || ''),
        expected: String(tc.expected || ''),
        actual: String(official.code_output || ''),
        pass: allPass,
        error: errText
      }));
      return sendJson(res, 200, { results });
    }

if (p === '/api/practice/submit' && req.method === 'POST') {
      const body = await readBody(req);
      const slug = String(body.slug || 'longest-substring-without-repeating-characters');
      const config = readJson(FILES.config, {});
      if (!config.cookie) return sendJson(res, 401, { ok: false, detail: '未配置力扣凭据：请在看板右上角「登录力扣」粘贴 Cookie' });
      const lang = String(body.lang || 'javascript');
      const question_id = String(body.question_id || '3');
      const typed_code = String(body.typed_code || body.code || '');
      const m = /(?:^|;\s*)csrftoken=([^;]+)/.exec(config.cookie || '');
      const headers = { cookie: config.cookie, 'user-agent': UA, referer: SITE + '/', origin: SITE, 'content-type': 'application/json', ...(m ? { 'x-csrftoken': decodeURIComponent(m[1]) } : {}) };
      let sid = null;
      try {
        const submitRes = await fetch(`${SITE}/problems/${slug}/submit/`, { method: 'POST', headers, body: JSON.stringify({ lang, question_id, typed_code }) });
        try { sid = (await submitRes.json()).submission_id; } catch { sid = null; }
      } catch (e) {
        return sendJson(res, 502, { ok: false, detail: '提交请求失败: ' + e.message });
      }
      if (!sid) return sendJson(res, 400, { ok: false, detail: '提交被拒绝，检查登录状态或语言参数' });
      const checkUrl = `${SITE}/submissions/detail/${sid}/check/`;
      const start = Date.now();
      while (Date.now() - start < 30000) {
        await sleep(1200);
        try {
          const chk = await fetch(checkUrl, { headers });
          const d = await chk.json();
          if (d.state === 'SUCCESS') return sendJson(res, 200, { ok: true, ...d, submission_id: sid });
        } catch {}
      }
      return sendJson(res, 408, { ok: false, detail: '判题超时（30s）', submission_id: sid });
    }

    // ---------- 官方运行代码（力扣 interpret_test） ----------
    if (p === '/api/practice/run_official' && req.method === 'POST') {
      const body = await readBody(req);
      const slug = String(body.slug || '');
      const lang = String(body.lang || 'javascript');
      const typed_code = String(body.typed_code || body.code || '');
      const test_input = String(body.test_input || '');
      const question_id = String(body.question_id || '');
      const config = readJson(FILES.config, {});
      if (!config.cookie) return sendJson(res, 401, { ok: false, detail: '未配置力扣凭据' });
      // 力扣 interpret_test 接口已失效，回退到 submit 接口
      const m = /(?:^|;\s*)csrftoken=([^;]+)/.exec(config.cookie || '');
      const headers = { cookie: config.cookie, 'user-agent': UA, referer: SITE + '/', origin: SITE, 'content-type': 'application/json', ...(m ? { 'x-csrftoken': decodeURIComponent(m[1]) } : {}) };
      let sid = null;
      try {
        const submitRes = await fetch(`${SITE}/problems/${slug}/submit/`, { method: 'POST', headers, body: JSON.stringify({ lang, question_id, typed_code }) });
        try { sid = (await submitRes.json()).submission_id; } catch { sid = null; }
      } catch (e) {
        return sendJson(res, 502, { ok: false, detail: '运行请求失败: ' + e.message });
      }
      if (!sid) return sendJson(res, 400, { ok: false, detail: '运行被拒绝，检查登录状态或参数' });
      const checkUrl = `${SITE}/submissions/detail/${sid}/check/`;
      const start = Date.now();
      while (Date.now() - start < 30000) {
        await sleep(1200);
        try {
          const chk = await fetch(checkUrl, { headers });
          const d = await chk.json();
          if (d.state === 'SUCCESS') return sendJson(res, 200, { ok: true, ...d, submission_id: sid });
        } catch {}
      }
      return sendJson(res, 408, { ok: false, detail: '运行超时（30s）', submission_id: sid });
    }

    // ---------- 每日一题 ----------
    if (p === '/api/practice/daily' && req.method === 'GET') {
      const config = readJson(FILES.config, {});
      const GQL = `query questionOfToday { todayRecord { question { questionFrontendId questionTitleSlug __typename } date userStatus __typename } }`;
      try {
        const r = await fetch(SITE + '/graphql/', { method: 'POST', headers: { ...baseHeaders(config.cookie || ''), 'content-type': 'application/json' }, body: JSON.stringify({ operationName: 'questionOfToday', variables: {}, query: GQL }) });
        const d = await r.json();
        const rec = (d.data || {}).todayRecord || [];
        const q = rec[0] || {};
        if (!q.question) return sendJson(res, 404, { ok: false, detail: '未获取到每日一题' });
        const slug = q.question.questionTitleSlug;
        let detail = {};
        try {
          const r2 = await fetch(SITE + '/graphql/', { method: 'POST', headers: { ...baseHeaders(config.cookie || ''), 'content-type': 'application/json' }, body: JSON.stringify({ operationName: 'questionData', variables: { titleSlug: slug }, query: `query questionData($titleSlug: String!) { question(titleSlug: $titleSlug) { questionFrontendId title translatedTitle titleSlug difficulty } }` }) });
          const d2 = await r2.json();
          detail = (d2.data || {}).question || {};
        } catch {}
        return sendJson(res, 200, { ok: true, date: q.date, userStatus: q.userStatus, slug, frontendId: detail.questionFrontendId, title: detail.title, translatedTitle: detail.translatedTitle, difficulty: detail.difficulty });
      } catch (e) {
        return sendJson(res, 502, { ok: false, detail: '每日一题获取失败: ' + e.message });
      }
    }

    // ---------- 用户统计 ----------
    if (p === '/api/practice/user_stats' && req.method === 'GET') {
      const config = readJson(FILES.config, {});
      const username = url.searchParams.get('username') || '';
      if (!username) return sendJson(res, 400, { ok: false, detail: '缺少 username' });
      const GQL = `query userProfileUserQuestionProgress($userSlug: String!) { userProfileUserQuestionProgress(userSlug: $userSlug) { numAcceptedQuestions { difficulty count } numFailedQuestions { difficulty count } numUntouchedQuestions { difficulty count } } }`;
      try {
        const r = await fetch(SITE + '/graphql/', { method: 'POST', headers: { ...baseHeaders(config.cookie || ''), 'content-type': 'application/json' }, body: JSON.stringify({ operationName: 'userProfileUserQuestionProgress', variables: { userSlug: username }, query: GQL }) });
        const d = await r.json();
        const u = (d.data || {}).userProfileUserQuestionProgress;
        if (!u) return sendJson(res, 404, { ok: false, detail: '用户不存在' });
        return sendJson(res, 200, { ok: true, ...u });
      } catch (e) {
        return sendJson(res, 502, { ok: false, detail: '用户统计获取失败: ' + e.message });
      }
    }

    // ---------- 竞赛排名 ----------
    if (p === '/api/practice/contest' && req.method === 'GET') {
      const config = readJson(FILES.config, {});
      const username = url.searchParams.get('username') || '';
      if (!username) return sendJson(res, 400, { ok: false, detail: '缺少 username' });
      // 力扣已下线 userContestRanking 查询
      return sendJson(res, 200, { ok: true, ranking: null, message: '力扣已限制竞赛数据查询' });
    }

    // ---------- 标签题目列表 ----------
    if (p === '/api/practice/tag' && req.method === 'GET') {
      const config = readJson(FILES.config, {});
      const slug = url.searchParams.get('slug') || '';
      if (!slug) return sendJson(res, 400, { ok: false, detail: '缺少 tag slug' });
      const GQL = `query topicTag($slug: String!) { topicTag(slug: $slug) { name translatedName questions { status questionId title titleSlug difficulty } } }`;
      try {
        const r = await fetch(SITE + '/graphql/', { method: 'POST', headers: { ...baseHeaders(config.cookie || ''), 'content-type': 'application/json' }, body: JSON.stringify({ operationName: 'topicTag', variables: { slug }, query: GQL }) });
        const d = await r.json();
        const t = (d.data || {}).topicTag;
        if (!t) return sendJson(res, 404, { ok: false, detail: '标签不存在' });
        return sendJson(res, 200, { ok: true, ...t });
      } catch (e) {
        return sendJson(res, 502, { ok: false, detail: '标签题目获取失败: ' + e.message });
      }
    }

    // ---------- 相似题目 ----------
    if (p === '/api/practice/similar' && req.method === 'GET') {
      const config = readJson(FILES.config, {});
      const slug = url.searchParams.get('slug') || '';
      if (!slug) return sendJson(res, 400, { ok: false, detail: '缺少 slug' });
      const GQL = `query questionData($titleSlug: String!) { question(titleSlug: $titleSlug) { similarQuestions } }`;
      try {
        const r = await fetch(SITE + '/graphql/', { method: 'POST', headers: { ...baseHeaders(config.cookie || ''), 'content-type': 'application/json' }, body: JSON.stringify({ operationName: 'questionData', variables: { titleSlug: slug }, query: GQL }) });
        const d = await r.json();
        const q = (d.data || {}).question;
        let list = [];
        try { list = JSON.parse(q.similarQuestions || '[]'); } catch {}
        return sendJson(res, 200, { ok: true, similar: list });
      } catch (e) {
        return sendJson(res, 502, { ok: false, detail: '相似题目获取失败: ' + e.message });
      }
    }

    // ---------- 题目标签列表 ----------
    if (p === '/api/practice/tags' && req.method === 'GET') {
      const catalog = readJson(FILES.problems, {});
      const problems = catalog.questions || {};
      const tagMap = new Map();
      for (const q of Object.values(problems)) {
        for (const t of (q.tags || [])) {
          const slug = t.slug || t.name;
          const name = t.translatedName || t.name || slug;
          if (!tagMap.has(slug)) tagMap.set(slug, { name, count: 0 });
          tagMap.get(slug).count++;
        }
      }
      const tags = Array.from(tagMap.entries()).map(([slug, info]) => ({ name: info.name, slug, count: info.count })).sort((a, b) => b.count - a.count);
      return sendJson(res, 200, { ok: true, tags });
    }

    // ---------- 题解列表（已有，保留） ----------
    if (p === '/api/practice/solutions' && req.method === 'GET') {
      const config = readJson(FILES.config, {});
      if (!config.cookie) return sendJson(res, 401, { ok: false, detail: '未配置力扣凭据：请在看板右上角「登录力扣」粘贴 Cookie' });
      const slug = url.searchParams.get('slug') || 'longest-substring-without-repeating-characters';
      const headers = baseHeaders(config.cookie);
      const GQL_SOLUTIONS = `query solutions($slug: String!, $limit: Int, $skip: Int) { questionSolutionListBySlug(slug: $slug, limit: $limit, skip: $skip) { hasFullResult solutions { id title slug author { username } upvotes summary } } }`;
      try {
        const r = await fetch(SITE + '/graphql/', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ query: GQL_SOLUTIONS, variables: { slug, limit: 8, skip: 0 } }) });
        const d = await r.json();
        const q = (d.data || {}).questionSolutionListBySlug;
        if (!q) return sendJson(res, 404, { ok: false, detail: '题解列表为空' });
        return sendJson(res, 200, { ok: true, solutions: q.solutions || [] });
      } catch (e) {
        return sendJson(res, 502, { ok: false, detail: '题解获取失败: ' + e.message });
      }
    }

    if (p === '/api/practice/problem' && req.method === 'GET') {
      const config = readJson(FILES.config, {});
      /* 题面是公开数据：没登录也要能看题（力扣官网未登录同样能读题目描述）。
         只有 run/submit/sync 这些写操作才需要 Cookie。 */
      const slug = url.searchParams.get('slug') || 'longest-substring-without-repeating-characters';
      try {
        const headers = baseHeaders(config.cookie || '');
        const GQL_P = `query questionData($titleSlug: String!) { question(titleSlug: $titleSlug) { questionId title translatedContent content codeSnippets { lang langSlug code } exampleTestcases metaData hints similarQuestions isPaidOnly } }`;
        const r = await fetch(SITE + '/graphql/', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ query: GQL_P, variables: { titleSlug: slug } }) });
        const d = await r.json();
        const q = (d.data || {}).question;
        if (!q) return sendJson(res, 404, { ok: false, detail: '题目不存在' });
        let hints = Array.isArray(q.hints) ? q.hints : [];
        try {
          const zhHints = await fetchZhHints(config.cookie, slug);
          if (zhHints && zhHints.length) hints = zhHints;
        } catch (e) {
          logger?.error?.('fetchZhHints failed: ' + ((e && e.message) || e));
        }
        return sendJson(res, 200, { ok: true, id: q.questionId, slug, title: q.title, content: q.translatedContent || q.content, snippets: q.codeSnippets || [], exampleTestcases: q.exampleTestcases || '', metaData: q.metaData || '', hints, similarQuestions: q.similarQuestions || '', isPaidOnly: !!q.isPaidOnly });
      } catch (e) {
        return sendJson(res, 502, { ok: false, detail: '题目获取失败: ' + e.message });
      }
    }

    /* ---------- 收藏夹 ---------- */
    if (p === '/api/favorites' && req.method === 'GET') {
      const config = readJson(FILES.config, {});
      if (!config.cookie) return sendJson(res, 401, { ok: false, detail: '请先登录力扣账号' });
      const slug = url.searchParams.get('slug') || '';
      if (url.searchParams.get('refresh') === '1') clearFavCache();   // 手动刷新：绕过 60 秒缓存
      try {
        const lists = await fetchFavoriteLists(config.cookie);
        const target = slug ? lists.find((l) => l.slug === slug) : lists[0];
        const questions = target ? await fetchFavoriteQuestions(config.cookie, target.slug) : [];
        return sendJson(res, 200, {
          ok: true,
          lists,
          list: target ? { slug: target.slug, name: target.name, total: target.total } : null,
          questions,
        });
      } catch (e) {
        return sendJson(res, 502, { ok: false, detail: '收藏夹获取失败: ' + e.message });
      }
    }

    if (p === '/api/favorites/status' && req.method === 'GET') {
      const config = readJson(FILES.config, {});
      if (!config.cookie) return sendJson(res, 401, { ok: false, detail: '请先登录力扣账号' });
      const slug = (url.searchParams.get('slug') || '').trim();
      if (!slug) return sendJson(res, 400, { ok: false, detail: '缺少 slug' });
      try {
        const lists = await fetchFavoriteLists(config.cookie);
        let favorited = false;
        let list = null;
        for (const l of lists) {
          let questions = [];
          try { questions = await fetchFavoriteQuestions(config.cookie, l.slug); } catch { questions = []; }
          if (questions.some((q) => q.slug === slug)) { favorited = true; list = l; break; }
        }
        return sendJson(res, 200, { ok: true, favorited, list: list ? { slug: list.slug, name: list.name } : null });
      } catch (e) {
        return sendJson(res, 502, { ok: false, detail: '收藏状态获取失败: ' + e.message });
      }
    }

    if (p === '/api/favorites/toggle' && req.method === 'POST') {
      const config = readJson(FILES.config, {});
      if (!config.cookie) return sendJson(res, 401, { ok: false, detail: '请先登录力扣账号' });
      const body = await readBody(req);
      const slug = String(body.slug || '').trim();
      const wantFav = body.favorite === undefined ? null : !!body.favorite;
      if (!slug) return sendJson(res, 400, { ok: false, detail: '缺少 slug' });
      try {
        let favorited = wantFav;
        let lists = null;
        if (favorited === null) {
          lists = await fetchFavoriteLists(config.cookie);
          let found = false;
          for (const l of lists) {
            let qs = [];
            try { qs = await fetchFavoriteQuestions(config.cookie, l.slug); } catch { qs = []; }
            if (qs.some((q) => q.slug === slug)) { found = true; break; }
          }
          favorited = !found;
        }
        let data;
        if (favorited) {
          data = await gql(config.cookie, GQL_ADD_FAVORITE, { questionSlug: slug });
        } else {
          if (!lists) lists = await fetchFavoriteLists(config.cookie);
          const owned = lists.filter((l) => l.owned);
          const pick = owned.find((l) => l.name === '我的收藏') || owned[0] || lists[0];
          if (!pick) return sendJson(res, 400, { ok: false, detail: '找不到可用的收藏夹' });
          data = await gql(config.cookie, GQL_REMOVE_FAVORITE, { favoriteSlug: pick.slug, questionSlug: slug });
        }
        const result = (data && (data.addQuestionToDefaultFavoriteV2 || data.removeQuestionFromFavoriteV2)) || {};
        if (result.ok === false) return sendJson(res, 400, { ok: false, detail: result.error || '操作失败' });
        clearFavCache();
        return sendJson(res, 200, { ok: true, favorited });
      } catch (e) {
        return sendJson(res, 502, { ok: false, detail: '收藏操作失败: ' + e.message });
      }
    }

    /* ===== 竞赛（周赛 / 双周赛） =====
       数据源两个，都不需要登录：
       1) GraphQL allContests —— 全量 728 场（含未来场次），只要 title/titleSlug/startTime，很轻；
       2) GET /contest/api/info/<slug>/ —— 单场详情（时长、报名人数、我是否已报名、是否会员赛）。
       startTime 是 Unix 秒（UTC），前端统一按北京时间展示。 */
    if (p === '/api/contests' && req.method === 'GET') {
      const config = readJson(FILES.config, {});
      try {
        const data = await fetchContests(config.cookie || '', url.searchParams.get('refresh') === '1');
        return sendJson(res, 200, data);
      } catch (e) {
        return sendJson(res, 502, { ok: false, detail: '竞赛信息获取失败: ' + e.message });
      }
    }

    if (p === '/api/cookie' && req.method === 'POST') {
      const body = await readBody(req);
      const cookie = String(body.cookie || '').trim().replace(/[\r\n]+/g, ' ');
      if (!cookie) return sendJson(res, 400, { ok: false, error: 'Cookie 不能为空' });
      let status;
      try { status = await fetchUserStatus(cookie); } catch (e) {
        return sendJson(res, 400, { ok: false, error: '验证失败: ' + e.message });
      }
      if (!status.isSignedIn) {
        return sendJson(res, 400, { ok: false, error: 'Cookie 未登录或已过期，请先在浏览器登录力扣后重试' });
      }
      saveCredential(cookie, status.username);
      return sendJson(res, 200, { ok: true, username: status.username });
    }
    if (p === '/api/sync' && req.method === 'POST') {
      const config = readJson(FILES.config, {});
      if (!config.cookie) return sendJson(res, 400, { ok: false, error: '请先登录力扣账号' });
      if (syncState.running) return sendJson(res, 200, { ok: true, alreadyRunning: true });
      startSync();
      return sendJson(res, 200, { ok: true });
    }

    // 静态文件（PUBLIC_DIR 优先，其次 ASSET_ROOT——practice 资源以 /practice/ 前缀从 ASSET_ROOT 提供）
    let file = p === '/' ? '/index.html' : p;
    file = path.normalize(file).replace(/^(\.\.[/\\])+/, '');
    let full = path.join(PUBLIC_DIR, file);
    if (!full.startsWith(PUBLIC_DIR)) return sendJson(res, 403, { error: 'forbidden' });
    if (!fs.existsSync(full)) {
      const alt = path.join(ASSET_ROOT, file);
      if (alt.startsWith(ASSET_ROOT) && fs.existsSync(alt)) full = alt;
    }
    try {
      const st = fs.statSync(full);
      // 静态资源给弱 ETag + no-cache（每次都校验，未变更走 304）：面板反复打开时不再重传 1MB echarts / 170KB codemirror
      const etag = 'W/"' + Math.round(st.mtimeMs) + '-' + st.size + '"';
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { etag, 'cache-control': 'no-cache' });
        return res.end();
      }
      const buf = fs.readFileSync(full);
      res.writeHead(200, {
        'content-type': MIME[path.extname(full)] || 'application/octet-stream',
        'cache-control': 'no-cache',
        etag,
        'content-length': buf.length,
      });
      return res.end(buf);
    } catch (e) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
  } catch (e) {
    return sendJson(res, 500, { ok: false, error: e.message });
  }
}

// getRoot() 保持历史语义：数据根（其下是 data/ 目录）；资源根用 getAssetRoot()
export function getRoot() { return DATA_ROOT; }
export function getDataRoot() { return DATA_ROOT; }
export function getAssetRoot() { return ASSET_ROOT; }
export function getVersion() { return APP_VERSION; }
