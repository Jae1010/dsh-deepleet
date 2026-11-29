/* ============================================================
 * 力扣本地复刻 v2 — 完整刷题体验
 * 题库抽屉 / 描述·题解·提交记录 / 多语言代码区 / 运行提交 / AI题解(模拟)
 * ============================================================ */
(function () {
  'use strict';

  /* ---------- 工具 ---------- */
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));

  /* ---------- 0. 夜间模式：跟随 DSH 面板 → 仪表盘开关 → 系统偏好 ---------- */
  (function themeSync() {
    const root = document.documentElement;
    /* DSH 用 body[data-ds-dark-theme] 标记暗色；同源可直接读父文档 */
    function parentDark() {
      try {
        const p = window.parent;
        if (!p || p === window) return null;
        const doc = p.document;
        if (!doc || !doc.body) return null;
        return doc.body.hasAttribute('data-ds-dark-theme');
      } catch (e) { return null; }
    }
    function stored() {
      try {
        const v = localStorage.getItem('lc-theme-v2') || localStorage.getItem('lc-theme');
        return v === 'dark' || v === 'light' ? v : null;
      } catch (e) { return null; }
    }
    function apply(mode) {
      if (root.dataset.theme === mode) return;
      root.dataset.theme = mode;
      try { root.style.colorScheme = mode === 'dark' ? 'dark' : 'light'; } catch (e) {}
    }
    function sync() {
      /* 优先级：仪表盘「夜间模式」按钮的显式选择 > DSH 面板主题 > 系统偏好 */
      const s = stored();
      if (s) { apply(s); return; }
      const pd = parentDark();
      if (pd !== null) { apply(pd ? 'dark' : 'light'); return; }
      apply(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    }
    sync();
    try {
      window.addEventListener('storage', e => {
        if (e.key === 'lc-theme-v2' || e.key === 'lc-theme') sync();
      });
      /* 面板里跟进 DSH 主题切换（属性在父文档 body 上） */
      const p = window.parent;
      if (p && p !== window && p.document && p.document.body) {
        new MutationObserver(sync).observe(p.document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] });
      }
    } catch (e) {}
    try {
      window.addEventListener('message', e => {
        const d = e.data;
        if (d && d.t === 'lc-theme') apply(d.theme === 'dark' ? 'dark' : 'light');
      });
    } catch (e) {}
    /* 兜底：父文档不可观察时（跨窗口/受限）定时对齐一次，开销极小 */
    try { setInterval(sync, 2000); } catch (e) {}
  })();

  /* ---------- 1. 计时器（可开始/重置） ---------- */
  const timerEl = $('#timer');
  const timerDisplay = $('#timerDisplay');
  const btnTimer = $('#btnTimer');
  const btnTimerReset = $('#btnTimerReset');
  let seconds = 0;
  let timerRunning = false;
  let timerInt = null;
  function renderTimer() {
    const h = String(Math.floor(seconds / 3600)).padStart(2, '0');
    const m = String(Math.floor((seconds % 3600) / 60)).padStart(2, '0');
    const s = String(seconds % 60).padStart(2, '0');
    timerEl.textContent = `${h}:${m}:${s}`;
  }
  btnTimer.addEventListener('click', () => {
    timerRunning = !timerRunning;
    btnTimer.classList.toggle('running', timerRunning);
    timerDisplay.classList.toggle('show', timerRunning || seconds > 0);
    if (timerRunning) {
      timerInt = setInterval(() => { seconds++; renderTimer(); }, 1000);
      flashTip('开始计时');
    } else {
      clearInterval(timerInt);
      flashTip('暂停计时');
    }
  });
  btnTimerReset.addEventListener('click', () => {
    clearInterval(timerInt);
    seconds = 0;
    timerRunning = false;
    btnTimer.classList.remove('running');
    renderTimer();
    timerDisplay.classList.remove('show');
    flashTip('计时已重置');
  });

  /* ---------- 2. 题库抽屉 ---------- */
  /* ---------- 2. 题库（从看板 /api/data 加载全部 4511 题） ---------- */
  const drawer = $('#drawer');
  const overlay = $('#drawerOverlay');
  const drawerBody = $('#drawerBody');
  let ALL_PROBLEMS = [];   // [{slug,num,title,difficulty,diffLabel,diffClass,tags}]
  let PROBLEM_MAP = {};    // slug -> 题目对象
  let currentSlug = location.pathname.replace(/^\/p\//, '') || 'longest-substring-without-repeating-characters';
  let starterCodeByLang = {};  // 当前题目的 starter code（按语言）
  let currentIdx = 0;
  let drawerDirty = true;      // 抽屉内容是否需要重绘（避免每次切题都重绘 4511 条）
  let drawerTimer = null;      // 搜索框输入防抖
  let drawerFilter = 'all';    // 抽屉筛选：all | undone | done | paid | fav | Easy | Medium | Hard
  const SOLVED = new Set();    // 已通过的 slug（来自 /api/data 的 Accepted 提交）
  let favSlugSet = null;       // 收藏夹里的题目 slug（首次用「收藏」筛选时拉取）
  let favSlugAt = 0;
  let favSlugLoading = null;

  /* 收藏夹成员：GET /api/favorites 的默认收藏夹；返回 null 表示未登录 */
  function loadFavSlugs(force) {
    if (!force && favSlugSet && Date.now() - favSlugAt < 60000) return Promise.resolve(favSlugSet);
    if (favSlugLoading) return favSlugLoading;
    favSlugLoading = fetch('/api/favorites')
      .then(function (r) { return r.json().then(function (d) { d.__status = r.status; return d; }); })
      .then(function (d) {
        if (d.__status === 401 || !d.ok) { favSlugSet = null; favSlugAt = Date.now(); return null; }
        favSlugSet = new Set((d.questions || []).map(function (q) { return q.slug; }));
        favSlugAt = Date.now();
        return favSlugSet;
      })
      .catch(function () { favSlugSet = null; favSlugAt = Date.now(); return null; })
      .then(function (s) { favSlugLoading = null; return s; });
    return favSlugLoading;
  }

  async function loadProblems() {
    try {
      const r = await fetch('/api/data');
      const data = await r.json();
      const problems = data.problems || {};
      const list = Object.values(problems).map(q => {
        const fid = (q.frontendId || '').trim();
        const num = parseInt(fid, 10) || 0;
        // 数字题号：1. 2. 3.；LCP 等字母题号：保留原文 LCP 01
        const displayId = num > 0 ? String(num) : (fid || '');
        return {
          slug: q.slug,
          num: num,
          displayId: displayId,
          title: q.translatedTitle || q.title || q.slug,
          difficulty: q.difficulty || 'Easy',
          diffLabel: q.difficulty === 'Easy' ? '简单' : q.difficulty === 'Medium' ? '中等' : '困难',
          diffClass: q.difficulty === 'Easy' ? 'easy' : q.difficulty === 'Medium' ? 'medium' : 'hard',
          paid: !!q.isPaidOnly,
          tags: q.tags || [],
        };
      });
      // 数字题在前按序号升序，字母题号（LCP 等）在后按原文排序
      list.sort((a, b) => {
        if (a.num > 0 && b.num > 0) return a.num - b.num;
        if (a.num > 0) return -1;
        if (b.num > 0) return 1;
        return a.displayId.localeCompare(b.displayId, 'zh-CN', { numeric: true });
      });
      ALL_PROBLEMS = list;
      PROBLEM_MAP = Object.fromEntries(list.map(p => [p.slug, p]));
      /* 已做集合：仪表盘 /api/data 里的全部提交，取 Accepted */
      SOLVED.clear();
      const subs = Array.isArray(data.submissions) ? data.submissions : [];
      subs.forEach(s => {
        if (s && s.status === 'Accepted' && s.slug) SOLVED.add(s.slug);
      });
    } catch (e) {
      console.error('load problems failed', e);
      ALL_PROBLEMS = [{
        slug: 'longest-substring-without-repeating-characters',
        num: 3, displayId: '3', title: '无重复字符的最长子串',
        difficulty: 'Medium', diffLabel: '中等', diffClass: 'medium', tags: [],
      }];
      PROBLEM_MAP = Object.fromEntries(ALL_PROBLEMS.map(p => [p.slug, p]));
    }
    return ALL_PROBLEMS;
  }

  /* 渲染题库抽屉（关键字搜索 + 分段筛选：全部/未做/已做/简单/中等/困难/会员题） */
  function renderDrawer(filter) {
    const kw = (filter || '').trim().toLowerCase();
    const list = ALL_PROBLEMS.length ? ALL_PROBLEMS : [{ slug: 'longest-substring-without-repeating-characters', num: 3, title: '无重复字符的最长子串', difficulty: 'Medium', diffLabel: '中等', diffClass: 'medium', tags: [] }];
    const filtered = list.filter(p => {
      if (drawerFilter === 'done' && !SOLVED.has(p.slug)) return false;
      if (drawerFilter === 'undone' && SOLVED.has(p.slug)) return false;
      if (drawerFilter === 'paid' && !p.paid) return false;
      if (drawerFilter === 'fav' && !(favSlugSet && favSlugSet.has(p.slug))) return false;
      if (drawerFilter === 'Easy' || drawerFilter === 'Medium' || drawerFilter === 'Hard') {
        if (p.difficulty !== drawerFilter) return false;
      }
      return !kw || p.title.toLowerCase().includes(kw) || String(p.num) === kw || (p.displayId || '').toLowerCase() === kw || p.slug.includes(kw);
    });
    drawerBody.innerHTML = filtered.map(p => {
      const active = p.slug === currentSlug ? ' active' : '';
      const numDisplay = p.displayId || '';
      const solved = SOLVED.has(p.slug) ? ' is-solved' : '';
      const lock = p.paid ? '<span class="q-lock" title="力扣 Plus 会员专享">🔒</span>' : '';
      const favMark = (favSlugSet && favSlugSet.has(p.slug)) ? '<span class="q-star" title="已收藏">★</span>' : '';
      return `
        <div class="q-item${active}${solved}" data-slug="${p.slug}">
          <span class="q-num">${numDisplay}</span>
          <span class="q-title">${escapeHtml(p.title)}${lock}${favMark}</span>
          <span class="q-diff ${p.diffClass}">${p.diffLabel}</span>
        </div>
      `;
    }).join('');
    /* 计数：「已解答 x/total」+ 当前筛选结果数 */
    const stats = $('#drawerStats');
    if (stats) {
      const total = list.length;
      const more = filtered.length === total ? '' : ` · 当前 ${filtered.length}`;
      stats.textContent = `${SOLVED.size}/${total} 已解答${more}`;
    }
    drawerDirty = false;
  }
  /* 抽屉条目点击：事件委托（原先逐条 addEventListener，4511 条 × 每次重绘）
     注意：必须在 renderDrawer 的 innerHTML 之外绑定一次即可 */
  drawerBody.addEventListener('click', e => {
    const el = e.target.closest('.q-item');
    if (!el || !drawerBody.contains(el)) return;
    const slug = el.dataset.slug;
    if (slug === currentSlug) { closeDrawer(); return; }
    closeDrawer();
    loadProblem(slug);
  });
  function openDrawer() {
    if (drawerDirty) renderDrawer($('#drawerSearch').value);
    drawer.classList.add('open');
    overlay.classList.add('show');
  }
  function closeDrawer() {
    drawer.classList.remove('open');
    overlay.classList.remove('show');
  }
  $('#btnNavBack').addEventListener('click', openDrawer);
  $('#btnCloseDrawer').addEventListener('click', closeDrawer);
  overlay.addEventListener('click', closeDrawer);
  $('#drawerSearch').addEventListener('input', e => {
    clearTimeout(drawerTimer);
    const kw = e.target.value;
    drawerTimer = setTimeout(() => renderDrawer(kw), 120);
  });
  /* 分段筛选：全部 / 未做 / 已做 / 简单 / 中等 / 困难 / 会员题 / 收藏 */
  const drawerSeg = $('#drawerSeg');
  if (drawerSeg) {
    drawerSeg.addEventListener('click', e => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      drawerFilter = btn.dataset.d || 'all';
      Array.from(drawerSeg.querySelectorAll('.seg-btn')).forEach(b => b.classList.toggle('on', b === btn));
      if (drawerFilter === 'fav') {
        const stats = $('#drawerStats');
        if (!favSlugSet && stats) stats.textContent = '正在加载收藏夹…';
        loadFavSlugs(!favSlugSet).then(function (set) {
          renderDrawer($('#drawerSearch').value);
          if (!set) {
            if (stats) stats.textContent = '未登录力扣账号，无法读取收藏夹';
            flashTip('请先登录力扣账号再查看收藏夹', { low: true });
          }
        });
        return;
      }
      renderDrawer($('#drawerSearch').value);
    });
  }

  /* 轻提示（小黑条）：默认在顶栏下方；传 { low: true } 就弹在下半部分，用于需要用户注意的提示 */
  let flashTimer = null;
  function flashTip(msg, opts) {
    const low = !!(opts && opts.low);
    let tip = $('#flashTip');
    if (!tip) {
      tip = document.createElement('div');
      tip.id = 'flashTip';
      document.body.appendChild(tip);
    }
    tip.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);'
      + (low ? 'bottom:22vh;' : 'top:60px;')
      + 'background:#1a1a1a;color:#fff;padding:9px 18px;border-radius:6px;font-size:13px;line-height:1.5;'
      + 'z-index:200;box-shadow:0 4px 16px rgba(0,0,0,.25);max-width:min(78vw,520px);text-align:center;';
    tip.textContent = msg;
    tip.style.display = 'block';
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { tip.style.display = 'none'; }, (opts && opts.ms) || 2600);
  }

  /* ---------- 3. 加载并渲染题目详情 ---------- */
  function renderProblem(p, detail) {
    // 标题 + 浏览器标签页（数字题号 "1."，LCP 题号 "LCP 01"）
    const numDisplay = p.displayId ? (p.num > 0 ? p.displayId + '. ' : p.displayId + ' ') : '';
    $('#problem-title').textContent = numDisplay + p.title;
    document.title = numDisplay + p.title + ' - 力扣（LeetCode）';
    // 难度
    const badge = $('#difficulty-badge');
    badge.textContent = p.diffLabel;
    badge.className = 'difficulty-badge diff-' + p.diffClass;
    // 标签（优先用题库自带标签，不是语言列表）
    const tagRow = $('#tag-row');
    const tags = p.tags || [];
    tagRow.innerHTML = '<span class="tag-label">相关标签</span>' +
      tags.map(t => '<a class="tag" href="#">' + escapeHtml(t.translatedName || t.name || t) + '</a>').join('');
    // 描述 + 示例（HTML 直接插入，需要 cookie）
    const body = $('#problem-body');
    if (detail && detail.content) {
      body.innerHTML = detail.content;
    } else if (detail && detail.isPaidOnly) {
      /* 会员专享题：力扣只返回标题/提示，正文不下发。这里要说清是「会员限制」，
         而不是笼统地说「可能没登录」——用户已登录时会被误导去重登。 */
      body.innerHTML =
        '<div class="paid-lock">' +
        '<div class="paid-lock-icon">🔒</div>' +
        '<h3>该题目是力扣 Plus 会员专享题</h3>' +
        '<p>会员题的正文不会下发给第三方页面，本地面板只能显示标题、难度和提示（提示也可能为空）。开通会员后可在力扣官网查看完整题面。</p>' +
        '<a class="paid-lock-link" href="https://leetcode.cn/problems/' + p.slug + '/" target="_blank" rel="noopener noreferrer">去力扣官网查看原题 →</a>' +
        '</div>';
    } else if (detail) {
      const reason = detail.detail || detail.error || '';
      body.innerHTML = '<div class="paid-lock">' +
        '<div class="paid-lock-icon">🍪</div>' +
        '<h3>没取到这道题的题面</h3>' +
        '<p>题面本身是公开数据，没登录也能读，所以多半是力扣接口临时超时，或者这道题的正文需要登录态。可以重开本题再试，或在工具条右侧「账号设置」里连接账号。</p>' +
        (reason ? '<p class="paid-lock-reason">原因：' + escapeHtml(String(reason)) + '</p>' : '') +
        '<a class="paid-lock-link" href="https://leetcode.cn/problems/' + p.slug + '/" target="_blank" rel="noopener noreferrer">去力扣官网查看原题 →</a>' +
        '</div>';
    } else {
      // 还没拿到接口结果（首屏渲染用，稍后会带 detail 再渲染一次）
      body.innerHTML = '<p class="placeholder-text">加载题目中…</p>';
    }
    // 当前路径同步
    history.replaceState(null, '', '/p/' + p.slug);
    currentSlug = p.slug;
    // 「在力扣官网打开本题」按钮指向当前题（中键/右键复制链接也拿到正确地址）
    const siteLink = $('#btnOpenSite');
    if (siteLink) {
      siteLink.href = 'https://leetcode.cn/problems/' + p.slug + '/';
      siteLink.title = '在力扣官网打开：' + numDisplay + p.title;
    }
    currentIdx = ALL_PROBLEMS.findIndex(x => x.slug === p.slug);
    // 问 DS：换题即换上下文（同题重复渲染不重置）
    if (typeof dsChatOnProblem === 'function') dsChatOnProblem(p.slug);
    // 高亮 drawer（抽屉没打开时不重绘，仅标记待更新，避免切题时卡主线程）
    drawerDirty = true;
    if (drawer.classList.contains('open')) renderDrawer($('#drawerSearch').value);
  }

  const LANG_SLUG_MAP = {
    'cpp': 'C++', 'java': 'Java', 'python3': 'Python3', 'python': 'Python',
    'javascript': 'JavaScript', 'typescript': 'TypeScript', 'csharp': 'C#',
    'c': 'C', 'golang': 'Go', 'kotlin': 'Kotlin', 'swift': 'Swift',
    'rust': 'Rust', 'ruby': 'Ruby', 'php': 'PHP', 'dart': 'Dart',
    'scala': 'Scala', 'elixir': 'Elixir', 'erlang': 'Erlang', 'racket': 'Racket',
  };

  function parseExampleTestcases(exampleTestcases, metaData) {
    const lines = (exampleTestcases || '').trim().split('\n');
    const params = metaData?.params || [];
    const paramCount = params.length || 1;
    const groups = [];
    let i = 0;
    while (i + paramCount <= lines.length) {
      const args = [];
      for (let j = 0; j < paramCount; j++) {
        const line = lines[i + j].trim();
        try {
          args.push(JSON.parse(line));
        } catch {
          args.push(line);
        }
      }
      i += paramCount;
      groups.push(args);
    }
    return groups;
  }

  async function loadProblem(slug) {
    const p = PROBLEM_MAP[slug];
    if (!p) {
      flashTip('题目不存在：' + slug);
      return;
    }
    // 切题统一回到「题目描述」：不管从题库抽屉、上一道/下一道、随机、相似题目还是
    // 面板里点题目进来，都不应该还停在「问 DS」「解答结果」这类标签上
    switchTab('description');
    starterCodeByLang = {};
    renderProblem(p);
    syncStar(slug);
    editor.setValue(EMPTY_FRAMEWORK[currentLang] || '// ' + currentLang + ' code here');
    renderSubmissions(); renderSolutions(); loadSolutions(slug);
    try {
      const r = await fetch('/api/practice/problem?slug=' + encodeURIComponent(slug));
      const data = await r.json();
      if (data.ok && data.content) {
        (data.snippets || []).forEach(s => {
          const lang = LANG_SLUG_MAP[s.langSlug] || s.lang;
          if (lang && s.code) starterCodeByLang[lang] = s.code;
        });
        // 解析函数名和测试用例
        if (data.id) questionId = String(data.id); // kept for submit
        if (data.metaData) {
          try {
            const md = typeof data.metaData === 'string' ? JSON.parse(data.metaData) : data.metaData;
            fnName = md.name || 'solution';
          } catch {}
        }
        // 解析测试用例
        const exampleTestcases = data.exampleTestcases || '';
        const metaData = data.metaData ? (typeof data.metaData === 'string' ? JSON.parse(data.metaData) : data.metaData) : null;
        const groups = parseExampleTestcases(exampleTestcases, metaData);
        if (groups.length > 0) {
          TEST_CASES.length = 0;
          groups.forEach((args, idx) => {
            TEST_CASES.push({
              name: 'Case ' + (idx + 1),
              input: args.map(a => JSON.stringify(a)).join(', '),
              expected: '',
              args: args,
            });
          });
        }
        // 解析预期输出（从题目描述中提取）
        try {
          const content = data.content || '';
          const outputs = [];
          const re = /输出[：:]\s*<\/strong>\s*([^\n<]+)/g;
          let m;
          while ((m = re.exec(content)) !== null) {
            outputs.push(m[1].trim());
          }
          if (outputs.length > 0) {
            groups.forEach((args, idx) => {
              if (idx < outputs.length && TEST_CASES[idx]) {
                TEST_CASES[idx].expected = outputs[idx];
              }
            });
          }
        } catch {}

    // 解析提示（hints）
        try {
          const hints = Array.isArray(data.hints) ? data.hints : [];
          const hintsBody = $('#hintsBody');
          const panelHints = $('#panel-hints');
          if (hints.length > 0) {
            var BULB_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9.66 17h4.68"/><path d="M12 3v1M18.36 5.64l-.7.7M21 12h-1M4 12H3M5.64 5.64l.7.7"/><path d="M12 17a5 5 0 1 0-3.54-8.54A5 5 0 0 0 12 17z"/><path d="M10 20h4"/></svg>';
          var CHEV_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
          hintsBody.innerHTML = hints.map(function (h, i) {
            return '<div class="acc-item"><div class="acc-head" role="button" tabindex="0" aria-expanded="false">' +
              '<span class="acc-icon">' + BULB_SVG + '</span>' +
              '<span class="acc-label">提示 ' + (i + 1) + '</span>' +
              '<span class="acc-caret">' + CHEV_SVG + '</span>' +
              '</div><div class="acc-body">' + hintHtml(h) + '</div></div>';
          }).join('');
            panelHints.style.display = '';
          } else {
            panelHints.style.display = 'none';
          }
        } catch {}
        // 解析相似题目
        try {
          let similar = [];
          try {
            similar = JSON.parse(data.similarQuestions || '[]');
          } catch {}
          const similarBody = $('#similarBody');
          const panelSimilar = $('#panel-similar');
          if (similar.length > 0) {
            const DIFF_CN = { Easy: '简单', Medium: '中等', Hard: '困难' };
          similarBody.innerHTML = similar.map(s => `<div class="similar-card"><div class="similar-left"><a class="similar-item" href="/p/${s.titleSlug}">${escapeHtml(s.translatedTitle || s.title || s.titleSlug)}</a>${s.isPaidOnly ? ' <span class="q-lock" title="力扣 Plus 会员专享">🔒</span>' : ''}</div><span class="diff-label ${s.difficulty ? s.difficulty.toLowerCase() : ''}">${DIFF_CN[s.difficulty] || escapeHtml(s.difficulty || '')}</span></div>`).join('');
            panelSimilar.style.display = '';
          } else {
            panelSimilar.style.display = 'none';
          }
        } catch {}
        // 更新描述
        renderProblem(p, { content: data.content, tags: (data.snippets || []).map(s => ({ name: s.lang })) });
        const cur = editor.getValue();
        const generic = EMPTY_FRAMEWORK[currentLang] || '// ' + currentLang + ' code here';
        if (cur === generic) {
          editor.setValue(getStarterCode(currentLang));
        }
      } else if (data.ok) {
        /* 拿到响应但没有题面：会员专享题（isPaidOnly）或 Cookie 失效。
           把 detail 交给 renderProblem，由它按 isPaidOnly 给出对应说明。 */
        renderProblem(p, data);
      } else {
        /* 接口报错（未登录 401、上游超时 502 …）：也要给出可读提示，
           否则题面区会一直停在「加载题目中…」。 */
        renderProblem(p, { detail: data.detail || data.error || '接口没有返回题面' });
      }
    } catch (e) {
      renderProblem(p, { detail: (e && e.message) || '请求失败' });
    }
    renderTestCases();
    // 切换题目时，清空“解答结果”页，避免旧题目的结果残留
    $('#result-title').textContent = '';
    $('#result-status').textContent = '';
    $('#resultBody').innerHTML = '<p class="placeholder-text">暂无提交记录，点击「提交」后查看结果</p>';
    // 切换题目时，同时清空右下角“测试结果”页，避免残留上一题的运行结果
    const testResultEl = $('#testResultList');
    if (testResultEl) {
      testResultEl.innerHTML = '<p class="placeholder-text">点击「运行」执行测试用例</p>';
    }
  }

  /* 上一道 / 下一道 / 随机 */
  function gotoIdx(idx) {
    if (ALL_PROBLEMS.length === 0) return;
    idx = ((idx % ALL_PROBLEMS.length) + ALL_PROBLEMS.length) % ALL_PROBLEMS.length;
    const target = ALL_PROBLEMS[idx];
    switchTab('description');
    loadProblem(target.slug);
  }
  $('#btnPrev').addEventListener('click', () => gotoIdx(currentIdx - 1));
  $('#btnNext').addEventListener('click', () => gotoIdx(currentIdx + 1));
  $('#btnRandom').addEventListener('click', () => {
    if (ALL_PROBLEMS.length === 0) return;
    const r = Math.floor(Math.random() * ALL_PROBLEMS.length);
    switchTab('description');
    loadProblem(ALL_PROBLEMS[r].slug);
  });
  $('#btnDebugTop').addEventListener('click', () => { flashTip('调试模式暂不支持'); });

  /* ---------- 4. 笔记功能 ---------- */
  $('#btnNotes').addEventListener('click', toggleNotes);
  let notesPanel = null;
  function toggleNotes() {
    if (!notesPanel) {
      notesPanel = document.createElement('div');
      notesPanel.id = 'notesPanel';
      notesPanel.style.cssText = 'position:fixed;top:56px;right:0;width:340px;bottom:0;background:var(--bg-panel);border-left:1px solid var(--border);z-index:60;display:none;flex-direction:column;box-shadow:-4px 0 24px rgba(0,0,0,.12);';
      notesPanel.innerHTML = `
        <div style="padding:12px 16px;border-bottom:1px solid var(--border-light);background:var(--bg-soft);font-weight:600;font-size:13px;display:flex;justify-content:space-between;align-items:center;">
          <span>笔记</span>
          <button id="btnNotesClose" style="background:none;border:none;cursor:pointer;font-size:18px;line-height:1;">✕</button>
        </div>
        <div style="flex:1;padding:12px 16px;overflow-y:auto;">
          <textarea id="notesText" style="width:100%;height:100%;font-family:var(--font-sans);font-size:13px;line-height:1.7;background:transparent;border:none;outline:none;color:var(--text-1);resize:none;" placeholder="记录你的解题思路……"></textarea>
        </div>
        <div style="padding:8px 16px;border-top:1px solid var(--border-light);text-align:right;">
          <button id="btnNotesSave" style="padding:6px 14px;border-radius:4px;background:var(--blue);color:#fff;border:none;font-size:12px;">保存</button>
        </div>
      `;
      document.body.appendChild(notesPanel);
      $('#btnNotesClose').addEventListener('click', toggleNotes);
      $('#btnNotesSave').addEventListener('click', saveNotes);
      const ta = $('#notesText');
      ta.addEventListener('input', () => { localStorage.setItem(NOTES_KEY + currentSlug, ta.value); });
    }
    const isOpen = notesPanel.style.display !== 'none';
    notesPanel.style.display = isOpen ? 'none' : 'block';
    if (!isOpen) {
      $('#notesText').value = localStorage.getItem(NOTES_KEY + currentSlug) || '';
      $('#notesText').focus();
    }
  }
  function saveNotes() {
    const ta = $('#notesText');
    localStorage.setItem(NOTES_KEY + currentSlug, ta.value);
    flashTip('笔记已保存');
  }
  /* 左侧标签页切换（description / solutions / submissions / submission-result） */
  function switchTab(name) {
    $$('.left-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    $$('.tab-content').forEach(c => c.classList.toggle('active', c.id === 'tab-' + name));
    // 问 DS 标签页：切进来就把光标放到输入框
    if (name === 'solutions' && typeof dsChatOpen === 'function') dsChatOpen(false);
  }
  $$('.left-tab').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });



  /* ---------- 4. CodeMirror 编辑器 ---------- */
  const SAMPLE_CODE = {
    'C++': `#include <string>
#include <unordered_set>
#include <algorithm>
using namespace std;

class Solution {
public:
    int lengthOfLongestSubstring(string s) {
        unordered_set<char> window;
        int left = 0, best = 0;
        for (int right = 0; right < s.size(); ++right) {
            while (window.count(s[right])) {
                window.erase(s[left++]);
            }
            window.insert(s[right]);
            best = max(best, right - left + 1);
        }
        return best;
    }
};`,
    'Java': `import java.util.HashSet;
import java.util.Set;

class Solution {
    public int lengthOfLongestSubstring(String s) {
        Set<Character> window = new HashSet<>();
        int left = 0, best = 0;
        for (int right = 0; right < s.length(); right++) {
            char c = s.charAt(right);
            while (window.contains(c)) {
                window.remove(s.charAt(left++));
            }
            window.add(c);
            best = Math.max(best, right - left + 1);
        }
        return best;
    }
}`,
    'Python3': `class Solution:
    def lengthOfLongestSubstring(self, s: str) -> int:
        """
        :type s: str
        :rtype: int
        """
        seen = {}
        left = 0
        best = 0
        for right, ch in enumerate(s):
            if ch in seen and seen[ch] >= left:
                left = seen[ch] + 1
            seen[ch] = right
            best = max(best, right - left + 1)
        return best`,
    'JavaScript': `/**
 * @param {string} s
 * @return {number}
 */
var lengthOfLongestSubstring = function (s) {
    const seen = new Map();
    let left = 0, best = 0;
    for (let right = 0; right < s.length; right++) {
        const ch = s[right];
        if (seen.has(ch) && seen.get(ch) >= left) {
            left = seen.get(ch) + 1;
        }
        seen.set(ch, right);
        best = Math.max(best, right - left + 1);
    }
    return best;
};`,
    'TypeScript': `function lengthOfLongestSubstring(s: string): number {
    const seen = new Map<string, number>();
    let left = 0, best = 0;
    for (let right = 0; right < s.length; right++) {
        const ch = s[right];
        if (seen.has(ch) && seen.get(ch)! >= left) {
            left = seen.get(ch)! + 1;
        }
        seen.set(ch, right);
        best = Math.max(best, right - left + 1);
    }
    return best;
}`,
    'Go': `package main

func lengthOfLongestSubstring(s string) int {
    window := make(map[byte]bool)
    left, best := 0, 0
    for right := 0; right < len(s); right++ {
        for window[s[right]] {
            delete(window, s[left])
            left++
        }
        window[s[right]] = true
        if l := right - left + 1; l > best {
            best = l
        }
    }
    return best
}`,
    'Rust': `use std::collections::HashSet;

impl Solution {
    pub fn length_of_longest_substring(s: String) -> i32 {
        let chars: Vec<char> = s.chars().collect();
        let mut window = HashSet::new();
        let mut left = 0;
        let mut best = 0;
        for right in 0..chars.len() {
            while window.contains(&chars[right]) {
                window.remove(&chars[left]);
                left += 1;
            }
            window.insert(chars[right]);
            best = best.max(right - left + 1);
        }
        best as i32
    }
}`,
    'C': `#include <stdbool.h>

int lengthOfLongestSubstring(char *s) {
    bool window[128] = {false};
    int left = 0, best = 0;
    for (int right = 0; s[right]; right++) {
        while (window[(unsigned char)s[right]]) {
            window[(unsigned char)s[left++]] = false;
        }
        window[(unsigned char)s[right]] = true;
        int len = right - left + 1;
        if (len > best) best = len;
    }
    return best;
}`,
    'C#': `public class Solution {
    public int LengthOfLongestSubstring(string s) {
        var window = new HashSet<char>();
        int left = 0, best = 0;
        for (int right = 0; right < s.Length; right++) {
            char c = s[right];
            while (window.Contains(c)) {
                window.Remove(s[left++]);
            }
            window.Add(c);
            best = Math.Max(best, right - left + 1);
        }
        return best;
    }
}`,
    'Kotlin': `class Solution {
    fun lengthOfLongestSubstring(s: String): Int {
        val window = mutableSetOf<Char>()
        var left = 0
        var best = 0
        for (right in s.indices) {
            while (window.contains(s[right])) {
                window.remove(s[left++])
            }
            window.add(s[right])
            best = maxOf(best, right - left + 1)
        }
        return best
    }
}`,
    'Swift': `class Solution {
    func lengthOfLongestSubstring(_ s: String) -> Int {
        var window = Set<Character>()
        var left = 0, best = 0
        let chars = Array(s)
        for right in 0..<chars.count {
            while window.contains(chars[right]) {
                window.remove(chars[left])
                left += 1
            }
            window.insert(chars[right])
            best = max(best, right - left + 1)
        }
        return best
    }
}`,
    'Ruby': `def length_of_longest_substring(s)
  seen = {}
  left = 0
  best = 0
  s.chars.each_with_index do |ch, right|
    if seen.key?(ch) && seen[ch] >= left
      left = seen[ch] + 1
    end
    seen[ch] = right
    best = [best, right - left + 1].max
  end
  best
end`,
    'PHP': `class Solution {
    /**
     * @param String $s
     * @return Integer
     */
    function lengthOfLongestSubstring($s) {
        $seen = [];
        $left = 0;
        $best = 0;
        $len = strlen($s);
        for ($right = 0; $right < $len; $right++) {
            $ch = $s[$right];
            if (isset($seen[$ch]) && $seen[$ch] >= $left) {
                $left = $seen[$ch] + 1;
            }
            $seen[$ch] = $right;
            $best = max($best, $right - $left + 1);
        }
        return $best;
    }
}`,
    'Dart': `class Solution {
  int lengthOfLongestSubstring(String s) {
    final seen = <String, int>{};
    int left = 0, best = 0;
    for (int right = 0; right < s.length; right++) {
      final ch = s[right];
      if (seen.containsKey(ch) && seen[ch]! >= left) {
        left = seen[ch]! + 1;
      }
      seen[ch] = right;
      best = best > (right - left + 1) ? best : (right - left + 1);
    }
    return best;
  }
}`,
    'Scala': `object Solution {
  def lengthOfLongestSubstring(s: String): Int = {
    var seen = Map[Char, Int]()
    var left = 0
    var best = 0
    for (right <- s.indices) {
      val ch = s(right)
      seen.get(ch) match {
        case Some(pos) if pos >= left => left = pos + 1
        case _ =>
      }
      seen += ch -> right
      best = math.max(best, right - left + 1)
    }
    best
  }
}`,
    'Elixir': `defmodule Solution do
  @spec length_of_longest_substring(String.t()) :: integer()
  def length_of_longest_substring(s) do
    s
    |> String.graphemes()
    |> Enum.reduce({%{}, 0, 0}, fn ch, {seen, left, best} ->
      pos = Map.get(seen, ch)
      left = if pos != nil and pos >= left, do: pos + 1, else: left
      seen = Map.put(seen, ch, best)
      {seen, left, max(best, best - left + 2)}
    end)
    |> elem(2)
  end
end`,
    'Erlang': `-module(solution).
-export([length_of_longest_substring/1]).

length_of_longest_substring(S) ->
    length_of_longest_substring(S, 0, 0, 0, #{}).
length_of_longest_substring([], _Left, Best, _Right, _Map) ->
    Best;
length_of_longest_substring([Ch | Rest], Left, Best, Right, Map) ->
    NewLeft = case maps:find(Ch, Map) of
        {ok, Pos} when Pos >= Left -> Pos + 1;
        _ -> Left
    end,
    length_of_longest_substring(Rest, NewLeft, max(Best, Right - NewLeft + 1), Right + 1, maps:put(Ch, Right, Map)).`,
    'Racket': `(define (length-of-longest-substring s)
  (let loop ([chars (string->list s)] [i 0] [left 0] [best 0] [seen (make-hash)])
    (cond
      [(null? chars) best]
      [else
       (let* ([ch (car chars)]
               [prev (hash-ref seen ch #f)])
         (if (and prev (>= prev left))
             (loop (cdr chars) (add1 i) (add1 prev) best seen)
             (let ([seen2 (hash-set seen ch i)])
               (loop (cdr chars) (add1 i) left (max best (add1 (- i left))) seen2))))])))`
  };

  const EMPTY_FRAMEWORK = {
    'C++': 'class Solution {\npublic:\n\n};\n',
    'Java': 'class Solution {\npublic:\n\n}\n',
    'Python3': 'class Solution:\n    def solve(self):\n        pass\n',
    'JavaScript': '/**\n * @param {string} s\n * @return {number}\n */\nvar solution = function() {\n\n};\n',
    'TypeScript': 'function solution(s: string): number {\n\n}\n',
    'Go': 'func solution(s string) int {\n\n}\n',
    'Rust': 'impl Solution {\n    pub fn solution(s: String) -> i32 {\n\n    }\n}\n',
    'C': 'int solution(char* s) {\n\n}\n',
    'C#': 'public class Solution {\n    public int Solution(string s) {\n\n    }\n}\n',
    'Kotlin': 'fun solution(s: String): Int {\n\n}\n',
    'Swift': 'class Solution {\n    func solution(_ s: String) -> Int {\n\n    }\n}\n',
    'Ruby': 'def solution(s)\n\nend\n',
    'PHP': 'class Solution {\n    /**\n     * @param String $s\n     * @return Integer\n     */\n    function solution($s) {\n\n    }\n}\n',
    'Dart': 'class Solution {\n  int solution(String s) {\n\n  }\n}\n',
    'Scala': 'object Solution {\n  def solution(s: String): Int = {\n\n  }\n}\n',
    'Elixir': 'defmodule Solution do\n  def solution(s), do: nil\nend\n',
    'Erlang': '-module(solution).\n-export([solution/1]).\n\nsolution(_S) ->\n    nil.\n',
    'Racket': '(define (solution s)\n  )\n'
  };
  const LANG_MODE = {
    'C++': 'text/x-c++src', 'Java': 'text/x-java', 'Python3': 'python', 'Python': 'python',
    'JavaScript': 'javascript', 'TypeScript': 'text/typescript', 'Go': 'text/x-go',
    'Rust': 'text/x-rust', 'C': 'text/x-csrc', 'C#': 'text/x-csharp', 'Kotlin': 'text/x-kotlin',
    'Swift': 'text/x-swift', 'Ruby': 'ruby', 'PHP': 'php', 'Dart': 'dart', 'Scala': 'text/x-scala'
  };

  const LANG_STORAGE = 'lc2-code-';
  let currentLang = 'C++';

  const editor = CodeMirror.fromTextArea($('#codeEditor'), {
    lineNumbers: true,
    mode: LANG_MODE[currentLang],
    theme: 'default',
    indentUnit: 4,
    tabSize: 4,
    indentWithTabs: false,
    autoCloseBrackets: true,
    matchBrackets: true,
    viewportMargin: Infinity,
  });
  editor.setSize('100%', '100%');

  /* 语言下拉 */
  const LANGS = ['C++', 'Java', 'Python3', 'Python', 'JavaScript', 'TypeScript', 'C#', 'C', 'Go', 'Kotlin', 'Swift', 'Rust', 'Ruby', 'PHP', 'Dart', 'Scala', 'Elixir', 'Erlang', 'Racket'];
  const langDropdown = $('#langDropdown');
  function renderLangs() {
    langDropdown.innerHTML = LANGS.map(l =>
      `<div class="lang-opt${l === currentLang ? ' selected' : ''}" data-lang="${l}"><span class="check">${l === currentLang ? '✓' : ''}</span>${l}</div>`
    ).join('');
    $$('.lang-opt', langDropdown).forEach(el => {
      el.addEventListener('click', () => switchLang(el.dataset.lang));
    });
  }
  function getStarterCode(lang) {
    return starterCodeByLang[lang] || EMPTY_FRAMEWORK[lang] || '// ' + lang + ' code here';
  }

  function switchLang(lang) {
    currentLang = lang;
    $('#langLabel').textContent = lang;
    editor.setOption('mode', LANG_MODE[lang] || 'text/plain');
    const saved = localStorage.getItem(LANG_STORAGE + currentSlug + '-' + lang);
    editor.setValue(saved || getStarterCode(lang));
    langDropdown.classList.remove('open');
    renderLangs();
  }
  renderLangs();
  $('#btnLang').addEventListener('click', e => {
    e.stopPropagation();
    langDropdown.classList.toggle('open');
  });
  document.addEventListener('click', e => {
    if (!e.target.closest('.lang-selector')) langDropdown.classList.remove('open');
  });

  /* 自动保存 + 行/列 */
  const lineNumEl = $('#lineNum');
  const colNumEl = $('#colNum');
  editor.on('change', () => {
    localStorage.setItem(LANG_STORAGE + currentSlug + '-' + currentLang, editor.getValue());
  });
  editor.on('cursorActivity', () => {
    const c = editor.getCursor();
    lineNumEl.textContent = c.line + 1;
    colNumEl.textContent = c.ch + 1;
  });
  switchLang('C++');

  /* 智能模式：本地服务没有对应后端能力，点了只做提示 */
  $('#btnAiMode').addEventListener('click', () => {
    flashTip('智能模式暂不支持');
  });
  $('#btnResetTemplate').addEventListener('click', () => {
    editor.setValue(getStarterCode(currentLang));
    editor.focus();
    flashTip('已还原默认代码模板');
  });
  /* 收藏：真实走力扣收藏夹（GET /api/favorites/status、POST /api/favorites/toggle） */
  var starSlug = '';
  var starBusy = false;
  function paintStar(on) {
    var b = $('#btnStar');
    if (!b) return;
    b.classList.toggle('starred', !!on);
    b.title = on ? '取消收藏' : '收藏本题';
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  function syncStar(slug) {
    starSlug = slug || '';
    paintStar(false);
    if (!starSlug) return;
    fetch('/api/favorites/status?slug=' + encodeURIComponent(starSlug))
      .then(function (r) { return r.json().then(function (d) { d.__status = r.status; return d; }); })
      .then(function (d) {
        if (starSlug !== slug) return;         // 已经切题，丢弃旧结果
        if (d && d.ok) paintStar(d.favorited);
      })
      .catch(function () {});
  }
  function toggleStar() {
    if (!starSlug || starBusy) return;
    var want = !$('#btnStar').classList.contains('starred');
    starBusy = true;
    authProbe(false).then(function (a) {
      if (a.state === 'signed_out' || a.state === 'expired') { starBusy = false; needLogin('fav'); return; }
      fetch('/api/favorites/toggle', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slug: starSlug, favorite: want }),
      })
        .then(function (r) { return r.json().then(function (d) { d.__status = r.status; return d; }); })
        .then(function (d) {
          starBusy = false;
          if (d.__status === 401 || !d.ok) {
            if (d.__status === 401) { authCache = { at: 0, state: 'signed_out', username: '' }; needLogin('fav'); }
            else flashTip(d.detail || '收藏失败', { low: true });
            return;
          }
          paintStar(d.favorited);
          // 同步抽屉里的收藏标记，并通知仪表盘刷新收藏夹卡（storage 事件跨文档可收到）
          if (favSlugSet) { if (d.favorited) favSlugSet.add(starSlug); else favSlugSet.delete(starSlug); }
          drawerDirty = true;
          if (drawer.classList.contains('open') && drawerFilter === 'fav') renderDrawer($('#drawerSearch').value);
          try { localStorage.setItem('lc-fav-changed', String(Date.now())); } catch (e) { /* ignore */ }
          flashTip(d.favorited ? '已收藏本题' : '已取消收藏', { low: true });
        })
        .catch(function (e) { starBusy = false; flashTip('收藏失败：' + ((e && e.message) || '网络错误'), { low: true }); });
    });
  }

  $('#btnStar').addEventListener('click', toggleStar);
  $('#btnFullscreen').addEventListener('click', () => {
    const panel = $('#rightPanel');
    const on = panel.classList.toggle('fullscreen');
    $('#btnFullscreen').title = on ? '退出全屏' : '全屏';
    setTimeout(() => editor.refresh(), 50);
  });

  /* 顶栏新按钮（演示交互） */
  $('#btnNotes').addEventListener('click', toggleNotes);
  $('#btnAskDS').addEventListener('click', () => {
    $$('.left-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === 'solutions'));
    $$('.tab-content').forEach(c => c.classList.toggle('active', c.id === 'tab-solutions'));
    // 问 DS：切到题解页并打开 AI 面板；首次自动带上题目信息发问
    if (typeof dsChatOpen === 'function') dsChatOpen(true);
  });

  /* ---------- API 基址（与看板同端口，相对路径） ---------- */
  const API_BASE = '';
  function apiHealth() {
    return fetch('/api/practice/health').then(r => r.json()).catch(() => null);
  }

  /* ---------- 5. 测试用例 + 运行/提交 ---------- */
  const TEST_CASES = [
    { name: 'Case 1', input: 'abcabcbb', expected: '3', args: ['abcabcbb'] },
    { name: 'Case 2', input: 'bbbbb', expected: '1', args: ['bbbbb'] },
    { name: 'Case 3', input: 'pwwkew', expected: '3', args: ['pwwkew'] },
  ];
  var fnName = 'solution';
  let questionId = '';

  const tcCards = $('#testcaseCards');
  function renderTestCases() {
    tcCards.innerHTML = '';
    TEST_CASES.forEach((tc, i) => {
      const div = document.createElement('div');
      div.className = 'testcase-card';
      div.innerHTML = `<div class="tc-label">${tc.name}</div><div class="tc-value">s = "${tc.input}"</div>`;
      tcCards.appendChild(div);
    });
  }
  renderTestCases();

  /* 控制台 tab */
  function setConsoleTab(name) {
    $$('.console-tab').forEach(b => b.classList.toggle('active', b.dataset.console === name));
    $$('.console-pane').forEach(p => p.classList.toggle('active', p.id === 'console-' + name));
  }
  $$('.console-tab').forEach(btn => {
    btn.addEventListener('click', () => setConsoleTab(btn.dataset.console));
  });

  const resultList = $('#testResultList');
  let busy = false;

  function setBusy(on, kind) {
    busy = on;
    $('#btnRunTop').disabled = on;
    $('#btnSubmitTop').disabled = on;
    const debugBtn = $('#btnDebugTop');
    if (debugBtn) debugBtn.disabled = on;
    /* 判题中把调试/运行/提交三个按钮整块盖住（力扣官网同款），顺手拦掉重复点击 */
    const group = $('#runGroup');
    if (group) {
      if (on) {
        const txt = $('#judgeText');
        if (txt) txt.textContent = kind === 'submit' ? '正在判题...' : '正在运行...';
        group.classList.add('is-judging');
        group.setAttribute('aria-busy', 'true');
      } else {
        group.classList.remove('is-judging');
        group.removeAttribute('aria-busy');
      }
    }
  }

  /* 请求失败也要解除覆盖层，否则按钮会一直卡在「正在判题…」 */
  function judgeFailed(err) {
    setBusy(false);
    setConsoleTab('result');
    resultList.innerHTML = `<div class="test-result-item"><div class="result-icon fail">✗</div><div class="result-detail"><div class="rd-title">运行失败</div><div class="rd-output">${escapeHtml((err && err.message) || err || '网络异常')}</div></div></div>`;
  }

  /* ---------- 登录态闸门：未登录就直说，别把 401 渲染成 Wrong Answer ---------- */
  var authCache = { at: 0, state: '', username: '' };
  function authProbe(force) {
    var now = Date.now();
    if (!force && authCache.state && now - authCache.at < 15000) return Promise.resolve(authCache);
    return fetch('/api/auth/status')
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var state = (d && d.state) || (d && d.username ? 'signed_in' : '');
        authCache = { at: Date.now(), state: state, username: (d && d.username) || '' };
        return authCache;
      })
      .catch(function () { return { at: Date.now(), state: authCache.state, username: authCache.username }; });
  }

  /* 未登录：只弹一条小黑提示（下半部分），结果区保持原样，不留假结果 */
  function needLogin(kind) {
    setBusy(false);
    const inPanel = !!(window.parent && window.parent !== window);
    const act = kind === 'submit' ? '提交' : kind === 'fav' ? '收藏' : '运行';
    flashTip('请先登录力扣账号再' + act + (inPanel ? '（点右上角「账号设置」）' : ''), { low: true, ms: 3600 });
  }
  function doRun(isSubmit) {
    if (busy) return;
    authProbe(false).then(function (a) {
      if (a.state === 'signed_out' || a.state === 'expired') { needLogin(isSubmit ? 'submit' : 'run'); return; }
      runCode(isSubmit);
    });
  }

  function runCode(isSubmit) {
    if (busy) return;
    setBusy(true, isSubmit ? 'submit' : 'run');
    setConsoleTab('result');
    const code = editor.getValue();
    // 运行时：为每个测试用例预留结果位；提交时：显示整体结果
    if (!isSubmit) {
      resultList.innerHTML = TEST_CASES.map(tc =>
        `<div class="test-result-item"><div class="result-icon running">◌</div><div class="result-detail"><div class="rd-title">${tc.name}</div><div class="rd-meta">运行中...</div></div></div>`
      ).join('');
    }

    var url = isSubmit ? '/api/practice/submit' : '/api/practice/run';
    var body = {
      slug: currentSlug,
      lang: currentLang === 'JavaScript' ? 'javascript' : (currentLang === 'Python3' ? 'python3' : (currentLang === 'C++' ? 'cpp' : currentLang.toLowerCase())),
      typed_code: code,
      question_id: questionId,
      tests: isSubmit ? undefined : TEST_CASES,
      fnName,
    };
    if (!isSubmit) delete body.test_input;

    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
      .then(r => r.json().then(d => { d.__status = r.status; return d; }))
      .then(data => {
        setBusy(false);
        // 未登录 / 凭证过期时力扣侧返回 401，这时不能当成判题结果
        var authFailed = data.__status === 401
          || /未配置力扣凭据|登录已过期|登录状态已失效|需要登录/.test(String(data.detail || ''));
        if (authFailed) {
          authCache = { at: 0, state: 'signed_out', username: '' };
          needLogin(isSubmit ? 'submit' : 'run');
          return;
        }
        if (data.detail) {
          if (isSubmit) {
            $$('.left-tab').forEach(b => b.classList.remove('active'));
            $$('.tab-content').forEach(c => c.classList.remove('active'));
            const resBtn = Array.from($$('.left-tab')).find(b => b.dataset.tab === 'submission-result');
            if (resBtn) resBtn.classList.add('active');
            $('#tab-submission-result').classList.add('active');
            renderSubmissionResult({
              verdict: '解答错误',
              status_msg: 'Wrong Answer',
              lang: currentLang,
              runtime: '',
              memory: '',
              time: new Date().toLocaleString('zh-CN'),
              code: editor.getValue(),
              results: null,
              total_correct: 0,
              total_testcases: 0,
              error: data.detail,
            });
            addSubmission(false, data.detail);
            return;
          }
          resultList.innerHTML = `<div class="test-result-item"><div class="result-icon fail">✗</div><div class="result-detail"><div class="rd-title">运行失败</div><div class="rd-output">${escapeHtml(data.detail)}</div></div></div>`;
          return;
        }
        if (!isSubmit) {
          // 运行：力扣官方返回整体结果
          var allPass = true;
          (data.results || []).forEach(function(res) { if (!res.pass) allPass = false; });
          var html = '';
          (data.results || []).forEach(function(res) {
            var icon = res.pass ? '✓' : '▪';
            var iconCls = res.pass ? 'pass' : 'pending';
            html += `
              <div class="test-result-item">
                <div class="result-icon ${iconCls}">${icon}</div>
                <div class="result-detail">
                  <div class="rd-title">${res.name}</div>
                  <div class="rd-meta">输入: ${escapeHtml(res.input)} → 预期: ${escapeHtml(res.expected)} · 实际: ${escapeHtml(res.actual)}</div>
                </div>
              </div>`;
          });
          if (allPass) {
            var summary = `<div style="padding:10px 0;color:var(--green);font-weight:600;font-size:14px;">🎉 全部通过！${(data.results||[]).length} 个测试用例通过</div>`;
            resultList.innerHTML = summary + html;
          } else {
            var errText = (data.results && data.results[0] && data.results[0].error) || '解答错误';
            var summary = `<div style="padding:10px 0;color:var(--red);font-weight:600;font-size:14px;">✗ ${escapeHtml(errText)}</div>`;
            resultList.innerHTML = summary + html;
          }
          return;
        }
        // 提交：不再在右下角显示，切换到左侧“解答结果”页面
        if (isSubmit) {
          $$('.left-tab').forEach(b => b.classList.remove('active'));
          $$('.tab-content').forEach(c => c.classList.remove('active'));
          const resBtn = Array.from($$('.left-tab')).find(b => b.dataset.tab === 'submission-result');
          if (resBtn) resBtn.classList.add('active');
          $('#tab-submission-result').classList.add('active');
          renderSubmissionResult({
            verdict: data.status_msg || (data.status_msg === 'Accepted' ? 'Accepted' : 'Wrong Answer'),
            status_msg: data.status_msg || '',
            lang: currentLang,
            runtime: data.display_runtime || '',
            memory: data.memory ? (data.memory / 1024 / 1024).toFixed(1) + ' MB' : '',
            time: new Date().toLocaleString('zh-CN'),
            code: editor.getValue(),
            results: data.results || null,
            total_correct: data.total_correct || 0,
            total_testcases: data.total_testcases || 0,
          });
          addLcSubmission({
            time: new Date().toLocaleString('zh-CN'),
            lang: currentLang,
            verdict: data.status_msg || (data.status_msg === 'Accepted' ? 'Accepted' : 'Wrong Answer'),
            status_msg: data.status_msg || '',
            runtime: data.display_runtime || '',
            memory: data.memory ? (data.memory / 1024 / 1024).toFixed(1) + ' MB' : '',
            code: editor.getValue(),
            results: data.results || null,
          });
          renderSubmissions();
        }
      })
      .catch(judgeFailed);
  }

  $('#btnRunTop').addEventListener('click', () => doRun(false));
  $('#btnSubmitTop').addEventListener('click', () => doRun(true));

  /* 快捷键 */
  document.addEventListener('keydown', e => {
    if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); doRun(true); }
    else if (e.ctrlKey && e.key === "'") { e.preventDefault(); doRun(false); }
  });

  /* ---------- 6. 提交记录 ---------- */
  const SUBS_KEY = 'lc2-submissions';
  const LC_SUBS_KEY = 'lc2-lc-submissions';
  function getSubs() {
    try { return JSON.parse(localStorage.getItem(SUBS_KEY + '-' + currentSlug) || '[]'); } catch { return []; }
  }
  function getLcSubs() {
    try { return JSON.parse(localStorage.getItem(LC_SUBS_KEY + '-' + currentSlug) || '[]'); } catch { return []; }
  }
  function addLcSubmission(rec) {
    const subs = getLcSubs();
    subs.unshift(rec);
    localStorage.setItem(LC_SUBS_KEY + '-' + currentSlug, JSON.stringify(subs.slice(0, 100)));
  }
  function addSubmission(passed, error, results) {
    const subs = getSubs();
    subs.unshift({
      time: new Date().toLocaleString('zh-CN'),
      lang: currentLang,
      passed,
      error: error || null,
      detail: results ? results.map(r => `${r.name}:${r.pass ? '通过' : '未通过'}`).join(' ') : null,
    });
    localStorage.setItem(SUBS_KEY + '-' + currentSlug, JSON.stringify(subs.slice(0, 50)));
    renderSubmissions();
  }
    function renderSubmissions() {
    const view = $('#submissionsView');
    const localSubs = getSubs();
    const lcSubs = getLcSubs();
    if (!localSubs.length && !lcSubs.length) {
      view.innerHTML = '<p class="placeholder-text">暂无提交记录</p>';
      return;
    }
    let html = '';
    if (lcSubs.length) {
      html += lcSubs.map((s, i) => {
        const acc = s.verdict === 'Accepted';
        return '\n        <div class="submission-item" data-index="' + i + '" data-type="lc">\n          <span class="status-badge ' + (acc ? 'accepted' : 'rejected') + '">' + (acc ? '通过' : '解答错误') + '</span>\n          <div class="meta">\n            <div class="row"><span class="lang-tag">' + escapeHtml(s.lang) + '</span><span class="dot">·</span>' + escapeHtml(s.runtime || 'N/A') + '<span class="dot">·</span>' + escapeHtml(s.memory || 'N/A') + '</span></div>\n            <div class="row">' + escapeHtml(s.time) + '</div>\n          </div>\n        </div>';
      }).join('');
    }
    if (localSubs.length) {
      html += localSubs.map((s, i) => {
        return '\n        <div class="submission-item" data-index="' + i + '" data-type="local">\n          <span class="status-badge rejected">' + (s.passed ? '通过' : '未通过') + '</span>\n          <div class="meta">\n            <div class="row"><span class="lang-tag">' + escapeHtml(s.lang) + '</span><span class="dot">·</span>本地判题<span class="dot">·</span><span>本地</span></div>\n            <div class="row">' + escapeHtml(s.time) + (s.detail ? ' · ' + s.detail : '') + '</div>' + (s.error ? '<div class="rd-output" style="margin-top:4px">' + escapeHtml(s.error) + '</div>' : '') + '\n          </div>\n        </div>';
      }).join('');
    }
    view.innerHTML = html;

    // 为每条记录绑定点击事件，跳转到详情页
    view.querySelectorAll('.submission-item').forEach(function(item) {
      item.addEventListener('click', function() {
        var idx = parseInt(this.getAttribute('data-index'), 10);
        var type = this.getAttribute('data-type');
        openSubmissionResult(idx, type);
      });
    });
  }

  /* 打开提交详情 */
  function openSubmissionResult(index, type) {
    // 存入 sessionStorage，供详情页读取
    const subs = type === 'lc' ? getLcSubs() : getSubs();
    const rec = subs[index];
    sessionStorage.setItem('sub_detail_' + currentSlug, JSON.stringify({ index, type, rec }));
    // 切换到详情标签页
    $$('.left-tab').forEach(b => b.classList.remove('active'));
    $$('.tab-content').forEach(c => c.classList.remove('active'));
    const detailBtn = Array.from($$('.left-tab')).find(b => b.dataset.tab === 'submission-result');
    if (detailBtn) detailBtn.classList.add('active');
    $('#tab-submission-result').classList.add('active');
    renderSubmissionResult(rec);
  }

  /* 渲染提交详情 */
  function renderSubmissionResult(rec) {
    const acc = rec.verdict === 'Accepted' || rec.passed === true;
    const title = acc ? '解答正确' : '解答错误';
    $('#result-title').textContent = title;
    $('#result-status').textContent = rec.status_msg || (acc ? 'Accepted' : 'Wrong Answer');
    $('#result-title').className = 'result-title ' + (acc ? 'accepted' : 'rejected');

    let codeHtml = '';
    if (rec.code) {
      codeHtml = '<div class="result-code"><div class="result-code-head"><h4>代码</h4><button type="button" class="ds-code-btn" data-result-copy="1">复制</button></div><pre><code>' + escapeHtml(rec.code) + '</code></pre></div>';
    }

    let casesHtml = '';
    if (rec.results && rec.results.length) {
      casesHtml = '<div class="result-cases"><h4>测试用例</h4>' + rec.results.map(function(r, i) {
        return '<div class="result-case"><span class="case-num">' + (r.name || ('Case ' + (i + 1))) + '</span><div class="case-meta">输入: ' + escapeHtml(r.input || '') + ' → 预期: ' + escapeHtml(r.expected || '') + ' · 实际: ' + escapeHtml(r.actual || '') + '</div><span class="case-result ' + (r.pass ? 'pass' : 'fail') + '">' + (r.pass ? '✓' : '✗') + '</span></div>';
      }).join('') + '</div>';
    }

    let metaHtml = '<div class="result-meta"><div class="meta-row"><span class="meta-label">状态</span><span>' + escapeHtml(rec.status_msg || (acc ? 'Accepted' : 'Wrong Answer')) + '</span></div><div class="meta-row"><span class="meta-label">语言</span><span>' + escapeHtml(rec.lang) + '</span></div><div class="meta-row"><span class="meta-label">执行用时</span><span>' + escapeHtml(rec.runtime ? rec.runtime + ' ms' : 'N/A') + '</span></div><div class="meta-row"><span class="meta-label">内存消耗</span><span>' + escapeHtml(rec.memory || 'N/A') + '</span></div><div class="meta-row"><span class="meta-label">提交时间</span><span>' + escapeHtml(rec.time) + '</span></div></div>';

    $('#resultBody').innerHTML = metaHtml + codeHtml + casesHtml;
  }
  // 「解答结果」里那段代码也加一个快捷复制按钮（事件委托，重渲染后仍然有效）
  (function bindResultCodeCopy() {
    const box = $('#resultBody');
    if (!box || box.dataset.resultCopyBound === '1') return;
    box.dataset.resultCopyBound = '1';
    box.addEventListener('click', function (e) {
      const btn = e.target && e.target.closest ? e.target.closest('[data-result-copy]') : null;
      if (!btn) return;
      const wrap = btn.closest('.result-code');
      const codeEl = wrap ? wrap.querySelector('pre code') : null;
      if (codeEl) dsCopyText(codeEl.textContent, btn);
    });
  })();
  renderSubmissions();
  /* ---------- 8. escapeHtml ---------- */
  function escapeHtml(str) {
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* 提示内容是力扣的 HTML 片段（带 <code> 之类行内标签），
     按官网样式渲染：白名单标签保留，其余一律转义 */
  function hintHtml(str) {
    var s = String(str == null ? '' : str);
    var ALLOW = { code: 1, b: 1, strong: 1, em: 1, i: 1, sup: 1, sub: 1, u: 1, br: 1, p: 1, span: 1 };
    var out = '';
    var re = /<\/?([a-zA-Z][a-zA-Z0-9]*)(?:\s[^>]*)?\/?>/g;
    var last = 0;
    var m;
    while ((m = re.exec(s))) {
      out += escapeHtml(s.slice(last, m.index));
      var tag = m[1].toLowerCase();
      if (ALLOW[tag]) {
        out += (m[0].charAt(1) === '/' ? '</' : '<') + tag + '>';
      } else {
        out += escapeHtml(m[0]);
      }
      last = re.lastIndex;
    }
    return out + escapeHtml(s.slice(last));
  }

  /* ---------- 9. 初始化 ---------- */
  const NOTES_KEY = 'lc2-note-';
  loadProblems().then(() => loadProblem(currentSlug));

  /* ---------- 10. 问 DS：AI 思路教练 ---------- */
  var dsState = { slug: '', messages: [], busy: false, opened: false, live: null };

  // 黑鲸鱼图标（沿用顶栏那一枚）
  var DS_WHALE = '<img class="ds-whale" src="/practice/assets/deepseek.svg" alt="DS">';

  function dsStorageKey(slug) { return 'lc-ds-chat-' + slug; }

  function dsThinkHtml(reasoning, collapsed) {
    if (!reasoning) return '';
    return '<div class="ds-think' + (collapsed ? ' collapsed' : '') + '">' +
      '<div class="ds-think-head" role="button" tabindex="0">' +
      '<span class="ds-think-title">已深度思考</span><span class="ds-think-caret">▾</span></div>' +
      '<div class="ds-think-body">' + escapeHtml(reasoning) + '</div>' +
      '</div>';
  }

  function dsMsgAiHtml(m) {
    return '<div class="ds-msg ds-msg-ai">' + DS_WHALE +
      '<div class="ds-bubble">' + (m.reasoning ? dsThinkHtml(m.reasoning, true) : '') + dsMd(m.content) + '</div></div>';
  }

  // 正在生成的那一轮：按 dsState.live 渲染，面板被重绘（切标签页回来）也能接上
  function dsLiveThinkHtml(reasoning) {
    if (!reasoning) return '';
    return '<div class="ds-think streaming">' +
      '<div class="ds-think-head" role="button" tabindex="0">' +
      '<span class="ds-think-title">深度思考中…</span><span class="ds-think-caret">▾</span></div>' +
      '<div class="ds-think-body">' + escapeHtml(reasoning) + '</div></div>';
  }

  var DS_TYPING = '<span class="ds-typing"><i></i><i></i><i></i></span>';

  function dsLiveHtml() {
    var L = dsState.live;
    if (!L) return '';
    return dsLiveThinkHtml(L.reasoning) + (L.text ? dsMd(L.text) : DS_TYPING);
  }

  function dsInline(s) {
    // s 已转义；行内语法：`code`、**粗体**
    s = s.replace(/`([^`\n]+)`/g, '<code class="ds-inline">$1</code>');
    s = s.replace(/\*\*([^\n]+?)\*\*/g, '<strong>$1</strong>');
    return s;
  }

  function dsMd(text) {
    var src = String(text || '').replace(/\r\n/g, '\n');
    var lines = src.split('\n');
    var out = [];
    var para = [];
    var i = 0;
    function flushPara() {
      if (!para.length) return;
      out.push('<p>' + dsInline(escapeHtml(para.join('\n'))).replace(/\n/g, '<br>') + '</p>');
      para = [];
    }
    while (i < lines.length) {
      var line = lines[i];
      // 围栏代码块
      var fence = /^\s*```([a-zA-Z0-9#+._-]*)\s*$/.exec(line);
      if (fence) {
        flushPara();
        var buf = [];
        i++;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
        i++;
        var lang = (fence[1] || '').trim();
        out.push(
          '<div class="ds-code-wrap">' +
            '<div class="ds-code-bar">' +
              '<span class="ds-code-lang">' + escapeHtml(lang || 'code') + '</span>' +
              '<button type="button" class="ds-code-btn" data-code-act="copy">复制</button>' +
              '<button type="button" class="ds-code-btn" data-code-act="insert">填入编辑器</button>' +
            '</div>' +
            '<pre class="ds-code"><code>' + escapeHtml(buf.join('\n')) + '</code></pre>' +
          '</div>');
        continue;
      }
      if (/^\s*$/.test(line)) { flushPara(); i++; continue; }
      // 标题：## 关键结论
      var h = /^\s*(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        flushPara();
        var lvl = Math.min(6, Math.max(3, h[1].length + 2));
        out.push('<div class="ds-h ds-h' + lvl + '">' + dsInline(escapeHtml(h[2])) + '</div>');
        i++;
        continue;
      }
      // 分割线
      if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) { flushPara(); out.push('<hr class="ds-hr">'); i++; continue; }
      // 无序列表
      if (/^\s*[-*+]\s+/.test(line)) {
        flushPara();
        var items = [];
        while (i < lines.length) {
          var m = /^\s*[-*+]\s+(.*)$/.exec(lines[i]);
          if (!m) break;
          items.push('<li>' + dsInline(escapeHtml(m[1])) + '</li>');
          i++;
        }
        out.push('<ul class="ds-ul">' + items.join('') + '</ul>');
        continue;
      }
      // 有序列表
      if (/^\s*\d+[.)]\s+/.test(line)) {
        flushPara();
        var oitems = [];
        while (i < lines.length) {
          var m2 = /^\s*\d+[.)]\s+(.*)$/.exec(lines[i]);
          if (!m2) break;
          oitems.push('<li>' + dsInline(escapeHtml(m2[1])) + '</li>');
          i++;
        }
        out.push('<ol class="ds-ol">' + oitems.join('') + '</ol>');
        continue;
      }
      // 引用
      if (/^\s*>\s?/.test(line)) {
        flushPara();
        var qb = [];
        while (i < lines.length) {
          var m3 = /^\s*>\s?(.*)$/.exec(lines[i]);
          if (!m3) break;
          qb.push(m3[1]);
          i++;
        }
        out.push('<blockquote class="ds-quote">' + dsInline(escapeHtml(qb.join('\n'))).replace(/\n/g, '<br>') + '</blockquote>');
        continue;
      }
      para.push(line);
      i++;
    }
    flushPara();
    return out.join('');
  }

  function dsBody() { return $('#dsChatBody'); }

  /* 代码块上的两个按钮：复制 / 填入编辑器 */
  function dsCopyText(text, btn) {
    var mark = function () {
      if (!btn) return;
      var old = btn.textContent;
      btn.textContent = '已复制';
      btn.classList.add('ds-code-btn-done');
      setTimeout(function () { btn.textContent = old; btn.classList.remove('ds-code-btn-done'); }, 1200);
    };
    var fallback = function () {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        mark();
      } catch (e) { flashTip('复制失败，请手动选中代码'); }
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(mark, fallback);
        return;
      }
    } catch (e) { /* 走兜底 */ }
    fallback();
  }

  function dsInsertCode(code) {
    if (!code) return;
    if (!editor) { flashTip('编辑器还没准备好'); return; }
    editor.setValue(code);
    editor.focus();
    flashTip('代码已填入编辑器');
  }

  function dsBindCodeActions() {
    var body = dsBody();
    if (!body || body.dataset.codeBound === '1') return;
    body.dataset.codeBound = '1';
    body.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('[data-code-act]') : null;
      if (!btn) return;
      var wrap = btn.closest('.ds-code-wrap');
      var codeEl = wrap ? wrap.querySelector('pre.ds-code code') : null;
      var text = codeEl ? codeEl.textContent : '';
      if (!text) return;
      if (btn.getAttribute('data-code-act') === 'copy') dsCopyText(text, btn);
      else dsInsertCode(text);
    });
  }

  /** 是否贴着底部（用户往上翻看时不要把他拽回底部） */
  function dsNearBottom(el, pad) {
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= (pad || 28);
  }

  function dsScroll() {
    var b = dsBody();
    if (b) b.scrollTop = b.scrollHeight + 999;
  }

  function dsEmptyHtml() {
    return '<div class="ds-empty">' +
      '<div class="ds-empty-title">我是 DS，陪你把这题做出来</div>' +
      '<div class="ds-empty-desc">我会自动带上这道题的题面、标签、难度和你当前写的代码。<br>' +
      '默认只讲思路和关键观察，不直接给完整答案。</div>' +
      '</div>';
  }

  function dsRender() {
    var body = dsBody();
    if (!body) return;
    if (!dsState.messages.length && !dsState.live) {
      body.innerHTML = dsEmptyHtml();
      return;
    }
    var html = dsState.messages.map(function (m) {
      if (m.role === 'user') {
        return '<div class="ds-msg ds-msg-user"><div class="ds-bubble">' + escapeHtml(m.content) + '</div></div>';
      }
      return dsMsgAiHtml(m);
    }).join('');
    if (dsState.live) {
      html += '<div class="ds-msg ds-msg-ai" data-live="1">' + DS_WHALE +
        '<div class="ds-bubble">' + dsLiveHtml() + '</div></div>';
    }
    body.innerHTML = html;
    dsScroll();
  }

  /** 只重画正在生成的那条 AI 气泡（不重建整块，避免丢失滚动位置） */
  function dsPaintLive() {
    if (!dsState.live) return;
    var body = dsBody();
    if (!body) return;
    var wrap = body.querySelector('.ds-msg-ai[data-live="1"]');
    if (!wrap) {
      dsRender();
      return;
    }
    var bubble = wrap.querySelector('.ds-bubble');
    if (!bubble) return;
    /* 重画会重建 DOM，滚动位置会归零：先记住用户在哪儿，
       原本贴着底部就继续跟随最新内容，原本翻上去了就原地不动 */
    var bodyStick = dsNearBottom(body);
    var oldThink = bubble.querySelector('.ds-think-body');
    var thinkTop = oldThink ? oldThink.scrollTop : 0;
    var thinkStick = oldThink ? dsNearBottom(oldThink, 12) : true;

    bubble.innerHTML = dsLiveHtml();

    var think = bubble.querySelector('.ds-think-body');
    if (think) think.scrollTop = thinkStick ? think.scrollHeight : thinkTop;
    if (bodyStick) dsScroll();
  }

  function dsSetBusy(on) {
    var btn = $('#dsChatSend');
    if (btn) { btn.disabled = !!on; btn.textContent = on ? '生成中…' : '发送'; }
    var input = $('#dsChatInput');
    if (input) input.readOnly = !!on;
  }

  function dsSaveHistory() {
    if (!dsState.slug) return;
    try {
      localStorage.setItem(dsStorageKey(dsState.slug), JSON.stringify(dsState.messages.slice(-20)));
    } catch (e) { /* 忽略配额错误 */ }
  }

  function dsLoadHistory(slug) {
    dsState.slug = slug || '';
    dsState.messages = [];
    try {
      var raw = localStorage.getItem(dsStorageKey(dsState.slug));
      if (raw) {
        var arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          dsState.messages = arr.filter(function (m) {
            return m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string';
          });
        }
      }
    } catch (e) { dsState.messages = []; }
    if (dsState.opened) dsRender();
    else { var b = dsBody(); if (b) b.innerHTML = dsEmptyHtml(); }
  }

  // 切题时由 renderProblem 调用：换一份上下文（同题重复渲染不动）
  function dsChatOnProblem(slug) {
    if (!slug || slug === dsState.slug) return;
    if (dsState.busy) return;
    dsLoadHistory(slug);
  }

  function dsChatOpen(autoAsk) {
    var panel = $('#dsChatPanel');
    if (panel) {
      panel.classList.add('open');
      dsState.opened = true;
      if (dsState.slug !== currentSlug) dsLoadHistory(currentSlug);
      else dsRender();
      if (panel.scrollIntoView) panel.scrollIntoView({ block: 'nearest' });
    }
    if (autoAsk && !dsState.messages.length && !dsState.busy) {
      dsSend('先给我讲讲这道题的思路，不要直接给代码。');
    } else {
      var input = $('#dsChatInput');
      if (input) setTimeout(function () { input.focus(); }, 30);
    }
  }

  async function dsSend(question) {
    var q = String(question || '').trim();
    if (!q || dsState.busy || !dsState.slug) return;
    var input = $('#dsChatInput');
    if (input) input.value = '';
    dsState.busy = true;
    dsSetBusy(true);
    dsState.messages.push({ role: 'user', content: q });
    dsState.live = { text: '', reasoning: '', startedAt: Date.now() };
    dsRender();
    dsSaveHistory();

    var acc = '';
    var reasoning = '';
    var scheduled = false;
    var rsScheduled = false;
    function flush() {
      scheduled = false;
      if (!dsState.live) return;
      dsState.live.text = acc;
      dsPaintLive();
    }
    function flushReasoning() {
      rsScheduled = false;
      if (!dsState.live) return;
      dsState.live.reasoning = reasoning;
      dsPaintLive();
    }

    try {
      var resp = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          slug: dsState.slug,
          lang: currentLang,
          code: editor && editor.getValue ? editor.getValue() : '',
          messages: dsState.messages,
        }),
      });
      if (!resp.ok || !resp.body) {
        var errText = '';
        try { errText = (await resp.json()).error || ''; } catch (e) { /* 非 JSON */ }
        throw new Error(errText || ('HTTP ' + resp.status));
      }
      var reader = resp.body.getReader();
      var decoder = new TextDecoder('utf-8');
      var buf = '';
      while (true) {
        var chunk = await reader.read();
        if (chunk.done) break;
        buf += decoder.decode(chunk.value, { stream: true });
        var idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          var frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          var line = null;
          frame.split('\n').forEach(function (l) {
            if (!line && l.indexOf('data:') === 0) line = l.slice(5).trim();
          });
          if (!line) continue;
          var ev = null;
          try { ev = JSON.parse(line); } catch (e) { continue; }
          if (ev.type === 'delta' && typeof ev.text === 'string') {
            acc += ev.text;
            if (!scheduled) { scheduled = true; setTimeout(flush, 40); }
          } else if (ev.type === 'reasoning' && typeof ev.text === 'string') {
            reasoning += ev.text;
            if (!rsScheduled) { rsScheduled = true; setTimeout(flushReasoning, 60); }
          } else if (ev.type === 'meta') {
            var tag = $('#dsChatModel');
            if (tag && ev.model) {
              var label = ev.model;
              var eff = ev.reasoningEffort ? dsCfgEffortName(ev.reasoningEffort) : '';
              tag.textContent = ev.provider + ' · ' + label + (eff ? ' · ' + eff : '');
              tag.title = eff ? ('推理等级 ' + eff + (ev.effortAuto ? '（自动）' : '')) : '未开启推理';
            }
          } else if (ev.type === 'error') {
            throw new Error(ev.message || '模型调用失败');
          }
        }
      }
      if (!acc.trim()) acc = '（DS 这次没有返回内容，请重试或换个问法）';
      dsState.live = null;
      dsState.messages.push({ role: 'assistant', content: acc, reasoning: reasoning.trim() || '' });
      dsRender();
      dsSaveHistory();
    } catch (e) {
      dsState.live = null;
      dsState.messages.pop(); // 失败的这一轮不进上下文，重试不会重复
      dsRender();
      dsSaveHistory();
      var bodyEl = dsBody();
      if (bodyEl) {
        var errWrap = document.createElement('div');
        errWrap.className = 'ds-msg ds-msg-ai';
        errWrap.innerHTML = DS_WHALE + '<div class="ds-bubble"><span class="ds-err">调用失败：' +
          escapeHtml((e && e.message) || String(e)) + '</span></div>';
        bodyEl.appendChild(errWrap);
      }
    } finally {
      dsState.busy = false;
      dsSetBusy(false);
      dsScroll();
    }
  }

  /* ---- 模型 / 推理等级配置（存在插件 data/ai-config.json，不动 DSH 全局设置） ---- */
  var dsCfgState = { providers: [], efforts: [], defaultEffort: null };

  function dsCfgEffortName(id) {
    var hit = null;
    (dsCfgState.efforts || []).forEach(function (e) { if (e.id === id) hit = e; });
    return hit ? (hit.name || hit.id) : id;
  }

  function dsCfgFetch(qs) {
    var url = '/api/ai/config' + (qs || '');
    return fetch(url, { headers: { accept: 'application/json' } })
      .then(function (r) { return r.text(); })
      .then(function (t) { return JSON.parse(t); });
  }

  function dsCfgFillModels(data) {
    var sel = $('#dsModelSel');
    if (!sel) return;
    var saved = (data && data.saved) || {};
    var cur = (data && data.current) || {};
    var override = !!(saved.provider && saved.model);
    var wantProvider = override ? saved.provider : '';
    var wantModel = override ? saved.model : '';
    dsCfgState.providers = (data && data.providers) || [];
    var followLabel = cur.model ? ('跟随 DSH 默认模型（' + cur.model + '）') : '跟随 DSH 默认模型';
    var html = '<option value=""' + (override ? '' : ' selected') + '>' + escapeHtml(followLabel) + '</option>';
    dsCfgState.providers.forEach(function (p) {
      if (!p.models || !p.models.length) return;
      html += '<optgroup label="' + escapeHtml(p.label || p.provider) + '">';
      p.models.forEach(function (m) {
        var val = p.provider + '\n' + m.id;
        var selected = (p.provider === wantProvider && m.id === wantModel) ? ' selected' : '';
        html += '<option value="' + escapeHtml(val) + '"' + selected + '>' + escapeHtml(m.name || m.id) + '</option>';
      });
      html += '</optgroup>';
    });
    sel.innerHTML = html;
  }

  function dsCfgFillEfforts(efforts, defaultEffort, selected) {
    var sel = $('#dsEffortSel');
    if (!sel) return;
    dsCfgState.efforts = efforts || [];
    dsCfgState.defaultEffort = defaultEffort || null;
    var html = '<option value=""' + (selected ? '' : ' selected') + '>默认（自动深度思考）</option>';
    (efforts || []).forEach(function (e) {
      html += '<option value="' + escapeHtml(e.id) + '"' + (selected === e.id ? ' selected' : '') + '>' + escapeHtml(e.name || e.id) + '</option>';
    });
    sel.innerHTML = html;
    sel.disabled = !(efforts && efforts.length);
    sel.title = efforts && efforts.length ? '推理等级' : '当前模型没有可选的推理等级';
  }

  function dsCfgLoad() {
    var modelSel = $('#dsModelSel');
    var effortSel = $('#dsEffortSel');
    var picked = modelSel && modelSel.value ? modelSel.value.split('\n') : null;
    var qs = '';
    if (picked && picked.length === 2) {
      qs = '?provider=' + encodeURIComponent(picked[0]) + '&model=' + encodeURIComponent(picked[1]);
    }
    return dsCfgFetch(qs).then(function (data) {
      if (!data || !data.ok) return data;
      dsCfgFillModels(data);
      var saved = data.saved || {};
      var target = data.effortsFor || {};
      var sameAsSaved = saved.provider && saved.model && target.provider === saved.provider && target.model === saved.model;
      dsCfgFillEfforts(data.efforts, data.defaultEffort, sameAsSaved ? saved.reasoningEffort : '');
      return data;
    }).catch(function () { return null; });
  }

  function dsCfgSave(patch) {
    return fetch('/api/ai/config', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    }).then(function (r) { return r.text(); }).then(function (t) {
      var d = null;
      try { d = JSON.parse(t); } catch (e) { d = null; }
      if (d && d.ok) return d;
      throw new Error((d && d.error) || '保存模型配置失败');
    });
  }

  var dsInitialized = false;
  function dsInit() {
    if (dsInitialized) return;
    dsInitialized = true;
    dsBindCodeActions();
    var send = $('#dsChatSend');
    var input = $('#dsChatInput');
    var reset = $('#dsChatReset');
    if (send) send.addEventListener('click', function () { dsSend(input ? input.value : ''); });
    if (input) {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          dsSend(input.value);
        }
      });
    }
    if (reset) {
      reset.addEventListener('click', function () {
        if (dsState.busy) return;
        dsState.messages = [];
        dsState.live = null;
        try { localStorage.removeItem(dsStorageKey(dsState.slug)); } catch (e) { /* 忽略 */ }
        dsRender();
        flashTip('已清空本题对话');
      });
    }
    $$('.ds-quick').forEach(function (btn) {
      btn.addEventListener('click', function () { dsSend(btn.dataset.q || ''); });
    });
    // 深度思考块：点击标题展开/收起（事件委托，渲染后仍有效）
    var bodyEl = dsBody();
    if (bodyEl) {
      bodyEl.addEventListener('click', function (e) {
        var head = e.target && e.target.closest ? e.target.closest('.ds-think-head') : null;
        if (!head) return;
        var box = head.parentNode;
        if (!box) return;
        box.classList.toggle('collapsed');
      });
    }
    var modelSel = $('#dsModelSel');
    var effortSel = $('#dsEffortSel');
    if (modelSel) {
      modelSel.addEventListener('change', function () {
        var v = modelSel.value;
        var provider = '';
        var model = '';
        if (v) { var parts = v.split('\n'); provider = parts[0] || ''; model = parts[1] || ''; }
        dsCfgSave({ provider: provider, model: model, reasoningEffort: '' }).then(function () {
          flashTip(provider ? ('模型已切换：' + model) : '已改回跟随 DSH 默认模型');
          return dsCfgLoad();
        }).catch(function (e) { flashTip((e && e.message) || '保存失败'); });
      });
    }
    if (effortSel) {
      effortSel.addEventListener('change', function () {
        dsCfgSave({ reasoningEffort: effortSel.value }).then(function () {
          flashTip(effortSel.value ? ('推理等级：' + effortSel.value) : '推理等级：默认');
        }).catch(function (e) { flashTip((e && e.message) || '保存失败'); });
      });
    }
    dsCfgLoad();
    var b = dsBody();
    if (b) b.innerHTML = dsEmptyHtml();
  }
  dsInit();

})();
/* 展开后把内容滚进可见区（力扣官网点开提示也会自动滚动）：
   左栏真正滚动的是 .tab-content，窗口级滚动作为兜底 */
