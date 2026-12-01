/**
 * 深度刷题（dsh-deepleet）DSH 插件 - Client 侧面板
 *
 * 原则：前端源码一行不改。面板里是两个同源 iframe（仪表盘 / 做题页），
 * 由插件自己的工具条切换，做题页永远不因为「回到面板」而被销毁 —— 代码不会丢。
 *
 * 与原服务页面之间的协作只靠两件事：
 *   1. Host 响应期注入的 PRELUDE（见 index.js）负责 fetch 前缀改写与消息转发；
 *   2. postMessage：页面 → 面板（lc-dash / lc-open），面板 → 页面（无）。
 */
window.__ModuleLoader__.load({
  id: 'dsh-deepleet',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const PANEL_ID = 'dsh-deepleet';
    const NS = 'dsh-deepleet';
    const PREFIX = '/leetcode';

    const STRINGS = {
      zh: { 'nav.label': '深度刷题' },
      en: { 'nav.label': 'DeepLeet' },
    };
    const tr = (key) => (STRINGS.zh && STRINGS.zh[key]) || key;

    // 侧栏图标：DSH 通过 slots 传 size（折叠态 18px / 展开态 16px）与 active，
    // 必须按传入尺寸渲染，否则 24px 会撑破图标槽、跟旁边的图标和文字对不齐。
    // 路径按 24 网格绘制（留 2px 边距），线宽与其它插件的侧栏图标一致。
    function SidebarIcon(props) {
      const size = (props && props.size) || 18;
      // 槽位给的盒子保持 size×size（和别的插件图标一样大，布局不跳），
      // 只把画在里面的笔画缩到 0.88：笔画上下高度 ≈ 标签文字的字高（13px 字约 12px 墨迹），
      // 否则笔画顶到盒子上下沿，看着比文字高一圈。
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24',
        fill: 'none', stroke: 'currentColor',
        strokeWidth: 2.5, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('g', { transform: 'translate(12 12) scale(0.88) translate(-12 -12)' },
          h('path', { d: 'M3.8 2V22' }),
          h('path', { d: 'M9.6 2L20.2 12L9.6 22' })));
    }

    // ---- 常驻 iframe ----
    // dashFrame：仪表盘；pmFrame：做题页。两个都只创建一次，切换只改 display，
    // 所以在做题页和面板之间来回走都不会丢失编辑器里的代码。
    const LAST_PROBLEM_KEY = 'lc-panel-last-problem';
    const LAST_VIEW_KEY = 'lc-panel-last-view'; // 'dash' | 'problem'
    let stageEl = null;
    let dashFrame = null;
    let pmFrame = null;
    let currentSlug = '';
    let view = readLastView() || 'dash'; // 'dash' | 'problem'
    let stageVisible = false;

    function readLastView() {
      try {
        const v = localStorage.getItem(LAST_VIEW_KEY);
        return v === 'problem' || v === 'dash' ? v : '';
      } catch { return ''; }
    }

    function rememberView() {
      try { localStorage.setItem(LAST_VIEW_KEY, view); } catch { /* 忽略 */ }
    }

    function dbg(event, data) {
      try {
        fetch(PREFIX + '/api/debug', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ event, data: data || {}, view, slug: currentSlug, t: Date.now() }),
        }).catch(() => {});
      } catch { /* 诊断失败不影响功能 */ }
    }

    /* 深浅判断：优先用仪表盘自己报的 theme，仪表盘还没加载完时退回本地记录 / DSH 面板暗色标记，
       避免暗色下先闪一下白卡。 */
    let themeOverride = null;   // 工具条本地深浅覆盖：点击后立刻生效，快照追上后清空

    function isDarkNow() {
      try {
        const v = localStorage.getItem('lc-theme-v2') || localStorage.getItem('lc-theme');
        if (v === 'dark') return true;
        if (v === 'light') return false;
      } catch (e) {}
      try {
        if (document.body && document.body.hasAttribute('data-ds-dark-theme')) return true;
      } catch (e) {}
      try {
        if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return true;
      } catch (e) {}
      return false;
    }
    function readLastProblem() {
      try {
        const s = localStorage.getItem(LAST_PROBLEM_KEY) || '';
        return /^[a-z0-9-]+$/i.test(s) ? s : '';
      } catch { return ''; }
    }

    /* 题名缓存：面板重载后做题 iframe 还没加载出来，工具条得先有个中文题目名可显示，
       否则只能退化成 slug（maximum-number-of-items-from-sale-i 这种英文目录名）。 */
    const META_CACHE_PREFIX = 'lc-problem-meta:';
    function readCachedMeta(slug) {
      if (!slug) return null;
      try {
        const raw = localStorage.getItem(META_CACHE_PREFIX + slug);
        if (!raw) return null;
        const m = JSON.parse(raw);
        if (m && typeof m.title === 'string' && m.title) return { num: m.num || '', title: m.title, diff: m.diff || '' };
      } catch { /* 忽略 */ }
      return null;
    }
    function saveCachedMeta(slug, meta) {
      if (!slug || !meta || !meta.title) return;
      try {
        localStorage.setItem(META_CACHE_PREFIX + slug, JSON.stringify({ num: meta.num || '', title: meta.title, diff: meta.diff || '' }));
      } catch { /* 忽略 */ }
    }

    function makeFrame(src, title, onLoad) {
      const f = document.createElement('iframe');
      f.title = title;
      f.src = src;
      f.setAttribute('data-lc-frame', title);
      f.style.cssText = 'width:100%;height:100%;border:0;display:block;background:#fff;';
      f.addEventListener('load', () => {
        try {
          const w = f.contentWindow;
          // 兜底：页面内部若跳到了站点根（'/' 是 GUI 自己的壳），拉回仪表盘
          if (w.location.pathname === '/' && src !== PREFIX + '/') {
            dbg('frame-load-root', { title });
            w.location.replace(PREFIX + '/');
            return;
          }
          dbg('frame-load', { title, href: w.location.pathname + w.location.search });
          if (onLoad) onLoad(w, f);
          // 尺寸变化后让页面重新测量布局（CodeMirror 等）
          w.dispatchEvent(new w.Event('resize'));
        } catch { /* 未就绪，忽略 */ }
      });
      return f;
    }

    function showDash() {
      view = 'dash';
      rememberView();
      if (dashFrame) { dashFrame.style.display = 'block'; refreshBar(); }
      if (pmFrame) pmFrame.style.display = 'none';
    }

    // 工具条上的「＋ 题单」：切回仪表盘，再让仪表盘自己打开「添加题单」弹窗
    function openAddPlan() {
      showDash();
      const fire = () => {
        try { dashFrame.contentWindow.postMessage({ t: 'lc-open-plan' }, '*'); } catch { /* 忽略 */ }
      };
      setTimeout(fire, 120);
      setTimeout(fire, 600);
    }

    // 做题 iframe 里当前真实的题（题库抽屉切题走 history.replaceState，不会触发 load，
    // 所以不能只看 currentSlug，否则「比完 slug 没变→不重载」会留下上一道题的页面）
    function livePracticeSlug() {
      try {
        const p = pmFrame && pmFrame.contentWindow ? pmFrame.contentWindow.location.pathname : '';
        const m = /^(?:\/leetcode)?\/p\/([a-z0-9-]+)/i.exec(p || '');
        return m ? m[1] : '';
      } catch { return ''; }
    }

    function showProblem(slug) {
      if (!slug) return;
      const live = livePracticeSlug();
      const changed = !live || slug !== live;
      currentSlug = slug;
      view = 'problem';
      rememberView();
      try { localStorage.setItem(LAST_PROBLEM_KEY, slug); } catch { /* 忽略 */ }
      if (dashFrame) dashFrame.style.display = 'none';
      const st = ensureStage();
      if (!pmFrame) {
        // 做题页用根路径 /p/<slug>（插件单独挂了 /p 前缀）：
        // 若写成 /leetcode/p/<slug>，页面里的 slug 解析会把前缀算进题名 → 「题目不存在」。
        pmFrame = makeFrame('/p/' + slug, 'practice', (w) => {
          try { currentSlug = w.location.pathname.replace(/^\/p\//, '').split('?')[0] || currentSlug; } catch { /* 忽略 */ }
          refreshBar();
        });
        st.appendChild(pmFrame);
      } else if (changed) {
        pmFrame.src = '/p/' + slug;
      }
      pmFrame.style.display = 'block';
      refreshBar();
      dbg('show-problem', { slug, reload: changed, live });
    }

    let barRefresh = () => {};
    function refreshBar() { try { barRefresh(); } catch { /* 未挂载 */ } }

    /* ---- 前端版本新鲜度 ----
       面板里的 iframe 是常驻的，改了 public/ 或 practice/ 的文件不会自动生效。
       每个 iframe 会把「自己加载时的资源指纹」postMessage 回来，与服务器当前指纹不一致时提示刷新。 */
    let serverStamp = '';
    let frameStamps = { dashboard: '', practice: '' };

    function pokeFrames() {
      try { if (dashFrame && dashFrame.contentWindow) dashFrame.contentWindow.postMessage({ t: 'lc-who' }, '*'); } catch { /* 忽略 */ }
      try { if (pmFrame && pmFrame.contentWindow) pmFrame.contentWindow.postMessage({ t: 'lc-who' }, '*'); } catch { /* 忽略 */ }
    }

    function staleBuild() {
      if (!serverStamp) return false;
      const list = [frameStamps.dashboard, frameStamps.practice].filter(Boolean);
      return list.length > 0 && list.some((s) => s !== serverStamp);
    }

    function pullBuild() {
      fetch(PREFIX + '/api/build', { headers: { accept: 'application/json' } })
        .then((r) => r.json())
        .then((d) => {
          if (!d || !d.ok) return;
          const next = d.stamp || '';
          if (next !== serverStamp) { serverStamp = next; refreshBar(); }
          pokeFrames();
        })
        .catch(() => { /* 下一轮再试 */ });
    }

    function reloadFrames() {
      frameStamps = { dashboard: '', practice: '' };
      autoReloadStamp = '';
      try { if (dashFrame) dashFrame.src = PREFIX + '/'; } catch { /* 忽略 */ }
      const slug = currentSlug || readLastProblem();
      if (slug && pmFrame) { try { pmFrame.src = '/p/' + slug; } catch { /* 忽略 */ } }
      setTimeout(pullBuild, 600);
    }

    function ensureStage() {
      if (!dashFrame) {
        dashFrame = makeFrame(PREFIX + '/', 'dashboard', () => {});
        dashFrame.style.display = view === 'dash' ? 'block' : 'none';
        dbg('frame-create', { title: 'dashboard' });
      }
      if (!stageEl || !stageEl.isConnected) {
        stageEl = document.createElement('div');
        stageEl.setAttribute('data-lc-stage', '');
        stageEl.style.cssText = 'position:fixed;z-index:1;overflow:hidden;background:#fff;display:none;';
        // 舞台若被外力移除，两个 iframe 都要重新挂回来（它们自己不会被销毁）
        if (dashFrame) stageEl.appendChild(dashFrame);
        if (pmFrame) stageEl.appendChild(pmFrame);
        document.body.appendChild(stageEl);
        dbg('stage-create', {});
      }
      return stageEl;
    }

    function syncStage(box) {
      const st = ensureStage();
      if (!box || !box.isConnected) { st.style.display = 'none'; stageVisible = false; return; }
      const r = box.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) { st.style.display = 'none'; stageVisible = false; return; }
      st.style.left = r.left + 'px';
      st.style.top = r.top + 'px';
      st.style.width = r.width + 'px';
      st.style.height = r.height + 'px';
      if (!stageVisible) {
        stageVisible = true;
        st.style.display = 'block';
        dbg('stage-show', { w: Math.round(r.width), h: Math.round(r.height) });
        [dashFrame, pmFrame].forEach((f) => {
          if (!f) return;
          try { f.contentWindow.dispatchEvent(new f.contentWindow.Event('resize')); } catch { /* 忽略 */ }
        });
      }
    }

    /* 仪表盘是无状态的，发现「页面资源比服务器旧」就直接自动刷一次，
       用户不用去点「有更新 · 刷新」（这才是之前「明明改了却看不到」的根因）。
       一次服务器指纹只自动刷一次，避免死循环；做题页绝不自动刷（会丢正在写的代码）。 */
    let autoReloadStamp = '';

    function autoReloadDash() {
      if (!serverStamp || !frameStamps.dashboard) return;
      if (frameStamps.dashboard === serverStamp) { autoReloadStamp = ''; return; }
      if (autoReloadStamp === serverStamp) return;
      autoReloadStamp = serverStamp;
      dbg('frame-auto-reload', { stamp: serverStamp, had: frameStamps.dashboard });
      try { dashFrame.contentWindow.location.replace(PREFIX + '/?t=' + Date.now()); } catch { /* 忽略 */ }
    }

    function onMessage(ev) {
      const d = ev.data;
      if (!d || typeof d !== 'object') return;
      if (d.t === 'lc-dash') { showDash(); dbg('msg-dash', {}); return; }
      if (d.t === 'lc-built') {
        const stamp = typeof d.stamp === 'string' ? d.stamp : '';
        try {
          if (dashFrame && ev.source === dashFrame.contentWindow) frameStamps.dashboard = stamp;
          else if (pmFrame && ev.source === pmFrame.contentWindow) frameStamps.practice = stamp;
        } catch { /* 忽略 */ }
        autoReloadDash();
        refreshBar();
        return;
      }
      if (d.t === 'lc-open' && typeof d.slug === 'string') { showProblem(d.slug); dbg('msg-open', { slug: d.slug }); return; }
    }

    // ---- 工具条 ----
    // 从做题页 iframe 里读出当前题号 / 题目名 / 难度，展示在「继续做题」右侧。
    let problemMeta = { num: '', title: '', diff: '' };

    function syncProblemMeta() {
      let next = null;
      try {
        const d = pmFrame && pmFrame.contentWindow && pmFrame.contentWindow.document;
        if (d) {
          const t = ((d.querySelector('#problem-title') || {}).textContent || '').trim();
          const diff = ((d.querySelector('#difficulty-badge') || {}).textContent || '').trim();
          const m = /^(\d+)\s*[.、]\s*(.+)$/.exec(t);
          next = {
            num: m ? m[1] : '',
            title: (m ? m[2] : t).slice(0, 80),
            diff,
          };
        }
      } catch { /* iframe 还没就绪 */ }
      if (!next) return;
      const changed = next.num !== problemMeta.num || next.title !== problemMeta.title || next.diff !== problemMeta.diff;
      const slug = livePracticeSlug() || currentSlug || readLastProblem();
      if (changed) {
        // 顺手把中文题名按 slug 落到 localStorage，供面板重载后的第一帧显示
        if (next.title) saveCachedMeta(slug, next);
        problemMeta = next;
        refreshBar();
      } else if (next.title && !readCachedMeta(slug)) {
        saveCachedMeta(slug, next);
      }
    }

    /* 工具条与弹窗自带两套配色（--lc-*），由根节点的 data-lc-dark 切换：
       这样宿主切深色时工具条不会仍然是一块白底。 */
    const BAR_CSS = `
[data-lc-bar]{--lc-bg:#ffffff;--lc-bg2:#f7f8fa;--lc-bg3:#eef4ff;--lc-border:#e6e8eb;--lc-border2:#d5d9de;--lc-txt:#344054;--lc-txt2:#667085;--lc-txt3:#98a2b3;--lc-brand:#3b6ef6;--lc-idle:#98a2b3;--lc-green:#12b76a;--lc-warn:#f79009;--lc-red:#f04438;--lc-card:#ffffff;--lc-veil:rgba(15,17,21,.42);--lc-green-text:#0a7d4f;--lc-warn-text:#8a5200;}
[data-lc-bar][data-lc-dark="1"]{--lc-bg:#16181d;--lc-bg2:#1c1f26;--lc-bg3:#1f2531;--lc-border:#262a31;--lc-border2:#33383f;--lc-txt:#e8eaed;--lc-txt2:#9ba3ae;--lc-txt3:#6b7280;--lc-brand:#6f9bff;--lc-idle:#6b7280;--lc-green:#3ddc97;--lc-warn:#fdb022;--lc-red:#f97066;--lc-card:#16181d;--lc-veil:rgba(6,8,11,.58);--lc-green-text:#3ddc97;--lc-warn-text:#fdb022;}
[data-lc-bar]{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--lc-border);background:var(--lc-bg);flex:0 0 auto;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI","Microsoft YaHei",system-ui,sans-serif;}
[data-lc-bar] .lc-btn{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 11px;border-radius:8px;border:1px solid var(--lc-border2);background:var(--lc-bg);color:var(--lc-txt);font:500 12.5px/1 inherit;cursor:pointer;white-space:nowrap;transition:none;}
[data-lc-bar] .lc-btn svg{width:13px;height:13px;flex:0 0 auto;opacity:.85;}
[data-lc-bar] .lc-btn:hover:not(:disabled){background:var(--lc-bg2);border-color:var(--lc-border2);}
[data-lc-bar] .lc-btn:focus-visible{outline:2px solid var(--lc-brand);outline-offset:1px;}
[data-lc-bar] .lc-btn:disabled{opacity:.42;cursor:default;}
[data-lc-bar] .lc-btn.is-primary{border-color:var(--lc-brand);background:var(--lc-brand);color:#ffffff;font-weight:600;}
[data-lc-bar] .lc-btn.is-primary svg{opacity:1;}
[data-lc-bar] .lc-btn.is-primary:hover:not(:disabled){filter:brightness(.94);color:#ffffff;}
[data-lc-bar] .lc-btn.is-active{border-color:var(--lc-brand);background:var(--lc-bg3);color:var(--lc-brand);}
[data-lc-bar] .lc-btn.is-danger{border-color:color-mix(in srgb,var(--lc-red) 42%,transparent);color:var(--lc-red);background:transparent;}
[data-lc-bar] .lc-btn.is-danger:hover:not(:disabled){background:color-mix(in srgb,var(--lc-red) 10%,transparent);border-color:var(--lc-red);}
[data-lc-bar] .lc-chip{display:inline-flex;align-items:center;gap:7px;min-width:0;flex:0 1 auto;height:28px;padding:0 11px;border-radius:8px;border:1px solid transparent;background:var(--lc-bg2);color:var(--lc-txt2);font:500 12.5px/1 inherit;overflow:hidden;transition:opacity .15s;}
[data-lc-bar] .lc-chip.is-muted{opacity:.6;}
[data-lc-bar] .lc-chip .lc-num{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-weight:600;font-size:11.5px;color:var(--lc-brand);font-variant-numeric:tabular-nums;}
[data-lc-bar] .lc-chip .lc-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:clamp(140px,32vw,460px);color:var(--lc-txt);}
[data-lc-bar] .lc-chip .lc-dot{width:6px;height:6px;border-radius:50%;background:var(--lc-idle);flex:0 0 auto;}
[data-lc-bar] .lc-chip .lc-dot.is-easy{background:var(--lc-green);}
[data-lc-bar] .lc-chip .lc-dot.is-medium{background:var(--lc-warn);}
[data-lc-bar] .lc-chip .lc-dot.is-hard{background:var(--lc-red);}
[data-lc-bar] .lc-chip .lc-diff{font-size:11px;color:var(--lc-txt3);}
[data-lc-bar] .lc-spacer{flex:1 1 auto;}
[data-lc-bar] .lc-user{display:inline-flex;align-items:center;height:24px;padding:0 8px;border-radius:6px;background:color-mix(in srgb,var(--lc-green) 14%,transparent);color:var(--lc-green);font:600 11.5px/1 inherit;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
[data-lc-bar] .lc-sel{height:28px;padding:0 6px;max-width:112px;border-radius:8px;border:1px solid var(--lc-border2);background:var(--lc-bg);color:var(--lc-txt);font:500 12.5px/1 inherit;cursor:pointer;}
[data-lc-bar] .lc-sel:hover{border-color:var(--lc-border2);}
[data-lc-bar] .lc-btn.lc-icon{width:28px;padding:0;justify-content:center;}
[data-lc-bar] .lc-emoji{font-size:13px;line-height:1;}
[data-lc-bar]:has(.lc-modal){overflow:visible;}
[data-lc-bar] .lc-modal{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--lc-veil);}
[data-lc-bar] .lc-modal-card{width:min(520px,100%);max-height:calc(100vh - 96px);display:flex;flex-direction:column;border-radius:12px;border:1px solid var(--lc-border);background:var(--lc-card);color:var(--lc-txt);box-shadow:0 18px 48px rgba(16,24,40,.22);overflow:hidden;}
[data-lc-bar] .lc-modal-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 16px 10px;}
[data-lc-bar] .lc-modal-head h3{margin:0;font:600 14px/1.4 inherit;}
[data-lc-bar] .lc-modal-x{width:26px;height:26px;border:0;border-radius:7px;background:transparent;color:var(--lc-txt2);font-size:18px;line-height:1;cursor:pointer;}
[data-lc-bar] .lc-modal-x:hover{background:var(--lc-bg2);}
[data-lc-bar] .lc-modal-body{padding:0 16px 4px;overflow:auto;}
[data-lc-bar] .lc-status{padding:9px 11px;border-radius:8px;background:var(--lc-bg2);border:1px solid var(--lc-border);font-size:12.5px;color:var(--lc-txt2);}
[data-lc-bar] .lc-status.is-ok{background:color-mix(in srgb,var(--lc-green) 12%,transparent);border-color:color-mix(in srgb,var(--lc-green) 34%,transparent);color:var(--lc-green-text);}
[data-lc-bar] .lc-status.is-warn{background:color-mix(in srgb,var(--lc-warn) 14%,transparent);border-color:color-mix(in srgb,var(--lc-warn) 36%,transparent);color:var(--lc-warn-text);}
[data-lc-bar] .lc-link{margin-top:10px;padding:0;border:0;background:transparent;color:var(--lc-brand);font:500 12.5px/1.6 inherit;cursor:pointer;text-align:left;}
[data-lc-bar] .lc-link:hover{text-decoration:underline;}
[data-lc-bar] .lc-form{margin-top:8px;display:flex;flex-direction:column;gap:8px;}
[data-lc-bar] .lc-hint{margin:0;font-size:11.5px;line-height:1.7;color:var(--lc-txt2);}
[data-lc-bar] .lc-textarea{width:100%;box-sizing:border-box;resize:vertical;padding:8px 10px;border-radius:8px;border:1px solid var(--lc-border2);background:var(--lc-bg);color:inherit;font:400 12px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;}
[data-lc-bar] .lc-textarea:focus{outline:none;border-color:var(--lc-brand);}
[data-lc-bar] .lc-form-row{display:flex;gap:8px;}
[data-lc-bar] .lc-act-row{display:flex;gap:8px;align-items:stretch;}
[data-lc-bar] .lc-act-row > .lc-act{flex:1 1 0;min-width:0;}
[data-lc-bar] .lc-msg{font-size:12px;line-height:1.6;color:var(--lc-txt2);}

/* ---- 账号浮层：贴在工具条右上角，宽度 320，浅阴影，点击浮层外关闭 ---- */
[data-lc-bar] .lc-pop-layer{position:fixed;inset:0;z-index:70;background:transparent;}
[data-lc-bar] .lc-pop{position:absolute;top:46px;right:10px;width:322px;max-width:calc(100% - 20px);
  max-height:calc(100vh - 64px);overflow:auto;display:flex;flex-direction:column;gap:9px;padding:12px;
  border-radius:12px;border:1px solid var(--lc-border);background:var(--lc-card);color:var(--lc-txt);
  box-shadow:0 14px 36px rgba(16,24,40,.16),0 2px 6px rgba(16,24,40,.06);}
[data-lc-bar][data-lc-dark="1"] .lc-pop{box-shadow:0 18px 44px rgba(0,0,0,.5),0 2px 8px rgba(0,0,0,.35);}
[data-lc-bar] .lc-pop-head{display:flex;align-items:center;gap:10px;}
[data-lc-bar] .lc-pop-ava{width:32px;height:32px;flex:0 0 auto;border-radius:50%;background:var(--lc-bg2);
  color:var(--lc-txt3);display:flex;align-items:center;justify-content:center;font:600 13px/1 inherit;}
[data-lc-bar] .lc-pop-ava.is-on{background:color-mix(in srgb,var(--lc-green) 16%,transparent);color:var(--lc-green-text);}
[data-lc-bar] .lc-pop-id{min-width:0;flex:1 1 auto;}
[data-lc-bar] .lc-pop-name{font:600 13px/1.35 inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
[data-lc-bar] .lc-pop-sub{margin-top:2px;font:400 11.5px/1.45 inherit;color:var(--lc-txt2);
  overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;}
[data-lc-bar] .lc-pop-x{width:24px;height:24px;flex:0 0 auto;border:0;border-radius:6px;background:transparent;
  color:var(--lc-txt3);font:400 16px/1 inherit;cursor:pointer;}
[data-lc-bar] .lc-pop-x:hover{background:var(--lc-bg2);color:var(--lc-txt);}
[data-lc-bar] .lc-pop-tip{margin:0;font:400 11.5px/1.6 inherit;color:var(--lc-txt2);}
[data-lc-bar] .lc-pop-sep{height:1px;margin:1px 0;background:var(--lc-border);}
[data-lc-bar] .lc-pop-msg{font:400 11.5px/1.6 inherit;color:var(--lc-txt2);}
[data-lc-bar] .lc-pop-msg.is-err{color:var(--lc-red);}
[data-lc-bar] .lc-pop-foot{display:flex;justify-content:flex-end;margin-top:-2px;}
[data-lc-bar] .lc-pop-link{padding:2px 0;border:0;background:transparent;color:var(--lc-txt3);
  font:400 11.5px/1.5 inherit;cursor:pointer;}
[data-lc-bar] .lc-pop-link:hover{color:var(--lc-brand);text-decoration:underline;}
[data-lc-bar] .lc-act{display:flex;align-items:center;justify-content:center;gap:7px;width:100%;height:32px;
  padding:0 12px;border-radius:8px;border:1px solid var(--lc-border2);background:var(--lc-bg);
  color:var(--lc-txt);font:500 12.5px/1 inherit;cursor:pointer;white-space:nowrap;}
[data-lc-bar] .lc-act svg{width:14px;height:14px;flex:0 0 auto;opacity:.9;}
[data-lc-bar] .lc-act:hover:not(:disabled){background:var(--lc-bg2);}
[data-lc-bar] .lc-act:focus-visible{outline:2px solid var(--lc-brand);outline-offset:1px;}
[data-lc-bar] .lc-act:disabled{opacity:.55;cursor:default;}
[data-lc-bar] .lc-act.is-main{border-color:transparent;background:var(--lc-brand);color:#ffffff;font-weight:600;}
[data-lc-bar] .lc-act.is-main:hover:not(:disabled){filter:brightness(.95);background:var(--lc-brand);}
[data-lc-bar] .lc-act.is-ghost{border-color:transparent;background:var(--lc-bg2);color:var(--lc-txt2);}
[data-lc-bar] .lc-act.is-ghost:hover:not(:disabled){background:var(--lc-bg3);color:var(--lc-brand);}
[data-lc-bar] .lc-act.is-danger{border-color:transparent;background:transparent;color:var(--lc-red);}
[data-lc-bar] .lc-act.is-danger:hover:not(:disabled){background:color-mix(in srgb,var(--lc-red) 10%,transparent);}
[data-lc-bar] .lc-modal-foot{display:flex;justify-content:flex-end;gap:8px;padding:12px 16px 14px;}
`;

    function ensureBarStyles() {
      if (document.getElementById('lc-bar-style')) return;
      const s = document.createElement('style');
      s.id = 'lc-bar-style';
      s.textContent = BAR_CSS;
      document.head.appendChild(s);
    }

    const ICON_GRID = h('svg', { width: 13, height: 13, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('rect', { x: 3.2, y: 3.2, width: 7, height: 7, rx: 1.6 }),
      h('rect', { x: 13.8, y: 3.2, width: 7, height: 7, rx: 1.6 }),
      h('rect', { x: 3.2, y: 13.8, width: 7, height: 7, rx: 1.6 }),
      h('rect', { x: 13.8, y: 13.8, width: 7, height: 7, rx: 1.6 }));
    const ICON_PLAY = h('svg', { width: 13, height: 13, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M7 4.6v14.8l12-7.4z' }));
    const ICON_SYNC = h('svg', { width: 13, height: 13, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M20.5 12a8.5 8.5 0 1 1-2.48-6' }),
      h('path', { d: 'M20.5 4.2v5.2h-5.2' }));

    /* 登录（箭头进入框内） */
    const ICON_LOGIN = h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M14.5 3.5h3.8a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2h-3.8' }),
      h('path', { d: 'M10 16.5 14.5 12 10 7.5' }),
      h('path', { d: 'M14.2 12H4' }));

    const DIFF_CLASS = { 简单: 'is-easy', 中等: 'is-medium', 困难: 'is-hard', Easy: 'is-easy', Medium: 'is-medium', Hard: 'is-hard' };

    /* ---- 仪表盘控件（账号 / 年份 / 同步 / 主题 / 设置）----
       实际实现在仪表盘 iframe 里（window.__lcDash），这里只做展示与转发，
       这样「仪表盘单独打开」和「嵌在面板里」共用同一份逻辑。 */
    function dashApi() {
      try {
        const w = dashFrame && dashFrame.contentWindow;
        return (w && w.__lcDash) || null;
      } catch { return null; }
    }

    let barPull = () => {};   // 由 useDashState 挂上：操作仪表盘后立刻补拉一次快照，别等轮询

    function dashAct(name, arg) {
      const api = dashApi();
      if (!api || typeof api.act !== 'function') return false;
      let ok = false;
      try { ok = api.act(name, arg); } catch { ok = false; }
      setTimeout(() => { try { barPull(); } catch (e) { /* ignore */ } }, 120);
      setTimeout(() => { try { barPull(); } catch (e) { /* ignore */ } }, 700);
      return ok;
    }

    /* 工具条深浅：点一下立刻换（乐观更新），不等仪表盘轮询；
       仪表盘快照追上来、或别处改了 localStorage / DSH 主题，就以真实值为准。
       注意：storage 事件里**不能**直接清覆盖 —— 那一刻快照可能还是旧值，
       清了就会先闪回旧配色再变新配色。这里只补拉快照，由下面的 effect 在
       「快照与新配色一致」时清掉覆盖，画面始终只有一次变化。 */
    let themeOverrideAt = 0;
    function useBarDark(dash) {
      const [, bump] = React.useReducer((x) => x + 1, 0);
      React.useEffect(() => {
        const onStorage = (ev) => {
          if (ev.key && ev.key !== 'lc-theme-v2' && ev.key !== 'lc-theme') return;
          try { barPull(); } catch (e) { /* ignore */ }
          setTimeout(() => { try { barPull(); } catch (e) { /* ignore */ } }, 60);
        };
        window.addEventListener('storage', onStorage);
        const obs = new MutationObserver(() => bump());
        try { obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-ds-theme-source', 'data-theme'] }); } catch (e) { /* ignore */ }
        try { obs.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] }); } catch (e) { /* ignore */ }
        return () => { window.removeEventListener('storage', onStorage); obs.disconnect(); };
      }, []);
      const snapTheme = (dash && dash.theme) || '';
      React.useEffect(() => {
        if (themeOverride === null || !snapTheme) return;
        const snapDark = snapTheme === 'dark';
        if (snapDark === themeOverride) { themeOverride = null; return; }
        // 快照和本地意图相反：可能是别处改了主题，1.5s 后以快照为准（避免一直停留在错的状态）
        if (Date.now() - themeOverrideAt > 1500) themeOverride = null;
      }, [snapTheme]);
      const dark = themeOverride !== null ? themeOverride : (snapTheme ? snapTheme === 'dark' : isDarkNow());
      const toggle = () => { themeOverride = !dark; themeOverrideAt = Date.now(); bump(); dashAct('theme'); };
      return [dark, toggle];
    }

    function useDashState() {
      const [snap, setSnap] = React.useState(null);
      React.useEffect(() => {
        let alive = true;
        let lastRaw = '';
        const pull = () => {
          if (!alive) return;
          const api = dashApi();
          if (!api || typeof api.state !== 'function') return;
          let next = null;
          try { next = api.state(); } catch { return; }
          if (!next) return;
          let raw = '';
          try { raw = JSON.stringify(next); } catch { raw = ''; }
          if (raw && raw !== lastRaw) { lastRaw = raw; setSnap(next); }
        };
        pull();
        barPull = pull;
        const timer = setInterval(pull, 500);
        const onState = (ev) => { const d = ev.data; if (d && d.t === 'lc-dash') pull(); };
        window.addEventListener('message', onState);
        return () => { alive = false; clearInterval(timer); window.removeEventListener('message', onState); };
      }, []);
      return snap;
    }

    /* 账号设置：面板内原地弹窗（不切视图、不动 iframe）。
       直接调插件的 /api/auth/status 与 /api/cookie，与仪表盘里那份逻辑等价。 */
    function SettingsDialog({ onClose }) {
      const [status, setStatus] = React.useState({ state: 'loading' });
      const [formOpen, setFormOpen] = React.useState(false);
      const [cookie, setCookie] = React.useState('');
      const [msg, setMsg] = React.useState('');
      const [saving, setSaving] = React.useState(false);
      const [autoState, setAutoState] = React.useState({ state: 'idle', message: '' });
      const [loggingOut, setLoggingOut] = React.useState(false);
      const pollRef = React.useRef(null);

      /* 浮层贴着工具条右下角：按工具条实际位置算 top，避免 DSH 顶部栏高度不同导致压住按钮 */
      const [pos, setPos] = React.useState({ top: 46, right: 10 });
      React.useLayoutEffect(() => {
        const bar = document.querySelector('[data-lc-bar]');
        if (!bar) return;
        const r = bar.getBoundingClientRect();
        if (r && r.bottom > 0) setPos({ top: Math.round(r.bottom + 6), right: 10 });
      }, []);

      const stopPolling = React.useCallback((cancel) => {
        if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
        if (cancel) {
          fetch('/leetcode/api/login/browser/cancel', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
          }).catch(() => {});
        }
      }, []);

      React.useEffect(() => () => stopPolling(true), [stopPolling]);

      /* 自动获取：插件开一个独立配置的登录窗，用户在窗口里登录后由 Host 通过 CDP 读 Cookie */
      const autoLogin = () => {
        setMsg('');
        setAutoState({ state: 'starting', message: '正在打开登录窗口…' });
        fetch('/leetcode/api/login/browser/start', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        }).then((r) => r.json()).then((d) => {
          if (!d || !d.ok) {
            setAutoState({ state: 'error', message: (d && d.error) || '无法打开登录窗口' });
            return;
          }
          stopPolling(false);
          pollRef.current = setInterval(() => {
            fetch('/leetcode/api/login/browser/poll', { headers: { accept: 'application/json' } })
              .then((r) => r.json())
              .then((s) => {
                if (!s) return;
                if (s.state === 'ok') {
                  stopPolling(false);
                  setAutoState({ state: 'ok', message: '' });
                  setStatus({ state: 'signed_in', username: s.username || '' });
                  setFormOpen(false);
                  setMsg('已登录，账号：' + (s.username || ''));
                  try { if (dashFrame && dashFrame.contentWindow) dashFrame.contentWindow.location.reload(); } catch (e) { /* 忽略 */ }
                } else if (s.state === 'error') {
                  stopPolling(false);
                  setAutoState({ state: 'error', message: s.message || '登录失败' });
                } else {
                  setAutoState({ state: s.state, message: s.message || '' });
                }
              })
              .catch(() => { /* 下一轮再试 */ });
          }, 1200);
        }).catch((e) => setAutoState({ state: 'error', message: '无法打开登录窗口：' + (e && e.message ? e.message : e) }));
      };

      const loadStatus = React.useCallback(() => {
        fetch('/leetcode/api/auth/status', { headers: { accept: 'application/json' } })
          .then((r) => r.json())
          .then((d) => setStatus(d && d.state ? d : { state: 'unknown' }))
          .catch(() => setStatus({ state: 'unknown' }));
      }, []);

      React.useEffect(() => { loadStatus(); }, [loadStatus]);
      React.useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') onClose(); };
        document.addEventListener('keydown', onKey, true);
        return () => document.removeEventListener('keydown', onKey, true);
      }, [onClose]);

      const stateText = () => {
        if (status.state === 'loading') return '读取中…';
        if (status.state === 'signed_in') return '已登录：' + (status.username || '（未知账号）');
        if (status.state === 'expired') return '登录已过期，请重新连接账号';
        if (status.state === 'signed_out') return '尚未登录力扣账号';
        return '无法确认登录状态（网络或力扣接口异常）';
      };
      const okCls = status.state === 'signed_in' ? ' is-ok' : status.state === 'expired' ? ' is-warn' : '';

      const save = () => {
        const v = cookie.trim();
        if (!v) { setMsg('请先粘贴 Cookie'); return; }
        setSaving(true);
        setMsg('');
        fetch('/leetcode/api/cookie', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ cookie: v }),
        }).then((r) => r.json()).then((d) => {
          if (d && d.ok) {
            setStatus({ state: 'signed_in', username: d.username || '' });
            setCookie('');
            setFormOpen(false);
            setMsg('已保存，账号：' + (d.username || ''));
            /* 仪表盘那份也有自己的登录态：让它重新拉一次，避免工具条上的账号名还是旧的 */
            try { if (dashFrame && dashFrame.contentWindow) dashFrame.contentWindow.location.reload(); } catch (e) {}
          } else {
            setMsg((d && d.error) || '保存失败');
          }
        }).catch((e) => setMsg('保存失败：' + (e && e.message ? e.message : e)))
          .finally(() => setSaving(false));
      };

      /* 退出 / 切换账号：只清本机保存的 Cookie，已同步的做题记录保留 */
      const doLogout = (thenSwitch) => {
        const tip = thenSwitch
          ? '切换账号？当前账号会退出登录（已同步的做题记录保留），然后打开登录窗口。'
          : '退出登录？本机保存的 Cookie 会被清除，已同步的做题记录保留。';
        if (!window.confirm(tip)) return;
        setLoggingOut(true);
        setMsg('');
        fetch('/leetcode/api/logout', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        }).then((r) => r.json()).then((d) => {
          if (!d || !d.ok) { setMsg('退出失败'); return; }
          setStatus({ state: 'signed_out', username: '' });
          setAutoState({ state: 'idle', message: '' });
          try { if (dashFrame && dashFrame.contentWindow) dashFrame.contentWindow.location.reload(); } catch (e) { /* 忽略 */ }
          if (thenSwitch) {
            setFormOpen(false);
            autoLogin();
          } else {
            setFormOpen(false);
            setMsg('已退出登录，本机不再保存 Cookie');
          }
        }).catch((e) => setMsg('退出失败：' + (e && e.message ? e.message : e)))
          .finally(() => setLoggingOut(false));
      };

      const busyAuto = autoState.state === 'starting' || autoState.state === 'waiting';
      const signedIn = status.state === 'signed_in';
      const initial = signedIn && status.username ? status.username.trim().slice(0, 1).toUpperCase() : '?';

      /* 账号面板：贴在工具条右上角「账号设置」按钮下方的浮层（不是居中大弹窗） */
      return h('div', { className: 'lc-pop-layer', onClick: onClose },
        h('div', {
          className: 'lc-pop', role: 'dialog', 'aria-label': '力扣账号',
          style: { top: pos.top + 'px', right: pos.right + 'px' },
          onClick: (e) => e.stopPropagation(),
        },
          h('div', { className: 'lc-pop-head' },
            h('span', { className: 'lc-pop-ava' + (signedIn ? ' is-on' : '') }, initial),
            h('div', { className: 'lc-pop-id' },
              h('div', { className: 'lc-pop-name', title: signedIn ? (status.username || '') : '' }, signedIn ? (status.username || '已登录') : '力扣账号'),
              h('div', { className: 'lc-pop-sub' }, stateText())),
            h('button', { type: 'button', className: 'lc-pop-x', title: '关闭', onClick: onClose }, '×')),
          h('button', { type: 'button', className: 'lc-act is-main', disabled: busyAuto, onClick: autoLogin },
            ICON_LOGIN, h('span', null, busyAuto ? '等待登录…' : (signedIn ? '刷新登录状态' : '自动获取登录状态'))),
          busyAuto ? h('p', { className: 'lc-pop-tip' }, '登录窗口已打开：在里面登录 leetcode.cn 就会自动完成，关掉窗口即取消。') : null,
          autoState.state === 'error' && autoState.message ? h('div', { className: 'lc-pop-msg is-err' }, autoState.message) : null,
          formOpen ? h('div', { className: 'lc-form' },
            h('p', { className: 'lc-hint' }, '在浏览器登录 leetcode.cn → F12 → Network → 任选一个请求 → 复制 Cookie 请求头，粘贴到下面。'),
            h('textarea', {
              className: 'lc-textarea', rows: 4, spellCheck: false,
              placeholder: '粘贴完整 Cookie（含 LEETCODE_SESSION=…）',
              value: cookie,
              onChange: (e) => setCookie(e.target.value),
            }),
            h('div', { className: 'lc-form-row' },
              h('button', { type: 'button', className: 'lc-act is-main', disabled: saving, onClick: save },
                saving ? '验证中…' : '验证并保存'),
              h('button', { type: 'button', className: 'lc-act is-ghost', onClick: () => { setCookie(''); setMsg(''); } }, '清空'))) : null,
          signedIn ? h('div', { className: 'lc-pop-sep' }) : null,
          signedIn ? h('div', { className: 'lc-act-row' },
            h('button', { type: 'button', className: 'lc-act is-ghost', disabled: loggingOut, onClick: () => doLogout(true) }, '切换账号'),
            h('button', {
              type: 'button', className: 'lc-act is-danger', disabled: loggingOut,
              onClick: () => doLogout(false),
            }, loggingOut ? '正在退出…' : '退出登录')) : null,
          msg ? h('div', { className: 'lc-pop-msg' }, msg) : null,
          h('div', { className: 'lc-pop-foot' },
            h('button', {
              type: 'button', className: 'lc-pop-link',
              onClick: () => { setFormOpen((v) => !v); setMsg(''); },
            }, formOpen ? '收起粘贴框' : '手动粘贴 Cookie'))));
    }

    function Toolbar() {
      const [, force] = React.useReducer((x) => x + 1, 0);
      const [settingsOpen, setSettingsOpen] = React.useState(false);
      React.useEffect(() => {
        ensureBarStyles();
        barRefresh = force;
        syncProblemMeta();
        pullBuild();
        const timer = setInterval(pullBuild, 8000);
        return () => { clearInterval(timer); barRefresh = () => {}; };
      }, []);
      const dash = useDashState();
      const last = currentSlug || readLastProblem();
      const hasProblem = !!last;
      // 面板重载后 iframe 还没加载完，problemMeta 是空的；此时用上次缓存的中文题名顶上，
      // 而不是退化成 slug（英文目录名）
      const cachedMeta = problemMeta.title ? null : readCachedMeta(last);
      const meta = problemMeta.title ? problemMeta : (cachedMeta || { num: '', title: '', diff: '' });
      const title = meta.title || (hasProblem ? last : '');
      const chipCls = 'lc-chip' + (view === 'problem' ? '' : ' is-muted');
      const btn = (opts) => h('button', {
        type: 'button',
        className: 'lc-btn' + (opts.primary ? ' is-primary' : '') + (opts.active ? ' is-active' : '') + (opts.iconOnly ? ' lc-icon' : ''),
        disabled: !!opts.disabled,
        title: opts.title || opts.label,
        onClick: opts.onClick,
      }, opts.icon || null, opts.iconOnly ? null : h('span', null, opts.label));

      const years = (dash && dash.years) || [];
      const [dark, toggleDark] = useBarDark(dash);
      const syncing = !!(dash && dash.syncing);
      const dashControls = dash ? [
        dash.user ? h('span', { key: 'user', className: 'lc-user', title: '当前力扣账号' }, dash.user) : null,
        years.length ? h('select', {
          key: 'year', className: 'lc-sel', value: dash.year, title: '统计年份',
          onChange: (e) => dashAct('year', e.target.value),
        }, years.map((y) => h('option', { key: y.v, value: y.v }, y.t))) : null,
        h('button', {
          key: 'addplan', type: 'button', className: 'lc-btn', title: '添加题单（名称或链接 slug）',
          onClick: () => openAddPlan(),
        }, h('span', null, '＋ 题单')),
        h('button', {
          key: 'sync', type: 'button', className: 'lc-btn is-primary', disabled: syncing,
          title: syncing ? '正在同步…' : '从力扣同步提交记录',
          onClick: () => dashAct('sync'),
        }, ICON_SYNC, h('span', null, syncing ? '同步中…' : '同步数据')),
        h('button', {
          key: 'theme', type: 'button', className: 'lc-btn lc-icon',
          title: dark ? '切换到日间模式' : '切换到夜间模式',
          onClick: () => toggleDark(),
        }, h('span', { className: 'lc-emoji' }, dark ? '☀️' : '🌙')),
        h('button', {
          key: 'settings', type: 'button', className: 'lc-btn', title: '管理力扣登录',
          onClick: () => setSettingsOpen(true),
        }, h('span', null, (dash && dash.authLabel) || '账号设置')),
      ] : null;

      return h('div', { 'data-lc-bar': '', 'data-lc-dark': dark ? '1' : undefined },
        btn({ label: '仪表盘', icon: ICON_GRID, active: view === 'dash', onClick: () => showDash() }),
        btn({
          label: '继续做题', icon: ICON_PLAY, primary: true, disabled: !hasProblem,
          title: hasProblem ? '回到这道题（代码与状态都还在）' : '还没有做题记录',
          onClick: () => { if (last) showProblem(last); },
        }),
        h('span', { className: chipCls, title: title || '还没有选题目' },
          h('i', { className: 'lc-dot ' + (DIFF_CLASS[meta.diff] || '') }),
          meta.num ? h('span', { className: 'lc-num' }, meta.num) : null,
          h('span', { className: 'lc-title' }, title || '还没选题目'),
          meta.diff ? h('span', { className: 'lc-diff' }, meta.diff) : null),
        staleBuild() ? btn({
          label: '有更新 · 刷新', title: '前端文件已更新，点一下重新加载面板页面',
          onClick: () => reloadFrames(),
        }) : null,
        h('span', { className: 'lc-spacer' }),
        dashControls,
        settingsOpen ? h(SettingsDialog, { key: 'settings-modal', onClose: () => setSettingsOpen(false) }) : null);
    }

    function Panel() {
      const boxRef = React.useRef(null);
      React.useLayoutEffect(() => {
        const st = ensureStage();
        const box = boxRef.current;
        window.addEventListener('message', onMessage);
        // 恢复上次切出去时的视图：在仪表盘就回仪表盘，在做题就回那道题
        if (view === 'problem') {
          const slug = currentSlug || readLastProblem();
          if (slug) showProblem(slug); else showDash();
        } else {
          showDash();
        }
        syncStage(box);
        let raf = 0;
        let alive = true;
        let tick = 0;
        const loop = () => {
          if (!alive) return;
          syncStage(box);
          // 每 12 帧同步一次题号/题目名（切题走 replaceState，不触发 load）
          if (++tick % 12 === 0) syncProblemMeta();
          raf = requestAnimationFrame(loop);
        };
        raf = requestAnimationFrame(loop);
        dbg('panel-mount', { restored: view + ':' + currentSlug });
        const onWin = () => syncStage(box);
        window.addEventListener('resize', onWin);
        return () => {
          alive = false;
          cancelAnimationFrame(raf);
          window.removeEventListener('resize', onWin);
          window.removeEventListener('message', onMessage);
          st.style.display = 'none';
          stageVisible = false;
          dbg('panel-unmount', {});
        };
      }, []);
      return h('div', {
        id: 'lc-app',
        style: { height: '100%', width: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' },
      },
        h(Toolbar),
        h('div', {
          ref: boxRef,
          style: { flex: '1 1 auto', minHeight: 0, width: '100%', overflow: 'hidden', background: '#fff' },
        }));
    }

    class PanelBoundary extends React.Component {
      constructor(props) { super(props); this.state = { error: null }; }
      static getDerivedStateFromError(error) { return { error }; }
      componentDidCatch(error) { console.error('[dsh-deepleet]', error); }
      render() {
        if (this.state.error) {
          return h('div', { style: { padding: 24 } },
            h('h3', null, '深度刷题面板异常'),
            h('pre', null, String((this.state.error && this.state.error.message) || this.state.error)));
        }
        return this.props.children;
      }
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, 'zh', STRINGS.zh));
      ctx.effect(() => ctx.locale.register(NS, 'en', STRINGS.en));
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id: PANEL_ID, order: 6, locale: NS,
        label: () => tr('nav.label'),
      }, SidebarIcon));
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main', key: PANEL_ID, locale: NS,
      }, () => h(PanelBoundary, null, h(Panel))));
    }

    return { inject: ['slots', 'locale'], apply };
  },
});
