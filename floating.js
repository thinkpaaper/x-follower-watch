/* X 关注观测 / X Follower Watch - 页面右上角悬浮窗 (Shadow DOM 隔离注入)
 * 特性：
 * - 固定悬浮于 x.com / twitter.com 页面右上方，支持收起为胶囊与拖动位置（双击标题栏复位右上角）
 * - 自动适配 X 浅色 / 暗蓝(Dim) / 纯黑(Lights Out) 主题
 * - 支持中英文一键切换（自动跟随浏览器语言，并实时同步至弹窗与后台）
 */
(function () {
  if (window.top !== window) return;
  if (window.__XFW_FLOATING_INSTALLED__) return;
  window.__XFW_FLOATING_INSTALLED__ = true;

  const I18N = window.XFW_I18N;
  const TAB_KEYS = ['new_follower', 'unfollower', 'new_following', 'unfollowing', 'not_following_back'];

  let auth = null;
  let state = null;
  let settings = { autoScanMinutes: 0, floatingVisible: true, floatingCollapsed: false, language: 'auto' };
  let isScanning = false;
  let isCalibrating = false;
  let activeTab = 'new_follower';
  let searchQuery = '';
  let statusText = '';
  let statusKind = ''; // '' | 'error' | 'ok'

  let host = null;
  let shadow = null;
  let draggedPos = null; // { left, top }

  function curLang() {
    return I18N ? I18N.resolveLang(settings.language) : 'zh';
  }

  function tr(key, params) {
    return I18N ? I18N.t(curLang(), key, params) : key;
  }

  function relTime(ts) {
    return I18N ? I18N.relTime(ts, curLang()) : '-';
  }

  function fmtTime(ts) {
    return I18N ? I18N.fmtTime(ts, curLang()) : '-';
  }

  // 若是自动校准专用小窗，仅展示简洁提示条，避免与主页面悬浮面板混淆
  if (location.search.includes('xfw_cal=1')) {
    const showCalBanner = () => {
      if (document.getElementById('xfw-cal-banner')) return;
      const bar = document.createElement('div');
      bar.id = 'xfw-cal-banner';
      bar.style.cssText =
        'position:fixed;top:0;left:0;right:0;z-index:2147483647;background:#1d9bf0;color:#fff;' +
        'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;' +
        'font-size:13px;font-weight:600;text-align:center;padding:9px 12px;box-shadow:0 2px 10px rgba(0,0,0,0.25);';
      bar.textContent = tr('bgCalBanner');
      document.documentElement.appendChild(bar);
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', showCalBanner);
    } else {
      showCalBanner();
    }
    return;
  }

  /* ---------- 工具函数 ---------- */

  function sendMsg(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          if (chrome.runtime.lastError) {
            resolve(null);
          } else {
            resolve(resp || null);
          }
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  function detectXTheme() {
    try {
      const bg = getComputedStyle(document.body).backgroundColor || '';
      const m = bg.match(/\d+/g);
      if (m && m.length >= 3) {
        const r = Number(m[0]), g = Number(m[1]), b = Number(m[2]);
        if (r === 0 && g === 0 && b === 0) return 'dark';
        if (r < 40 && g < 50 && b < 65) return 'dim';
      }
    } catch (e) {}
    return 'light';
  }

  function applyTheme() {
    if (!shadow) return;
    const wrap = shadow.querySelector('.xfw-wrap');
    if (wrap) wrap.setAttribute('data-theme', detectXTheme());
  }

  function computeNotFollowingBack() {
    if (!state || !state.following) return [];
    const followers = state.followers || {};
    const followerHandles = new Set(
      Object.values(followers).map((u) => (u && u.handle ? u.handle.toLowerCase() : ''))
    );
    const rows = [];
    for (const [id, u] of Object.entries(state.following)) {
      const isMutual =
        Boolean(followers[id]) ||
        Boolean(u && u.handle && followerHandles.has(u.handle.toLowerCase()));
      if (!isMutual) {
        rows.push({
          type: 'not_following_back',
          user: u,
          at: u.firstSeen || state.lastScanAt || Date.now()
        });
      }
    }
    rows.sort((a, b) => b.at - a.at);
    return rows;
  }

  function formatScanDone(msg) {
    const t = msg.totals || { followers: 0, following: 0, mutual: 0, notFollowingBack: 0 };
    const sec = msg.durationMs ? ' ' + (msg.durationMs / 1000).toFixed(1) + 's' : '';
    const isFast =
      msg.scanEngine === 'learned_api' || msg.scanEngine === 'graphql_api' || msg.scanEngine === 'rest_v1';
    const engine = (isFast ? tr('engineFastApi') : tr('enginePageDom')) + sec;

    if (msg.firstScan) {
      return tr('scanDoneFirst', {
        engine,
        followers: t.followers,
        following: t.following,
        notBack: t.notFollowingBack ?? 0
      });
    }
    const s = msg.summary || {};
    const parts = [];
    if (s.newFollowers > 0) parts.push(tr('diffNewFollowers', { n: s.newFollowers }));
    if (s.unfollowers > 0) parts.push(tr('diffUnfollowers', { n: s.unfollowers }));
    if (s.newFollowing > 0) parts.push(tr('diffNewFollowing', { n: s.newFollowing }));
    if (s.unfollowing > 0) parts.push(tr('diffUnfollowing', { n: s.unfollowing }));
    if (!parts.length) {
      return tr('scanDoneNoChange', {
        engine,
        followers: t.followers,
        following: t.following
      });
    }
    return tr('scanDoneChanged', {
      engine,
      followers: t.followers,
      following: t.following,
      changes: parts.join(tr('diffSep'))
    });
  }

  function getUnreadCount() {
    if (!state || !state.events) return 0;
    const viewed = state.lastViewedAt || 0;
    return state.events.filter(
      (e) => e.at > viewed && (e.type === 'new_follower' || e.type === 'unfollower')
    ).length;
  }

  function exportCsv() {
    if (!state) return;
    const lines = [[
      tr('csvColType'),
      tr('csvColName'),
      tr('csvColHandle'),
      tr('csvColId'),
      tr('csvColTime'),
      tr('csvColUrl')
    ]];
    const esc = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';

    const rows =
      activeTab === 'not_following_back'
        ? computeNotFollowingBack()
        : (state.events || []).filter((e) => e.type === activeTab).sort((a, b) => b.at - a.at);

    for (const r of rows) {
      lines.push([
        tr('tab_' + r.type),
        r.user.name,
        '@' + r.user.handle,
        r.user.id,
        fmtTime(r.at),
        'https://x.com/' + r.user.handle
      ]);
    }
    const csv = '\uFEFF' + lines.map((row) => row.map(esc).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `x-follower-watch-${activeTab}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ---------- 样式定义（Shadow DOM 内完全隔离） ---------- */

  const STYLES = `
    :host {
      all: initial;
    }
    .xfw-wrap {
      --bg: rgba(255, 255, 255, 0.96);
      --bg-soft: #f7f9f9;
      --bg-hover: #eff3f4;
      --text: #0f1419;
      --text-sub: #536471;
      --border: #e1e8ed;
      --accent: #1d9bf0;
      --accent-hover: #1a8cd8;
      --primary-bg: #0f1419;
      --primary-text: #ffffff;
      --danger: #f4212e;
      --ok: #00ba7c;
      --warn: #f59e0b;
      --shadow: 0 8px 28px rgba(15, 20, 25, 0.16), 0 0 0 1px rgba(15, 20, 25, 0.06);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", Roboto, sans-serif;
      font-size: 13px;
      color: var(--text);
      line-height: 1.4;
      user-select: none;
    }
    .xfw-wrap[data-theme="dim"] {
      --bg: rgba(21, 32, 43, 0.96);
      --bg-soft: #1e2732;
      --bg-hover: #273340;
      --text: #f7f9f9;
      --text-sub: #8b98a5;
      --border: #38444d;
      --primary-bg: #eff3f4;
      --primary-text: #0f1419;
      --shadow: 0 8px 30px rgba(0, 0, 0, 0.48), 0 0 0 1px rgba(255, 255, 255, 0.08);
    }
    .xfw-wrap[data-theme="dark"] {
      --bg: rgba(12, 12, 14, 0.96);
      --bg-soft: #16181c;
      --bg-hover: #202327;
      --text: #e7e9ea;
      --text-sub: #71767b;
      --border: #2f3336;
      --primary-bg: #eff3f4;
      --primary-text: #0f1419;
      --shadow: 0 8px 32px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255, 255, 255, 0.12);
    }
    * { box-sizing: border-box; }

    /* 收起态胶囊（右上角） */
    .xfw-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 7px 12px 7px 10px;
      background: var(--bg);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      border: 1px solid var(--border);
      border-radius: 999px;
      box-shadow: var(--shadow);
      cursor: pointer;
      transition: transform 0.15s ease, box-shadow 0.15s ease;
    }
    .xfw-pill:hover {
      transform: translateY(-1px);
    }
    .xfw-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      flex-shrink: 0;
      background: var(--text-sub);
    }
    .xfw-dot.ok { background: var(--ok); box-shadow: 0 0 0 3px rgba(0, 186, 124, 0.18); }
    .xfw-dot.warn { background: var(--warn); box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.22); }
    .xfw-dot.err { background: var(--danger); box-shadow: 0 0 0 3px rgba(244, 33, 46, 0.18); }
    .xfw-pill-title { font-weight: 700; font-size: 12px; white-space: nowrap; }
    .xfw-pill-sub {
      font-size: 11px;
      color: var(--text-sub);
      max-width: 120px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .xfw-badge {
      background: var(--danger);
      color: #fff;
      font-size: 11px;
      font-weight: 700;
      padding: 1px 6px;
      border-radius: 999px;
      line-height: 1.3;
    }

    /* 展开态主卡片 */
    .xfw-panel {
      width: 368px;
      max-height: calc(100vh - 30px);
      background: var(--bg);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      border: 1px solid var(--border);
      border-radius: 16px;
      box-shadow: var(--shadow);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .xfw-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 12px;
      border-bottom: 1px solid var(--border);
      cursor: grab;
      gap: 6px;
    }
    .xfw-header:active { cursor: grabbing; }
    .xfw-brand {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }
    .xfw-logo {
      width: 22px;
      height: 22px;
      border-radius: 6px;
      background: var(--primary-bg);
      color: var(--primary-text);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-weight: 800;
      font-size: 12px;
      flex-shrink: 0;
    }
    .xfw-title {
      font-weight: 700;
      font-size: 14px;
      white-space: nowrap;
    }
    .xfw-status-chip {
      font-size: 10px;
      padding: 1px 7px;
      border-radius: 999px;
      background: var(--bg-soft);
      color: var(--text-sub);
      border: 1px solid var(--border);
      white-space: nowrap;
    }
    .xfw-status-chip.ok { color: var(--ok); border-color: rgba(0, 186, 124, 0.35); background: rgba(0, 186, 124, 0.08); }
    .xfw-status-chip.warn { color: var(--warn); border-color: rgba(245, 158, 11, 0.35); background: rgba(245, 158, 11, 0.1); }
    .xfw-status-chip.err { color: var(--danger); border-color: rgba(244, 33, 46, 0.35); background: rgba(244, 33, 46, 0.08); }

    .xfw-head-actions {
      display: flex;
      align-items: center;
      gap: 3px;
      flex-shrink: 0;
    }
    .xfw-lang-btn {
      height: 24px;
      padding: 0 7px;
      border: 1px solid var(--border);
      border-radius: 999px;
      background: var(--bg-soft);
      color: var(--text-sub);
      font-size: 10px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
    }
    .xfw-lang-btn:hover {
      background: var(--bg-hover);
      color: var(--text);
      border-color: var(--accent);
    }
    .xfw-icon-btn {
      width: 25px;
      height: 25px;
      border: none;
      border-radius: 50%;
      background: transparent;
      color: var(--text-sub);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 14px;
      transition: background 0.12s ease, color 0.12s ease;
    }
    .xfw-icon-btn:hover {
      background: var(--bg-hover);
      color: var(--text);
    }

    /* 授权卡片与账号栏 */
    .xfw-auth-box {
      padding: 14px 14px 16px;
    }
    .xfw-auth-card {
      background: var(--bg-soft);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 12px;
    }
    .xfw-auth-head {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 10px;
    }
    .xfw-avatar {
      width: 38px;
      height: 38px;
      border-radius: 50%;
      background: var(--bg-hover);
      object-fit: cover;
      flex-shrink: 0;
    }
    .xfw-avatar-fallback {
      width: 38px;
      height: 38px;
      border-radius: 50%;
      background: var(--accent);
      color: #fff;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-weight: 700;
      font-size: 15px;
      flex-shrink: 0;
    }
    .xfw-auth-title { font-weight: 700; font-size: 13px; }
    .xfw-auth-sub { font-size: 11px; color: var(--text-sub); margin-top: 2px; }
    .xfw-perm-list {
      list-style: none;
      margin: 8px 0 12px;
      padding: 0;
      font-size: 11px;
      color: var(--text-sub);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .xfw-btn-row {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }

    .xfw-btn {
      border: none;
      border-radius: 999px;
      padding: 7px 14px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      transition: opacity 0.12s ease, background 0.12s ease;
      white-space: nowrap;
    }
    .xfw-btn:disabled { opacity: 0.55; cursor: default; }
    .xfw-btn-primary {
      background: var(--primary-bg);
      color: var(--primary-text);
    }
    .xfw-btn-accent {
      background: var(--accent);
      color: #fff;
    }
    .xfw-btn-accent:hover:not(:disabled) { background: var(--accent-hover); }
    .xfw-btn-soft {
      background: var(--bg-hover);
      color: var(--text);
    }
    .xfw-btn-danger {
      background: rgba(244, 33, 46, 0.12);
      color: var(--danger);
    }

    /* 已授权账号条 */
    .xfw-account-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 12px;
      background: var(--bg-soft);
      border-bottom: 1px solid var(--border);
    }
    .xfw-account-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .xfw-account-left .xfw-avatar,
    .xfw-account-left .xfw-avatar-fallback {
      width: 28px;
      height: 28px;
      font-size: 12px;
    }
    .xfw-account-name {
      font-weight: 700;
      font-size: 12px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .xfw-account-handle {
      font-size: 11px;
      color: var(--text-sub);
    }
    .xfw-account-links {
      display: flex;
      gap: 8px;
      flex-shrink: 0;
    }
    .xfw-link-btn {
      border: none;
      background: none;
      color: var(--text-sub);
      font-size: 11px;
      cursor: pointer;
      padding: 0;
    }
    .xfw-link-btn:hover { color: var(--accent); text-decoration: underline; }
    .xfw-link-btn.danger:hover { color: var(--danger); }

    /* 操作工具栏 */
    .xfw-toolbar {
      padding: 9px 12px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      border-bottom: 1px solid var(--border);
    }
    .xfw-toolbar-top {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .xfw-status-line {
      font-size: 11px;
      color: var(--text-sub);
      line-height: 1.45;
      word-break: break-word;
    }
    .xfw-status-line.error { color: var(--danger); }
    .xfw-status-line.ok { color: var(--ok); }

    /* 概览数字条 */
    .xfw-stats {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      border-bottom: 1px solid var(--border);
      background: var(--bg-soft);
    }
    .xfw-stat {
      padding: 7px 6px;
      text-align: center;
      border-right: 1px solid var(--border);
    }
    .xfw-stat:last-child { border-right: none; }
    .xfw-stat-val { font-weight: 800; font-size: 14px; }
    .xfw-stat-lbl { font-size: 10px; color: var(--text-sub); margin-top: 1px; }

    /* 标签页 */
    .xfw-tabs {
      display: flex;
      border-bottom: 1px solid var(--border);
      overflow-x: auto;
    }
    .xfw-tab {
      flex: 1;
      background: none;
      border: none;
      border-bottom: 2px solid transparent;
      padding: 8px 4px;
      font-size: 11px;
      color: var(--text-sub);
      cursor: pointer;
      white-space: nowrap;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
    }
    .xfw-tab:hover { background: var(--bg-soft); color: var(--text); }
    .xfw-tab.active {
      color: var(--text);
      font-weight: 700;
      border-bottom-color: var(--accent);
    }
    .xfw-tab-cnt {
      font-size: 10px;
      padding: 0 5px;
      border-radius: 999px;
      background: var(--bg-hover);
      color: var(--text-sub);
      min-width: 16px;
      text-align: center;
    }
    .xfw-tab.active .xfw-tab-cnt {
      background: var(--accent);
      color: #fff;
    }

    /* 搜索与提示 */
    .xfw-subbar {
      padding: 6px 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      border-bottom: 1px solid var(--border);
    }
    .xfw-hint { font-size: 11px; color: var(--text-sub); flex: 1; }
    .xfw-search {
      width: 118px;
      border: 1px solid var(--border);
      background: var(--bg-soft);
      color: var(--text);
      border-radius: 999px;
      padding: 3px 9px;
      font-size: 11px;
      outline: none;
    }
    .xfw-search:focus { border-color: var(--accent); }

    /* 列表区域 */
    .xfw-list {
      overflow-y: auto;
      flex: 1;
      min-height: 140px;
      max-height: 290px;
      padding: 4px 0;
    }
    .xfw-empty {
      padding: 26px 16px;
      text-align: center;
      font-size: 12px;
      color: var(--text-sub);
      line-height: 1.65;
    }
    .xfw-row {
      display: flex;
      align-items: center;
      gap: 9px;
      padding: 7px 12px;
      cursor: pointer;
      transition: background 0.1s ease;
    }
    .xfw-row:hover { background: var(--bg-hover); }
    .xfw-row img {
      width: 34px;
      height: 34px;
      border-radius: 50%;
      background: var(--bg-soft);
      object-fit: cover;
      flex-shrink: 0;
    }
    .xfw-row-info { flex: 1; min-width: 0; }
    .xfw-row-name {
      font-weight: 700;
      font-size: 12px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .xfw-row-handle {
      font-size: 11px;
      color: var(--text-sub);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .xfw-row-time {
      font-size: 10px;
      color: var(--text-sub);
      white-space: nowrap;
    }

    /* 底部栏 */
    .xfw-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 7px 12px;
      border-top: 1px solid var(--border);
      background: var(--bg-soft);
      font-size: 11px;
      color: var(--text-sub);
    }
    .xfw-select {
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text);
      border-radius: 6px;
      padding: 2px 5px;
      font-size: 11px;
      outline: none;
    }
    .xfw-footer-actions {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .xfw-spinner {
      display: inline-block;
      width: 12px;
      height: 12px;
      border: 2px solid var(--border);
      border-top-color: var(--accent);
      border-radius: 50%;
      animation: xfw-spin 0.8s linear infinite;
      vertical-align: -2px;
      margin-right: 5px;
    }
    @keyframes xfw-spin {
      to { transform: rotate(360deg); }
    }
  `;

  /* ---------- 位置与拖拽控制 ---------- */

  function applyHostPosition() {
    if (!host) return;
    if (!settings.floatingVisible) {
      host.style.display = 'none';
      return;
    }
    host.style.display = 'block';
    if (draggedPos) {
      host.style.left = draggedPos.left + 'px';
      host.style.top = draggedPos.top + 'px';
      host.style.right = 'auto';
    } else {
      host.style.top = '14px';
      host.style.right = '16px';
      host.style.left = 'auto';
    }
  }

  let dragState = null;

  window.addEventListener('mousemove', (e) => {
    if (!dragState || !host) return;
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    const rect = host.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
    const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
    draggedPos = {
      left: Math.min(maxLeft, Math.max(8, dragState.origLeft + dx)),
      top: Math.min(maxTop, Math.max(8, dragState.origTop + dy))
    };
    applyHostPosition();
  });

  window.addEventListener('mouseup', () => {
    dragState = null;
  });

  window.addEventListener('resize', () => {
    if (!draggedPos || !host) return;
    const rect = host.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
    const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
    draggedPos = {
      left: Math.min(maxLeft, Math.max(8, draggedPos.left)),
      top: Math.min(maxTop, Math.max(8, draggedPos.top))
    };
    applyHostPosition();
  });

  function bindDrag(handleEl) {
    if (!handleEl) return;
    handleEl.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target && e.target.closest('button')) return;
      const rect = host.getBoundingClientRect();
      dragState = {
        startX: e.clientX,
        startY: e.clientY,
        origLeft: rect.left,
        origTop: rect.top
      };
      e.preventDefault();
    });

    handleEl.addEventListener('dblclick', (e) => {
      if (e.target && e.target.closest('button')) return;
      draggedPos = null;
      applyHostPosition();
    });
  }

  /* ---------- DOM 构建与渲染 ---------- */

  function makeAvatar(account) {
    if (account && account.avatar) {
      const img = document.createElement('img');
      img.className = 'xfw-avatar';
      img.src = account.avatar.replace('_normal.', '_bigger.');
      img.alt = '';
      img.onerror = () => {
        img.replaceWith(makeFallbackAvatar(account));
      };
      return img;
    }
    return makeFallbackAvatar(account);
  }

  function makeFallbackAvatar(account) {
    const div = document.createElement('div');
    div.className = 'xfw-avatar-fallback';
    const ch = (account && (account.name || account.handle) || 'X').trim().charAt(0).toUpperCase();
    div.textContent = ch || 'X';
    return div;
  }

  function getAuthChipInfo() {
    const st = auth ? auth.status : 'checking';
    if (isScanning) return { cls: 'warn', dot: 'warn', text: tr('chipScanning') };
    if (st === 'authorized') return { cls: 'ok', dot: 'ok', text: tr('chipAuthorized') };
    if (st === 'authorizing') return { cls: 'warn', dot: 'warn', text: tr('chipAuthorizing') };
    if (st === 'pending_consent' || st === 'account_switched') return { cls: 'warn', dot: 'warn', text: tr('chipPending') };
    if (st === 'not_logged_in') return { cls: 'err', dot: 'err', text: tr('chipNotLoggedIn') };
    return { cls: '', dot: '', text: tr('chipChecking') };
  }

  function toggleLanguage() {
    const nextLang = curLang() === 'zh' ? 'en' : 'zh';
    settings.language = nextLang;
    statusText = '';
    statusKind = '';
    sendMsg({ type: 'update-settings', patch: { language: nextLang } });
    render();
  }

  function render() {
    if (!shadow) return;
    if (window.__XFW_IS_HELPER_WINDOW__) {
      if (host) host.style.display = 'none';
      return;
    }
    applyHostPosition();
    if (!settings.floatingVisible) return;

    const wrap = shadow.querySelector('.xfw-wrap');
    if (!wrap) return;
    wrap.textContent = '';
    wrap.setAttribute('data-theme', detectXTheme());

    const chip = getAuthChipInfo();

    // 收起态：右上角紧凑悬浮胶囊
    if (settings.floatingCollapsed) {
      const pill = document.createElement('div');
      pill.className = 'xfw-pill';
      pill.title = tr('pillExpandTitle');

      const dot = document.createElement('span');
      dot.className = 'xfw-dot ' + chip.dot;

      const title = document.createElement('span');
      title.className = 'xfw-pill-title';
      title.textContent = tr('appShortName');

      const sub = document.createElement('span');
      sub.className = 'xfw-pill-sub';
      if (isScanning) {
        sub.textContent = tr('chipScanning') + '…';
      } else if (auth && auth.status === 'authorized') {
        const fCnt = state && state.followers ? Object.keys(state.followers).length : null;
        sub.textContent =
          fCnt !== null
            ? tr('pillFollowers', { count: fCnt })
            : auth.account?.handle
            ? '@' + auth.account.handle
            : tr('pillConnected');
      } else {
        sub.textContent = chip.text;
      }

      pill.appendChild(dot);
      pill.appendChild(title);
      pill.appendChild(sub);

      const unread = getUnreadCount();
      if (unread > 0) {
        const badge = document.createElement('span');
        badge.className = 'xfw-badge';
        badge.textContent = '+' + unread;
        pill.appendChild(badge);
      }

      pill.addEventListener('click', () => {
        settings.floatingCollapsed = false;
        sendMsg({ type: 'update-settings', patch: { floatingCollapsed: false } });
        sendMsg({ type: 'mark-viewed' });
        render();
      });

      wrap.appendChild(pill);
      return;
    }

    // 展开态：右上角悬浮主面板
    const panel = document.createElement('div');
    panel.className = 'xfw-panel';

    // 1. Header
    const header = document.createElement('div');
    header.className = 'xfw-header';
    header.title = tr('headerDragTitle');

    const brand = document.createElement('div');
    brand.className = 'xfw-brand';
    const logo = document.createElement('span');
    logo.className = 'xfw-logo';
    logo.textContent = 'X';
    const titleEl = document.createElement('span');
    titleEl.className = 'xfw-title';
    titleEl.textContent = tr('appShortName');
    const statusChip = document.createElement('span');
    statusChip.className = 'xfw-status-chip ' + chip.cls;
    statusChip.textContent = chip.text;
    brand.appendChild(logo);
    brand.appendChild(titleEl);
    brand.appendChild(statusChip);

    const headActions = document.createElement('div');
    headActions.className = 'xfw-head-actions';

    const langBtn = document.createElement('button');
    langBtn.className = 'xfw-lang-btn';
    langBtn.textContent = tr('langSwitchShort');
    langBtn.title = tr('langSwitchTitle');
    langBtn.addEventListener('click', toggleLanguage);

    const refreshBtn = document.createElement('button');
    refreshBtn.className = 'xfw-icon-btn';
    refreshBtn.textContent = '↻';
    refreshBtn.title = tr('refreshAuthTitle');
    refreshBtn.addEventListener('click', async () => {
      statusText = tr('authCheckingNow');
      statusKind = '';
      render();
      const resp = await sendMsg({ type: 'check-auth' });
      if (resp && resp.auth) {
        auth = resp.auth;
        statusText = auth.status === 'authorized' ? tr('authHealthy') : auth.message || '';
        statusKind = auth.status === 'authorized' ? 'ok' : '';
      }
      render();
    });

    const minBtn = document.createElement('button');
    minBtn.className = 'xfw-icon-btn';
    minBtn.textContent = '−';
    minBtn.title = tr('minimizeTitle');
    minBtn.addEventListener('click', () => {
      settings.floatingCollapsed = true;
      sendMsg({ type: 'update-settings', patch: { floatingCollapsed: true } });
      render();
    });

    const hideBtn = document.createElement('button');
    hideBtn.className = 'xfw-icon-btn';
    hideBtn.textContent = '×';
    hideBtn.title = tr('hideFloatingTitle');
    hideBtn.addEventListener('click', () => {
      settings.floatingVisible = false;
      sendMsg({ type: 'update-settings', patch: { floatingVisible: false } });
      applyHostPosition();
    });

    headActions.appendChild(langBtn);
    headActions.appendChild(refreshBtn);
    headActions.appendChild(minBtn);
    headActions.appendChild(hideBtn);

    header.appendChild(brand);
    header.appendChild(headActions);
    bindDrag(header);
    panel.appendChild(header);

    // 2. 依据授权状态渲染主体
    const st = auth ? auth.status : 'checking';

    if (st !== 'authorized') {
      const box = document.createElement('div');
      box.className = 'xfw-auth-box';
      const card = document.createElement('div');
      card.className = 'xfw-auth-card';

      if (st === 'authorizing') {
        const h = document.createElement('div');
        h.className = 'xfw-auth-title';
        const sp = document.createElement('span');
        sp.className = 'xfw-spinner';
        h.appendChild(sp);
        h.appendChild(document.createTextNode(tr('authAuthorizingTitle')));

        const sub = document.createElement('div');
        sub.className = 'xfw-auth-sub';
        sub.textContent = tr('authAuthorizingDesc');
        const row = document.createElement('div');
        row.className = 'xfw-btn-row';
        row.style.marginTop = '12px';

        const cancelBtn = document.createElement('button');
        cancelBtn.className = 'xfw-btn xfw-btn-soft';
        cancelBtn.textContent = tr('authCancelLogin');
        cancelBtn.addEventListener('click', async () => {
          const resp = await sendMsg({ type: 'cancel-login' });
          if (resp && resp.auth) auth = resp.auth;
          render();
        });
        row.appendChild(cancelBtn);
        card.appendChild(h);
        card.appendChild(sub);
        card.appendChild(row);
      } else if (st === 'pending_consent' || st === 'account_switched') {
        const acc = auth.account || {};
        const head = document.createElement('div');
        head.className = 'xfw-auth-head';
        head.appendChild(makeAvatar(acc));
        const info = document.createElement('div');
        const tEl = document.createElement('div');
        tEl.className = 'xfw-auth-title';
        tEl.textContent = acc.name || (acc.handle ? '@' + acc.handle : 'UID ' + acc.userId);
        const sEl = document.createElement('div');
        sEl.className = 'xfw-auth-sub';
        sEl.textContent =
          (acc.handle ? '@' + acc.handle + ' · ' : '') +
          (st === 'account_switched' ? tr('authSwitchedSub') : tr('authDetectedSub'));
        info.appendChild(tEl);
        info.appendChild(sEl);
        head.appendChild(info);

        const perms = document.createElement('ul');
        perms.className = 'xfw-perm-list';
        [tr('authPerm1'), tr('authPerm2'), tr('authPerm3')].forEach((txt) => {
          const li = document.createElement('li');
          li.textContent = txt;
          perms.appendChild(li);
        });

        const row = document.createElement('div');
        row.className = 'xfw-btn-row';

        const confirmBtn = document.createElement('button');
        confirmBtn.className = 'xfw-btn xfw-btn-accent';
        confirmBtn.textContent =
          st === 'account_switched' ? tr('authConfirmSwitch') : tr('authConfirmConnect');
        confirmBtn.addEventListener('click', async () => {
          confirmBtn.disabled = true;
          confirmBtn.textContent = tr('authAuthorizingBtn');
          const resp = await sendMsg({ type: 'confirm-auth' });
          if (resp && resp.ok && resp.auth) {
            auth = resp.auth;
            statusText = tr('authSuccessTip');
            statusKind = 'ok';
          } else {
            statusText = (resp && resp.error) || tr('authFailTip');
            statusKind = 'error';
          }
          render();
        });

        const switchBtn = document.createElement('button');
        switchBtn.className = 'xfw-btn xfw-btn-soft';
        switchBtn.textContent = tr('authSwitchOther');
        switchBtn.addEventListener('click', async () => {
          const resp = await sendMsg({ type: 'start-login', forceSwitch: true });
          if (resp && resp.auth) auth = resp.auth;
          render();
        });

        row.appendChild(confirmBtn);
        row.appendChild(switchBtn);
        card.appendChild(head);
        card.appendChild(perms);
        card.appendChild(row);
      } else {
        const h = document.createElement('div');
        h.className = 'xfw-auth-title';
        h.textContent = st === 'checking' ? tr('authCheckingTitle') : tr('authNotLoggedInTitle');
        const sub = document.createElement('div');
        sub.className = 'xfw-auth-sub';
        sub.style.marginTop = '4px';
        sub.textContent = (auth && auth.message) || tr('authNotLoggedInDesc');

        const row = document.createElement('div');
        row.className = 'xfw-btn-row';
        row.style.marginTop = '12px';

        const loginBtn = document.createElement('button');
        loginBtn.className = 'xfw-btn xfw-btn-accent';
        loginBtn.textContent = tr('authLoginBtn');
        loginBtn.addEventListener('click', async () => {
          loginBtn.disabled = true;
          const resp = await sendMsg({ type: 'start-login' });
          if (resp && resp.auth) auth = resp.auth;
          else if (resp && resp.error) {
            statusText = resp.error;
            statusKind = 'error';
          }
          render();
        });

        const retryBtn = document.createElement('button');
        retryBtn.className = 'xfw-btn xfw-btn-soft';
        retryBtn.textContent = tr('authRecheckBtn');
        retryBtn.addEventListener('click', async () => {
          const resp = await sendMsg({ type: 'check-auth' });
          if (resp && resp.auth) auth = resp.auth;
          render();
        });

        row.appendChild(loginBtn);
        row.appendChild(retryBtn);
        card.appendChild(h);
        card.appendChild(sub);
        card.appendChild(row);
      }

      if (statusText) {
        const msgEl = document.createElement('div');
        msgEl.className = 'xfw-status-line ' + statusKind;
        msgEl.style.marginTop = '8px';
        msgEl.textContent = statusText;
        card.appendChild(msgEl);
      }

      box.appendChild(card);
      panel.appendChild(box);
      wrap.appendChild(panel);
      return;
    }

    // 3. 已授权态：账号信息条
    const acc = auth.account || {};
    const accBar = document.createElement('div');
    accBar.className = 'xfw-account-bar';

    const accLeft = document.createElement('div');
    accLeft.className = 'xfw-account-left';
    accLeft.appendChild(makeAvatar(acc));
    const accText = document.createElement('div');
    accText.style.minWidth = '0';
    const accName = document.createElement('div');
    accName.className = 'xfw-account-name';
    accName.textContent = acc.name || (acc.handle ? '@' + acc.handle : 'UID ' + acc.userId);
    const accHandle = document.createElement('div');
    accHandle.className = 'xfw-account-handle';
    accHandle.textContent =
      (acc.handle ? '@' + acc.handle : 'ID: ' + acc.userId) +
      ' · ' +
      (state && state.lastScanAt ? tr('scannedAtRel', { time: relTime(state.lastScanAt) }) : tr('notScannedYet'));
    accText.appendChild(accName);
    accText.appendChild(accHandle);
    accLeft.appendChild(accText);

    const accLinks = document.createElement('div');
    accLinks.className = 'xfw-account-links';
    const switchLink = document.createElement('button');
    switchLink.className = 'xfw-link-btn';
    switchLink.textContent = tr('switchBtn');
    switchLink.addEventListener('click', async () => {
      const resp = await sendMsg({ type: 'start-login', forceSwitch: true });
      if (resp && resp.auth) auth = resp.auth;
      render();
    });
    const logoutLink = document.createElement('button');
    logoutLink.className = 'xfw-link-btn danger';
    logoutLink.textContent = tr('revokeBtn');
    logoutLink.addEventListener('click', async () => {
      const resp = await sendMsg({ type: 'revoke-auth' });
      if (resp && resp.auth) auth = resp.auth;
      statusText = tr('authRevoked');
      statusKind = '';
      render();
    });
    accLinks.appendChild(switchLink);
    accLinks.appendChild(logoutLink);
    accBar.appendChild(accLeft);
    accBar.appendChild(accLinks);
    panel.appendChild(accBar);

    // 4. 扫描工具栏
    const toolbar = document.createElement('div');
    toolbar.className = 'xfw-toolbar';
    const barTop = document.createElement('div');
    barTop.className = 'xfw-toolbar-top';

    const scanBtn = document.createElement('button');
    scanBtn.className = isScanning ? 'xfw-btn xfw-btn-danger' : 'xfw-btn xfw-btn-primary';
    scanBtn.textContent = isScanning ? tr('stopScanBtn') : tr('scanBtn');
    scanBtn.disabled = isCalibrating;
    scanBtn.addEventListener('click', async () => {
      if (isScanning) {
        statusText = tr('stoppingScan');
        statusKind = '';
        render();
        await sendMsg({ type: 'cancel-scan' });
        return;
      }
      statusText = tr('startingScan');
      statusKind = '';
      isScanning = true;
      render();
      const resp = await sendMsg({ type: 'scan' });
      if (!resp || !resp.ok) {
        isScanning = false;
        statusText = (resp && resp.text) || tr('startScanFailed');
        statusKind = 'error';
        render();
      }
    });

    const domBtn = document.createElement('button');
    domBtn.className = 'xfw-btn xfw-btn-soft';
    domBtn.textContent = tr('pageScanBtn');
    domBtn.title = tr('pageScanTitle');
    domBtn.disabled = isScanning || isCalibrating;
    domBtn.addEventListener('click', async () => {
      statusText = tr('startingPageScan');
      statusKind = '';
      isScanning = true;
      render();
      const resp = await sendMsg({ type: 'scan', forceDom: true });
      if (!resp || !resp.ok) {
        isScanning = false;
        statusText = (resp && resp.text) || tr('startPageScanFailed');
        statusKind = 'error';
        render();
      }
    });

    barTop.appendChild(scanBtn);
    barTop.appendChild(domBtn);
    toolbar.appendChild(barTop);

    if (statusText) {
      const sLine = document.createElement('div');
      sLine.className = 'xfw-status-line ' + statusKind;
      if (isScanning || isCalibrating) {
        const sp = document.createElement('span');
        sp.className = 'xfw-spinner';
        sLine.appendChild(sp);
      }
      sLine.appendChild(document.createTextNode(statusText));
      toolbar.appendChild(sLine);
    }
    panel.appendChild(toolbar);

    // 5. 概览统计条
    const followersCnt = state && state.followers ? Object.keys(state.followers).length : 0;
    const followingCnt = state && state.following ? Object.keys(state.following).length : 0;
    const notBackList = computeNotFollowingBack();

    if (state && state.baselineAt) {
      const stats = document.createElement('div');
      stats.className = 'xfw-stats';
      [
        { val: followersCnt, lbl: tr('statFollowers') },
        { val: followingCnt, lbl: tr('statFollowing') },
        { val: notBackList.length, lbl: tr('statNotBack') }
      ].forEach((item) => {
        const s = document.createElement('div');
        s.className = 'xfw-stat';
        const v = document.createElement('div');
        v.className = 'xfw-stat-val';
        v.textContent = String(item.val);
        const l = document.createElement('div');
        l.className = 'xfw-stat-lbl';
        l.textContent = item.lbl;
        s.appendChild(v);
        s.appendChild(l);
        stats.appendChild(s);
      });
      panel.appendChild(stats);
    }

    // 6. 五个分类标签
    const events = (state && state.events) || [];
    const counts = {
      new_follower: 0,
      unfollower: 0,
      new_following: 0,
      unfollowing: 0,
      not_following_back: notBackList.length
    };
    for (const e of events) {
      if (e.type in counts) counts[e.type]++;
    }

    const tabsEl = document.createElement('div');
    tabsEl.className = 'xfw-tabs';
    for (const key of TAB_KEYS) {
      const btn = document.createElement('button');
      btn.className = 'xfw-tab' + (activeTab === key ? ' active' : '');
      const lbl = document.createElement('span');
      lbl.textContent = tr('tab_' + key);
      const cnt = document.createElement('span');
      cnt.className = 'xfw-tab-cnt';
      cnt.textContent = String(counts[key] || 0);
      btn.appendChild(lbl);
      btn.appendChild(cnt);
      btn.addEventListener('click', () => {
        activeTab = key;
        render();
      });
      tabsEl.appendChild(btn);
    }
    panel.appendChild(tabsEl);

    // 7. 提示与搜索过滤
    if (state && state.baselineAt) {
      const subbar = document.createElement('div');
      subbar.className = 'xfw-subbar';
      const hint = document.createElement('div');
      hint.className = 'xfw-hint';
      hint.textContent = tr('hint_' + activeTab);
      const search = document.createElement('input');
      search.className = 'xfw-search';
      search.type = 'search';
      search.placeholder = tr('searchPlaceholder');
      search.value = searchQuery;
      search.addEventListener('input', (e) => {
        searchQuery = e.target.value;
        renderListOnly();
      });
      subbar.appendChild(hint);
      subbar.appendChild(search);
      panel.appendChild(subbar);
    }

    // 8. 列表区域
    const list = document.createElement('div');
    list.className = 'xfw-list';
    panel.appendChild(list);
    populateList(list, notBackList);

    // 9. 底部控制栏
    const footer = document.createElement('div');
    footer.className = 'xfw-footer';

    const autoWrap = document.createElement('div');
    autoWrap.style.display = 'flex';
    autoWrap.style.alignItems = 'center';
    autoWrap.style.gap = '4px';
    const autoLbl = document.createElement('span');
    autoLbl.textContent = tr('autoLabel');
    const sel = document.createElement('select');
    sel.className = 'xfw-select';
    [
      { v: 0, t: tr('autoManual') },
      { v: 360, t: tr('auto6h') },
      { v: 720, t: tr('auto12h') },
      { v: 1440, t: tr('auto24h') }
    ].forEach((opt) => {
      const o = document.createElement('option');
      o.value = String(opt.v);
      o.textContent = opt.t;
      if (Number(settings.autoScanMinutes || 0) === opt.v) o.selected = true;
      sel.appendChild(o);
    });
    sel.addEventListener('change', async () => {
      const mins = Number(sel.value) || 0;
      settings.autoScanMinutes = mins;
      await sendMsg({ type: 'update-settings', patch: { autoScanMinutes: mins } });
    });
    autoWrap.appendChild(autoLbl);
    autoWrap.appendChild(sel);

    const footerActions = document.createElement('div');
    footerActions.className = 'xfw-footer-actions';

    if (state && state.baselineAt) {
      const expBtn = document.createElement('button');
      expBtn.className = 'xfw-link-btn';
      expBtn.textContent = tr('exportCsv');
      expBtn.addEventListener('click', exportCsv);
      footerActions.appendChild(expBtn);
    }

    const clearBtn = document.createElement('button');
    clearBtn.className = 'xfw-link-btn danger';
    clearBtn.textContent = tr('clearData');
    clearBtn.addEventListener('click', async () => {
      if (!confirm(tr('clearDataConfirm'))) return;
      await sendMsg({ type: 'clear-data' });
      state = null;
      statusText = tr('dataCleared');
      statusKind = '';
      render();
    });
    footerActions.appendChild(clearBtn);

    footer.appendChild(autoWrap);
    footer.appendChild(footerActions);
    panel.appendChild(footer);

    wrap.appendChild(panel);
  }

  function renderListOnly() {
    if (!shadow) return;
    const list = shadow.querySelector('.xfw-list');
    if (!list) return;
    populateList(list, computeNotFollowingBack());
  }

  function populateList(listEl, notBackList) {
    listEl.textContent = '';

    if (!state || !state.baselineAt) {
      const empty = document.createElement('div');
      empty.className = 'xfw-empty';
      empty.textContent = tr('emptyNoBaseline');
      listEl.appendChild(empty);
      return;
    }

    let rows =
      activeTab === 'not_following_back'
        ? notBackList
        : (state.events || []).filter((e) => e.type === activeTab).sort((a, b) => b.at - a.at);

    const q = searchQuery.trim().toLowerCase();
    if (q) {
      rows = rows.filter(
        (r) =>
          (r.user.name && r.user.name.toLowerCase().includes(q)) ||
          (r.user.handle && r.user.handle.toLowerCase().includes(q))
      );
    }

    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'xfw-empty';
      empty.textContent = q ? tr('emptyNoMatch') : tr('empty_' + activeTab);
      listEl.appendChild(empty);
      return;
    }

    for (const r of rows) {
      const row = document.createElement('div');
      row.className = 'xfw-row';
      row.title = tr('rowTitle', { handle: r.user.handle, time: fmtTime(r.at) });

      const img = document.createElement('img');
      img.src = (r.user.avatar || '').replace('_normal.', '_bigger.');
      img.alt = '';
      img.onerror = () => {
        img.style.visibility = 'hidden';
      };

      const info = document.createElement('div');
      info.className = 'xfw-row-info';
      const name = document.createElement('div');
      name.className = 'xfw-row-name';
      name.textContent = r.user.name || r.user.handle;
      const handle = document.createElement('div');
      handle.className = 'xfw-row-handle';
      handle.textContent = '@' + r.user.handle;
      info.appendChild(name);
      info.appendChild(handle);

      const time = document.createElement('div');
      time.className = 'xfw-row-time';
      time.textContent = activeTab === 'not_following_back' ? tr('badgeNotBack') : relTime(r.at);

      row.appendChild(img);
      row.appendChild(info);
      row.appendChild(time);
      row.addEventListener('click', () => {
        window.open('https://x.com/' + r.user.handle, '_blank', 'noopener');
      });
      listEl.appendChild(row);
    }
  }

  /* ---------- 初始化与事件同步 ---------- */

  async function bootstrap() {
    const resp = await sendMsg({ type: 'get-bootstrap' });
    if (resp && resp.ok) {
      auth = resp.auth;
      state = resp.state;
      settings = Object.assign({}, settings, resp.settings || {});
      isScanning = !!resp.scanning;
      if (resp.scanStatus) statusText = resp.scanStatus;
    }
    render();
  }

  function mount() {
    if (document.getElementById('xfw-floating-root')) return;
    host = document.createElement('div');
    host.id = 'xfw-floating-root';
    host.style.cssText = 'position:fixed;top:14px;right:16px;z-index:2147483647;';
    shadow = host.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = STYLES;
    const wrap = document.createElement('div');
    wrap.className = 'xfw-wrap';

    shadow.appendChild(styleEl);
    shadow.appendChild(wrap);
    document.documentElement.appendChild(host);

    // 监听 X 主题切换
    if (document.body) {
      const obs = new MutationObserver(() => applyTheme());
      obs.observe(document.body, { attributes: true, attributeFilter: ['style', 'class'] });
    }

    bootstrap();
  }

  // 监听后台实时推送
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || !msg.type) return;
    if (msg.type === 'auth-updated') {
      auth = msg.auth;
      if (msg.info && !isScanning && !isCalibrating) {
        statusText = msg.info;
        statusKind = msg.justAuthorized ? 'ok' : '';
      }
      render();
    } else if (msg.type === 'endpoints-updated') {
      if (auth) auth.endpointsReady = msg.endpointsReady;
      render();
    } else if (msg.type === 'scan-progress') {
      if (typeof msg.scanning === 'boolean') {
        isScanning = msg.scanning;
      }
      if (msg.text) {
        statusText = msg.text;
        statusKind = '';
      } else if (!isScanning && !isCalibrating) {
        statusText = '';
        statusKind = '';
      }
      render();
    } else if (msg.type === 'scan-done') {
      isScanning = false;
      state = msg.state || state;
      statusText = formatScanDone(msg);
      statusKind = 'ok';
      if (msg.firstScan) {
        if (msg.totals && msg.totals.notFollowingBack > 0) {
          activeTab = 'not_following_back';
        }
      } else if (msg.summary) {
        if (msg.summary.unfollowers > 0) activeTab = 'unfollower';
        else if (msg.summary.newFollowers > 0) activeTab = 'new_follower';
        else if (msg.summary.newFollowing > 0) activeTab = 'new_following';
        else if (msg.summary.unfollowing > 0) activeTab = 'unfollowing';
      }
      render();
    } else if (msg.type === 'scan-cancelled') {
      isScanning = false;
      statusText = msg.text || tr('bgScanCancelled');
      statusKind = '';
      render();
    } else if (msg.type === 'scan-error') {
      isScanning = false;
      statusText = msg.text || tr('startScanFailed');
      statusKind = 'error';
      render();
    } else if (msg.type === 'settings-updated' && msg.settings) {
      settings = Object.assign({}, settings, msg.settings);
      render();
    } else if (msg.type === 'data-cleared') {
      state = null;
      statusText = tr('dataCleared');
      statusKind = '';
      render();
    } else if (msg.type === 'badge-cleared') {
      if (state) state.lastViewedAt = Date.now();
      render();
    }
  });

  // 页面加载完成或用户刚在当前页完成登录时，自动复检一次 DOM 资料
  let domRecheckDone = false;
  const domWatcher = new MutationObserver(() => {
    if (domRecheckDone) return;
    if (document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]')) {
      domRecheckDone = true;
      domWatcher.disconnect();
      setTimeout(() => {
        sendMsg({ type: 'check-auth' }).then((resp) => {
          if (resp && resp.auth) {
            auth = resp.auth;
            render();
          }
        });
      }, 600);
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      mount();
      if (document.body) domWatcher.observe(document.body, { childList: true, subtree: true });
    });
  } else {
    mount();
    if (document.body) domWatcher.observe(document.body, { childList: true, subtree: true });
  }
})();