function scrollAccIntoView(item) {
  var pad = 12;
  var host = item.closest('.tab-content');
  var ir = item.getBoundingClientRect();
  var delta = 0;
  if (host) {
    var hr = host.getBoundingClientRect();
    var viewH = hr.height - pad * 2;
    if (ir.height >= viewH) {
      delta = ir.top - (hr.top + pad);          /* 内容比可视区还高：行头顶到上沿 */
    } else if (ir.bottom > hr.bottom - pad) {
      delta = ir.bottom - (hr.bottom - pad);    /* 底部超出：向上滚 */
    } else if (ir.top < hr.top + pad) {
      delta = ir.top - (hr.top + pad);          /* 顶部超出：向下滚 */
    }
    if (delta) {
      var top = Math.max(0, host.scrollTop + delta);
      if (host.scrollTo) host.scrollTo({ top: top, behavior: 'smooth' });
      else host.scrollTop = top;
    }
    return;
  }
  if (ir.bottom > window.innerHeight - pad) {
    var dy = ir.bottom - window.innerHeight + pad;
    if (window.scrollBy) window.scrollBy({ top: dy, behavior: 'smooth' });
    else window.scrollBy(0, dy);
  }
}

/* 力扣官网式折叠区：提示 N / 相似题目 共用一套行头 */
document.addEventListener('click', function (e) {
  var head = e.target.closest('.acc-head');
  if (!head) return;
  var item = head.closest('.acc-item');
  if (!item) return;
  var open = !item.classList.contains('open');
  item.classList.toggle('open', open);
  head.setAttribute('aria-expanded', open ? 'true' : 'false');
  /* 展开后等一帧（内容已参与布局）再滚，收起时不滚 */
  if (open) {
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { scrollAccIntoView(item); });
    });
  }
});
/* 键盘可达：行头获得焦点后回车/空格也能展开 */
document.addEventListener('keydown', function (e) {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  var head = e.target.closest && e.target.closest('.acc-head');
  if (!head) return;
  e.preventDefault();
  head.click();
});

