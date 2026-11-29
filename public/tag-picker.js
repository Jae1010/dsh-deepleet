/* 题目标签 → 选题对话框
 *
 * 原来的实现是 <a href="/p?tag=<slug>">，但刷题页只读 location.pathname，
 * 查询串被忽略 → 点标签会直接进刷题页却加载不到对应标签的题（默认那道）。
 * 这里改成：点标签先弹出「该标签下的题目列表」，选一道再进刷题页。
 * 依赖同页的 /api/data（problems 字典 + submissions），只读，不改现有逻辑。
 */
(function () {
  'use strict';

  var CACHE = { problems: null, acSet: null, byTag: null };
  var CUR = { slug: '', name: '', diff: 'all', q: '' };
  var DIFF_CN = { Easy: '简单', Medium: '中等', Hard: '困难' };

  function $id(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function loadData() {
    if (CACHE.problems) return Promise.resolve();
    return fetch('/api/data')
      .then(function (r) { return r.json(); })
      .then(function (d) {
        CACHE.problems = d.problems || {};
        var ac = {};
        (d.submissions || []).forEach(function (s) {
          if (s && s.status === 'Accepted' && s.slug) ac[s.slug] = 1;
        });
        CACHE.acSet = ac;
        CACHE.byTag = {};
        Object.keys(CACHE.problems).forEach(function (slug) {
          var p = CACHE.problems[slug];
          (p.tags || []).forEach(function (t) {
            var key = t.slug || t.name;
            if (!CACHE.byTag[key]) CACHE.byTag[key] = [];
            CACHE.byTag[key].push(p);
          });
        });
      });
  }

  function numOf(p) { return Number(p.frontendId) || 1e9; }

  function render() {
    var list = $id('tdList');
    var countEl = $id('tdCount');
    if (!list) return;
    var all = (CACHE.byTag[CUR.slug] || []).slice().sort(function (a, b) {
      return numOf(a) - numOf(b) || String(a.slug).localeCompare(String(b.slug));
    });
    var doneCount = all.filter(function (p) { return CACHE.acSet[p.slug]; }).length;

    var rows = all.filter(function (p) {
      var isDone = !!CACHE.acSet[p.slug];
      if (CUR.diff === 'done' && !isDone) return false;
      if (CUR.diff === 'undone' && isDone) return false;
      if (CUR.diff === 'paid' && !p.isPaidOnly) return false;
      if (CUR.diff !== 'all' && CUR.diff !== 'done' && CUR.diff !== 'undone' && CUR.diff !== 'paid' && p.difficulty !== CUR.diff) return false;
      if (CUR.q) {
        var hay = [p.frontendId, p.title, p.translatedTitle, p.slug].join(' ').toLowerCase();
        if (hay.indexOf(CUR.q.toLowerCase()) < 0) return false;
      }
      return true;
    });

    if (countEl) countEl.textContent = '共 ' + all.length + ' 题 · 已做 ' + doneCount + ' · 当前显示 ' + rows.length;

    if (!rows.length) {
      list.innerHTML = '<div class="td-empty">没有符合条件的题目</div>';
      return;
    }
    // 单个标签最多几千题（数组 2449），一次全插 DOM 会卡；只画前 LIMIT 条，用搜索进一步缩范围
    var LIMIT = 300;
    var head = rows.length > LIMIT
      ? '<div class="td-more">只列出前 ' + LIMIT + ' 题，用搜索或筛选缩小范围</div>'
      : '';
    list.innerHTML = head + rows.slice(0, LIMIT).map(function (p) {
      var isDone = !!CACHE.acSet[p.slug];
      var d = p.difficulty || '';
      return '<a class="td-row' + (isDone ? ' done' : '') + '" href="/p/' + encodeURIComponent(p.slug) + '">' +
        '<span class="td-num">' + esc(p.frontendId) + '</span>' +
        '<span class="td-title">' + esc(p.translatedTitle || p.title) + (p.isPaidOnly ? '<span class="td-lock" title="力扣 Plus 会员专享">🔒</span>' : '') + '</span>' +
        '<span class="td-diff ' + esc(String(d).toLowerCase()) + '">' + esc(DIFF_CN[d] || d) + '</span>' +
        '<span class="td-done">' + (isDone ? '已做' : '') + '</span>' +
        '</a>';
    }).join('');
  }

  function openTag(slug, name) {
    var dlg = $id('tagDialog');
    if (!dlg) return;
    CUR.slug = slug;
    CUR.name = name || slug;
    CUR.diff = 'all';
    CUR.q = '';
    $id('tdTitle').textContent = '标签 · ' + CUR.name;
    $id('tdSearch').value = '';
    Array.prototype.forEach.call(dlg.querySelectorAll('#tdDiff button'), function (b) {
      b.classList.toggle('on', b.dataset.d === 'all');
    });
    if (!dlg.open) dlg.showModal();
    $id('tdList').innerHTML = '<div class="td-empty">加载中…</div>';
    loadData()
      .then(render)
      .catch(function (e) {
        $id('tdList').innerHTML = '<div class="td-empty">加载失败：' + esc(e.message) + '</div>';
      });
  }

  function bind() {
    // 点标签（捕获阶段，先于任何其它处理器；同时阻止默认的整页跳转）
    document.addEventListener('click', function (ev) {
      var chip = ev.target.closest && ev.target.closest('#tagsCard .tag-chip');
      if (!chip) return;
      ev.preventDefault();
      ev.stopPropagation();
      var slug = chip.getAttribute('data-tag-slug') || '';
      var name = (chip.textContent || '').trim().split(/\s+/)[0] || slug;
      openTag(slug, name);
    }, true);

    var dlg = $id('tagDialog');
    if (!dlg) return;
    $id('tdClose').addEventListener('click', function () { dlg.close(); });
    dlg.addEventListener('click', function (ev) {
      // 点遮罩（dialog 自身矩形之外）关闭
      if (ev.target === dlg) dlg.close();
    });
    var search = $id('tdSearch');
    var timer = null;
    search.addEventListener('input', function () {
      clearTimeout(timer);
      var v = search.value.trim();
      timer = setTimeout(function () { CUR.q = v; render(); }, 120);
    });
    Array.prototype.forEach.call(dlg.querySelectorAll('#tdDiff button'), function (b) {
      b.addEventListener('click', function () {
        CUR.diff = b.dataset.d;
        Array.prototype.forEach.call(dlg.querySelectorAll('#tdDiff button'), function (x) {
          x.classList.toggle('on', x === b);
        });
        render();
      });
    });
    // 选中题目后关闭对话框（anchor 的跳转照常交给页面/prelude 处理）
    $id('tdList').addEventListener('click', function (ev) {
      if (ev.target.closest('.td-row')) setTimeout(function () { dlg.close(); }, 0);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();
