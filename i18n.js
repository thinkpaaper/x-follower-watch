/* X 关注观测 / X Follower Watch - 统一多语言词典与格式化工具 (zh / en)
 * 同时支持 Service Worker (importScripts)、Content Scripts (ISOLATED world) 与 Popup 页面。
 */
(function (root) {
  if (root.XFW_I18N) return;

  const MESSAGES = {
    zh: {
      appName: 'X 关注观测',
      appShortName: '关注观测',
      metaLocal: '数据仅存本机 · 不上传云端',
      metaConnected: '已连接 X 本地会话 · 不上传云端',
      metaLastScan: '上次扫描：{time}',
      floatingSwitchLabel: '悬浮窗',
      floatingSwitchTitle: '在 x.com 页面右上方显示悬浮面板',
      openXTitle: '打开/切换到 x.com',
      langSwitchTitle: '切换界面语言（中文 / English）',
      langSwitchShort: 'EN',

      // 悬浮胶囊与标题栏
      pillExpandTitle: '点击展开 X 关注观测面板',
      pillConnected: '已连接',
      pillFollowers: '粉丝 {count}',
      headerDragTitle: '拖动可移动位置，双击恢复页面右上角',
      refreshAuthTitle: '重新检测 X 登录状态',
      minimizeTitle: '收起为右上角胶囊',
      hideFloatingTitle: '暂时隐藏悬浮窗（可在浏览器工具栏插件图标里重新开启）',

      // 状态标签
      chipScanning: '扫描中',
      chipAuthorized: '已授权',
      chipAuthorizing: '授权中',
      chipAuthorizingLong: '登录授权中',
      chipPending: '待授权',
      chipPendingLong: '待授权确认',
      chipNotLoggedIn: '未登录',
      chipNotLoggedInLong: '未检测到 X 登录',
      chipChecking: '检测中',

      // 授权与登录卡片
      authAuthorizingTitle: '正在等待 X 授权登录完成…',
      authAuthorizingDesc: '请在弹出的 X 登录窗口中完成账号登录，登录成功后插件将自动检测并绑定本机授权。',
      authCancelLogin: '取消登录',
      authSwitchedSub: '检测到浏览器 X 账号已切换',
      authDetectedSub: '已检测到浏览器 X 登录态',
      authPerm1: '✓ 复用当前浏览器 X 会话，仅读取个人粉丝与关注列表',
      authPerm2: '✓ 所有快照与变动仅保存在本机浏览器，不上传任何云端',
      authPerm3: '✓ 可随时退出授权或一键清空本地记录',
      authConfirmSwitch: '授权并切换至此账号',
      authConfirmConnect: '确认授权并连接',
      authAuthorizingBtn: '授权中…',
      authSwitchOther: '切换其他账号',
      authCheckingTitle: '正在检测 X 登录状态…',
      authNotLoggedInTitle: '未检测到 X 账号登录',
      authNotLoggedInDesc: '点击「授权登录 X」将打开官方登录窗口，完成登录后会自动识别账号并完成本地授权。',
      authLoginBtn: '授权登录 X',
      authRecheckBtn: '重新检测',
      authSuccessTip: '授权成功，可点击「立即扫描」开始观测',
      authFailTip: '授权失败，请重试',
      authCheckingNow: '正在检测 X 登录态…',
      authHealthy: 'X 登录状态正常',
      authRevoked: '已退出本地授权',

      // 已授权账号栏与工具栏
      notScannedYet: '尚未扫描',
      scannedAtRel: '{time}扫描',
      lastScanRel: '上次扫描 {time}',
      switchBtn: '切换',
      revokeBtn: '退出授权',
      scanBtn: '立即扫描',
      stopScanBtn: '停止扫描',
      pageScanBtn: '页面扫描',
      pageScanTitle: '打开专用扫描小窗直接滚动采集粉丝与关注列表（100% 兼容 X 新版）',
      recheckBtn: '刷新检测',
      recheckBtnTitle: '重新检测 X 登录状态',
      stoppingScan: '正在停止扫描…',
      startingScan: '正在启动扫描…',
      startingPageScan: '正在打开专用扫描小窗…',
      startScanFailed: '启动扫描失败',
      startPageScanFailed: '启动页面扫描失败',

      // 统计条
      statFollowers: '粉丝总数',
      statFollowing: '关注总数',
      statNotBack: '未回关',

      // 标签页
      tab_new_follower: '新增粉丝',
      tab_unfollower: '取消关注',
      tab_new_following: '新增关注',
      tab_unfollowing: '我的取关',
      tab_not_following_back: '未回关',
      hint_new_follower: '扫描间隔内新关注你的人',
      hint_unfollower: '曾关注你、后来取消关注的人（按发现时间倒序）',
      hint_new_following: '你新关注的人',
      hint_unfollowing: '你取消关注的人',
      hint_not_following_back: '你已关注但对方尚未回关你的账号',
      empty_new_follower: '暂无新增粉丝记录',
      empty_unfollower: '暂无取消关注记录',
      empty_new_following: '暂无新增关注记录',
      empty_unfollowing: '暂无取关记录',
      empty_not_following_back: '目前全部互相关注',

      // 列表与搜索
      searchPlaceholder: '筛选昵称/@…',
      emptyNoBaseline: '尚未建立基线。点击上方「立即扫描」记录当前粉丝与关注快照；从第二次扫描起将自动展示新增粉丝、取消关注与未回关名单。所有数据仅保存在本机。',
      emptyNoMatch: '没有匹配的账号',
      rowTitle: '打开 @{handle} 的主页\n记录时间：{time}',
      badgeNotBack: '未回关',

      // 底部栏
      autoLabel: '定时:',
      autoManual: '手动',
      auto6h: '每 6 小时',
      auto12h: '每 12 小时',
      auto24h: '每天',
      autoSetOn: '已开启定时扫描（每 {hours} 小时）',
      autoSetOff: '已切换为手动扫描',
      exportCsv: '导出 CSV',
      clearData: '清空数据',
      clearDataConfirm: '确定清除所有本地扫描记录与基线？此操作不可恢复。',
      dataCleared: '本地数据已清除',

      // CSV 导出
      csvColType: '类型',
      csvColName: '昵称',
      csvColHandle: '用户名',
      csvColId: '用户ID',
      csvColTime: '时间',
      csvColUrl: '主页链接',

      // 扫描完成汇总
      engineFastApi: '⚡ 接口极速扫描',
      enginePageDom: '页面扫描',
      scanDoneFirst: '{engine} · 基线已建立：粉丝 {followers} · 关注 {following}（未回关 {notBack}），下次起自动比对变化',
      scanDoneNoChange: '{engine}（粉丝 {followers} · 关注 {following}）：与上次相比暂无人员变动',
      scanDoneChanged: '{engine} · 检测到变动（粉丝 {followers} · 关注 {following}）：{changes}',
      diffNewFollowers: '新增粉丝 +{n}',
      diffUnfollowers: '取消关注 -{n}',
      diffNewFollowing: '新增关注 +{n}',
      diffUnfollowing: '我的取关 -{n}',
      diffSep: '，',

      // 相对时间
      timeJustNow: '刚刚',
      timeMinAgo: '{n} 分钟前',
      timeHourAgo: '{n} 小时前',
      timeDayAgo: '{n} 天前',

      // 后台状态与报错
      bgAuthWaiting: '请在弹出的 X 登录窗口中完成登录，登录成功后将自动完成授权…',
      bgSessionExpired: 'X 登录会话已退出或失效，请重新授权登录',
      bgNotLoggedIn: '未检测到 X 登录状态，请点击下方按钮完成授权登录',
      bgPendingConsent: '已检测到浏览器中的 X 登录账号，确认本地授权后即可开始观测',
      bgAccountSwitched: '检测到浏览器当前登录的 X 账号已切换，请确认是否授权绑定新账号',
      bgAuthorized: '已授权连接',
      bgAuthTimeout: '登录授权超时，请重新点击授权登录',
      bgAuthDoneInfo: '授权成功：已连接 {name}',
      bgAuthAlready: '已处于授权登录状态',
      bgAuthCancelled: '已取消授权登录',
      bgAuthWindowClosed: '登录窗口已关闭',
      bgConfirmNoSession: '未检测到 X 登录态，请先登录 x.com',
      bgConfirmSuccess: '已授权连接 {name}',
      bgScanCancelled: '扫描已取消',
      bgScanInProgress: '扫描进行中',
      bgStopped: '已停止',
      bgTimeoutErr: '请求超时（{sec}s）：{url}',
      bgRateLimit: '触发 X 接口限流（429），请 15 分钟后再试',
      bgAuthInvalidHttp: 'X 登录态已失效或被风控拦截（HTTP {status}），请刷新 x.com 并重新授权登录',
      bgHttpErr: 'X 接口返回 HTTP {status}',
      bgNonJson: 'X 接口返回了非 JSON 数据，请确认已正常登录 x.com',
      bgGqlErr: 'X 接口报错：{msg}',
      bgLabelFollowers: '粉丝列表',
      bgLabelFollowing: '关注列表',
      bgProgressVerifying: '正在核验 X 登录与授权状态…',
      bgNeedLocalAuth: '当前 X 账号尚未完成本地授权，请先点击授权确认',
      bgProgressLearned: '⚡ 正在通过已学习的 X 接口极速扫描…',
      bgProgressGraphql: '⚡ 正在通过 X GraphQL 接口极速扫描…',
      bgProgressRest: '⚡ 正在尝试后台快速接口（无需弹窗）…',
      bgProgressFastPage: '⚡ 极速获取{label}：第 {page} 页，已获取 {count} 人…',
      bgProgressApiPage: '正在获取{label}：第 {page} 页，已获取 {count} 人…',
      bgProgressPageScanStart: '正在启动加速页面扫描（同时自动学习后台接口）…',
      bgProgressOpenList: '正在打开{label}页面…',
      bgProgressWaitList: '正在等待{label}加载…',
      bgProgressListEmpty: '{label}为空（0 人）',
      bgProgressDomPage: '正在扫描{label}：已获取 {count} 人…',
      bgProgressResolvingHandle: '正在自动解析您的 X 用户名…',
      bgErrNoHandle: '未能识别您的 X 用户名，请先在 x.com 打开个人主页后重试',
      bgErrWindowClosed: '扫描窗口已关闭，扫描中断',
      bgErrWindowCreate: '无法创建扫描小窗',
      bgErrSessionLost: 'X 登录会话已失效，请重新授权登录',
      bgErrEmptyScan: '本次未读取到粉丝或关注数据{diag}，可能是页面尚未加载完成或网络波动，已保护本地记录不被覆盖，请重试。',
      bgErrFollowersDrop: '粉丝列表疑似未加载完整（上次 {prev} 人，本次 0 人），已中止保存以防误报取关，请重新扫描。',
      bgErrFollowingDrop: '关注列表疑似未加载完整（上次 {prev} 人，本次 0 人），已中止保存以防误报取关，请重新扫描。',
      bgDiagFmt: '（路径:{path}，卡片:{cells}，头像:{imgs}）',
      bgHelperBannerInit: 'X 关注观测：正在扫描{label}，完成后将自动关闭本小窗，请勿手动关闭…',
      bgHelperBannerCount: 'X 关注观测：正在扫描{label}（已收集 {count} 人），完成后自动关闭…',
      bgCalBanner: 'X 关注观测：正在自动捕获最新粉丝/关注接口，完成后将自动关闭本小窗…',
      bgHelperBannerDefault: 'X 关注观测：正在自动扫描，完成后将自动关闭本小窗…'
    },

    en: {
      appName: 'X Follower Watch',
      appShortName: 'Follower Watch',
      metaLocal: 'Local storage only · No cloud upload',
      metaConnected: 'Connected to local X session · No cloud upload',
      metaLastScan: 'Last scan: {time}',
      floatingSwitchLabel: 'Float',
      floatingSwitchTitle: 'Show floating panel at top-right of x.com',
      openXTitle: 'Open / switch to x.com',
      langSwitchTitle: 'Switch language (English / 中文)',
      langSwitchShort: '中文',

      // Floating pill & header
      pillExpandTitle: 'Click to expand X Follower Watch panel',
      pillConnected: 'Connected',
      pillFollowers: '{count} followers',
      headerDragTitle: 'Drag to move, double-click to snap back to top-right',
      refreshAuthTitle: 'Re-check X login status',
      minimizeTitle: 'Collapse to top-right pill',
      hideFloatingTitle: 'Hide floating panel (re-enable anytime from the toolbar extension popup)',

      // Status chips
      chipScanning: 'Scanning',
      chipAuthorized: 'Authorized',
      chipAuthorizing: 'Signing in',
      chipAuthorizingLong: 'Signing in',
      chipPending: 'Pending',
      chipPendingLong: 'Pending Auth',
      chipNotLoggedIn: 'Signed out',
      chipNotLoggedInLong: 'Not signed in',
      chipChecking: 'Checking',

      // Auth & login cards
      authAuthorizingTitle: 'Waiting for X sign-in to complete…',
      authAuthorizingDesc: 'Please sign in via the popup X login window. Authorization will complete automatically once signed in.',
      authCancelLogin: 'Cancel',
      authSwitchedSub: 'Browser X account has changed',
      authDetectedSub: 'Active browser X session detected',
      authPerm1: '✓ Reuses your local browser X session to read followers & following',
      authPerm2: '✓ All snapshots & history stay on your device, never uploaded',
      authPerm3: '✓ Disconnect or wipe local data at any time',
      authConfirmSwitch: 'Authorize & Switch Account',
      authConfirmConnect: 'Authorize & Connect',
      authAuthorizingBtn: 'Authorizing…',
      authSwitchOther: 'Switch Account',
      authCheckingTitle: 'Detecting X login status…',
      authNotLoggedInTitle: 'No X Login Detected',
      authNotLoggedInDesc: 'Click "Sign in & Authorize X" to open the official X login window. Your account will be connected locally once signed in.',
      authLoginBtn: 'Sign in & Authorize X',
      authRecheckBtn: 'Re-check',
      authSuccessTip: 'Authorized! Click "Scan Now" to start tracking.',
      authFailTip: 'Authorization failed, please retry.',
      authCheckingNow: 'Checking X login status…',
      authHealthy: 'X session is active',
      authRevoked: 'Local authorization disconnected',

      // Authorized bar & toolbar
      notScannedYet: 'Not scanned yet',
      scannedAtRel: 'Scanned {time}',
      lastScanRel: 'Last scan {time}',
      switchBtn: 'Switch',
      revokeBtn: 'Disconnect',
      scanBtn: 'Scan Now',
      stopScanBtn: 'Stop Scan',
      pageScanBtn: 'Page Scan',
      pageScanTitle: 'Open a dedicated scan window to collect followers & following directly from the page',
      recheckBtn: 'Refresh',
      recheckBtnTitle: 'Re-check X login status',
      stoppingScan: 'Stopping scan…',
      startingScan: 'Starting scan…',
      startingPageScan: 'Opening dedicated page scan window…',
      startScanFailed: 'Failed to start scan',
      startPageScanFailed: 'Failed to start page scan',

      // Stats bar
      statFollowers: 'Followers',
      statFollowing: 'Following',
      statNotBack: 'Not Back',

      // Tabs
      tab_new_follower: 'New',
      tab_unfollower: 'Unfollowed',
      tab_new_following: 'Followed',
      tab_unfollowing: 'Removed',
      tab_not_following_back: 'Not Back',
      hint_new_follower: 'People who followed you since the previous scan',
      hint_unfollower: 'People who previously followed you and unfollowed (newest first)',
      hint_new_following: 'Accounts you newly followed',
      hint_unfollowing: 'Accounts you unfollowed',
      hint_not_following_back: 'Accounts you follow that do not follow you back',
      empty_new_follower: 'No new followers recorded yet',
      empty_unfollower: 'No unfollowers recorded yet',
      empty_new_following: 'No new following recorded yet',
      empty_unfollowing: 'No unfollows recorded yet',
      empty_not_following_back: 'Everyone you follow follows you back',

      // List & search
      searchPlaceholder: 'Filter name / @…',
      emptyNoBaseline: 'No baseline yet. Click "Scan Now" above to save your current followers & following snapshot. Changes will appear starting from the second scan. All data stays local.',
      emptyNoMatch: 'No matching accounts',
      rowTitle: 'Open @{handle} profile\nRecorded: {time}',
      badgeNotBack: 'Not back',

      // Footer
      autoLabel: 'Auto:',
      autoManual: 'Manual',
      auto6h: 'Every 6h',
      auto12h: 'Every 12h',
      auto24h: 'Daily',
      autoSetOn: 'Auto-scan enabled (every {hours}h)',
      autoSetOff: 'Switched to manual scan',
      exportCsv: 'Export CSV',
      clearData: 'Clear Data',
      clearDataConfirm: 'Delete all local snapshots, baseline, and history? This cannot be undone.',
      dataCleared: 'Local data cleared',

      // CSV export
      csvColType: 'Type',
      csvColName: 'Name',
      csvColHandle: 'Handle',
      csvColId: 'User ID',
      csvColTime: 'Time',
      csvColUrl: 'Profile URL',

      // Scan done summary
      engineFastApi: '⚡ Fast API Scan',
      enginePageDom: 'Page Scan',
      scanDoneFirst: '{engine} · Baseline saved: {followers} followers · {following} following ({notBack} not back). Changes will be tracked from the next scan.',
      scanDoneNoChange: '{engine} ({followers} followers · {following} following): No changes since last scan',
      scanDoneChanged: '{engine} · Changes detected ({followers} followers · {following} following): {changes}',
      diffNewFollowers: '+{n} new followers',
      diffUnfollowers: '-{n} unfollowers',
      diffNewFollowing: '+{n} following',
      diffUnfollowing: '-{n} unfollowed',
      diffSep: ', ',

      // Relative time
      timeJustNow: 'just now',
      timeMinAgo: '{n}m ago',
      timeHourAgo: '{n}h ago',
      timeDayAgo: '{n}d ago',

      // Background status & errors
      bgAuthWaiting: 'Please complete sign-in in the popup X window; authorization will finish automatically…',
      bgSessionExpired: 'X login session expired or signed out. Please sign in again.',
      bgNotLoggedIn: 'No active X login detected. Click below to sign in and authorize.',
      bgPendingConsent: 'X account detected in your browser. Confirm local authorization to start.',
      bgAccountSwitched: 'Your browser X account changed. Please confirm to switch and authorize.',
      bgAuthorized: 'Authorized',
      bgAuthTimeout: 'Sign-in timed out. Please click "Sign in & Authorize X" again.',
      bgAuthDoneInfo: 'Authorized: Connected to {name}',
      bgAuthAlready: 'Already authorized',
      bgAuthCancelled: 'Authorization cancelled',
      bgAuthWindowClosed: 'Login window closed',
      bgConfirmNoSession: 'No active X login detected. Please sign in to x.com first.',
      bgConfirmSuccess: 'Connected to {name}',
      bgScanCancelled: 'Scan cancelled',
      bgScanInProgress: 'Scan already in progress',
      bgStopped: 'Stopped',
      bgTimeoutErr: 'Request timed out ({sec}s): {url}',
      bgRateLimit: 'X API rate limit hit (429). Please try again in 15 minutes.',
      bgAuthInvalidHttp: 'X session expired or blocked (HTTP {status}). Refresh x.com and re-authorize.',
      bgHttpErr: 'X API returned HTTP {status}',
      bgNonJson: 'X API returned non-JSON data. Please verify you are signed in to x.com.',
      bgGqlErr: 'X API error: {msg}',
      bgLabelFollowers: 'Followers',
      bgLabelFollowing: 'Following',
      bgProgressVerifying: 'Verifying X session and authorization…',
      bgNeedLocalAuth: 'Please confirm local authorization for the current X account first.',
      bgProgressLearned: '⚡ Fast-scanning via learned X API…',
      bgProgressGraphql: '⚡ Fast-scanning via X GraphQL API…',
      bgProgressRest: '⚡ Trying fast background API (no popup)…',
      bgProgressFastPage: '⚡ Fast-fetching {label}: page {page}, {count} users…',
      bgProgressApiPage: 'Fetching {label}: page {page}, {count} users…',
      bgProgressPageScanStart: 'Starting accelerated page scan (learning API in parallel)…',
      bgProgressOpenList: 'Opening {label} page…',
      bgProgressWaitList: 'Waiting for {label} to load…',
      bgProgressListEmpty: '{label} is empty (0 users)',
      bgProgressDomPage: 'Scanning {label}: {count} users collected…',
      bgProgressResolvingHandle: 'Resolving your X username…',
      bgErrNoHandle: 'Could not detect your X username. Open your X profile page once and retry.',
      bgErrWindowClosed: 'Scan window was closed; scan aborted.',
      bgErrWindowCreate: 'Failed to create scan window.',
      bgErrSessionLost: 'X login session expired. Please re-authorize.',
      bgErrEmptyScan: 'No followers or following data read{diag}. The page may not have finished loading; your existing local baseline was preserved. Please retry.',
      bgErrFollowersDrop: 'Followers list looked incomplete (previously {prev}, now 0). Save aborted to prevent false unfollows; please retry.',
      bgErrFollowingDrop: 'Following list looked incomplete (previously {prev}, now 0). Save aborted to prevent false unfollows; please retry.',
      bgDiagFmt: ' (path:{path}, cells:{cells}, imgs:{imgs})',
      bgHelperBannerInit: 'X Follower Watch: Scanning {label}. This window will close automatically…',
      bgHelperBannerCount: 'X Follower Watch: Scanning {label} ({count} collected). Will close automatically…',
      bgCalBanner: 'X Follower Watch: Capturing live X endpoints. This window will close automatically…',
      bgHelperBannerDefault: 'X Follower Watch: Scanning automatically. This window will close when done…'
    }
  };

  function detectBrowserLang() {
    let raw = '';
    try {
      if (typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getUILanguage === 'function') {
        raw = chrome.i18n.getUILanguage() || '';
      }
    } catch (e) {}
    if (!raw && typeof navigator !== 'undefined' && navigator.language) {
      raw = navigator.language;
    }
    return String(raw).toLowerCase().startsWith('zh') ? 'zh' : 'en';
  }

  function resolveLang(settingLang) {
    if (settingLang === 'zh' || settingLang === 'en') return settingLang;
    return detectBrowserLang();
  }

  function t(lang, key, params) {
    const code = resolveLang(lang);
    const dict = MESSAGES[code] || MESSAGES.zh;
    let str = dict[key];
    if (str == null) str = MESSAGES.zh[key] || key;
    if (params && typeof params === 'object') {
      str = str.replace(/\{(\w+)\}/g, (_, k) => (params[k] != null ? String(params[k]) : ''));
    }
    return str;
  }

  function relTime(ts, lang) {
    if (!ts) return '-';
    const code = resolveLang(lang);
    const diff = Date.now() - ts;
    const min = Math.floor(diff / 60000);
    if (min < 1) return t(code, 'timeJustNow');
    if (min < 60) return t(code, 'timeMinAgo', { n: min });
    const h = Math.floor(min / 60);
    if (h < 24) return t(code, 'timeHourAgo', { n: h });
    const d = Math.floor(h / 24);
    if (d < 30) return t(code, 'timeDayAgo', { n: d });
    return new Date(ts).toLocaleDateString(code === 'en' ? 'en-US' : 'zh-CN');
  }

  function fmtTime(ts, lang) {
    if (!ts) return '-';
    const code = resolveLang(lang);
    return new Date(ts).toLocaleString(code === 'en' ? 'en-US' : 'zh-CN', { hour12: false });
  }

  root.XFW_I18N = {
    MESSAGES,
    detectBrowserLang,
    resolveLang,
    t,
    relTime,
    fmtTime
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
