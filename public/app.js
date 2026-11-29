'use strict';

/* ================= 全局状态 ================= */

const state = {
  submissions: [],   // {id, slug, title, status, lang, ts}
  problems: {},      // slug -> {frontendId, title, translatedTitle, difficulty, tags}
  plans: [],         // [{slug, name, questionNum, groups:[{name, questionNum, questions}]}]
  year: 'all',       // 'all' 或数字年份
  calYear: new Date().getFullYear(),
  calMonth: new Date().getMonth(),
  calView: 'year',   // 'year' | 'month'
  demoMode: false,
  charts: {},
  tableSort: { key: 'count', desc: true },
  tableRows: [],
  fav: null,        // 收藏夹（GET /api/favorites）
  favAt: 0,
  favLoading: false,
  favBusy: false,
  contest: null,    // 竞赛（GET /api/contests）
  contestAt: 0,
  contestTimer: null,
};

const $ = (sel) => document.querySelector(sel);
const DIFF_NAME = { Easy: '简单', Medium: '中等', Hard: '困难', Unknown: '未知' };
// 题单卡标题前的图标（参考「项目分布」那种卡内标题 + 分隔线）
const ICO_PLAN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5h16M4 12h16M4 18.5h16"/><path d="M1.8 5.5h.01M1.8 12h.01M1.8 18.5h.01"/></svg>';
const ICO_FAV = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 6.8A1.8 1.8 0 0 1 5.3 5h3.6l1.8 2.1h8A1.8 1.8 0 0 1 20.5 8.9v8.3a1.8 1.8 0 0 1-1.8 1.8H5.3a1.8 1.8 0 0 1-1.8-1.8z"/></svg>';
const cssv = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function isAccepted(s) { return s.status === 'Accepted' || s.status === '通过'; }
function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function dayKeyOf(ts) {
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
// 提交里的 slug 可能未解析（null），用标题构造稳定 key 保证仍被统计
function keyOf(s) { return s.slug || 't:' + s.title; }
function problemOf(key) {
  return state.problems[key] || { frontendId: '', translatedTitle: key.startsWith('t:') ? key.slice(2) : key, difficulty: 'Unknown', tags: [] };
}
function difficultyOf(key, fallback = 'Unknown') {
  const current = problemOf(key).difficulty;
  return current && current !== 'Unknown' ? current : (fallback || 'Unknown');
}

/* ================= 统计计算 ================= */

// “完成”事件：AC 提交按 (题目, 日期) 去重，同题同日多次提交只算一次
function buildSolveEvents(submissions) {
  const seen = new Set();
  const events = [];
  for (const s of submissions) {
    if (!isAccepted(s) || !s.ts) continue;
    const k = keyOf(s);
    const day = dayKeyOf(s.ts);
    const dedup = k + '|' + day;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    events.push({ key: k, day, ts: s.ts, year: Number(day.slice(0, 4)), title: s.title });
  }
  return events;
}

function computeStats(year) {
  const allEvents = buildSolveEvents(state.submissions);

  // 每题历史首次完成（用于区分“新题”与“复习”）
  const firstSolve = new Map();
  for (const e of allEvents) {
    const cur = firstSolve.get(e.key);
    if (cur === undefined || e.ts < cur.ts) firstSolve.set(e.key, { ts: e.ts, year: e.year });
  }

  const inYear = (y) => year === 'all' || y === year;
  const events = allEvents.filter((e) => inYear(e.year));

  const uniqueKeys = new Set(events.map((e) => e.key));
  let newCount = 0;
  for (const k of uniqueKeys) {
    const first = firstSolve.get(k);
    if (year === 'all' || (first && first.year === year)) newCount++;
  }

  // 每日（含当天题目 key 列表，供日历 tooltip）/ 每月
  const perDay = new Map(); // day -> [key, ...]
  const perMonth = new Map(); // 'YYYY-MM' -> {solves, keys:Set}
  for (const e of events) {
    if (!perDay.has(e.day)) perDay.set(e.day, []);
    perDay.get(e.day).push(e.key);
    const mk = e.day.slice(0, 7);
    if (!perMonth.has(mk)) perMonth.set(mk, { solves: 0, keys: new Set() });
    const m = perMonth.get(mk);
    m.solves++; m.keys.add(e.key);
  }

  // 每题完成次数
  const perProblem = new Map();
  for (const e of events) {
    if (!perProblem.has(e.key)) perProblem.set(e.key, { count: 0, lastDay: '', title: e.title });
    const p = perProblem.get(e.key);
    p.count++;
    if (e.day > p.lastDay) p.lastDay = e.day;
  }

  // 难度 / 题型（按独立题目去重）
  const byDifficulty = {};
  const byTag = new Map();
  for (const k of uniqueKeys) {
    const q = problemOf(k);
    byDifficulty[q.difficulty] = (byDifficulty[q.difficulty] || 0) + 1;
    for (const t of q.tags || []) {
      byTag.set(t.translatedName, (byTag.get(t.translatedName) || 0) + 1);
    }
  }

  // 提交计数（原始提交，不去重；无题单时首页大环回退显示通过率用）
  let totalSubs = 0, acSubs = 0;
  for (const s of state.submissions) {
    if (!s.ts) continue;
    const y = new Date(s.ts * 1000).getFullYear();
    if (!inYear(y)) continue;
    totalSubs++;
    if (isAccepted(s)) acSubs++;
  }

  // 连续打卡
  const days = [...perDay.keys()].sort();
  let longest = 0, cur = 0, prev = null;
  for (const d of days) {
    if (prev !== null && (new Date(d) - new Date(prev)) === 86400000) cur++;
    else cur = 1;
    if (cur > longest) longest = cur;
    prev = d;
  }
  const daySet = new Set(days);
  let current = 0;
  const today = new Date();
  const todayKey = `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}`;
  const cursor = new Date(today);
  if (!daySet.has(todayKey)) cursor.setDate(cursor.getDate() - 1);
  while (true) {
    const k = `${cursor.getFullYear()}-${pad2(cursor.getMonth() + 1)}-${pad2(cursor.getDate())}`;
    if (daySet.has(k)) { current++; cursor.setDate(cursor.getDate() - 1); }
    else break;
  }

  return {
    events, uniqueCount: uniqueKeys.size, newCount, reviewCount: uniqueKeys.size - newCount,
    totalSolves: events.length, perDay, perMonth, perProblem,
    byDifficulty, byTag, totalSubs, acSubs,
    activeDays: days.length, longestStreak: longest, currentStreak: current,
    allYears: [...new Set(allEvents.map((e) => e.year))].sort((a, b) => b - a),
    allSolved: new Set(allEvents.map((e) => e.key)), // 全部年份 AC 过的题（题单进度用）
    allSolvedTs: (() => { // key -> [AC 时间戳(秒)]，供“重刷”按时间点筛选
      const m = new Map();
      for (const e of allEvents) {
        if (!m.has(e.key)) m.set(e.key, []);
        m.get(e.key).push(e.ts);
      }
      return m;
    })(),
    allPerDay: (() => { // 全量每日数据（题目 key），供日历跨年浏览
      const m = new Map();
      for (const e of allEvents) {
        if (!m.has(e.day)) m.set(e.day, []);
        m.get(e.day).push(e.key);
      }
      return m;
    })(),
  };
}

/* ================= 渲染 ================= */

let lastStats = null;

function render() {
  const stats = computeStats(state.year);
  lastStats = stats;
  renderYearSelector(stats.allYears);
  renderStatsMetrics(stats);
  renderCalendar(stats);
  renderPlans(stats);
  renderFavCard(stats);
  renderDifficulty(stats);
  renderTagChart(stats);
  renderMonth(stats);
  renderTable(stats);
}

function renderYearSelector(years) {
  const sel = $('#yearSel');
  const currentVal = String(state.year);
  sel.innerHTML = ['<option value="all">全部年份</option>']
    .concat(years.map((y) => `<option value="${y}">${y} 年</option>`)).join('');
  sel.value = [...sel.options].some((o) => o.value === currentVal) ? currentVal : 'all';
}

function yearLabel() { return state.year === 'all' ? '累计' : state.year === new Date().getFullYear() ? '今年' : state.year + ' 年'; }

/* ---------- 首屏 ---------- */

// 重刷：题单的当前轮次以最后一次重刷时间点为分界，之前的完成不计入本轮
// roundMeta（手工修正）优先：{ round?, startedAt? }
function planCutoff(p) {
  const meta = p.roundMeta || {};
  if (meta.startedAt) return meta.startedAt;
  const r = p.restarts || [];
  return r.length ? r[r.length - 1] : 0; // 毫秒；0 = 从头计
}
function planRound(p) {
  const meta = p.roundMeta || {};
  if (Number.isFinite(meta.round)) return meta.round;
  return (p.restarts || []).length + 1;
}

// 某题在 cutoff（毫秒）之后是否被 AC 过；cutoff=0 表示只要历史上做过即可
function solvedSince(solvedTsByKey, slug, cutoff) {
  const arr = solvedTsByKey.get(slug);
  if (!arr) return false;
  if (!cutoff) return true;
  return arr.some((ts) => ts * 1000 >= cutoff);
}

// 题单进度（只统计接口可见的题目；会员锁定章节不计入；按当前轮次的 cutoff 计）
function planProgress(p, solvedTsByKey, cutoff) {
  let done = 0, total = 0;
  const seen = new Set();
  for (const g of p.groups) {
    if (g.questions.length === 0 && g.questionNum > 0) continue; // 🔒 会员章节
    for (const q of g.questions) {
      if (q.trackable === false || seen.has(q.slug)) continue;
      seen.add(q.slug);
      total++;
      if (solvedSince(solvedTsByKey, q.slug, cutoff)) done++;
    }
  }
  return { done, total, pct: total ? done / total : 0 };
}

// 题单里参与统计的题目 slug（与 planProgress 的口径一致）
function planTrackedSlugs(p) {
  const out = new Set();
  for (const g of p.groups) {
    if (g.questions.length === 0 && g.questionNum > 0) continue; // 🔒 会员章节
    for (const q of g.questions) {
      if (q.trackable === false) continue;
      out.add(q.slug);
    }
  }
  return out;
}

// 本轮时间跨度：起始日 + 最近一次 AC；cutoff=0 时起始日按最早一次 AC 推断
function planRoundSpan(p, solvedTsByKey, cutoff) {
  let firstTs = null, lastTs = null;
  for (const slug of planTrackedSlugs(p)) {
    const arr = solvedTsByKey.get(slug);
    if (!arr) continue;
    for (const ts of arr) {
      const ms = ts * 1000;
      if (cutoff && ms < cutoff) continue;
      if (firstTs === null || ms < firstTs) firstTs = ms;
      if (lastTs === null || ms > lastTs) lastTs = ms;
    }
  }
  return {
    start: cutoff || firstTs,       // 毫秒，或 null（本轮还没做过题）
    lastAc: lastTs,
    inferred: !cutoff && firstTs !== null, // 起始日是推断出来的，不是重刷点
  };
}

function dayStart(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
// 含首尾的自然天数：同一天算 1 天
function daysBetween(fromMs, toMs) {
  return Math.max(1, Math.round((dayStart(toMs) - dayStart(fromMs)) / 86400000) + 1);
}
function fmtFullDate(ms) { return new Date(ms).toLocaleDateString('zh-CN'); }
function dateInputValue(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// 本轮用时：已刷完的轮次冻结在最后一次 AC，未刷完的算到今天
function roundDuration(span, finished) {
  if (!span.start) return null;
  const end = finished && span.lastAc ? span.lastAc : Date.now();
  return { days: daysBetween(span.start, end), frozen: !!(finished && span.lastAc) };
}

// 上一轮的起止（只用重刷时间点划界，够用于提示，不做完整历史回放）
function prevRoundSpan(p, solvedTsByKey, cutoff) {
  const r = p.restarts || [];
  if (!cutoff || !r.length) return null;
  const idx = r.lastIndexOf(cutoff);
  const prevCut = idx > 0 ? r[idx - 1] : (idx === 0 ? 0 : r[r.length - 1]);
  let firstTs = null, lastTs = null;
  for (const slug of planTrackedSlugs(p)) {
    for (const ts of solvedTsByKey.get(slug) || []) {
      const ms = ts * 1000;
      if (ms >= cutoff || (prevCut && ms < prevCut)) continue;
      if (firstTs === null || ms < firstTs) firstTs = ms;
      if (lastTs === null || ms > lastTs) lastTs = ms;
    }
  }
  if (firstTs === null) return null;
  return { start: prevCut || firstTs, lastAc: lastTs, days: daysBetween(prevCut || firstTs, lastTs) };
}

// 题单整体折叠状态（本地记忆）
function collapsedPlans() {
  try { return new Set(JSON.parse(localStorage.getItem('lc-plan-collapsed') || '[]')); } catch (e) { return new Set(); }
}
function setPlanCollapsed(slug, collapsed) {
  const set = collapsedPlans();
  if (collapsed) set.add(slug); else set.delete(slug);
  try { localStorage.setItem('lc-plan-collapsed', JSON.stringify([...set])); } catch (e) { /* ignore */ }
}

function primaryPlan() {
  let slug = null;
  try { slug = localStorage.getItem('lc-primary-plan'); } catch (e) { /* ignore */ }
  return state.plans.find((p) => p.slug === slug) || state.plans[0] || null;
}

/* 全年数据：原来独立的 6 个 KPI 方块，并进「我的做题统计」这条宽条里 */
function renderStatsMetrics(s) {
  const host = document.getElementById('kpis');
  if (!host) return;
  const topTag = [...s.byTag.entries()].sort((a, b) => b[1] - a[1])[0];
  const avg = s.activeDays ? (s.totalSolves / s.activeDays).toFixed(1) : '0';
  const most = [...s.perProblem.entries()].sort((a, b) => b[1].count - a[1].count)[0];
  const mostQ = most ? problemOf(most[0]) : null;
  const mostTitle = mostQ ? (mostQ.translatedTitle || most[1].title) : '';
  const ICO = {
    list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 6h12M8 12h12M8 18h12M3.6 6h.01M3.6 12h.01M3.6 18h.01"/></svg>',
    repeat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 0 0-13.7-5.6L3.5 8"/><path d="M4 13a8 8 0 0 0 13.7 5.6L20.5 16"/><path d="M3.5 4.5V8h3.5M20.5 19.5V16H17"/></svg>',
    cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M8 3v4M16 3v4M3.5 10h17"/></svg>',
    streak: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2.5 5 13h5l-1 8.5L19 11h-5z"/></svg>',
    star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 3.4l2.7 5.5 6 .9-4.3 4.2 1 6-5.4-2.9-5.4 2.9 1-6L3.3 9.8l6-.9z"/></svg>',
    tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3.5 11.2V5.3A1.8 1.8 0 0 1 5.3 3.5h5.9l9.3 9.3a1.8 1.8 0 0 1 0 2.6l-5.1 5.1a1.8 1.8 0 0 1-2.6 0z"/><circle cx="8.2" cy="8.2" r="1.3"/></svg>',
  };
  const items = [
    { cap: `${yearLabel()}去重题目`, ico: ICO.list, val: `${s.uniqueCount}<small>题</small>`,
      meta: state.year === 'all' ? '全部年份去重' : `新题 ${s.newCount} · 复习 ${s.reviewCount}` },
    { cap: `${yearLabel()}做题次数`, ico: ICO.repeat, val: `${s.totalSolves}<small>题</small>`, meta: '同题同日多次计 1 次' },
    { cap: '活跃天数', ico: ICO.cal, val: `${s.activeDays}<small>天</small>`, meta: `活跃日均 ${avg} 题` },
    { cap: '最长连续', ico: ICO.streak, val: `${s.longestStreak}<small>天</small>`, meta: `当前连续 ${s.currentStreak} 天` },
    { cap: '刷过最多的题', ico: ICO.star,
      val: most ? `<span class="is-text" title="${escapeHtml(mostTitle)}">${escapeHtml(mostTitle)}</span>` : '—',
      meta: most ? `完成 ${most[1].count} 次` : '' },
    { cap: '最常刷题型', ico: ICO.tag,
      val: topTag ? `<span class="is-text">${escapeHtml(topTag[0])}</span>` : '—',
      meta: topTag ? `${topTag[1]} 题` : '' },
  ];
  host.innerHTML = items.map((k) => `
    <div class="card panel kpi">
      <div class="panel-head">
        <span class="panel-ico">${k.ico}</span>
        <span class="panel-name">${k.cap}</span>
      </div>
      <div class="panel-body">
        <div class="stat-metric-val">${k.val}</div>
        ${k.meta ? `<div class="stat-metric-meta">${k.meta}</div>` : ''}
      </div>
    </div>`).join('');
}
/* ---------- 年历墙 ---------- */

function renderCalendar(s) {
  const byDate = s.allPerDay;
  const today = new Date(); today.setHours(12, 0, 0, 0);
  const todayKey = `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}`;
  const thisYear = today.getFullYear();
  const years = new Set([thisYear, ...s.allYears]);
  const minY = Math.min(...years), maxY = Math.max(...years);
  if (state.calYear < minY) state.calYear = minY;
  if (state.calYear > maxY) state.calYear = maxY;
  const Y = state.calYear;
  const isMonthView = state.calView === 'month';

  let solved = 0, days = 0, best = { n: 0, date: '' };
  const lvlOf = (n) => n === 0 ? 0 : n === 1 ? 1 : n <= 2 ? 2 : n <= 4 ? 3 : 4;
  const WEEK = ['一', '二', '三', '四', '五', '六', '日'];
  const dimOf = (m) => new Date(Y, m + 1, 0).getDate();
  const leadOf = (m) => (new Date(Y, m, 1).getDay() + 6) % 7;
  const stat = (key, n) => { if (n) { solved += n; days++; if (n > best.n) best = { n, date: key }; } };

  // 每题一行、带题号（.tip 样式 white-space:pre-line 按 \n 换行）
  const labelOf = (k) => {
    const q = problemOf(k);
    return (q.frontendId ? q.frontendId + '. ' : '') + (q.translatedTitle || k);
  };
  const tipOf = (key, list, isToday, fut) => {
    const n = list.length;
    if (!n) {
      if (isToday) return ` data-tip="今天 · ${key} · 还没刷题哦"`;
      return fut ? '' : ` data-tip="${key} · 没有刷题"`;
    }
    const lines = list.slice(0, 12).map(labelOf);
    const text = `${isToday ? '今天 · ' : ''}${key} · 完成 ${n} 题\n` +
      lines.join('\n') + (n > 12 ? `\n… 还有 ${n - 12} 题` : '');
    return ` data-tip="${escapeHtml(text)}"`;
  };

  const smallMonth = (m) => {
    let cells = '', mSum = 0;
    for (let i = 0; i < leadOf(m); i++) cells += '<span class="mc-cell blank"></span>';
    for (let day = 1; day <= dimOf(m); day++) {
      const dt = new Date(Y, m, day, 12);
      const key = `${Y}-${pad2(m + 1)}-${pad2(day)}`;
      const list = byDate.get(key) || [];
      const n = list.length, isToday = key === todayKey;
      stat(key, n); mSum += n;
      const lvl = lvlOf(n);
      const cls = 'mc-cell' + (lvl ? ` l${lvl} solved` : '') + (dt > today ? ' fut' : '') + (isToday ? ' today' : '');
      cells += `<span class="${cls}"${tipOf(key, list, isToday, dt > today)}>${day}</span>`;
    }
    return `<div class="mcal${Y === thisYear && m === today.getMonth() ? ' cur' : ''}">
      <div class="mc-head"><b>${m + 1} 月</b>${mSum ? `<span class="mc-sum">${mSum} 题</span>` : ''}</div>
      <div class="mc-week">${WEEK.map((w) => `<span>${w}</span>`).join('')}</div>
      <div class="mc-grid">${cells}</div></div>`;
  };

  const bigMonth = (m) => {
    let cells = '';
    for (let i = 0; i < leadOf(m); i++) cells += '<div class="bmc blank"></div>';
    for (let day = 1; day <= dimOf(m); day++) {
      const dt = new Date(Y, m, day, 12);
      const key = `${Y}-${pad2(m + 1)}-${pad2(day)}`;
      const list = byDate.get(key) || [];
      const n = list.length, isToday = key === todayKey;
      stat(key, n);
      const lvl = lvlOf(n);
      const chips = list.slice(0, 3).map((k) => `<span class="bmc-chip">${escapeHtml(labelOf(k))}</span>`).join('');
      const more = n > 3 ? `<span class="bmc-more">还有 ${n - 3} 题…</span>` : '';
      cells += `<div class="bmc${lvl ? ' l' + lvl : ''}${dt > today ? ' fut' : ''}${isToday ? ' today' : ''}"${tipOf(key, list, isToday, dt > today)}>
        <span class="bmc-d">${day}</span>${chips}${more}</div>`;
    }
    return `<div class="bmc-week">${WEEK.map((w) => `<span>周${w}</span>`).join('')}</div><div class="bmc-grid">${cells}</div>`;
  };

  $('#calBody').innerHTML = isMonthView
    ? bigMonth(state.calMonth)
    : `<div class="mcal-grid">${[...Array(12)].map((_, m) => smallMonth(m)).join('')}</div>`;
  $('#calYearLabel').textContent = isMonthView ? `${Y} 年 ${state.calMonth + 1} 月` : `${Y} 年`;
  $('#calPrev').disabled = isMonthView ? (Y <= minY && state.calMonth <= 0) : Y <= minY;
  $('#calNext').disabled = isMonthView ? (Y >= maxY && state.calMonth >= 11) : Y >= maxY;
  const range = isMonthView ? `${Y} 年 ${state.calMonth + 1} 月` : `${Y} 年`;
  $('#calSummary').innerHTML = `${range}共完成 <b>${solved}</b> 次 · 有刷题的天数 <b>${days}</b> 天` +
    (best.n ? ` · 单日最多 ${best.n} 题（${best.date}）` : '');
  const mix = (n) => `color-mix(in srgb,var(--heat) ${n}%,transparent)`;
  $('#calScale').innerHTML = `少 <i style="background:var(--track)"></i><i style="background:${mix(28)}"></i><i style="background:${mix(52)}"></i><i style="background:${mix(78)}"></i><i style="background:var(--heat)"></i> 多`;
}

function calStep(dir) {
  if (state.calView === 'month') {
    state.calMonth += dir;
    if (state.calMonth < 0) { state.calMonth = 11; state.calYear--; }
    if (state.calMonth > 11) { state.calMonth = 0; state.calYear++; }
  } else {
    state.calYear += dir;
  }
  if (lastStats) renderCalendar(lastStats);
}

/* ---------- 题单进度 ---------- */

function renderPlans(s) {
  const section = $('#plansSection');
  if (state.demoMode) { section.classList.add('hidden'); return; }
  section.classList.remove('hidden');
  const grid = $('#plansGrid');
  if (!state.plans.length) {
    grid.innerHTML = `<div class="card plan-empty">还没有题单 —— 点右上角「＋ 添加题单」，同步后自动跟踪进度</div>`;
    return;
  }
  const primary = primaryPlan();
  grid.innerHTML = state.plans.map((p) => {
    const cutoff = planCutoff(p);
    const round = planRound(p);
    const difficultyBySlug = new Map(
      p.groups.flatMap((group) => group.questions.map((q) => [q.slug, q.difficulty]))
    );
    const excludedBySlug = new Map(
      p.groups.flatMap((group) => group.questions
        .filter((q) => q.trackable === false)
        .map((q) => [q.slug, q.exclusionReason || '']))
    );
    // 会员锁定章节（接口读不到题目）不展示；内置课程可用 lessons 展示逐期视频
    const groupRows = p.groups.filter((g) => g.questions.length > 0 || (g.lessons || []).length > 0).map((g) => {
      const questions = g.questions.filter((q) => q.trackable !== false);
      const lessons = g.lessons || [];
      const gDone = questions.filter((q) => solvedSince(s.allSolvedTs, q.slug, cutoff)).length;
      const total = questions.length;
      const pct = total ? Math.round((gDone / total) * 100) : 0;
      // 代码随想录按 B 站合集逐期展示；普通官方题单仍按题目展示
      const lessonRows = lessons.map((lesson) => {
        const exact = (lesson.questionSlugs || []).map((slug) => {
          const info = problemOf(slug);
          const solved = solvedSince(s.allSolvedTs, slug, cutoff);
          const id = info.frontendId || slug;
          const difficulty = difficultyOf(slug, difficultyBySlug.get(slug));
          return `<span class="lesson-question">
            <a class="lesson-q${solved ? ' solved' : ''}" href="/p/${slug}" title="${escapeHtml(info.translatedTitle || slug)}">${solved ? '✓ ' : ''}LC ${escapeHtml(id)}</a>
            <span class="diff ${difficulty}">${DIFF_NAME[difficulty] || difficulty}</span>
          </span>`;
        }).join('');
        const related = (lesson.relatedQuestionSlugs || []).map((slug) => {
          const info = problemOf(slug);
          const excluded = excludedBySlug.has(slug);
          const solved = !excluded && solvedSince(s.allSolvedTs, slug, cutoff);
          const id = info.frontendId || slug;
          const difficulty = difficultyOf(slug, difficultyBySlug.get(slug));
          return `<span class="lesson-question">
            <a class="lesson-q related${solved ? ' solved' : ''}" href="/p/${slug}" title="同类力扣题：${escapeHtml(info.translatedTitle || slug)}">${solved ? '✓ ' : ''}同类 LC ${escapeHtml(id)}</a>
            ${excluded
              ? `<span class="lesson-kind">${escapeHtml(excludedBySlug.get(slug))}${excludedBySlug.get(slug) ? ' · ' : ''}不计入统计</span>`
              : `<span class="diff ${difficulty}">${DIFF_NAME[difficulty] || difficulty}</span>`}
          </span>`;
        }).join('');
        const exactSlugs = lesson.questionSlugs || [];
        const trackedSlugs = [...exactSlugs, ...(lesson.relatedQuestionSlugs || [])]
          .filter((slug) => !excludedBySlug.has(slug));
        const solved = trackedSlugs.length > 0 && trackedSlugs.every((slug) => solvedSince(s.allSolvedTs, slug, cutoff));
        const kind = !exact && !related ? '<span class="lesson-kind">课程</span>' : '';
        return `<div class="pq lesson-row${solved ? ' solved' : ''}">
          <i>${solved ? '✓' : '▶'}</i>
          <a class="pq-t lesson-video" href="${escapeHtml(lesson.videoUrl)}" target="_blank">${lesson.index}. ${escapeHtml(lesson.title)}</a>
          <span class="lesson-links">${exact}${related}${kind}</span>
        </div>`;
      }).join('');
      const questionRows = g.questions.map((q) => {
        const info = problemOf(q.slug);
        const solved = solvedSince(s.allSolvedTs, q.slug, cutoff);
        const title = (info.frontendId ? info.frontendId + '. ' : '') + (info.translatedTitle || q.slug);
        const difficulty = difficultyOf(q.slug, q.difficulty);
        // 灵神题单带周赛难度分；「约」表示题单作者给的估计值
        const rating = Number.isFinite(q.rating)
          ? `<span class="pq-rating" title="${q.ratingApprox ? '估计难度分' : '难度分'}">${q.ratingApprox ? '约 ' : ''}${q.rating}</span>`
          : '';
        return `<a class="pq${solved ? ' solved' : ''}" href="/p/${q.slug}">
          <i>${solved ? '✓' : ''}</i>
          <span class="pq-t">${escapeHtml(title)}</span>
          ${rating}
          <span class="diff ${difficulty}">${DIFF_NAME[difficulty] || difficulty}</span></a>`;
      }).join('');
      const detailRows = lessons.length ? lessonRows : questionRows;
      const frac = total
        ? `${gDone} / ${total}${g.videoCount ? ` · ${g.videoCount}期` : ''}`
        : `${g.videoCount || lessons.length} 期`;
      return `<div class="pg-row clickable${gDone === total && total > 0 ? ' done' : ''}${total === 0 ? ' course' : ''}">
        <span class="chev">▸</span>
        <span class="pg-name" title="${escapeHtml(g.name)}">${gDone === total && total > 0 ? '✓ ' : ''}${escapeHtml(g.name)}</span>
        <span class="pg-bar"><i style="width:${pct}%"></i></span>
        <span class="pg-frac">${frac}</span></div>
      <div class="pg-questions">${detailRows}</div>`;
    }).join('');
    const pr = planProgress(p, s.allSolvedTs, cutoff);
    const pct = Math.round(pr.pct * 100);
    const isPrimary = primary && primary.slug === p.slug;
    const span = planRoundSpan(p, s.allSolvedTs, cutoff);
    const dur = roundDuration(span, pr.done === pr.total && pr.total > 0);
    const prev = prevRoundSpan(p, s.allSolvedTs, cutoff);
    const tipLines = [`第 ${round} 轮`];
    if (span.start) {
      tipLines.push(`起始：${fmtFullDate(span.start)}${span.inferred ? '（按最早一次通过推算）' : ''}`);
      if (span.lastAc) tipLines.push(`最近通过：${fmtFullDate(span.lastAc)}`);
      if (dur) tipLines.push(dur.frozen ? `本轮用时 ${dur.days} 天（已刷完）` : `已历时 ${dur.days} 天`);
    } else {
      tipLines.push(cutoff ? `自 ${fmtFullDate(cutoff)} 起重新计数，本轮还没通过题目` : '本轮还没通过题目');
    }
    // 已被修正成第 1 轮时不提“上一轮”，免得和用户自己的标注打架
    if (prev && round > 1) {
      tipLines.push(`上一轮（第 ${round - 1} 轮）：${fmtFullDate(prev.start)} → ${fmtFullDate(prev.lastAc)}，${prev.days} 天`);
    }
    tipLines.push('点「改」可修正轮次编号与起始日');
    const durText = dur ? ` · ${dur.frozen ? '用时' : '已刷'} ${dur.days} 天` : (span.start ? '' : ' · 未开始');
    const roundBadge = `<span class="plan-round" data-tip="${escapeHtml(tipLines.join('\n'))}">第 ${round} 轮${durText}<button class="round-edit" data-slug="${p.slug}" data-name="${escapeHtml(p.name)}" data-round="${round}" data-start="${span.start ? dateInputValue(span.start) : ''}" title="修正轮次编号与起始日">改</button>${(p.restarts || []).length ? `<button class="round-undo" data-slug="${p.slug}" title="撤销本次重刷，回到上一轮">撤销</button>` : ''}</span>`;
    const sourceStats = p.sourceStats
      ? `<div class="plan-source-note">合集 ${p.sourceStats.videoCount} 期 = ${p.sourceStats.problemVideoCount} 期力扣题相关视频 + ${p.sourceStats.basicTheoryOrSummaryVideoCount} 期基础理论/总结 + ${p.sourceStats.graphVideoCount} 期图论（卡码网 ACM，含 ${p.sourceStats.graphRelatedLeetcodeQuestionCount || 0} 道关联力扣题） · 章节内共 ${p.sourceStats.groupQuestionOccurrenceCount} 个题目位置，全局去重 ${p.sourceStats.uniqueLeetcodeQuestionCount} 题</div>`
      : (p.note ? `<div class="plan-source-note">${escapeHtml(p.note)}</div>` : '');
    return `<div class="card plan-card">
      <div class="plan-top">
        <span class="plan-ico">${ICO_PLAN}</span>
        <span class="plan-name"><a href="${escapeHtml(p.sourceUrl || `https://leetcode.cn/studyplan/${p.slug}/`)}" target="_blank">${escapeHtml(p.name)}</a></span>
        <span class="plan-actions">
          <button class="plan-star${isPrimary ? ' on' : ''}" data-slug="${p.slug}" title="${isPrimary ? '当前展示在首页大环' : '设为首页展示的题单'}">${isPrimary ? '★' : '☆'}</button>
          <button class="plan-restart" data-slug="${p.slug}" data-name="${escapeHtml(p.name)}" title="重刷：从现在起重新计数（不影响提交历史）">↻</button>
          <button class="plan-del" data-slug="${p.slug}" title="移除该题单">✕</button>
        </span>
      </div>
      <div class="plan-sub">
        ${roundBadge}
        <span class="plan-spacer"></span>
        <span class="plan-frac"><b>${pr.done}</b> / ${pr.total} ${p.videoCount ? '道力扣' : '题'}</span>
        ${p.videoCount ? `<span class="plan-video-count">${p.videoCount} 期视频</span>` : ''}
        <span class="plan-pct">${pct}%</span>
      </div>
      <div class="plan-bar"><i style="width:0" data-w="${pct}"></i></div>
      ${sourceStats}
      <div class="plan-groups">${groupRows}</div>
    </div>`;
  }).join('');
  requestAnimationFrame(() => {
    grid.querySelectorAll('.plan-card:not(.collapsed) .plan-bar>i').forEach((i) => { i.style.width = i.dataset.w + '%'; });
  });
}

/* ================= 收藏夹题单 ================= */

function favCollapsed() {
  try { return localStorage.getItem('lc-fav-collapsed') === '1'; } catch (e) { return false; }
}
function swapFavCollapsed(collapsed) {
  try { localStorage.setItem('lc-fav-collapsed', collapsed ? '1' : '0'); } catch (e) { /* ignore */ }
}

// 收藏夹题单卡：力扣收藏夹（GET /api/favorites）按题单样式渲染，进度用本地提交记录算
function renderFavCard(s) {
  const grid = $('#plansGrid');
  if (!grid || state.demoMode) return;
  const old = $('#favCard');
  if (old) old.remove();
  const fav = state.fav;
  // 没登录（401）时不显示卡片，避免首页出现空壳
  if (!fav || fav.ok === false) return;
  const questions = fav.questions || [];
  const list = fav.list || (fav.lists || [])[0] || null;
  if (!list) return;
  const stats = s || lastStats;
  const solvedTs = (stats && stats.allSolvedTs) || new Map();
  const done = questions.filter((q) => solvedSince(solvedTs, q.slug, 0)).length;
  const total = questions.length || (list.total || 0);
  const pct = total ? Math.round((done / total) * 100) : 0;
  // 收藏夹没有官方分类，按题目「主标签」（problems.json 里第一个题型）自己归类，
  // 归类方式与题单卡的章节行一致：一行一个分类，点行展开该分类下的题目。
  const items = questions.map((q) => {
    const info = problemOf(q.slug);
    const solved = solvedSince(solvedTs, q.slug, 0);
    const id = q.num || info.frontendId || '';
    const title = (id ? id + '. ' : '') + (q.zh || info.translatedTitle || q.title || q.slug);
    const diffRaw = q.difficulty || info.difficulty || 'Unknown';
    // 收藏夹接口给的是 EASY/MEDIUM/HARD，统一成 Easy/Medium/Hard
    const diff = DIFF_NAME[diffRaw] ? diffRaw : diffRaw.charAt(0).toUpperCase() + diffRaw.slice(1).toLowerCase();
    const lang = String(diff).toLowerCase();
    const firstTag = (info.tags || [])[0] || null;
    const group = (firstTag && (firstTag.translatedName || firstTag.name)) || '未分类';
    return { q, solved, title, diff, lang, group };
  });
  const byGroup = new Map();
  for (const it of items) {
    if (!byGroup.has(it.group)) byGroup.set(it.group, []);
    byGroup.get(it.group).push(it);
  }
  const groupRows = [...byGroup.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'zh-CN'))
    .map(([name, list]) => {
      const gDone = list.filter((x) => x.solved).length;
      const total = list.length;
      const pct = total ? Math.round((gDone / total) * 100) : 0;
      const questionRows = list.map(({ q, solved, title, diff, lang }) => `<div class="pq-row">
        <a class="pq${solved ? ' solved' : ''}" href="/p/${encodeURIComponent(q.slug)}">
          <i>${solved ? '✓' : ''}</i>
          <span class="pq-t">${escapeHtml(title)}${q.paid ? ' <span class="q-lock" title="力扣 Plus 会员专享">🔒</span>' : ''}</span>
          <span class="diff ${escapeHtml(lang)}">${DIFF_NAME[diff] || diff}</span></a>
        <button class="pq-x" type="button" data-fav-remove="${escapeHtml(q.slug)}" title="从收藏夹移除">×</button></div>`).join('');
      return `<div class="pg-row clickable${gDone === total && total > 0 ? ' done' : ''}">
        <span class="chev">▸</span>
        <span class="pg-name" title="${escapeHtml(name)}">${gDone === total && total > 0 ? '✓ ' : ''}${escapeHtml(name)}</span>
        <span class="pg-bar"><i style="width:${pct}%"></i></span>
        <span class="pg-frac">${gDone} / ${total}</span></div>
      <div class="pg-questions">${questionRows}</div>`;
    }).join('');
  const rows = groupRows || '<div class="plan-empty">收藏夹还是空的 —— 在做题页点右上角 ☆ 就能收藏本题</div>';
  const card = document.createElement('div');
  card.className = 'card plan-card fav-card';
  card.id = 'favCard';
  card.innerHTML = `
    <div class="plan-top">
      <span class="plan-ico">${ICO_FAV}</span>
      <span class="plan-name"><a href="https://leetcode.cn/problem-list/${encodeURIComponent(list.slug)}/" target="_blank">收藏夹 · ${escapeHtml(list.name || '我的收藏')}</a></span>
      <span class="plan-actions">
        <button class="plan-refresh${state.favLoading ? ' is-loading' : ''}" data-fav-refresh="1" title="刷新收藏夹（重新向力扣拉一次）">↻</button>
      </span>
    </div>
    <div class="plan-sub">
      <span class="plan-spacer"></span>
      <span class="plan-frac"><b>${done}</b> / ${total} 题</span>
      <span class="plan-pct">${pct}%</span>
    </div>
    <div class="plan-bar"><i style="width:0" data-w="${pct}"></i></div>
    <div class="plan-groups">${rows}</div>`;
  grid.appendChild(card);
  requestAnimationFrame(() => {
    const bar = card.querySelector('.plan-bar > i');
    if (bar) bar.style.width = bar.dataset.w + '%';
  });
}

/* 从收藏夹移除一道题：力扣的写接口在 Host 侧（POST /api/favorites/toggle），
   成功后本地先摘掉这一条再重画卡片，不用整夹重拉，体感最快 */
async function removeFavorite(slug, btn) {
  if (!slug || state.favBusy) return;
  state.favBusy = true;
  if (btn) btn.disabled = true;
  try {
    const r = await fetch('/api/favorites/toggle', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug, favorite: false }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.ok === false) throw new Error(d.detail || d.error || '移除失败');
    if (state.fav && Array.isArray(state.fav.questions)) {
      const gone = state.fav.questions.filter((q) => q.slug !== slug);
      state.fav = { ...state.fav, questions: gone, list: { ...(state.fav.list || {}), total: gone.length } };
    }
    state.favAt = Date.now();
    renderFavCard(lastStats);
    toast('已从收藏夹移除');
    try { localStorage.setItem('lc-fav-changed', String(Date.now())); } catch (err) { /* ignore */ }
  } catch (e) {
    if (btn) btn.disabled = false;
    toast('移除失败：' + ((e && e.message) || '未知错误'));
  } finally {
    state.favBusy = false;
  }
}

async function loadFavorites(force) {
  if (state.favLoading) return;
  if (!force && state.favAt && Date.now() - state.favAt < 60000) return;
  state.favLoading = true;
  const old = $('#favCard .plan-refresh');
  if (old) old.classList.add('is-loading');
  try {
    const r = await fetch(force ? '/api/favorites?refresh=1' : '/api/favorites');
    const d = await r.json().catch(() => ({}));
    state.fav = r.status === 401 ? { ok: false, detail: 'not-logged' } : d;
  } catch (e) {
    state.fav = { ok: false, detail: (e && e.message) || '网络错误' };
  }
  state.favLoading = false;
  state.favAt = Date.now();
  renderFavCard(lastStats);
}

/* 收藏夹自动刷新：①做题页收藏/取消后广播（storage 事件跨文档可达）
   ②切回本页且超过 60 秒才拉一次 —— 不做固定轮询，免得空转请求力扣 */
window.addEventListener('storage', (e) => {
  if (e.key === 'lc-fav-changed') loadFavorites(true);
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { loadFavorites(false); loadContests(false); }
});
window.addEventListener('focus', () => { loadFavorites(false); loadContests(false); });

/* ======================= 竞赛（周赛 / 双周赛） =======================
   后端 GET /api/contests：upcoming（含进行中）+ past，服务端缓存 10 分钟。
   startTime 是 Unix 秒（UTC），这里统一按北京时间展示。 */
const CONTEST_TTL_MS = 10 * 60 * 1000;

function contestBJT(ts) {   // → '2026-12-06 10:30'
  const p = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date(ts * 1000)).reduce((a, x) => { a[x.type] = x.value; return a; }, {});
  return p.year + '-' + p.month + '-' + p.day + ' ' + p.hour + ':' + p.minute;
}
function contestDay(ts) {   // 今天 / 明天 / 后天 / 12-06
  const dayMs = 86400000;
  const bjDay = (t) => Math.floor((t + 8 * 3600000) / dayMs);
  const diff = bjDay(ts * 1000) - bjDay(Date.now());
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === 2) return '后天';
  return contestBJT(ts).slice(5, 10);
}
function contestClock(ts) { return contestBJT(ts).slice(11); }
function contestState(c) {
  const now = Date.now() / 1000;
  if (now < c.startTime) return 'soon';
  if (now < c.startTime + (c.duration || 5400)) return 'live';
  return 'done';
}
function contestCountdown(c) {
  const st = contestState(c);
  const now = Date.now() / 1000;
  if (st === 'live') {
    const left = Math.max(0, Math.round(c.startTime + (c.duration || 5400) - now));
    return { text: '进行中 · 剩余 ' + Math.ceil(left / 60) + ' 分钟', cls: 'is-live' };
  }
  if (st === 'done') return { text: '已结束', cls: 'is-done' };
  const sec = Math.max(0, Math.round(c.startTime - now));
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const text = d > 0 ? (h > 0 ? d + ' 天 ' + h + ' 小时后开始' : d + ' 天后开始')
    : h > 0 ? h + ' 小时 ' + m + ' 分后开始'
    : m > 0 ? m + ' 分 ' + s + ' 秒后开始'
    : s + ' 秒后开始';
  return { text, cls: 'is-soon' };
}
function contestUrl(slug) { return 'https://leetcode.cn/contest/' + slug + '/'; }

function renderContestCard() {
  const box = $('#contestBody');
  if (!box) return;
  const d = state.contest;
  if (!d) { box.innerHTML = '<div class="panel-loading">加载中…</div>'; return; }
  if (d.ok === false) { box.innerHTML = '<div class="contest-empty">' + escapeHtml(d.detail || '竞赛信息暂时拿不到') + '</div>'; return; }
  const up = d.upcoming || [];
  if (!up.length) { box.innerHTML = '<div class="contest-empty">最近没有安排比赛</div>'; return; }
  const first = up[0];
  const cd = contestCountdown(first);
  const st = contestState(first);
  const meta = [
    contestDay(first.startTime) + ' ' + contestClock(first.startTime),
    Math.round((first.duration || 5400) / 60) + ' 分钟',
    first.userNum != null ? '已报名 ' + first.userNum + ' 人' : '',
    first.registered ? '你已报名' : '',
  ].filter(Boolean).join(' · ');
  const btn = st === 'live' ? '进入比赛' : st === 'done' ? '查看题目' : (first.registered ? '去比赛' : '去报名');
  let html = '<div class="contest-next">'
    + '<div class="contest-main">'
    + '<a class="contest-title" href="' + contestUrl(first.slug) + '" target="_blank" rel="noopener">' + escapeHtml(first.title || first.slug) + '</a>'
    + '<span class="contest-meta">' + escapeHtml(meta) + '</span>'
    + '</div>'
    + '<span class="contest-count ' + cd.cls + '" id="contestCount">' + escapeHtml(cd.text) + '</span>'
    + '<a class="contest-btn" href="' + contestUrl(first.slug) + '" target="_blank" rel="noopener">' + btn + '</a>'
    + '</div>';
  const rest = up.slice(1);
  if (rest.length) {
    html += '<div class="contest-list">' + rest.map((c) => {
      const rc = contestCountdown(c);
      return '<a class="contest-row" href="' + contestUrl(c.slug) + '" target="_blank" rel="noopener">'
        + '<span class="contest-row-title">' + escapeHtml(c.title || c.slug) + '</span>'
        + '<span class="contest-row-time">' + escapeHtml(contestDay(c.startTime) + ' ' + contestClock(c.startTime)) + '</span>'
        + '<span class="contest-row-cd ' + rc.cls + '">' + escapeHtml(rc.text) + '</span>'
        + '</a>';
    }).join('') + '</div>';
  }
  box.innerHTML = html;
  if (state.contestTimer) clearInterval(state.contestTimer);
  state.contestTimer = setInterval(tickContestCountdown, 1000);
}

function tickContestCountdown() {
  const d = state.contest;
  if (!d || !d.upcoming || !d.upcoming.length) return;
  const first = d.upcoming[0];
  const el = $('#contestCount');
  if (el) { const cd = contestCountdown(first); el.textContent = cd.text; el.className = 'contest-count ' + cd.cls; }
  const rows = document.querySelectorAll('#contestBody .contest-row');
  d.upcoming.slice(1).forEach((c, i) => {
    const row = rows[i];
    if (!row) return;
    const cdEl = row.querySelector('.contest-row-cd');
    if (!cdEl) return;
    const cd = contestCountdown(c);
    cdEl.textContent = cd.text;
    cdEl.className = 'contest-row-cd ' + cd.cls;
  });
}

async function loadContests(force) {
  if (!force && state.contestAt && Date.now() - state.contestAt < CONTEST_TTL_MS) return;
  try {
    const r = await fetch(force ? '/api/contests?refresh=1' : '/api/contests');
    const d = await r.json().catch(() => ({}));
    state.contest = d && d.ok !== undefined ? d : { ok: false, detail: '竞赛接口返回异常' };
  } catch (e) {
    state.contest = { ok: false, detail: (e && e.message) || '网络错误' };
  }
  state.contestAt = Date.now();
  renderContestCard();
}

const PLAN_PRESETS = [
  { slug: 'code-thinking', name: '代码随想录' },
  { slug: 'lingshen-le1700', name: '灵神 · ≤1700' },
  { slug: 'lingshen-unrated', name: '灵神 · 无难度分' },
  { slug: 'lingshen-gt1700', name: '灵神 · >1700' },
  { slug: 'programming-skills', name: '编程基础 0 到 1' },
  { slug: 'top-100-liked', name: 'LeetCode 热题 100' },
  { slug: 'top-interview-150', name: '面试经典 150 题' },
  { slug: 'leetcode-75', name: 'LeetCode 75' },
  { slug: 'sql-free-50', name: 'SQL 入门 50 题' },
];

function openPlanDialog() {
  const msg = $('#planMsg');
  msg.textContent = ''; msg.className = 'dialog-msg';
  $('#planInput').value = '';
  const enabled = new Set(state.plans.map((p) => p.slug));
  $('#planPresets').innerHTML = PLAN_PRESETS.map((p) =>
    `<button data-slug="${p.slug}" ${enabled.has(p.slug) ? 'disabled title="已添加"' : ''}>${p.name}${enabled.has(p.slug) ? ' ✓' : ''}</button>`
  ).join('');
  $('#planDialog').showModal();
}

async function addPlan(slugInput) {
  const msg = $('#planMsg');
  msg.textContent = '正在获取题单…'; msg.className = 'dialog-msg';
  $('#planOkBtn').disabled = true;
  try {
    const r = await api('/api/plans/add', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug: slugInput }),
    });
    if (r.ok) {
      $('#planDialog').close();
      toast(`✓ 已添加题单「${r.plan.name}」`);
      await loadData();
    } else {
      msg.textContent = '✗ ' + (r.error || '添加失败');
      msg.className = 'dialog-msg error';
    }
  } catch (e) {
    msg.textContent = '✗ 请求失败: ' + e.message;
    msg.className = 'dialog-msg error';
  } finally {
    $('#planOkBtn').disabled = false;
  }
}

async function removePlan(slug) {
  await api('/api/plans/remove', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ slug }),
  });
  toast('已移除题单');
  await loadData();
}

async function restartPlan(slug, name) {
  if (!confirm(`重新开始刷《${name}》？\n\n进度将从现在起重新计数（此前的完成归零），你的提交历史不受影响。\n以后想看旧进度，可点“撤销”恢复。`)) return;
  const r = await api('/api/plans/restart', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ slug }),
  });
  if (r.ok) { toast(`↻ 已开始第 ${r.round} 轮`); await loadData(); }
}

let roundEditSlug = null;
let roundEditStartWas = '';

function openRoundDialog(btn) {
  roundEditSlug = btn.dataset.slug;
  $('#roundPlanName').textContent = btn.dataset.name;
  $('#roundNum').value = btn.dataset.round;
  roundEditStartWas = btn.dataset.start || '';
  $('#roundStart').value = roundEditStartWas;
  const msg = $('#roundMsg');
  msg.textContent = ''; msg.className = 'dialog-msg';
  $('#roundDialog').showModal();
}

async function saveRound() {
  const msg = $('#roundMsg');
  const round = Number($('#roundNum').value);
  if (!Number.isInteger(round) || round < 1 || round > 999) {
    msg.textContent = '轮次请填 1 ~ 999 的整数'; msg.className = 'dialog-msg error';
    return;
  }
  // 起始日没动过就不提交，避免把「只改编号」变成挪动计数分界
  const startVal = $('#roundStart').value;
  const payload = { slug: roundEditSlug, round };
  if (startVal !== roundEditStartWas) payload.startedAt = startVal || null;
  const btn = $('#roundOkBtn');
  btn.disabled = true;
  msg.textContent = '保存中…'; msg.className = 'dialog-msg';
  let r;
  try {
    r = await api('/api/plans/round', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    msg.textContent = e.message; msg.className = 'dialog-msg error';
    return;
  } finally {
    btn.disabled = false;
  }
  if (!r.ok) {
    msg.textContent = r.error || '保存失败'; msg.className = 'dialog-msg error';
    return;
  }
  $('#roundDialog').close();
  toast(`已改为第 ${r.round} 轮`);
  await loadData();
}

async function undoRestart(slug) {
  if (!confirm('撤销最近一次重刷，回到上一轮的进度计数？')) return;
  await api('/api/plans/restart-cancel', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ slug }),
  });
  toast('已撤销重刷');
  await loadData();
}

/* ---------- ECharts 图表 ---------- */

function getChart(id) {
  if (!state.charts[id]) state.charts[id] = echarts.init(document.getElementById(id));
  return state.charts[id];
}

function tooltipStyle() {
  return {
    backgroundColor: cssv('--toast-bg'), borderColor: cssv('--border-strong'),
    textStyle: { color: cssv('--txt'), fontSize: 12 },
    extraCssText: 'border-radius:9px;box-shadow:0 8px 24px rgba(0,0,0,.3);',
  };
}
function axisText() { return { color: cssv('--txt-faint'), fontSize: 12 }; }
function splitLine() { return { lineStyle: { color: cssv('--chart-grid') || cssv('--border') } }; }
// 当前皮肤是否为「新粗野主义」——粗野皮肤下图表用纯色方角 + 描边，不用渐变圆角
function isBrutal() { return document.documentElement.getAttribute('data-skin') === 'brutal'; }
function brutalBarBorder() {
  return isBrutal() ? { borderColor: cssv('--border'), borderWidth: 2 } : {};
}

function renderDifficulty(s) {
  const order = ['Easy', 'Medium', 'Hard', 'Unknown'];
  const colors = { Easy: cssv('--easy'), Medium: cssv('--medium'), Hard: cssv('--hard'), Unknown: cssv('--txt-faint') };
  const data = order.filter((d) => s.byDifficulty[d]).map((d) => ({
    name: DIFF_NAME[d], value: s.byDifficulty[d], itemStyle: { color: colors[d] },
  }));
  const total = data.reduce((a, d) => a + d.value, 0);
  getChart('difficultyChart').setOption({
    tooltip: { ...tooltipStyle(), formatter: (p) => `${p.name}：<b>${p.value}</b> 题（${p.percent}%）` },
    legend: { bottom: 4, textStyle: { color: cssv('--txt-dim'), fontSize: 12 }, itemWidth: 12, itemHeight: 12, icon: 'roundRect' },
    // 环心总量（参考截图里的中心大数字）
    graphic: [{
      type: 'text', left: 'center', top: '38%', silent: true,
      style: { text: String(total), fill: cssv('--txt'), font: '600 26px ui-sans-serif, system-ui, sans-serif', textAlign: 'center' },
    }, {
      type: 'text', left: 'center', top: '52%', silent: true,
      style: { text: '题', fill: cssv('--txt-faint'), font: '400 12px ui-sans-serif, system-ui, sans-serif', textAlign: 'center' },
    }],
    series: [{
      type: 'pie', radius: ['48%', '72%'], center: ['50%', '44%'],
      itemStyle: { borderColor: isBrutal() ? cssv('--border') : cssv('--pie-border'), borderWidth: 3, borderRadius: isBrutal() ? 0 : 6 },
      label: { color: cssv('--txt'), formatter: '{b} {c}' },
      data,
    }],
  }, true);
}

/* 题型分布横向条形图（注意：不要与下方「题目标签」卡片的 renderTags 重名，
   之前两者同名导致这里被覆盖、图表一直空白） */
function renderTagChart(s) {
  const top = [...s.byTag.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).reverse();
  getChart('tagChart').setOption({
    tooltip: { ...tooltipStyle(), trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (p) => `${p[0].name}：<b>${p[0].value}</b> 题` },
    grid: { left: 10, right: 40, top: 10, bottom: 10, containLabel: true },
    // 给数值标签留出右边距，否则最大值那条的「25」会被卡片裁掉
    xAxis: { type: 'value', max: (v) => Math.ceil(v.max * 1.12) || undefined, axisLabel: axisText(), splitLine: splitLine() },
    yAxis: { type: 'category', data: top.map((t) => t[0]), axisLabel: { color: cssv('--txt-dim'), fontSize: 13 }, axisLine: { show: false }, axisTick: { show: false } },
    series: [{
      type: 'bar', data: top.map((t) => t[1]),
      itemStyle: {
        borderRadius: isBrutal() ? 0 : [0, 6, 6, 0],
        color: isBrutal() ? cssv('--heat') : new echarts.graphic.LinearGradient(0, 0, 1, 0, [
          { offset: 0, color: cssv('--heat') + 'aa' }, { offset: 1, color: cssv('--heat') },
        ]),
        ...brutalBarBorder(),
      },
      label: { show: true, position: 'right', color: cssv('--txt-dim') },
      barMaxWidth: isBrutal() ? 18 : 16,
    }],
  }, true);
}

function renderMonth(s) {
  let keys;
  if (state.year === 'all') keys = [...s.perMonth.keys()].sort();
  else keys = [...Array(12)].map((_, i) => `${state.year}-${pad2(i + 1)}`);
  const solves = keys.map((k) => (s.perMonth.get(k) || { solves: 0 }).solves);
  const uniq = keys.map((k) => { const m = s.perMonth.get(k); return m ? m.keys.size : 0; });
  const labels = state.year === 'all' ? keys : keys.map((k) => `${Number(k.slice(5))}月`);
  getChart('monthChart').setOption({
    tooltip: { ...tooltipStyle(), trigger: 'axis' },
    legend: { bottom: 0, textStyle: { color: cssv('--txt-dim'), fontSize: 12 }, itemWidth: 12, itemHeight: 12 },
    grid: { left: 10, right: 10, top: 20, bottom: 36, containLabel: true },
    xAxis: { type: 'category', data: labels, axisLabel: axisText(), axisLine: { lineStyle: { color: cssv('--border-strong') } } },
    yAxis: { type: 'value', axisLabel: axisText(), splitLine: splitLine() },
    series: [
      {
        name: '一共做的题', type: 'bar', data: solves, barMaxWidth: 22,
        itemStyle: {
          borderRadius: isBrutal() ? 0 : [5, 5, 0, 0],
          color: isBrutal() ? cssv('--heat') : new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: cssv('--heat') }, { offset: 1, color: cssv('--heat') + '55' },
          ]),
          ...brutalBarBorder(),
        },
      },
      { name: '不重复的题', type: 'line', data: uniq, smooth: true, symbolSize: 6, itemStyle: { color: cssv('--easy') }, lineStyle: { width: 2.5 } },
    ],
  }, true);
}

/* ---------- 明细表 ---------- */

function renderTable(s) {
  state.tableRows = [...s.perProblem.entries()].map(([key, p]) => {
    const q = problemOf(key);
    return {
      key,
      slug: key.startsWith('t:') ? null : key,
      fid: q.frontendId || '',
      title: q.translatedTitle || p.title || key,
      difficulty: q.difficulty || 'Unknown',
      tags: (q.tags || []).map((t) => t.translatedName),
      count: p.count,
      last: p.lastDay,
    };
  });
  drawTableBody();
}

function drawTableBody() {
  const kw = $('#tableSearch').value.trim().toLowerCase();
  let rows = state.tableRows;
  if (kw) {
    rows = rows.filter((r) =>
      r.fid.toLowerCase().includes(kw) || r.title.toLowerCase().includes(kw) ||
      r.tags.some((t) => t.toLowerCase().includes(kw)));
  }
  const { key, desc } = state.tableSort;
  const diffOrder = { Easy: 0, Medium: 1, Hard: 2, Unknown: 3 };
  rows = rows.slice().sort((a, b) => {
    let va, vb;
    if (key === 'fid') { va = Number(a.fid) || 1e9; vb = Number(b.fid) || 1e9; }
    else if (key === 'difficulty') { va = diffOrder[a.difficulty]; vb = diffOrder[b.difficulty]; }
    else if (key === 'last') { va = a.last; vb = b.last; }
    else { va = a.count; vb = b.count; }
    if (va < vb) return desc ? 1 : -1;
    if (va > vb) return desc ? -1 : 1;
    return (Number(a.fid) || 0) - (Number(b.fid) || 0);
  });
  $('#tableCount').textContent = `共 ${rows.length} 题`;
  $('#problemTable tbody').innerHTML = rows.map((r) => `
    <tr>
      <td class="fid">${r.fid || '—'}</td>
      <td>${r.slug
        ? `<a href="/p/${r.slug}">${escapeHtml(r.title)}</a>`
        : escapeHtml(r.title)}</td>
      <td><span class="diff ${r.difficulty}">${DIFF_NAME[r.difficulty] || r.difficulty}</span></td>
      <td>${r.tags.map((t) => `<span class="tag-chip">${escapeHtml(t)}</span>`).join('')}</td>
      <td class="count-cell">${r.count}</td>
      <td class="last-cell">${r.last}</td>
    </tr>`).join('');
}

/* ================= 演示数据 ================= */

function buildDemoData() {
  const tagPool = [
    ['array', '数组'], ['hash-table', '哈希表'], ['dynamic-programming', '动态规划'],
    ['greedy', '贪心'], ['two-pointers', '双指针'], ['string', '字符串'],
    ['binary-search', '二分查找'], ['tree', '树'], ['depth-first-search', '深度优先搜索'],
    ['breadth-first-search', '广度优先搜索'], ['stack', '栈'], ['linked-list', '链表'],
    ['graph', '图'], ['backtracking', '回溯'], ['sliding-window', '滑动窗口'],
    ['prefix-sum', '前缀和'], ['heap-priority-queue', '堆（优先队列）'], ['sorting', '排序'],
    ['bit-manipulation', '位运算'], ['math', '数学'],
  ];
  const famous = [
    ['two-sum', '两数之和', 'Easy'], ['add-two-numbers', '两数相加', 'Medium'],
    ['longest-substring-without-repeating-characters', '无重复字符的最长子串', 'Medium'],
    ['median-of-two-sorted-arrays', '寻找两个正序数组的中位数', 'Hard'],
    ['reverse-linked-list', '反转链表', 'Easy'], ['lru-cache', 'LRU 缓存', 'Medium'],
    ['trapping-rain-water', '接雨水', 'Hard'], ['climbing-stairs', '爬楼梯', 'Easy'],
    ['coin-change', '零钱兑换', 'Medium'], ['edit-distance', '编辑距离', 'Hard'],
  ];
  const langs = ['Python3', 'Python3', 'Python3', 'C++', 'C++', 'Java'];
  const rnd = (n) => Math.floor(Math.random() * n);

  const problems = {};
  const slugs = [];
  for (let i = 0; i < 170; i++) {
    let slug, title, diff;
    if (i < famous.length) { [slug, title, diff] = famous[i]; }
    else {
      slug = `demo-problem-${i}`;
      title = `演示题目 ${i + 1}`;
      diff = ['Easy', 'Medium', 'Medium', 'Medium', 'Hard'][rnd(5)];
    }
    const tags = [];
    const n = 1 + rnd(3);
    while (tags.length < n) {
      const t = tagPool[rnd(tagPool.length)];
      if (!tags.some((x) => x.slug === t[0])) tags.push({ slug: t[0], name: t[0], translatedName: t[1] });
    }
    problems[slug] = { slug, frontendId: String(i + 1), title: slug, translatedTitle: title, difficulty: diff, tags };
    slugs.push(slug);
  }

  const submissions = [];
  let id = 1;
  const now = new Date();
  const start = new Date(now.getFullYear() - 1, 0, 1);
  for (let d = new Date(start); d <= now; d.setDate(d.getDate() + 1)) {
    const isThisYear = d.getFullYear() === now.getFullYear();
    let p = isThisYear ? 0.72 : 0.35;
    if (d.getDay() === 0 || d.getDay() === 6) p += 0.1;
    if (Math.random() > p) continue;
    const solveN = 1 + rnd(isThisYear ? 4 : 2);
    for (let k = 0; k < solveN; k++) {
      const slug = slugs[rnd(slugs.length)];
      const ts = Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9 + rnd(13), rnd(60)).getTime() / 1000);
      const lang = langs[rnd(langs.length)];
      if (Math.random() < 0.3) {
        submissions.push({ id: String(id++), slug, title: problems[slug].translatedTitle, status: 'Wrong Answer', lang, ts: ts - 600 });
      }
      submissions.push({ id: String(id++), slug, title: problems[slug].translatedTitle, status: 'Accepted', lang, ts });
    }
  }
  return { submissions, problems };
}

/* ================= 数据加载 / 同步 ================= */

async function api(path, opts) {
  let res;
  try {
    res = await fetch(path, opts);
  } catch (e) {
    throw new Error('连不上本地服务，请确认仪表盘还在运行');
  }
  // 未知路由返回的是纯文本 Not Found，直接 res.json() 会抛 SyntaxError 且无声失败
  const body = await res.text();
  let data = null;
  try { data = body ? JSON.parse(body) : null; } catch (e) { /* 非 JSON */ }
  if (data === null) {
    throw new Error(res.status === 404
      ? '接口不存在：代码更新过，请重启仪表盘'
      : `服务返回异常（HTTP ${res.status}）`);
  }
  return data;
}

async function loadData() {
  const data = await api('/api/data');
  state.submissions = data.submissions || [];
  state.problems = data.problems || {};
  state.plans = data.plans || [];
  state.demoMode = false;
  $('#demoBadge').classList.add('hidden');
  showView();
}

function showView() {
  const hasData = state.submissions.length > 0;
  $('#emptyState').classList.toggle('hidden', hasData);
  $('#dashboard').classList.toggle('hidden', !hasData);
  if (hasData) {
    const thisYear = new Date().getFullYear();
    const years = new Set(buildSolveEvents(state.submissions).map((e) => e.year));
    if (state.year !== 'all' && !years.has(state.year)) state.year = 'all';
    if (state.year === 'all' && years.has(thisYear)) state.year = thisYear;
    state.calYear = state.year === 'all' ? thisYear : state.year;
    render();
  }
}

let pollTimer = null;
function setSyncBar(text, cls) {
  const bar = $('#syncBar');
  if (!text) {
    bar.textContent = '';
    bar.className = 'sync-bar hidden';
    return;
  }
  // 提示条右侧带一个「×」，可以手动关掉（同步完成后不想一直挂着时用）
  bar.innerHTML = '<span class="sync-bar-text">' + escapeHtml(text) + '</span>'
    + '<button class="sync-bar-x" type="button" title="关闭提示" aria-label="关闭提示">×</button>';
  bar.className = 'sync-bar' + (cls ? ' ' + cls : '');
  const x = bar.querySelector('.sync-bar-x');
  if (x) x.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); setSyncBar(''); });
}

let toastT;
function toast(m) {
  const el = $('#toast');
  el.textContent = m;
  el.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.remove('show'), 2600);
}

async function refreshStatus() {
  const st = await api('/api/status');
  if (st.hasCookie && st.username) savedUsername = st.username;
  if (authState === 'checking' && st.hasCookie) {
    $('#settingsBtn').textContent = '账号设置';
    $('#settingsBtn').title = '管理力扣登录';
  }
  const sync = st.sync || {};
  if (sync.running) {
    setSyncBar('⏳ ' + (sync.message || '同步中…'));
    $('#syncBtn').disabled = true;
    if (!pollTimer) pollTimer = setInterval(refreshStatus, 1000);
  } else {
    $('#syncBtn').disabled = false;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (sync.phase === 'error') {
      setSyncBar('✗ ' + (sync.message || '同步失败'), 'error');
      if (/登录|HTTP 401|HTTP 403/.test(sync.message || '')) checkAuthStatus();
    } else if (sync.phase === 'done') {
      setSyncBar('✓ ' + (sync.message || '同步完成'), 'ok');
      await loadData();
      loadFavorites(true);
      setTimeout(() => setSyncBar(''), 6000);
      sync.phase = 'idle';
    }
  }
  return st;
}

async function startSync() {
  const r = await api('/api/sync', { method: 'POST' });
  if (!r.ok) {
    if (/登录/.test(r.error || '')) openSettings();
    else setSyncBar('✗ ' + (r.error || '无法开始同步'), 'error');
    return;
  }
  setSyncBar('⏳ 同步已开始…');
  $('#syncBtn').disabled = true;
  if (!pollTimer) pollTimer = setInterval(refreshStatus, 1000);
}

/* ================= 登录弹窗 ================= */

let authState = 'checking';
let authCheckVersion = 0;
let savedUsername = '';

function showAuthState(state, username) {
  authState = state;
  const status = $('#accountStatus');
  status.className = 'account-status';
  const settings = $('#settingsBtn');
  const logoutBtn = $('#logoutBtn');
  if (logoutBtn) logoutBtn.classList.toggle('hidden', state !== 'signed_in');
  if (state === 'signed_in') {
    $('#loginOptions').open = false;
    savedUsername = username || savedUsername;
    status.classList.add('signed-in');
    status.textContent = username ? `✓ 已登录：${username}` : '✓ 已登录力扣';
    settings.textContent = '账号设置';
    settings.title = '管理力扣登录';
  } else if (state === 'expired') {
    $('#loginOptions').open = true;
    status.classList.add('expired');
    status.textContent = '登录状态已失效，请重新登录力扣并连接浏览器登录状态。';
    settings.textContent = '重新登录力扣';
    settings.title = '力扣登录状态已失效';
  } else if (state === 'signed_out') {
    $('#loginOptions').open = true;
    status.textContent = '尚未登录力扣。';
    settings.textContent = '登录力扣';
    settings.title = '登录力扣账号';
  } else if (state === 'unknown' || state === 'restart') {
    const account = savedUsername ? `已保存账号：${savedUsername}。` : '';
    status.textContent = state === 'restart'
      ? `${account}后台服务版本过旧，暂时无法检查登录状态。请关闭运行中的仪表盘终端窗口，然后重新启动仪表盘。`
      : `${account}暂时无法验证登录状态，请检查网络后重新打开账号设置。`;
    settings.textContent = '账号设置';
    settings.title = '登录状态暂时无法验证';
  } else {
    status.textContent = '正在检查登录状态…';
  }
}

async function checkAuthStatus() {
  const version = ++authCheckVersion;
  showAuthState('checking');
  try {
    const result = await api('/api/auth/status');
    if (version === authCheckVersion) showAuthState(result.state || 'unknown', result.username);
  } catch (e) {
    if (version === authCheckVersion) showAuthState(/接口不存在/.test(e.message) ? 'restart' : 'unknown');
  }
}

function openSettings() {
  $('#authMsg').textContent = '';
  $('#authMsg').className = 'dialog-msg';
  if (!$('#settingsDialog').open) $('#settingsDialog').showModal();
  checkAuthStatus();
}

function finishLogin(r) {
  const msg = $('#authMsg');
  if (!r.ok) {
    msg.textContent = '✗ ' + (r.error || '登录失败');
    msg.className = 'dialog-msg error';
    return;
  }
  msg.textContent = `✓ 登录成功：${r.username}，即将开始同步…`;
  msg.className = 'dialog-msg ok';
  ++authCheckVersion;
  showAuthState('signed_in', r.username);
  $('#cookieInput').value = '';
  setTimeout(() => {
    if ($('#settingsDialog').open) $('#settingsDialog').close();
    toast('✓ 已登录 ' + r.username);
    startSync();
  }, 900);
}

async function submitAuth() {
  const msg = $('#authMsg');
  const btn = $('#authOkBtn');
  const cookie = $('#cookieInput').value.trim();
  if (!cookie) { msg.textContent = '请先粘贴 Cookie'; msg.className = 'dialog-msg error'; return; }
  msg.textContent = '正在验证…';
  msg.className = 'dialog-msg';
  btn.disabled = true;
  try {
    finishLogin(await api('/api/cookie', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cookie }),
    }));
  } catch (e) {
    msg.textContent = '✗ ' + e.message;
    msg.className = 'dialog-msg error';
  } finally { btn.disabled = false; }
}

function autoLogin() {
  const msg = $('#authMsg');
  const btn = $('#autoLoginBtn');
  const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  msg.textContent = '正在读取并验证浏览器登录状态…';
  msg.className = 'dialog-msg';
  btn.disabled = true;
  let timer = setTimeout(() => fail('未连接到浏览器扩展，请按上方步骤安装扩展并刷新页面后重试。'), 1500);
  function fail(message) {
    window.removeEventListener('message', onResponse);
    btn.disabled = false;
    msg.textContent = message;
    msg.className = 'dialog-msg error';
  }
  function onResponse(event) {
    if (event.source !== window || event.origin !== location.origin ||
        !event.data || event.data.source !== 'leetcode-dashboard-extension' ||
        event.data.requestId !== requestId) return;
    clearTimeout(timer);
    if (event.data.action === 'ack') {
      timer = setTimeout(() => fail('验证超时，请检查网络连接并重试。'), 30000);
      return;
    }
    window.removeEventListener('message', onResponse);
    btn.disabled = false;
    finishLogin(event.data.result || { ok: false, error: '扩展返回异常，请重试' });
  }
  window.addEventListener('message', onResponse);
  window.postMessage({ source: 'leetcode-dashboard', action: 'login', requestId }, location.origin);
}

/* 自动获取：插件自己开一个登录窗（独立 profile），用户登录后通过 CDP 读 Cookie */
let browserLoginTimer = null;

function stopBrowserLoginPolling(cancel) {
  if (browserLoginTimer) { clearInterval(browserLoginTimer); browserLoginTimer = null; }
  const btn = $('#browserLoginBtn');
  if (btn) btn.disabled = false;
  if (cancel) api('/api/login/browser/cancel', { method: 'POST' }).catch(() => {});
}

async function browserLogin() {
  const msg = $('#authMsg');
  const btn = $('#browserLoginBtn');
  btn.disabled = true;
  msg.textContent = '正在打开登录窗口…';
  msg.className = 'dialog-msg';
  try {
    const r = await api('/api/login/browser/start', { method: 'POST' });
    if (!r.ok) throw new Error(r.error || '无法打开登录窗口');
  } catch (e) {
    btn.disabled = false;
    msg.textContent = '✗ ' + e.message;
    msg.className = 'dialog-msg error';
    return;
  }
  if (browserLoginTimer) clearInterval(browserLoginTimer);
  browserLoginTimer = setInterval(async () => {
    let s;
    try { s = await api('/api/login/browser/poll'); } catch (e) { return; }
    if (s.state === 'ok') {
      stopBrowserLoginPolling(false);
      finishLogin({ ok: true, username: s.username });
    } else if (s.state === 'error') {
      stopBrowserLoginPolling(false);
      msg.textContent = '✗ ' + (s.message || '登录失败');
      msg.className = 'dialog-msg error';
    } else {
      msg.textContent = s.message || '等待登录…';
      msg.className = 'dialog-msg';
    }
  }, 1200);
}

/* ================= 主题 / 皮肤 ================= */

function applyTheme(t, persist) {
  document.documentElement.setAttribute('data-theme', t);
  $('#themeIcon').textContent = t === 'light' ? '☀️' : '🌙';
  /* 只有用户点按钮才记忆；启动时跟随 DSH 面板主题，不覆盖本地记录 */
  if (persist) { try { localStorage.setItem('lc-theme-v2', t); } catch (e) { /* ignore */ } }
  if (!$('#dashboard').classList.contains('hidden') && state.submissions.length) render();
}

/* 面板内嵌在同源 iframe 时，DSH 用 body[data-ds-dark-theme] 标记暗色 */
function dsDark() {
  try {
    const p = window.parent;
    if (!p || p === window) return null;
    const b = p.document && p.document.body;
    return b ? b.hasAttribute('data-ds-dark-theme') : null;
  } catch (e) { return null; }
}

function bootTheme() {
  let stored = null;
  try { stored = localStorage.getItem('lc-theme-v2'); } catch (e) { /* ignore */ }
  if (stored === 'dark' || stored === 'light') { applyTheme(stored, false); return; }
  applyTheme(dsDark() ? 'dark' : 'light', false);
}

/* ================= 事件绑定 & 启动 ================= */

$('#yearSel').addEventListener('change', (e) => {
  state.year = e.target.value === 'all' ? 'all' : Number(e.target.value);
  if (state.year !== 'all') state.calYear = state.year;
  render();
});
$('#syncBtn').addEventListener('click', startSync);
$('#settingsBtn').addEventListener('click', openSettings);
$('#emptyLoginBtn').addEventListener('click', openSettings);
$('#authCancelBtn').addEventListener('click', () => { stopBrowserLoginPolling(true); $('#settingsDialog').close(); });

/* 退出登录：清掉本机保存的 Cookie，做题记录保留；再点「自动获取登录状态」即可换账号 */
$('#logoutBtn').addEventListener('click', async () => {
  const btn = $('#logoutBtn');
  const name = savedUsername;
  if (!window.confirm(`退出登录${name ? `：${name}` : ''}？\n已同步的做题记录会保留，重新登录（或切换到别的账号）后可继续同步。`)) return;
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = '正在退出…';
  try {
    await api('/api/logout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    stopBrowserLoginPolling(false);
    savedUsername = '';
    showAuthState('signed_out');
    $('#authMsg').textContent = '已退出登录，本机不再保存 Cookie。';
    toast('已退出登录');
  } catch (e) {
    toast('退出失败：' + (e && e.message ? e.message : e));
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
});
$('#authOkBtn').addEventListener('click', submitAuth);
$('#autoLoginBtn').addEventListener('click', autoLogin);
$('#browserLoginBtn').addEventListener('click', browserLogin);
$('#settingsDialog').addEventListener('close', () => stopBrowserLoginPolling(true));
$('#themeBtn').addEventListener('click', () =>
  applyTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light', true));
$('#demoBtn').addEventListener('click', () => {
  const demo = buildDemoData();
  state.submissions = demo.submissions;
  state.problems = demo.problems;
  state.demoMode = true;
  state.year = new Date().getFullYear();
  state.calYear = state.year;
  $('#demoBadge').classList.remove('hidden');
  $('#emptyState').classList.add('hidden');
  $('#dashboard').classList.remove('hidden');
  render();
});
$('#calPrev').addEventListener('click', () => calStep(-1));
$('#calNext').addEventListener('click', () => calStep(1));
document.querySelectorAll('#calViewSeg button').forEach((b) =>
  b.addEventListener('click', () => {
    state.calView = b.dataset.v;
    document.querySelectorAll('#calViewSeg button').forEach((x) => x.classList.toggle('on', x === b));
    if (state.calView === 'month' && state.calYear === new Date().getFullYear()) state.calMonth = new Date().getMonth();
    if (lastStats) renderCalendar(lastStats);
  }));
/* 顶栏「＋ 添加题单」自愈：万一浏览器里还是旧版 HTML（按钮在题单区或压根没有），
   在顶栏年份右边补一个，保证功能可用 */
function ensureAddPlanBtn() {
  let btn = $('#addPlanBtn');
  if (btn) return btn;
  const hctrl = document.querySelector('.hctrl');
  if (!hctrl) return null;
  btn = document.createElement('button');
  btn.id = 'addPlanBtn';
  btn.type = 'button';
  btn.className = 'iconbtn';
  btn.textContent = '＋ 添加题单';
  const anchor = $('#syncBtn');
  if (anchor && anchor.parentNode === hctrl) hctrl.insertBefore(btn, anchor);
  else hctrl.appendChild(btn);
  return btn;
}
ensureAddPlanBtn();
/* 面板工具条上的「＋ 题单」通过 postMessage 触发这里（见 PRELUDE 里的 lc-open-plan） */
window.__lcOpenPlan = function () {
  ensureAddPlanBtn();
  openPlanDialog();
};
$('#addPlanBtn').addEventListener('click', openPlanDialog);
$('#planCancelBtn').addEventListener('click', () => $('#planDialog').close());
$('#planOkBtn').addEventListener('click', () => {
  const v = $('#planInput').value.trim();
  if (!v) { $('#planMsg').textContent = '请输入题单链接或 slug'; $('#planMsg').className = 'dialog-msg error'; return; }
  addPlan(v);
});
$('#planPresets').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-slug]');
  if (b && !b.disabled) addPlan(b.dataset.slug);
});
$('#roundCancelBtn').addEventListener('click', () => $('#roundDialog').close());
$('#roundOkBtn').addEventListener('click', saveRound);
$('#plansGrid').addEventListener('click', (e) => {
  const roundEdit = e.target.closest('.round-edit');
  if (roundEdit) { openRoundDialog(roundEdit); return; }
  const favRefresh = e.target.closest('[data-fav-refresh]');
  if (favRefresh) {
    if (state.favLoading) { toast('正在刷新收藏夹…'); return; }
    favRefresh.classList.add('is-loading');
    loadFavorites(true).then(() => {
      toast(state.fav && state.fav.ok === false ? '刷新失败，请检查登录状态' : '收藏夹已刷新');
    });
    return;
  }
  const favRemove = e.target.closest('[data-fav-remove]');
  if (favRemove) {
    e.preventDefault();
    removeFavorite(favRemove.dataset.favRemove, favRemove);
    return;
  }
  const undo = e.target.closest('.round-undo');
  if (undo) { undoRestart(undo.dataset.slug); return; }
  const restart = e.target.closest('.plan-restart');
  if (restart) { restartPlan(restart.dataset.slug, restart.dataset.name); return; }
  const del = e.target.closest('.plan-del');
  if (del) { removePlan(del.dataset.slug); return; }
  const star = e.target.closest('.plan-star');
  if (star) {
    try { localStorage.setItem('lc-primary-plan', star.dataset.slug); } catch (err) { /* ignore */ }
    toast('★ 已设为主推题单');
    render();
    return;
  }
  const row = e.target.closest('.pg-row.clickable');
  if (row) row.classList.toggle('open');
});
$('#tableSearch').addEventListener('input', drawTableBody);
document.querySelectorAll('#problemTable thead th[data-sort]').forEach((th) => {
  th.addEventListener('click', () => {
    const key = th.dataset.sort;
    if (state.tableSort.key === key) state.tableSort.desc = !state.tableSort.desc;
    else state.tableSort = { key, desc: key === 'count' || key === 'last' };
    document.querySelectorAll('#problemTable thead th').forEach((t) => {
      t.classList.remove('sorted');
      t.textContent = t.textContent.replace(/ [▾▴]$/, '');
    });
    th.classList.add('sorted');
    th.textContent += state.tableSort.desc ? ' ▾' : ' ▴';
    drawTableBody();
  });
});
window.addEventListener('resize', () => Object.values(state.charts).forEach((c) => c.resize()));
// 兜底：没被 catch 的异步错误至少让用户看见，别静默失败
window.addEventListener('unhandledrejection', (e) => {
  const m = e.reason && e.reason.message ? e.reason.message : '操作失败';
  toast('⚠ ' + m);
});

// 即时悬浮提示（事件委托，re-render 后无需重新绑定）
(function () {
  const tip = $('#chartTip');
  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest('[data-tip]');
    if (!el) return;
    tip.textContent = el.dataset.tip;
    tip.classList.add('show');
  });
  document.addEventListener('mousemove', (e) => {
    if (!tip.classList.contains('show')) return;
    const x = Math.min(e.clientX + 13, innerWidth - tip.offsetWidth - 8);
    const y = Math.max(8, e.clientY - 40);
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  });
  document.addEventListener('mouseout', (e) => {
    if (e.target.closest('[data-tip]')) tip.classList.remove('show');
  });
})();

bootTheme();
/* 面板内跟随 DSH 主题切换（用户没点过夜间模式按钮时） */
try {
  const dp = window.parent;
  if (dp && dp !== window && dp.document && dp.document.body) {
    new MutationObserver(() => {
      let picked = null;
      try { picked = localStorage.getItem('lc-theme-v2'); } catch (e) { /* ignore */ }
      if (picked) return;
      applyTheme(dp.document.body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light', false);
    }).observe(dp.document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] });
  }
} catch (e) { /* 跨域或不可观察时忽略 */ }

// ---------- 新面板：每日一题 + 用户统计 + 标签 ----------
async function loadDaily() {
  try {
    const r = await fetch('/api/practice/daily');
    const d = await r.json();
    if (!d.ok) throw new Error(d.detail || '加载失败');
    const card = document.getElementById('dailyBody');
    const diff = (d.difficulty || '').toLowerCase();
    const statusMap = { NOT_START: '未开始', AC: '已通过', ATTEMPTED: '进行中' };
    const status = statusMap[d.userStatus] || d.userStatus || '';
    const statusCls = d.userStatus === 'AC' ? 'is-done' : d.userStatus === 'ATTEMPTED' ? 'is-try' : 'is-idle';
    // 优先中文名（接口给的 translatedTitle，否则用本地题库里的中文名），没有中文才退回英文
    const info = problemOf(d.slug);
    const zhTitle = d.translatedTitle || (info.translatedTitle && info.translatedTitle !== d.slug ? info.translatedTitle : '');
    const dailyTitle = zhTitle || d.title || d.slug;
    const enTitle = d.title && d.title !== dailyTitle ? ` title="${escapeHtml(d.title)}"` : '';
    card.innerHTML = `
      <div class='daily-row'>
        <a href='/p/${d.slug}' class='daily-title-link'${enTitle}>${d.frontendId ? escapeHtml(String(d.frontendId)) + '. ' : ''}${escapeHtml(dailyTitle)}</a>
        <span class='daily-badge ${diff}'>${DIFF_NAME[d.difficulty] || escapeHtml(d.difficulty || '')}</span>
        <span class='daily-status ${statusCls}'>${status}</span>
        <span class='daily-date'>${d.date}</span>
        <span class='daily-spacer'></span>
        <a href='/p/${d.slug}' class='daily-go'>去刷题 →</a>
      </div>`;
  } catch (e) {
    document.getElementById('dailyBody').innerHTML = `<div style="color:var(--txt-dim);font-size:13px">加载失败：${escapeHtml(e.message)}</div>`;
  }
}

async function loadUserStats() {
  try {
    const username = savedUsername || '';
    if (!username) {
      document.getElementById('statsDonut').innerHTML = '';
      document.getElementById('statsDiff').innerHTML = '';
      document.getElementById('statsFooter').innerHTML = '<span style="color:var(--txt-dim)">登录后显示做题统计</span>';
      return;
    }
    const r = await fetch('/api/practice/user_stats?username=' + encodeURIComponent(username));
    const d = await r.json();
    if (!d.ok) throw new Error(d.detail || '加载失败');
    const acc = d.numAcceptedQuestions || [];
    const fail = d.numFailedQuestions || [];
    const total = acc.reduce((s, x) => s + x.count, 0) + fail.reduce((s, x) => s + x.count, 0);
    const failedTotal = fail.reduce((s, x) => s + x.count, 0);
    const acceptedTotal = acc.reduce((s, x) => s + x.count, 0);
    const get = (k) => acc.find(a => a.difficulty.toUpperCase() === k)?.count || 0;
    /* 左边一个环（通过题数按难度分），右边按「色点 + 名称 + 占比 / 大数字」排开，
       与「Token 统计」那张卡同一个语言 */
    const segs = [
      { label: '简单', n: get('EASY'), color: 'var(--easy)', cls: 'is-easy' },
      { label: '中等', n: get('MEDIUM'), color: 'var(--medium)', cls: 'is-medium' },
      { label: '困难', n: get('HARD'), color: 'var(--hard)', cls: 'is-hard' },
    ];
    const CIRC = 2 * Math.PI * 54; // 环半径 54
    let off = 0;
    const arcs = segs.map((s) => {
      const len = acceptedTotal ? (s.n / acceptedTotal) * CIRC : 0;
      const el = len > 0
        ? `<circle r="54" cx="64" cy="64" fill="none" stroke="${s.color}" stroke-width="16"
             stroke-dasharray="${len.toFixed(2)} ${(CIRC - len).toFixed(2)}"
             stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 64 64)"></circle>`
        : '';
      off += len;
      return el;
    }).join('');
    const items = segs.map((s) => `
        <div class="stat-item">
          <div class="stat-item-row">
            <span class="stat-dot ${s.cls}"></span>
            <span class="stat-item-name">${s.label}</span>
            <span class="stat-item-pct">${acceptedTotal ? Math.round(s.n / acceptedTotal * 100) : 0}%</span>
          </div>
          <div class="stat-item-val">${s.n}<small>题</small></div>
        </div>`).join('');
    document.getElementById('statsDonut').innerHTML = `
      <svg viewBox="0 0 128 128" role="img" aria-label="按难度统计已通过题目">
        <circle r="54" cx="64" cy="64" fill="none" stroke="var(--track)" stroke-width="16"></circle>
        ${arcs}
        <text class="stat-donut-num" x="64" y="62" text-anchor="middle">${acceptedTotal}</text>
        <text class="stat-donut-cap" x="64" y="82" text-anchor="middle">总通过</text>
      </svg>`;
    document.getElementById('statsDiff').innerHTML = items;
    document.getElementById('statsFooter').innerHTML = `
      <span class="stat-footer-item"><b>总计：</b>${total} 题</span>
      <span class="stat-footer-item stat-footer-fail"><b>失败：</b>${failedTotal} 题</span>
      <span class="stat-footer-item"><b>通过率：</b>${total ? Math.round(acceptedTotal / total * 100) : 0}%</span>`;
  } catch (e) {
    document.getElementById('statsDonut').innerHTML = '';
    document.getElementById('statsDiff').innerHTML = '';
    document.getElementById('statsFooter').innerHTML = `<span style="color:var(--txt-dim)">加载失败：${escapeHtml(e.message)}</span>`;
  }
}
let allTags = [];
let tagsExpanded = false;
const TAGS_PER_PAGE = 24;

async function loadTags() {
  try {
    const r = await fetch('/api/practice/tags');
    const d = await r.json();
    if (!d.ok) throw new Error(d.detail || '加载失败');
    allTags = d.tags || [];
    tagsExpanded = false;
    renderTags();
  } catch (e) {
    document.getElementById('tagsBody').innerHTML = `<div style="color:var(--txt-dim);font-size:13px">加载失败：${escapeHtml(e.message)}</div>`;
  }
}

function renderTags() {
  const card = document.getElementById('tagsBody');
  const toggleBtn = document.getElementById('tagsToggle');
  /* 默认只露出 3 整行：全部渲染、由 CSS 的 max-height 裁掉多余行，
     这样第三行永远是填满的（不再按固定条数切，避免右侧留一块空框） */
  const showAll = tagsExpanded;
  card.innerHTML = `
    <div class="tag-grid${showAll ? ' is-open' : ''}">
      ${allTags.map(t => `<a class="tag-chip" href="/p?tag=${encodeURIComponent(t.slug)}" data-tag-slug="${escapeHtml(t.slug)}">${escapeHtml(t.name)} <span style="opacity:.6;font-size:10px">${t.count || ''}</span></a>`).join('')}
    </div>`;
  if (toggleBtn) {
    if (allTags.length <= TAGS_PER_PAGE) {
      toggleBtn.style.display = 'none';
    } else {
      toggleBtn.style.display = 'inline-block';
      toggleBtn.textContent = tagsExpanded ? '收起' : '展开更多';
    }
  }
}

// 绑定展开/收起按钮（在 init 里绑定，避免重复绑定）
function bindTagsToggle() {
  const btn = document.getElementById('tagsToggle');
  if (btn && !btn._tagsBound) {
    btn._tagsBound = true;
    btn.addEventListener('click', () => {
      tagsExpanded = !tagsExpanded;
      renderTags();
    });
  }
}

/* ================= 与插件工具条的桥 =================
   面板内（同源 iframe）时，仪表盘自己的顶栏不再显示（CSS: html.embedded header{display:none}），
   账号 / 年份 / 同步 / 主题 / 账号设置这几个控件改由插件工具条渲染，
   通过下面的 window.__lcDash 读写状态——控件逻辑仍然全部在本文件里，没有第二份实现。 */
const LC_EMBEDDED = !!(window.parent && window.parent !== window);
if (LC_EMBEDDED) document.documentElement.classList.add('embedded');

function lcSnapshot() {
  const sel = $('#yearSel');
  const badge = $('#userBadge');
  const settings = $('#settingsBtn');
  const syncBtn = $('#syncBtn');
  return {
    user: badge ? badge.textContent.trim() : '',
    authLabel: settings ? settings.textContent.trim() : '账号设置',
    year: sel ? sel.value : String(state.year),
    years: sel ? [...sel.options].map((o) => ({ v: o.value, t: o.textContent.trim() })) : [],
    theme: document.documentElement.getAttribute('data-theme') || 'light',
    syncing: !!(syncBtn && syncBtn.disabled),
  };
}

window.__lcDash = {
  state: lcSnapshot,
  act(name, arg) {
    if (name === 'sync') {
      const b = $('#syncBtn');
      if (b && !b.disabled) b.click();
      return true;
    }
    if (name === 'settings') { openSettings(); return true; }
    if (name === 'theme') {
      const b = $('#themeBtn');
      if (b) b.click();
      return true;
    }
    if (name === 'year') {
      const sel = $('#yearSel');
      if (sel && String(sel.value) !== String(arg)) {
        sel.value = String(arg);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
      return false;
    }
    return false;
  },
};
(async function init() {
  await refreshStatus();
  checkAuthStatus();
  await loadData();
  loadDaily();
  loadUserStats();
  loadTags();
  bindTagsToggle();
  loadFavorites();
  loadContests();
})();