/* 题解列表：切换题目时清空 */
/* 说明：下面两个函数在 IIFE 之外，需要一个本地 escapeHtml（原来直接引用 IIFE 内的同名函数，
   题解非空时会抛 ReferenceError 并显示「加载失败」） */
function escapeHtml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderSolutions() {
  var list = document.getElementById('solutionsList');
  if (list) list.innerHTML = '<p class="placeholder-text">暂无题解</p>';
}

/* 加载题解 */
async function loadSolutions(slug) {
  var list = document.getElementById('solutionsList');
  if (!list) return;
  list.innerHTML = '<p class="placeholder-text">加载中...</p>';
  try {
    var r = await fetch('/api/practice/solutions?slug=' + encodeURIComponent(slug));
    var d = await r.json();
    if (d.ok && d.solutions && d.solutions.length) {
      list.innerHTML = d.solutions.map(function(s) {
        return '<div class="solution-card">' +
          '<div class="solution-header">' +
            '<div class="sol-info"><span class="sol-author">' + escapeHtml(s.author.username) + '</span></div>' +
            '<span class="sol-votes">' + (s.upvotes || 0) + '</span>' +
          '</div>' +
          '<h4 class="sol-title">' + escapeHtml(s.title) + '</h4>' +
          '<div class="sol-body"><p>' + escapeHtml(s.summary || '') + '</p></div>' +
        '</div>';
      }).join('');
    } else {
      list.innerHTML = '<p class="placeholder-text">暂无题解</p>';
    }
  } catch (e) {
    list.innerHTML = '<p class="placeholder-text">加载失败</p>';
  }
}