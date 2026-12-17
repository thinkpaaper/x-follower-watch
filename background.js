/* X 关注观测 / X Follower Watch - 后台核心服务 (Manifest V3 Service Worker)
 * 所有数据仅保存在 chrome.storage.local，绝不上传任何第三方服务器。
 */

importScripts('i18n.js');

let cachedLang = XFW_I18N.resolveLang('auto');
function tr(key, params) {
  return XFW_I18N.t(cachedLang, key, params);
}
async function syncLangFromStorage() {
  try {
    const { settings } = await chrome.storage.local.get('settings');
    cachedLang = XFW_I18N.resolveLang(settings && settings.language);
  } catch (e) {}
  return cachedLang;
}
syncLangFromStorage();

const MAX_PAGES = 50;                    // 每列表最多 50 页
const PAGE_DELAY_MS = 450;               // 接口翻页间隔（约 2 req/s，兼顾极速与防限流）
const EVENT_CAP = 1500;                  // 最多保留变化记录条数
const QID_TTL_MS = 7 * 24 * 3600 * 1000; // 脚本解析 queryId 缓存 7 天
const CAP_TTL_MS = 30 * 24 * 3600 * 1000;// 真实抓包记录缓存 30 天
const PROFILE_TTL_MS = 6 * 3600 * 1000;  // 账号资料缓存 6 小时
const AUTO_SCAN_ALARM = 'xfw-auto-scan';

let scanning = false;
let cancelRequested = false;
let scanAbortController = null;
let currentScanStatus = '';
let authSession = null; // 内存缓存 + 持久化到 storage.session 防止 MV3 SW 休眠丢失
let authPollTimer = null;
const recentGraphqlOps = []; // 记录最近观测到的 GraphQL 接口名，便于诊断与兼容

function normalizeCapturedOp(opName) {
  if (!opName) return null;
  if (opName === 'Followers' || opName === 'Following') return opName;
  if (opName === 'UserByRestId' || opName === 'UserByScreenName' || opName === 'Viewer') return opName;
  if (opName === 'BlueVerifiedFollowers' || opName === 'VerifiedFollowers') return opName;
  // 兼容 X 未来可能的后缀/前缀变体
  if (/follower/i.test(opName) && !/verified|know|you_follow|count|suggest/i.test(opName)) {
    return 'Followers';
  }
  if (/following/i.test(opName) && !/follower|count|suggest/i.test(opName)) {
    return 'Following';
  }
  return null;
}

async function recordCapturedGraphqlUrl(rawUrl, bearer) {
  const urlStr = String(rawUrl || '');
  const m = urlStr.match(
    /(https?:\/\/[^/]+(?:\/i\/api)?\/graphql)\/([^/?#]+)\/([A-Za-z0-9_]+)(?:[/?#]|$)/
  );
  if (!m) return false;
  const baseUrl = m[1];
  const id = m[2];
  const rawOp = m[3];

  if (!recentGraphqlOps.includes(rawOp)) {
    recentGraphqlOps.unshift(rawOp);
    if (recentGraphqlOps.length > 20) recentGraphqlOps.pop();
  }

  const normalizedOp = normalizeCapturedOp(rawOp);
  if (!normalizedOp) return false;

  const search = urlStr.includes('?') ? urlStr.split('?')[1] : '';
  const { endpointCapture } = await chrome.storage.local.get('endpointCapture');
  const cap = endpointCapture || {};
  // 若已捕获到精确名称 Followers/Following，不要被模糊匹配覆盖
  const isExact = rawOp === normalizedOp;
  const prev = cap[normalizedOp];
  if (prev && prev.exact && !isExact && Date.now() - prev.at < CAP_TTL_MS) {
    return false;
  }

  cap[normalizedOp] = {
    id,
    opName: rawOp,
    exact: isExact,
    baseUrl,
    search,
    at: Date.now()
  };
  const toSave = { endpointCapture: cap };
  if (bearer) toSave.capturedBearer = bearer;
  await chrome.storage.local.set(toSave);

  if (normalizedOp === 'Followers' || normalizedOp === 'Following') {
    const endpointsReady = await getEndpointsStatus();
    broadcast({ type: 'endpoints-updated', endpointsReady });
  }
  return true;
}

function throwIfCancelled() {
  if (cancelRequested || (scanAbortController && scanAbortController.signal.aborted)) {
    const err = new Error(tr('bgScanCancelled'));
    err.code = 'SCAN_CANCELLED';
    throw err;
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 10000, linkScanAbort = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let onScanAbort = null;
  if (linkScanAbort && scanAbortController) {
    if (scanAbortController.signal.aborted) {
      clearTimeout(timer);
      const err = new Error(tr('bgScanCancelled'));
      err.code = 'SCAN_CANCELLED';
      throw err;
    }
    onScanAbort = () => controller.abort();
    scanAbortController.signal.addEventListener('abort', onScanAbort, { once: true });
  }
  try {
    return await fetch(url, Object.assign({}, options, { signal: controller.signal }));
  } catch (e) {
    if (linkScanAbort && cancelRequested) {
      const err = new Error(tr('bgScanCancelled'));
      err.code = 'SCAN_CANCELLED';
      throw err;
    }
    if (e && e.name === 'AbortError') {
      throw new Error(tr('bgTimeoutErr', { sec: Math.round(timeoutMs / 1000), url: url.slice(0, 60) }));
    }
    throw e;
  } finally {
    clearTimeout(timer);
    if (onScanAbort && scanAbortController) {
      scanAbortController.signal.removeEventListener('abort', onScanAbort);
    }
  }
}

function sendTabMsgWithTimeout(tabId, msg, timeoutMs = 5000) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);
    try {
      chrome.tabs.sendMessage(tabId, msg, (resp) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (chrome.runtime.lastError) resolve(null);
        else resolve(resp || null);
      });
    } catch (e) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(null);
      }
    }
  });
}

const SESSION_STORE = chrome.storage.session || chrome.storage.local;

async function loadAuthSession() {
  if (authSession) return authSession;
  try {
    const { pendingAuthSession } = await SESSION_STORE.get('pendingAuthSession');
    if (pendingAuthSession) {
      // 超时（5 分钟）或登录窗已关闭则自动清理
      if (Date.now() - pendingAuthSession.startedAt > 5 * 60 * 1000) {
        await SESSION_STORE.remove('pendingAuthSession');
        return null;
      }
      if (pendingAuthSession.windowId) {
        try {
          await chrome.windows.get(pendingAuthSession.windowId);
        } catch (e) {
          await SESSION_STORE.remove('pendingAuthSession');
          return null;
        }
      }
      authSession = pendingAuthSession;
      return authSession;
    }
  } catch (e) {}
  return null;
}

async function saveAuthSession(session) {
  authSession = session;
  try {
    if (session) {
      await SESSION_STORE.set({ pendingAuthSession: session });
    } else {
      await SESSION_STORE.remove('pendingAuthSession');
    }
  } catch (e) {}
}

const BASE_FEATURES = {
  responsive_web_graphql_exclude_directive_enabled: true,
  verified_phone_label_enabled: false,
  responsive_web_graphql_timeline_navigation_enabled: true,
  responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
  creator_subscriptions_tweet_preview_api_enabled: true,
  communities_web_enable_tweet_community_results_fetch: true,
  c9s_tweet_anatomy_moderator_badge_enabled: true,
  tweetypie_unmention_optimization_enabled: true,
  responsive_web_edit_tweet_api_enabled: true,
  graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
  view_counts_everywhere_api_enabled: true,
  longform_notetweets_consumption_enabled: true,
  responsive_web_twitter_article_tweet_consumption_enabled: true,
  tweet_awards_web_tipping_enabled: false,
  creator_subscriptions_quote_tweet_preview_enabled: false,
  freedom_of_speech_not_reach_fetch_enabled: true,
  standardized_nudges_misinfo: true,
  tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
  longform_notetweets_rich_text_read_enabled: true,
  longform_notetweets_inline_media_enabled: true,
  rweb_video_timestamps_enabled: true,
  responsive_web_enhance_cards_enabled: false,
  subscriptions_verification_info_is_identity_verified_enabled: true,
  subscriptions_verification_info_verified_since_enabled: true,
  rweb_tipjar_consumption_enabled: true,
  responsive_web_profile_redirect_enabled: false,
  subscriptions_feature_can_gift_premium: true,
  premium_content_api_read_enabled: false,
  responsive_web_grok_analyze_button_fetch_trends_enabled: false,
  responsive_web_grok_analyze_post_followups_enabled: false,
  responsive_web_grok_share_attachment_enabled: false,
  responsive_web_jetfuel_frame: false,
  profile_label_improvements_pcf_label_in_post_enabled: false,
  articles_preview_enabled: true,
  rweb_lists_timeline_redesign_enabled: true,
  blue_business_profile_image_shape_enabled: true,
  responsive_web_text_conversations_enabled: false,
  vibe_api_enabled: false,
  interactive_text_enabled: false
};

/* ---------- 基础工具与广播 ---------- */

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function queryXTabs() {
  try {
    return await chrome.tabs.query({
      url: ['https://x.com/*', 'https://twitter.com/*']
    });
  } catch (e) {
    return [];
  }
}

async function broadcast(msg) {
  chrome.runtime.sendMessage(msg).catch(() => {});
  const tabs = await queryXTabs();
  for (const tab of tabs) {
    if (tab && tab.id) {
      chrome.tabs.sendMessage(tab.id, msg).catch(() => {});
    }
  }
}

function setProgress(text) {
  currentScanStatus = text || '';
  broadcast({ type: 'scan-progress', text: currentScanStatus, scanning });
}

async function getBearer() {
  const { capturedBearer } = await chrome.storage.local.get('capturedBearer');
  return capturedBearer || null;
}

function buildApiHeaders(ct0, bearer) {
  const headers = {
    'x-csrf-token': ct0,
    'content-type': 'application/json',
    'x-twitter-active-user': 'yes',
    'x-twitter-auth-type': 'OAuth2Session',
    'x-twitter-client-language': 'zh-cn'
  };
  if (bearer) headers.authorization = bearer;
  return headers;
}

function parseUserIdFromTwid(twid) {
  if (!twid) return null;
  try {
    const decoded = decodeURIComponent(twid);
    const m = decoded.match(/u=(\d+)/);
    return m ? m[1] : null;
  } catch (e) {
    const m = String(twid).match(/u=(\d+)/);
    return m ? m[1] : null;
  }
}

function pickBestXCookie(list, preferredStoreId) {
  if (!list || !list.length) return null;
  const xCookies = list.filter((c) => {
    const d = (c.domain || '').toLowerCase();
    return d === 'x.com' || d.endsWith('.x.com') || d === 'twitter.com' || d.endsWith('.twitter.com');
  });
  if (!xCookies.length) return null;
  xCookies.sort((a, b) => {
    const score = (c) => {
      let s = 0;
      const d = (c.domain || '').toLowerCase();
      if (d === 'x.com' || d === '.x.com') s += 100;
      if (preferredStoreId && c.storeId === preferredStoreId) s += 50;
      if (c.secure) s += 10;
      return s;
    };
    return score(b) - score(a);
  });
  return xCookies[0];
}

async function getStoreIdForTab(tabId) {
  if (!tabId) return null;
  try {
    const stores = await chrome.cookies.getAllCookieStores();
    for (const s of stores) {
      if (s.tabIds && s.tabIds.includes(tabId)) return s.id;
    }
  } catch (e) {}
  return null;
}

async function readTabContext(tabId, includeScripts = false) {
  if (!tabId) return null;
  const resp = await sendTabMsgWithTimeout(
    tabId,
    {
      type: 'read-page-context',
      includeScripts
    },
    2500
  );
  if (resp && resp.ok) return resp;
  return null;
}

async function pickPreferredXTab(preferredTabId) {
  const tabs = await queryXTabs();
  if (!tabs.length) return null;
  if (preferredTabId) {
    const exact = tabs.find((t) => t.id === preferredTabId);
    if (exact) return exact;
  }
  // 优先活跃且非登录流、已加载完成的 x.com 标签页
  const sorted = [...tabs].sort((a, b) => {
    const score = (t) => {
      let s = 0;
      if ((t.url || '').startsWith('https://x.com/')) s += 40;
      if (t.active) s += 30;
      if (t.status === 'complete') s += 20;
      if ((t.url || '').includes('/i/flow/login')) s -= 50;
      return s;
    };
    return score(b) - score(a);
  });
  return sorted[0] || null;
}

/* ---------- 多层 X 登录检测与账号识别 ---------- */

async function getRawAuth(preferredTabId) {
  const storeId = await getStoreIdForTab(preferredTabId);

  let ct0Cookie = null;
  let twidCookie = null;

  try {
    const [ct0List, twidList] = await Promise.all([
      chrome.cookies.getAll({ name: 'ct0' }),
      chrome.cookies.getAll({ name: 'twid' })
    ]);
    ct0Cookie = pickBestXCookie(ct0List, storeId);
    twidCookie = pickBestXCookie(twidList, storeId);
  } catch (e) {}

  let ct0 = ct0Cookie ? ct0Cookie.value : null;
  let userId = twidCookie ? parseUserIdFromTwid(twidCookie.value) : null;
  let origin = 'https://x.com';
  if (twidCookie && (twidCookie.domain || '').includes('twitter.com') && !((ct0Cookie && (ct0Cookie.domain || '').includes('x.com')))) {
    origin = 'https://twitter.com';
  }

  // 兜底：若 Chrome Cookies API 因分区等原因未能读到，尝试从已打开的 X 标签页读取
  if (!ct0 || !userId) {
    const tab = await pickPreferredXTab(preferredTabId);
    if (tab) {
      const ctx = await readTabContext(tab.id, false);
      if (ctx && ctx.cookieInfo) {
        if (!ct0 && ctx.cookieInfo.ct0) ct0 = ctx.cookieInfo.ct0;
        if (!userId && ctx.cookieInfo.userId) userId = ctx.cookieInfo.userId;
      }
      if (!userId && ctx && ctx.initialProfile && ctx.initialProfile.userId) {
        userId = ctx.initialProfile.userId;
      }
    }
  }

  if (!ct0 || !userId) {
    return null;
  }

  return {
    ct0,
    userId: String(userId),
    origin
  };
}

/* ---------- 同源优先请求（带严格超时与取消支持） ---------- */

async function smartFetch(url, headers, preferredTabId, options = {}) {
  const timeoutMs = options.timeoutMs || 12000;
  const linkScanAbort = !!options.linkScanAbort;
  const method = options.method || 'GET';
  const body = options.body != null ? options.body : null;
  if (linkScanAbort) throwIfCancelled();

  const targetOrigin = (() => {
    try {
      return new URL(url).origin;
    } catch (e) {
      return '';
    }
  })();

  // 若存在同源 X 标签页，优先通过页面上下文发起请求（原生 Origin/Referer/Cookie）
  const tabs = await queryXTabs();
  const orderedTabs = [...tabs].sort((a, b) => {
    const score = (t) => {
      let s = 0;
      if (preferredTabId && t.id === preferredTabId) s += 50;
      if (t.active) s += 20;
      if (t.status === 'complete') s += 15;
      if ((t.url || '').includes('/i/flow/login')) s -= 40;
      return s;
    };
    return score(b) - score(a);
  });

  for (const tab of orderedTabs.slice(0, 2)) {
    if (!tab.url || !targetOrigin) continue;
    const sameOrigin = tab.url.startsWith(targetOrigin + '/');
    const apiFromXTab =
      targetOrigin === 'https://api.x.com' &&
      (tab.url.startsWith('https://x.com/') || tab.url.startsWith('https://twitter.com/'));
    if (!sameOrigin && !apiFromXTab) continue;
    if (linkScanAbort) throwIfCancelled();
    const res = await sendTabMsgWithTimeout(
      tab.id,
      {
        type: 'page-fetch',
        url,
        method,
        body,
        headers,
        timeoutMs
      },
      timeoutMs + 1500
    );
    if (linkScanAbort) throwIfCancelled();
    if (res && typeof res.status === 'number' && res.status > 0) {
      return res;
    }
  }

  // 回退：后台 Service Worker 直接请求
  const fetchOpts = {
    method,
    headers,
    credentials: 'include'
  };
  if (body != null && method !== 'GET' && method !== 'HEAD') {
    fetchOpts.body = body;
  }
  const resp = await fetchWithTimeout(url, fetchOpts, timeoutMs, linkScanAbort);
  const text = await resp.text();
  return {
    ok: resp.ok,
    status: resp.status,
    statusText: resp.statusText,
    text
  };
}

/* ---------- 当前账号资料解析 ---------- */

async function saveProfileToCacheAndAuth(userId, patch) {
  if (!userId || !patch) return;
  const { profileCache, authRecord } = await chrome.storage.local.get(['profileCache', 'authRecord']);
  const cacheMap = profileCache || {};
  const prev = cacheMap[userId] || { userId };
  const merged = {
    userId: String(userId),
    handle: patch.handle || prev.handle || null,
    name: patch.name || prev.name || patch.handle || prev.handle || null,
    avatar: patch.avatar || prev.avatar || null,
    followersCount: typeof patch.followersCount === 'number' ? patch.followersCount : prev.followersCount,
    followingCount: typeof patch.followingCount === 'number' ? patch.followingCount : prev.followingCount,
    at: Date.now()
  };
  cacheMap[userId] = merged;
  const toSave = { profileCache: cacheMap };

  let authChanged = false;
  if (authRecord && String(authRecord.userId) === String(userId)) {
    const nextAuth = Object.assign({}, authRecord, {
      handle: merged.handle || authRecord.handle,
      name: merged.name || authRecord.name,
      avatar: merged.avatar || authRecord.avatar
    });
    if (
      nextAuth.handle !== authRecord.handle ||
      nextAuth.name !== authRecord.name ||
      nextAuth.avatar !== authRecord.avatar
    ) {
      toSave.authRecord = nextAuth;
      authChanged = true;
    }
  }
  await chrome.storage.local.set(toSave);
  return { merged, authChanged };
}

async function resolveAccountProfile(rawAuth, preferredTabId, forceRefresh = false) {
  const userId = rawAuth.userId;
  const { profileCache } = await chrome.storage.local.get('profileCache');
  const cacheMap = profileCache || {};
  const cached = cacheMap[userId];

  let profile = {
    userId,
    handle: (cached && cached.handle) || null,
    name: (cached && cached.name && !String(cached.name).startsWith('ID:')) ? cached.name : null,
    avatar: (cached && cached.avatar) || null,
    followersCount: cached ? cached.followersCount : undefined,
    followingCount: cached ? cached.followingCount : undefined
  };

  // 1. 遍历已打开的 X 标签页读取 DOM / __INITIAL_STATE__ / 内联 SSR（零网络开销）
  const tabs = await queryXTabs();
  const ordered = [...tabs].sort((a, b) => {
    const score = (t) => (t.id === preferredTabId ? 50 : 0) + (t.active ? 20 : 0) + (t.status === 'complete' ? 10 : 0);
    return score(b) - score(a);
  });
  for (const tab of ordered.slice(0, 3)) {
    if (profile.handle && profile.name && profile.avatar) break;
    const ctx = await readTabContext(tab.id, false);
    if (!ctx) continue;
    const ip = ctx.initialProfile;
    if (ip && (!ip.userId || String(ip.userId) === userId)) {
      if (ip.handle && !profile.handle) profile.handle = ip.handle;
      if (ip.name && !profile.name) profile.name = ip.name;
      if (ip.avatar && !profile.avatar) profile.avatar = ip.avatar;
      if (typeof ip.followersCount === 'number') profile.followersCount = ip.followersCount;
      if (typeof ip.followingCount === 'number') profile.followingCount = ip.followingCount;
    }
    const dp = ctx.domProfile;
    if (dp) {
      if (dp.handle && !profile.handle) profile.handle = dp.handle;
      if (dp.name && !profile.name) profile.name = dp.name;
      if (dp.avatar && !profile.avatar) profile.avatar = dp.avatar;
    }
  }

  const cacheFresh = cached && cached.at && Date.now() - cached.at < PROFILE_TTL_MS && cached.handle && cached.avatar;
  const bearer = await getBearer();

  // 2. 若仍缺少 handle 或头像，且已捕获页面 Bearer，尝试 verify_credentials.json
  if (bearer && (!profile.handle || !profile.avatar) && (!cacheFresh || forceRefresh)) {
    const urls = [
      `${rawAuth.origin}/i/api/1.1/account/verify_credentials.json?skip_status=true&include_entities=false`,
      'https://api.x.com/1.1/account/verify_credentials.json?skip_status=true&include_entities=false'
    ];
    for (const u of urls) {
      try {
        const res = await smartFetch(u, buildApiHeaders(rawAuth.ct0, bearer), preferredTabId, { timeoutMs: 5000 });
        if (res.ok && res.text) {
          const json = JSON.parse(res.text);
          if (json && (json.screen_name || json.name)) {
            if (json.screen_name && !profile.handle) profile.handle = json.screen_name;
            if (json.name && !profile.name) profile.name = json.name;
            if (json.profile_image_url_https && !profile.avatar) profile.avatar = json.profile_image_url_https;
            break;
          }
        }
      } catch (e) {}
    }
  }

  // 3. 若仍缺少 handle，且已捕获页面 Bearer，尝试 account/settings.json
  if (bearer && !profile.handle && (!cacheFresh || forceRefresh)) {
    const urls = [
      `${rawAuth.origin}/i/api/1.1/account/settings.json`,
      'https://api.x.com/1.1/account/settings.json'
    ];
    for (const u of urls) {
      try {
        const res = await smartFetch(u, buildApiHeaders(rawAuth.ct0, bearer), preferredTabId, { timeoutMs: 5000 });
        if (res.ok && res.text) {
          const json = JSON.parse(res.text);
          if (json && json.screen_name) {
            profile.handle = json.screen_name;
            break;
          }
        }
      } catch (e) {}
    }
  }

  // 4. 若缺少昵称或头像，且已捕获页面 Bearer，尝试 UserByRestId / UserByScreenName 接口
  if (bearer && (!profile.name || !profile.avatar) && (!cacheFresh || forceRefresh)) {
    try {
      const { endpointCapture } = await chrome.storage.local.get('endpointCapture');
      const cap = endpointCapture || {};
      let fetched = false;

      if (cap.UserByRestId && cap.UserByRestId.id) {
        const base = cap.UserByRestId.baseUrl || `${rawAuth.origin}/i/api/graphql`;
        const sp = new URLSearchParams(cap.UserByRestId.search || '');
        const vars = { userId, withSafetyModeUserFields: true };
        let url = `${base}/${cap.UserByRestId.id}/UserByRestId?variables=${encodeURIComponent(JSON.stringify(vars))}`;
        if (sp.get('features')) url += `&features=${encodeURIComponent(sp.get('features'))}`;
        const res = await smartFetch(url, buildApiHeaders(rawAuth.ct0, bearer), preferredTabId, { timeoutMs: 5000 });
        if (res.ok && res.text) {
          const json = JSON.parse(res.text);
          const u = extractUser(json?.data?.user?.result);
          if (u) {
            profile.handle = profile.handle || u.handle;
            profile.name = profile.name || u.name;
            profile.avatar = profile.avatar || u.avatar;
            fetched = true;
          }
        }
      }

      if (!fetched && profile.handle && cap.UserByScreenName && cap.UserByScreenName.id) {
        const base = cap.UserByScreenName.baseUrl || `${rawAuth.origin}/i/api/graphql`;
        const sp = new URLSearchParams(cap.UserByScreenName.search || '');
        const vars = { screen_name: profile.handle, withSafetyModeUserFields: true };
        let url = `${base}/${cap.UserByScreenName.id}/UserByScreenName?variables=${encodeURIComponent(JSON.stringify(vars))}`;
        if (sp.get('features')) url += `&features=${encodeURIComponent(sp.get('features'))}`;
        const res = await smartFetch(url, buildApiHeaders(rawAuth.ct0, bearer), preferredTabId, { timeoutMs: 5000 });
        if (res.ok && res.text) {
          const json = JSON.parse(res.text);
          const u = extractUser(json?.data?.user?.result);
          if (u) {
            profile.handle = profile.handle || u.handle;
            profile.name = profile.name || u.name;
            profile.avatar = profile.avatar || u.avatar;
          }
        }
      }
    } catch (e) {}
  }

  if (!profile.name && profile.handle) profile.name = profile.handle;

  await saveProfileToCacheAndAuth(userId, profile);
  return profile;
}

/* ---------- 授权状态管理与完整登录流程 ---------- */

async function getEndpointsStatus() {
  const { endpointCapture, endpointCache } = await chrome.storage.local.get([
    'endpointCapture',
    'endpointCache'
  ]);
  const cap = endpointCapture || {};
  const cache = endpointCache || {};
  const capValid = (op) => !!(cap[op] && Date.now() - cap[op].at < CAP_TTL_MS);
  const cacheValid = !!(cache.ids && cache.at && Date.now() - cache.at < QID_TTL_MS);
  return {
    followers: capValid('Followers') || (cacheValid && !!cache.ids.Followers),
    following: capValid('Following') || (cacheValid && !!cache.ids.Following),
    capturedFollowers: capValid('Followers'),
    capturedFollowing: capValid('Following')
  };
}

async function getAuthStatus(preferredTabId) {
  await syncLangFromStorage();
  const [rawAuth, tabs, storage, endpointsReady, activeSession] = await Promise.all([
    getRawAuth(preferredTabId),
    queryXTabs(),
    chrome.storage.local.get(['authRecord', 'settings']),
    getEndpointsStatus(),
    loadAuthSession()
  ]);

  const authRecord = storage.authRecord || null;
  const xTabOpen = tabs.length > 0;

  if (activeSession) {
    return {
      status: 'authorizing',
      detected: !!rawAuth,
      xTabOpen,
      account: null,
      authorizedAccount: authRecord,
      endpointsReady,
      message: tr('bgAuthWaiting')
    };
  }

  if (!rawAuth) {
    return {
      status: 'not_logged_in',
      detected: false,
      xTabOpen,
      account: null,
      authorizedAccount: authRecord,
      endpointsReady,
      message: authRecord ? tr('bgSessionExpired') : tr('bgNotLoggedIn')
    };
  }

  const account = await resolveAccountProfile(rawAuth, preferredTabId);

  if (!authRecord) {
    return {
      status: 'pending_consent',
      detected: true,
      xTabOpen,
      account,
      authorizedAccount: null,
      endpointsReady,
      message: tr('bgPendingConsent')
    };
  }

  if (String(authRecord.userId) !== String(rawAuth.userId)) {
    return {
      status: 'account_switched',
      detected: true,
      xTabOpen,
      account,
      authorizedAccount: authRecord,
      endpointsReady,
      message: tr('bgAccountSwitched')
    };
  }

  // 同步最新的昵称/头像/handle 到 authRecord
  if (
    (account.handle && account.handle !== authRecord.handle) ||
    (account.name && account.name !== authRecord.name) ||
    (account.avatar && account.avatar !== authRecord.avatar)
  ) {
    const updated = Object.assign({}, authRecord, {
      handle: account.handle || authRecord.handle,
      name: account.name || authRecord.name,
      avatar: account.avatar || authRecord.avatar
    });
    await chrome.storage.local.set({ authRecord: updated });
    return {
      status: 'authorized',
      detected: true,
      xTabOpen,
      account: updated,
      authorizedAccount: updated,
      endpointsReady,
      message: tr('bgAuthorized')
    };
  }

  const mergedAccount = Object.assign({}, authRecord, account);
  if (!mergedAccount.handle) {
    resolveHandleViaRedirect(rawAuth.userId, preferredTabId).catch(() => {});
  }

  return {
    status: 'authorized',
    detected: true,
    xTabOpen,
    account: mergedAccount,
    authorizedAccount: authRecord,
    endpointsReady,
    message: tr('bgAuthorized')
  };
}

async function cleanupAuthSession() {
  if (authPollTimer) {
    clearInterval(authPollTimer);
    authPollTimer = null;
  }
  await saveAuthSession(null);
}

async function checkAuthSessionCompletion() {
  const session = await loadAuthSession();
  if (!session) return;

  // 超时保护（5 分钟）
  if (Date.now() - session.startedAt > 5 * 60 * 1000) {
    await cleanupAuthSession();
    const auth = await getAuthStatus();
    broadcast({ type: 'auth-updated', auth, info: tr('bgAuthTimeout') });
    return;
  }

  const rawAuth = await getRawAuth(session.tabId);
  if (!rawAuth) return;
  if (session.forceSwitch && session.prevUserId && rawAuth.userId === session.prevUserId) {
    return;
  }

  // 登录成功！自动解析账号信息并完成本地授权
  await cleanupAuthSession();

  const account = await resolveAccountProfile(rawAuth, session.tabId, true);
  const authRecord = {
    userId: rawAuth.userId,
    handle: account.handle || null,
    name: account.name || account.handle || ('ID:' + rawAuth.userId),
    avatar: account.avatar || null,
    authorizedAt: Date.now()
  };
  await chrome.storage.local.set({ authRecord });

  // 关闭我们主动弹出的登录小窗
  if (session.windowId) {
    chrome.windows.remove(session.windowId).catch(() => {});
  }

  const auth = await getAuthStatus();
  broadcast({
    type: 'auth-updated',
    auth,
    justAuthorized: true,
    info: tr('bgAuthDoneInfo', { name: authRecord.handle ? '@' + authRecord.handle : authRecord.name })
  });
  if (!authRecord.handle) {
    resolveHandleViaRedirect(rawAuth.userId, null).catch(() => {});
  }
}

async function startLoginFlow(options = {}) {
  const preferredTabId = options.tabId || null;
  const forceSwitch = !!options.forceSwitch;

  const existing = await loadAuthSession();
  // 若已有登录窗口在运行，聚焦它即可
  if (existing && existing.windowId) {
    try {
      await chrome.windows.update(existing.windowId, { focused: true });
      const auth = await getAuthStatus(preferredTabId);
      return { ok: true, auth };
    } catch (e) {
      await cleanupAuthSession();
    }
  }

  const rawAuth = await getRawAuth(preferredTabId);

  // 如果已经登录且并非强制切换账号：
  if (rawAuth && !forceSwitch) {
    const auth = await getAuthStatus(preferredTabId);
    if (auth.status === 'authorized') {
      return { ok: true, auth, info: tr('bgAuthAlready') };
    }
    // 已检测到登录态但尚未本地确认 -> 直接返回待确认态，由 UI 展示授权确认卡
    broadcast({ type: 'auth-updated', auth });
    return { ok: true, auth, needsConsent: true };
  }

  // 打开专属 X 授权登录弹窗
  const loginUrl =
    forceSwitch && rawAuth
      ? 'https://x.com/logout'
      : 'https://x.com/i/flow/login';

  let win = null;
  let tabId = null;
  try {
    win = await chrome.windows.create({
      url: loginUrl,
      type: 'popup',
      width: 520,
      height: 700,
      focused: true
    });
    tabId = win && win.tabs && win.tabs[0] ? win.tabs[0].id : null;
  } catch (e) {
    const tab = await chrome.tabs.create({ url: loginUrl, active: true });
    tabId = tab ? tab.id : null;
  }

  await saveAuthSession({
    windowId: win ? win.id : null,
    tabId,
    startedAt: Date.now(),
    prevUserId: rawAuth ? rawAuth.userId : null,
    forceSwitch
  });

  if (authPollTimer) clearInterval(authPollTimer);
  authPollTimer = setInterval(() => {
    checkAuthSessionCompletion().catch(() => {});
  }, 1500);

  const auth = await getAuthStatus(preferredTabId);
  broadcast({ type: 'auth-updated', auth });
  return { ok: true, auth };
}

async function cancelLoginFlow() {
  const existing = await loadAuthSession();
  if (existing) {
    const winId = existing.windowId;
    await cleanupAuthSession();
    if (winId) chrome.windows.remove(winId).catch(() => {});
  }
  const auth = await getAuthStatus();
  broadcast({ type: 'auth-updated', auth, info: tr('bgAuthCancelled') });
  return { ok: true, auth };
}

let resolvingHandleInFlight = false;

async function resolveHandleViaRedirect(userId, preferredTabId) {
  if (!userId || resolvingHandleInFlight) return null;
  resolvingHandleInFlight = true;
  let helperTab = null;
  try {
    helperTab = await chrome.tabs.create({
      url: `https://x.com/i/user/${userId}`,
      active: false
    });
    const start = Date.now();
    let foundHandle = null;
    while (Date.now() - start < 10000) {
      try {
        const t = await chrome.tabs.get(helperTab.id);
        const u = (t && t.url) || '';
        const m = u.match(/^https:\/\/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,30})(?:[/?#]|$)/);
        if (m && !['i', 'home', 'login', 'logout', 'explore', 'notifications'].includes(m[1].toLowerCase())) {
          foundHandle = m[1];
          // 多等 800ms 让页面顺带拉取头像与昵称
          await sleep(800);
          break;
        }
      } catch (e) {
        break;
      }
      await sleep(350);
    }
    if (foundHandle) {
      // 顺便从该页读一次 DOM 头像/昵称（如果有）
      let extra = {};
      try {
        const ctx = await readTabContext(helperTab.id, false);
        if (ctx && ctx.domProfile) extra = ctx.domProfile;
      } catch (e) {}
      await saveProfileToCacheAndAuth(userId, {
        handle: foundHandle,
        name: extra.name || null,
        avatar: extra.avatar || null
      });
      const auth = await getAuthStatus(preferredTabId);
      broadcast({ type: 'auth-updated', auth });
      return foundHandle;
    }
    return null;
  } catch (e) {
    return null;
  } finally {
    resolvingHandleInFlight = false;
    if (helperTab && helperTab.id) {
      chrome.tabs.remove(helperTab.id).catch(() => {});
    }
  }
}
async function confirmLocalAuth(preferredTabId) {
  await syncLangFromStorage();
  const rawAuth = await getRawAuth(preferredTabId);
  if (!rawAuth) {
    return { ok: false, error: tr('bgConfirmNoSession') };
  }
  const account = await resolveAccountProfile(rawAuth, preferredTabId, true);
  const authRecord = {
    userId: rawAuth.userId,
    handle: account.handle || null,
    name: account.name || account.handle || ('ID:' + rawAuth.userId),
    avatar: account.avatar || null,
    authorizedAt: Date.now()
  };
  await chrome.storage.local.set({ authRecord });
  const auth = await getAuthStatus(preferredTabId);
  broadcast({
    type: 'auth-updated',
    auth,
    justAuthorized: true,
    info: tr('bgConfirmSuccess', { name: authRecord.handle ? '@' + authRecord.handle : authRecord.name })
  });
  // 若未能从 DOM 或 API 立即获取用户名，后台异步通过 /i/user/<id> 静默补全用户名与头像
  if (!authRecord.handle) {
    resolveHandleViaRedirect(rawAuth.userId, preferredTabId).catch(() => {});
  }
  return { ok: true, auth };
}

async function revokeLocalAuth() {
  await syncLangFromStorage();
  await cleanupAuthSession();
  await chrome.storage.local.remove('authRecord');
  const auth = await getAuthStatus();
  broadcast({ type: 'auth-updated', auth, info: tr('authRevoked') });
  return { ok: true, auth };
}

// 监听 Cookie 变化：实时检测 X 登录/登出/切换账号
chrome.cookies.onChanged.addListener((changeInfo) => {
  const c = changeInfo && changeInfo.cookie;
  if (!c) return;
  const domain = (c.domain || '').toLowerCase();
  if (!domain.includes('x.com') && !domain.includes('twitter.com')) return;
  if (c.name !== 'twid' && c.name !== 'ct0') return;

  loadAuthSession().then((session) => {
    if (session) {
      checkAuthSessionCompletion().catch(() => {});
    } else {
      clearTimeout(cookieSyncTimer);
      cookieSyncTimer = setTimeout(async () => {
        const auth = await getAuthStatus();
        broadcast({ type: 'auth-updated', auth });
      }, 600);
    }
  });
});
let cookieSyncTimer = null;

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  loadAuthSession().then((session) => {
    if (!session || tabId !== session.tabId) return;
    const url = changeInfo.url || (tab && tab.url) || '';
    if (session.forceSwitch && changeInfo.status === 'complete') {
      if (url.includes('x.com/logout') || url === 'https://x.com/' || url.includes('?logout=true')) {
        chrome.tabs.update(tabId, { url: 'https://x.com/i/flow/login' }).catch(() => {});
        return;
      }
    }
    if (url.includes('/home') || changeInfo.status === 'complete') {
      checkAuthSessionCompletion().catch(() => {});
    }
  });
});

chrome.windows.onRemoved.addListener((windowId) => {
  loadAuthSession().then(async (session) => {
    if (session && session.windowId === windowId) {
      await cleanupAuthSession();
      const auth = await getAuthStatus();
      broadcast({ type: 'auth-updated', auth, info: tr('bgAuthWindowClosed') });
    }
  });
});

/* ---------- 已捕获接口适配 ---------- */

function captureToEndpoint(cap) {
  if (!cap) return null;
  const ids = {};
  const opNames = {};
  const styles = {};
  const captured = {};
  for (const op of ['Followers', 'Following']) {
    const c = cap[op];
    if (!c || Date.now() - c.at > CAP_TTL_MS) return null;
    ids[op] = c.id;
    opNames[op] = c.opName || op;
    const sp = new URLSearchParams(c.search || '');
    styles[op] = sp.has('features') ? 'legacy' : 'xweb';
    captured[op] = {
      search: c.search || '',
      baseUrl: c.baseUrl || 'https://x.com/i/api/graphql'
    };
  }
  return {
    ids,
    opNames,
    styles,
    captured,
    extraFeatures: { Following: {}, Followers: {} },
    at: Date.now()
  };
}

/* ---------- 列表拉取与响应解析 ---------- */

function extractUser(result) {
  if (!result) return null;
  if (result.user) result = result.user;
  if (result.__typename && result.__typename !== 'User') return null;
  const legacy = result.legacy || {};
  const core = result.core || {};
  const id = result.rest_id || result.id_str;
  const handle = core.screen_name || legacy.screen_name;
  if (!id || !handle) return null;
  return {
    id: String(id),
    handle,
    name: core.name || legacy.name || handle,
    avatar: (result.avatar && result.avatar.image_url) || legacy.profile_image_url_https || ''
  };
}

function findEntriesDeep(root) {
  const queue = [root];
  let visited = 0;
  while (queue.length && visited < 25000) {
    const node = queue.shift();
    visited++;
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      if (node.length && node[0] && typeof node[0] === 'object' && 'entryId' in node[0]) {
        return node;
      }
      for (const v of node) queue.push(v);
    } else {
      for (const v of Object.values(node)) queue.push(v);
    }
  }
  return [];
}

async function fetchPage(op, endpoint, userId, cursor, ct0, bearer, preferredTabId) {
  let variables = { userId, count: 50, includePromotedContent: false };
  let featuresParam = null;
  let fieldTogglesParam = null;
  const cap = endpoint.captured && endpoint.captured[op];
  const baseUrl = (cap && cap.baseUrl) || 'https://x.com/i/api/graphql';
  const actualOpName = (endpoint.opNames && endpoint.opNames[op]) || op;

  if (cap && cap.search) {
    const sp = new URLSearchParams(cap.search);
    try {
      const parsedVars = JSON.parse(sp.get('variables') || '{}');
      delete parsedVars.cursor;
      const safeCount = Math.min(50, Math.max(20, Number(parsedVars.count) || 50));
      variables = Object.assign({}, parsedVars, { userId, count: safeCount });
    } catch (e) {}
    featuresParam = sp.get('features');
    fieldTogglesParam = sp.get('fieldToggles');
  }

  if (cursor) variables.cursor = cursor;

  let url =
    `${baseUrl}/${endpoint.ids[op]}/${actualOpName}` +
    `?variables=${encodeURIComponent(JSON.stringify(variables))}`;

  if (featuresParam) {
    url += `&features=${encodeURIComponent(featuresParam)}`;
  } else if ((endpoint.styles && endpoint.styles[op]) !== 'xweb') {
    const features = Object.assign({}, BASE_FEATURES, (endpoint.extraFeatures && endpoint.extraFeatures[op]) || {});
    url += `&features=${encodeURIComponent(JSON.stringify(features))}`;
  }

  if (fieldTogglesParam) {
    url += `&fieldToggles=${encodeURIComponent(fieldTogglesParam)}`;
  }

  const res = await smartFetch(url, buildApiHeaders(ct0, bearer), preferredTabId, {
    timeoutMs: 15000,
    linkScanAbort: true
  });

  if (res.status === 429) {
    throw new Error(tr('bgRateLimit'));
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error(tr('bgAuthInvalidHttp', { status: res.status }));
  }
  if (res.status === 404 || res.status === 400) {
    const err = new Error('HTTP ' + res.status);
    err.code = 'QID_EXPIRED';
    throw err;
  }
  if (!res.ok) {
    throw new Error(tr('bgHttpErr', { status: res.status }));
  }

  let json;
  try {
    json = JSON.parse(res.text);
  } catch (e) {
    throw new Error(tr('bgNonJson'));
  }

  if (json.errors && json.errors.length && !json.data) {
    const msg = json.errors[0].message || 'Unknown error';
    if (/feature|query|invalid|persisted/i.test(msg)) {
      const err = new Error(tr('bgGqlErr', { msg }));
      err.code = 'QID_EXPIRED';
      throw err;
    }
    throw new Error(tr('bgGqlErr', { msg }));
  }

  const instructions =
    json?.data?.user?.result?.timeline?.timeline?.instructions ||
    json?.data?.user?.result?.timeline_v2?.timeline?.instructions ||
    [];

  let entries = [];
  for (const inst of instructions) {
    if (inst.type === 'TimelineAddEntries' && Array.isArray(inst.entries)) {
      entries = entries.concat(inst.entries);
    } else if (inst.type === 'TimelineReplaceEntry' && inst.entry) {
      entries.push(inst.entry);
    }
  }
  if (!entries.length) {
    entries = findEntriesDeep(json);
  }

  const users = [];
  let nextCursor = null;
  for (const e of entries) {
    if (!e || !e.entryId) continue;
    if (e.entryId.startsWith('user-')) {
      const u = extractUser(
        e.content?.itemContent?.user_results?.result ||
        e.content?.itemContent?.user?.result ||
        e.content?.content?.userResult?.result
      );
      if (u) users.push(u);
    } else if (e.entryId.startsWith('cursor-bottom')) {
      const val = e.content?.value || null;
      if (val && !val.startsWith('0|')) {
        nextCursor = val;
      }
    }
  }

  return { users, nextCursor };
}

async function fetchFullList(op, endpoints, userId, ct0, bearer, label, preferredTabId) {
  let endpoint = {
    ids: Object.assign({}, endpoints.ids),
    opNames: Object.assign({}, endpoints.opNames || {}),
    styles: Object.assign({}, endpoints.styles),
    extraFeatures: endpoints.extraFeatures || {},
    captured: endpoints.captured || {}
  };
  let cursor = null;
  let prevCursor = null;
  const map = {};
  let count = 0;

  for (let page = 0; page < MAX_PAGES; page++) {
    if (cancelRequested) {
      const err = new Error(tr('bgScanCancelled'));
      err.code = 'SCAN_CANCELLED';
      throw err;
    }

    let res;
    try {
      res = await fetchPage(op, endpoint, userId, cursor, ct0, bearer, preferredTabId);
    } catch (e) {
      if (e && e.code === 'QID_EXPIRED') {
        await chrome.storage.local.remove(['endpointCache', 'endpointCapture']);
      }
      throw e;
    }

    let pageNew = 0;
    for (const u of res.users) {
      if (!map[u.id]) pageNew++;
      map[u.id] = u;
    }
    count = Object.keys(map).length;
    setProgress(tr('bgProgressApiPage', { label, page: page + 1, count }));

    if (!res.nextCursor || res.nextCursor === prevCursor || res.users.length === 0 || pageNew === 0) {
      break;
    }
    prevCursor = cursor;
    cursor = res.nextCursor;
    await sleep(PAGE_DELAY_MS);
  }
  return map;
}

/* ---------- 通用极速接口引擎（自动学习接口重放 + REST v1.1 探测） ---------- */

function parseAnyUserListJson(json) {
  if (!json || typeof json !== 'object') return { users: [], nextCursor: null };

  // 1. REST v1.1 格式: { users: [...], next_cursor_str: "..." }
  if (Array.isArray(json.users)) {
    const users = [];
    for (const u of json.users) {
      if (!u) continue;
      const id = u.id_str || (u.id != null ? String(u.id) : null);
      const handle = u.screen_name;
      if (id && handle) {
        users.push({
          id,
          handle,
          name: u.name || handle,
          avatar: u.profile_image_url_https || ''
        });
      }
    }
    const nc = json.next_cursor_str && json.next_cursor_str !== '0' ? json.next_cursor_str : null;
    return { users, nextCursor: nc };
  }

  // 2. 标准 GraphQL Timeline entries
  const instructions =
    json?.data?.user?.result?.timeline?.timeline?.instructions ||
    json?.data?.user?.result?.timeline_v2?.timeline?.instructions ||
    [];
  let entries = [];
  for (const inst of instructions) {
    if (inst.type === 'TimelineAddEntries' && Array.isArray(inst.entries)) {
      entries = entries.concat(inst.entries);
    } else if (inst.type === 'TimelineReplaceEntry' && inst.entry) {
      entries.push(inst.entry);
    }
  }
  if (!entries.length) entries = findEntriesDeep(json);

  const users = [];
  const seenIds = new Set();
  let nextCursor = null;

  for (const e of entries) {
    if (!e || !e.entryId) continue;
    if (e.entryId.startsWith('user-')) {
      const u = extractUser(
        e.content?.itemContent?.user_results?.result ||
        e.content?.itemContent?.user?.result ||
        e.content?.content?.userResult?.result
      );
      if (u && !seenIds.has(u.id)) {
        seenIds.add(u.id);
        users.push(u);
      }
    } else if (e.entryId.startsWith('cursor-bottom')) {
      const val = e.content?.value || null;
      if (val && !val.startsWith('0|')) nextCursor = val;
    }
  }

  // 3. 新版 Relay (edges/nodes + pageInfo.endCursor) 兜底解析
  if (!users.length) {
    const queue = [json];
    let visited = 0;
    while (queue.length && visited < 25000) {
      const node = queue.shift();
      visited++;
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) {
        for (const v of node) queue.push(v);
        continue;
      }
      if (node.pageInfo && typeof node.pageInfo === 'object') {
        if (node.pageInfo.hasNextPage && node.pageInfo.endCursor && !nextCursor) {
          nextCursor = String(node.pageInfo.endCursor);
        }
      }
      if (node.rest_id && (node.core?.screen_name || node.legacy?.screen_name || node.screen_name)) {
        const u = extractUser(node);
        if (u && !seenIds.has(u.id)) {
          seenIds.add(u.id);
          users.push(u);
        }
      }
      for (const v of Object.values(node)) {
        if (v && typeof v === 'object') queue.push(v);
      }
    }
  }

  return { users, nextCursor };
}

async function fetchFullListFromLearned(spec, userId, ct0, bearer, label, preferredTabId) {
  let cursor = null;
  let prevCursor = null;
  const map = {};
  const method = (spec.method || 'GET').toUpperCase();

  for (let page = 0; page < MAX_PAGES; page++) {
    throwIfCancelled();
    let reqUrl = spec.url;
    let reqBody = spec.body || null;

    if (method === 'POST' && reqBody) {
      try {
        const parsed = JSON.parse(reqBody);
        const vars = parsed.variables && typeof parsed.variables === 'object' ? Object.assign({}, parsed.variables) : {};
        if ('userId' in vars) vars.userId = userId;
        if ('user_id' in vars) vars.user_id = userId;
        if ('count' in vars) vars.count = Math.min(100, Math.max(50, Number(vars.count) || 50));
        if (cursor) vars.cursor = cursor;
        else delete vars.cursor;
        parsed.variables = vars;
        reqBody = JSON.stringify(parsed);
      } catch (e) {}
    } else {
      const u = new URL(spec.url);
      if (u.searchParams.has('variables')) {
        try {
          const vars = JSON.parse(u.searchParams.get('variables') || '{}');
          if ('userId' in vars) vars.userId = userId;
          if ('user_id' in vars) vars.user_id = userId;
          if ('count' in vars) vars.count = Math.min(100, Math.max(50, Number(vars.count) || 50));
          if (cursor) vars.cursor = cursor;
          else delete vars.cursor;
          u.searchParams.set('variables', JSON.stringify(vars));
        } catch (e) {}
      } else if (spec.responseKind === 'rest_v1' || u.pathname.includes('.json')) {
        u.searchParams.set('user_id', userId);
        u.searchParams.set('count', '200');
        u.searchParams.set('cursor', cursor || '-1');
      } else if (cursor) {
        u.searchParams.set('cursor', cursor);
      }
      reqUrl = u.toString();
    }

    const res = await smartFetch(reqUrl, buildApiHeaders(ct0, spec.bearer || bearer), preferredTabId, {
      method,
      body: reqBody,
      timeoutMs: 12000,
      linkScanAbort: true
    });

    if (res.status === 429) throw new Error(tr('bgRateLimit'));
    if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 400 || !res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.code = 'LEARNED_FAILED';
      throw err;
    }

    let json;
    try {
      json = JSON.parse(res.text);
    } catch (e) {
      const err = new Error('Non-JSON response');
      err.code = 'LEARNED_FAILED';
      throw err;
    }

    const parsed = parseAnyUserListJson(json);
    let pageNew = 0;
    for (const u of parsed.users) {
      if (!map[u.id]) pageNew++;
      map[u.id] = u;
    }

    const count = Object.keys(map).length;
    setProgress(tr('bgProgressFastPage', { label, page: page + 1, count }));

    if (!parsed.nextCursor || parsed.nextCursor === prevCursor || parsed.users.length === 0 || pageNew === 0) {
      break;
    }
    prevCursor = cursor;
    cursor = parsed.nextCursor;
    await sleep(PAGE_DELAY_MS);
  }
  return map;
}

async function fetchRestV1List(endpointPath, rawAuth, bearer, label, preferredTabId) {
  let cursor = '-1';
  let prevCursor = null;
  const map = {};
  for (let page = 0; page < MAX_PAGES; page++) {
    throwIfCancelled();
    const url =
      `${rawAuth.origin}/i/api/1.1/${endpointPath}` +
      `?user_id=${encodeURIComponent(rawAuth.userId)}&count=200&cursor=${encodeURIComponent(cursor)}&skip_status=true&include_user_entities=false`;
    const res = await smartFetch(url, buildApiHeaders(rawAuth.ct0, bearer), preferredTabId, {
      timeoutMs: 8000,
      linkScanAbort: true
    });
    if (res.status === 429) throw new Error(tr('bgRateLimit'));
    if (!res.ok) {
      const err = new Error(`REST v1.1 HTTP ${res.status}`);
      err.code = 'REST_V1_UNAVAILABLE';
      throw err;
    }
    let json;
    try {
      json = JSON.parse(res.text);
    } catch (e) {
      const err = new Error('REST v1.1 Non-JSON');
      err.code = 'REST_V1_UNAVAILABLE';
      throw err;
    }
    if (!json || (json.errors && json.errors.length) || !Array.isArray(json.users)) {
      const err = new Error('REST v1.1 unavailable');
      err.code = 'REST_V1_UNAVAILABLE';
      throw err;
    }
    const parsed = parseAnyUserListJson(json);
    let pageNew = 0;
    for (const u of parsed.users) {
      if (!map[u.id]) pageNew++;
      map[u.id] = u;
    }
    setProgress(tr('bgProgressFastPage', { label, page: page + 1, count: Object.keys(map).length }));
    if (!parsed.nextCursor || parsed.nextCursor === prevCursor || parsed.users.length === 0 || pageNew === 0) {
      break;
    }
    prevCursor = cursor;
    cursor = parsed.nextCursor;
    await sleep(PAGE_DELAY_MS);
  }
  return map;
}

/* ---------- 页面可视 DOM 扫描引擎（加速版：大视口 + 动态节奏 + 边扫边学习） ---------- */

async function waitForTabLoad(tabId, timeoutMs = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    throwIfCancelled();
    try {
      const t = await chrome.tabs.get(tabId);
      if (t && t.status === 'complete') return t;
    } catch (e) {
      throw new Error(tr('bgErrWindowClosed'));
    }
    await sleep(350);
  }
  return null;
}

async function scanSingleDomList(tabId, url, label, myHandle) {
  throwIfCancelled();
  const banner = tr('bgHelperBannerInit', { label });
  setProgress(tr('bgProgressOpenList', { label }));
  await chrome.tabs.update(tabId, { url });
  await sleep(600);
  await waitForTabLoad(tabId, 12000);

  // 等待列表首屏渲染（最长 12 秒）
  const map = {};
  const myLower = (myHandle || '').toLowerCase();
  const addUsers = (arr) => {
    let added = 0;
    for (const u of arr || []) {
      if (!u || !u.handle) continue;
      if (myLower && u.handle.toLowerCase() === myLower) continue;
      if (!map[u.id]) added++;
      map[u.id] = u;
    }
    return added;
  };

  let ready = false;
  let emptyConfirmed = false;
  let lastDiag = null;
  const initStart = Date.now();
  while (Date.now() - initStart < 12000) {
    throwIfCancelled();
    try {
      const t = await chrome.tabs.get(tabId);
      if (t && t.url && t.url.includes('/i/flow/login')) {
        const err = new Error(tr('bgErrSessionLost'));
        err.code = 'SESSION_LOST';
        throw err;
      }
    } catch (e) {
      if (e && e.code === 'SESSION_LOST') throw e;
      throw new Error(tr('bgErrWindowClosed'));
    }

    const res = await sendTabMsgWithTimeout(
      tabId,
      { type: 'dom-scan-step', scroll: false, scrollTop: true, bannerText: banner },
      3000
    );
    if (res && res.ok && res.snap) {
      if (res.snap.diag) lastDiag = res.snap.diag;
      addUsers(res.snap.users);
      if (res.snap.users && res.snap.users.length > 0) {
        ready = true;
        break;
      }
      if (res.snap.hasEmptyState && !res.snap.loading) {
        emptyConfirmed = true;
        setProgress(tr('bgProgressListEmpty', { label }));
        return { map, emptyConfirmed: true, diag: lastDiag };
      }
    }
    setProgress(tr('bgProgressWaitList', { label }));
    await sleep(600);
  }

  if (!ready && Object.keys(map).length === 0) {
    const res = await sendTabMsgWithTimeout(
      tabId,
      { type: 'dom-scan-step', scroll: false, bannerText: banner },
      3000
    );
    if (res && res.ok && res.snap) {
      if (res.snap.diag) lastDiag = res.snap.diag;
      addUsers(res.snap.users);
      if (res.snap.hasEmptyState && !res.snap.loading && Object.keys(map).length === 0) {
        emptyConfirmed = true;
      }
    }
  }

  // 逐屏平滑滚动收集虚拟列表中的所有用户
  let stagnant = 0;
  let lastScrollHeight = 0;
  const MAX_SCROLL_STEPS = 450;

  for (let step = 0; step < MAX_SCROLL_STEPS; step++) {
    throwIfCancelled();
    const count = Object.keys(map).length;
    const stepBanner = tr('bgHelperBannerCount', { label, count });
    const res = await sendTabMsgWithTimeout(
      tabId,
      { type: 'dom-scan-step', scroll: true, bannerText: stepBanner },
      3500
    );

    if (!res || !res.ok || !res.snap) {
      try {
        await chrome.tabs.get(tabId);
      } catch (e) {
        throw new Error(tr('bgErrWindowClosed'));
      }
      await sleep(700);
      stagnant++;
      if (stagnant >= 4) break;
      continue;
    }

    const snap = res.snap;
    if (snap.diag) lastDiag = snap.diag;
    const added = addUsers(snap.users);
    const total = Object.keys(map).length;
    setProgress(tr('bgProgressDomPage', { label, count: total }));

    const atBottom =
      typeof snap.scrollY === 'number' &&
      typeof snap.innerHeight === 'number' &&
      typeof snap.scrollHeight === 'number' &&
      snap.scrollY + snap.innerHeight >= snap.scrollHeight - 60;

    if (added > 0 || (snap.scrollHeight && snap.scrollHeight > lastScrollHeight + 40)) {
      stagnant = 0;
      if (snap.scrollHeight) lastScrollHeight = snap.scrollHeight;
      // 已顺畅渲染新数据时缩短等待，大幅提升滚动速度
      await sleep(260);
    } else if (snap.loading) {
      // X 正在请求下一页，适当多等
      await sleep(650);
    } else {
      stagnant++;
      if ((atBottom && stagnant >= 3) || stagnant >= 5) {
        break;
      }
      await sleep(420);
    }
  }

  return { map, emptyConfirmed, diag: lastDiag };
}

async function runPageDomScan(rawAuth, authRecord, preferredTabId) {
  throwIfCancelled();
  let handle = (authRecord && authRecord.handle) || null;
  if (!handle) {
    const acc = await resolveAccountProfile(rawAuth, preferredTabId);
    handle = acc && acc.handle ? acc.handle : null;
  }

  let winId = null;
  let tabId = null;
  try {
    const initUrl = handle
      ? `https://x.com/${handle}/followers`
      : `https://x.com/i/user/${rawAuth.userId}`;

    try {
      const win = await chrome.windows.create({
        url: initUrl,
        type: 'popup',
        width: 520,
        height: 920,
        focused: false
      });
      winId = win ? win.id : null;
      tabId = win && win.tabs && win.tabs[0] ? win.tabs[0].id : null;
    } catch (e) {
      const tab = await chrome.tabs.create({ url: initUrl, active: false });
      tabId = tab ? tab.id : null;
    }

    if (!tabId) {
      throw new Error(tr('bgErrWindowCreate'));
    }

    // 若之前还没有用户名，先等 /i/user/<id> 重定向拿到 @handle
    if (!handle) {
      setProgress(tr('bgProgressResolvingHandle'));
      const start = Date.now();
      while (Date.now() - start < 10000) {
        throwIfCancelled();
        try {
          const t = await chrome.tabs.get(tabId);
          const u = (t && t.url) || '';
          const m = u.match(/^https:\/\/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,30})(?:[/?#]|$)/);
          if (m && !['i', 'home', 'login', 'logout', 'explore', 'notifications'].includes(m[1].toLowerCase())) {
            handle = m[1];
            await saveProfileToCacheAndAuth(rawAuth.userId, { handle });
            const freshAuth = await getAuthStatus(preferredTabId);
            broadcast({ type: 'auth-updated', auth: freshAuth });
            break;
          }
        } catch (e) {
          throw new Error(tr('bgErrWindowClosed'));
        }
        await sleep(350);
      }
      if (!handle) {
        throw new Error(tr('bgErrNoHandle'));
      }
    }

    const followersRes = await scanSingleDomList(
      tabId,
      `https://x.com/${handle}/followers`,
      tr('bgLabelFollowers'),
      handle
    );
    const followingRes = await scanSingleDomList(
      tabId,
      `https://x.com/${handle}/following`,
      tr('bgLabelFollowing'),
      handle
    );

    return {
      followers: followersRes.map,
      following: followingRes.map,
      followersMeta: { emptyConfirmed: followersRes.emptyConfirmed, diag: followersRes.diag },
      followingMeta: { emptyConfirmed: followingRes.emptyConfirmed, diag: followingRes.diag },
      handle
    };
  } finally {
    if (winId) {
      chrome.windows.remove(winId).catch(() => {});
    } else if (tabId) {
      chrome.tabs.remove(tabId).catch(() => {});
    }
  }
}

/* ---------- 快照比对与存储 ---------- */

function diffLists(oldMap, newMap, addType, removeType, now, events) {
  let added = 0;
  let removed = 0;

  const oldByHandle = new Set();
  for (const u of Object.values(oldMap || {})) {
    if (u && u.handle) oldByHandle.add(u.handle.toLowerCase());
  }
  const newByHandle = new Set();
  for (const u of Object.values(newMap || {})) {
    if (u && u.handle) newByHandle.add(u.handle.toLowerCase());
  }

  for (const [id, u] of Object.entries(newMap || {})) {
    const existed =
      Boolean(oldMap && oldMap[id]) ||
      Boolean(u && u.handle && oldByHandle.has(u.handle.toLowerCase()));
    if (!existed) {
      events.push({ type: addType, user: u, at: now });
      added++;
    }
  }
  for (const [id, u] of Object.entries(oldMap || {})) {
    const stillThere =
      Boolean(newMap && newMap[id]) ||
      Boolean(u && u.handle && newByHandle.has(u.handle.toLowerCase()));
    if (!stillThere) {
      events.push({ type: removeType, user: u, at: now });
      removed++;
    }
  }
  return { added, removed };
}

async function runScan(options = {}) {
  if (scanning) return;
  scanning = true;
  cancelRequested = false;
  scanAbortController = new AbortController();
  const preferredTabId = options.tabId || null;
  const forceDom = !!options.forceDom;
  const scanStartedAt = Date.now();

  try {
    await syncLangFromStorage();
    setProgress(tr('bgProgressVerifying'));
    const [rawAuth, storage] = await Promise.all([
      getRawAuth(preferredTabId),
      chrome.storage.local.get(['authRecord', 'state', 'endpointCapture', 'endpointCache', 'learnedEndpoints', 'restV1BlockedAt'])
    ]);
    throwIfCancelled();

    const authRecord = storage.authRecord || null;
    if (!rawAuth) {
      throw new Error(tr('bgConfirmNoSession'));
    }
    if (!authRecord || String(authRecord.userId) !== String(rawAuth.userId)) {
      throw new Error(tr('bgNeedLocalAuth'));
    }

    const state = storage.state || null;
    const prevFollowersCount = state && state.userId === rawAuth.userId && state.followers ? Object.keys(state.followers).length : 0;
    const prevFollowingCount = state && state.userId === rawAuth.userId && state.following ? Object.keys(state.following).length : 0;
    const prevHasValidData = prevFollowersCount > 0 || prevFollowingCount > 0;

    // 检查某接口引擎的返回是否为“软拦截空结果”（HTTP 200 但返回 0 人），若是则自动放弃并降级到下一引擎
    const isApiResultInvalid = (fMap, gMap) => {
      if (!fMap || !gMap) return true;
      const fc = Object.keys(fMap).length;
      const gc = Object.keys(gMap).length;
      if (fc === 0 && gc === 0) return true;
      if (prevFollowersCount >= 5 && fc === 0) return true;
      if (prevFollowingCount >= 5 && gc === 0) return true;
      return false;
    };

    let followers = null;
    let following = null;
    let followersMeta = { emptyConfirmed: false, diag: null };
    let followingMeta = { emptyConfirmed: false, diag: null };
    let resolvedHandle = authRecord.handle || null;
    let scanEngine = 'page_dom';
    const bearer = await getBearer();

    // 引擎 1A（最快·无弹窗）：优先重放自动学习到的真实页面分页接口（兼容新版 x-web / Relay GET & POST）
    if (!forceDom && storage.learnedEndpoints && storage.learnedEndpoints.Followers && storage.learnedEndpoints.Following) {
      const lf = storage.learnedEndpoints.Followers;
      const lg = storage.learnedEndpoints.Following;
      if (Date.now() - lf.at < CAP_TTL_MS && Date.now() - lg.at < CAP_TTL_MS) {
        try {
          setProgress(tr('bgProgressLearned'));
          followers = await fetchFullListFromLearned(lf, rawAuth.userId, rawAuth.ct0, bearer, tr('bgLabelFollowers'), preferredTabId);
          throwIfCancelled();
          following = await fetchFullListFromLearned(lg, rawAuth.userId, rawAuth.ct0, bearer, tr('bgLabelFollowing'), preferredTabId);
          if (isApiResultInvalid(followers, following)) {
            followers = null;
            following = null;
            chrome.storage.local.remove('learnedEndpoints').catch(() => {});
          } else {
            scanEngine = 'learned_api';
          }
        } catch (err) {
          if (err && err.code === 'SCAN_CANCELLED') throw err;
          if (err && String(err.message).includes('429')) throw err;
          followers = null;
          following = null;
        }
      }
    }

    // 引擎 1B（极速·无弹窗）：标准 GraphQL 接口
    if (!forceDom && bearer && (!followers || !following)) {
      const capEp = captureToEndpoint(storage.endpointCapture);
      const cacheEp =
        storage.endpointCache &&
        Date.now() - storage.endpointCache.at < QID_TTL_MS &&
        storage.endpointCache.ids?.Followers &&
        storage.endpointCache.ids?.Following
          ? storage.endpointCache
          : null;
      const readyEp = capEp || cacheEp;

      if (readyEp) {
        try {
          setProgress(tr('bgProgressGraphql'));
          followers = await fetchFullList(
            'Followers',
            readyEp,
            rawAuth.userId,
            rawAuth.ct0,
            bearer,
            tr('bgLabelFollowers'),
            preferredTabId
          );
          throwIfCancelled();
          following = await fetchFullList(
            'Following',
            readyEp,
            rawAuth.userId,
            rawAuth.ct0,
            bearer,
            tr('bgLabelFollowing'),
            preferredTabId
          );
          if (isApiResultInvalid(followers, following)) {
            followers = null;
            following = null;
          } else {
            scanEngine = 'graphql_api';
          }
        } catch (apiErr) {
          if (apiErr && apiErr.code === 'SCAN_CANCELLED') throw apiErr;
          const msg = (apiErr && apiErr.message) || '';
          if (msg.includes('429') || msg.includes('401') || msg.includes('403')) throw apiErr;
          followers = null;
          following = null;
        }
      }
    }

    // 引擎 1C（极速·无弹窗·200人/页）：尝试 X REST v1.1 快速拉取（若被 X 停用或软拦截空响应则缓存 24h 不再重试）
    if (!forceDom && bearer && (!followers || !following)) {
      const blockedRecent = storage.restV1BlockedAt && Date.now() - storage.restV1BlockedAt < 24 * 3600 * 1000;
      if (!blockedRecent) {
        try {
          setProgress(tr('bgProgressRest'));
          followers = await fetchRestV1List('followers/list.json', rawAuth, bearer, tr('bgLabelFollowers'), preferredTabId);
          throwIfCancelled();
          following = await fetchRestV1List('friends/list.json', rawAuth, bearer, tr('bgLabelFollowing'), preferredTabId);
          if (isApiResultInvalid(followers, following)) {
            followers = null;
            following = null;
            chrome.storage.local.set({ restV1BlockedAt: Date.now() }).catch(() => {});
          } else {
            scanEngine = 'rest_v1';
          }
        } catch (restErr) {
          if (restErr && restErr.code === 'SCAN_CANCELLED') throw restErr;
          if (restErr && String(restErr.message).includes('429')) throw restErr;
          if (restErr && restErr.code === 'REST_V1_UNAVAILABLE') {
            chrome.storage.local.set({ restV1BlockedAt: Date.now() }).catch(() => {});
          }
          followers = null;
          following = null;
        }
      }
    }

    // 引擎 2（加速页面扫描 + 自动学习真实接口供下次极速扫描使用）
    if (!followers || !following) {
      setProgress(tr('bgProgressPageScanStart'));
      const domRes = await runPageDomScan(rawAuth, authRecord, preferredTabId);
      followers = domRes.followers;
      following = domRes.following;
      followersMeta = domRes.followersMeta || followersMeta;
      followingMeta = domRes.followingMeta || followingMeta;
      if (domRes.handle) resolvedHandle = domRes.handle;
      scanEngine = 'page_dom';
    }

    throwIfCancelled();

    const followersCount = Object.keys(followers).length;
    const followingCount = Object.keys(following).length;

    // 异常结果校验 1：两边都是 0 且未检测到官方空列表提示，说明页面加载异常或结构未命中，绝不覆盖基线
    if (
      followersCount === 0 &&
      followingCount === 0 &&
      !(followersMeta.emptyConfirmed && followingMeta.emptyConfirmed)
    ) {
      const d = followersMeta.diag || followingMeta.diag;
      const diagHint = d
        ? tr('bgDiagFmt', { path: d.pathname || '-', cells: d.cellCount, imgs: d.avatarImgCount })
        : '';
      throw new Error(tr('bgErrEmptyScan', { diag: diagHint }));
    }

    // 异常结果校验 2：防误判清零保护（上次已有 >=5 人，本次突然为 0 且无空列表确认）
    if (prevHasValidData && state.userId === rawAuth.userId) {
      if (prevFollowersCount >= 5 && followersCount === 0 && !followersMeta.emptyConfirmed) {
        throw new Error(tr('bgErrFollowersDrop', { prev: prevFollowersCount }));
      }
      if (prevFollowingCount >= 5 && followingCount === 0 && !followingMeta.emptyConfirmed) {
        throw new Error(tr('bgErrFollowingDrop', { prev: prevFollowingCount }));
      }
    }

    const now = Date.now();
    // 若历史基线为空快照，也视为首次建立有效基线
    const firstScan = !state || !state.baselineAt || state.userId !== rawAuth.userId || !prevHasValidData;
    const prevScanAt = !firstScan && state ? state.lastScanAt : null;
    let events = firstScan ? [] : (state.events || []).slice();
    let summary = { newFollowers: 0, unfollowers: 0, newFollowing: 0, unfollowing: 0 };

    if (!firstScan) {
      const f = diffLists(state.followers || {}, followers, 'new_follower', 'unfollower', now, events);
      const g = diffLists(state.following || {}, following, 'new_following', 'unfollowing', now, events);
      summary = {
        newFollowers: f.added,
        unfollowers: f.removed,
        newFollowing: g.added,
        unfollowing: g.removed
      };
    }
    events = events.slice(-EVENT_CAP);

    const mergeSeen = (oldMap, newMap) => {
      const out = {};
      for (const [id, u] of Object.entries(newMap)) {
        out[id] = Object.assign({}, u, {
          firstSeen: (oldMap && oldMap[id] && oldMap[id].firstSeen) || now,
          lastSeen: now
        });
      }
      return out;
    };

    const newState = {
      userId: rawAuth.userId,
      handle: resolvedHandle,
      baselineAt: firstScan ? now : state.baselineAt,
      lastScanAt: now,
      lastViewedAt: firstScan ? now : state.lastViewedAt || 0,
      followers: mergeSeen(firstScan ? {} : state.followers, followers),
      following: mergeSeen(firstScan ? {} : state.following, following),
      events
    };
    await chrome.storage.local.set({ state: newState });

    const unreadCount = events.filter(
      (e) => e.at > newState.lastViewedAt && (e.type === 'new_follower' || e.type === 'unfollower')
    ).length;
    chrome.action.setBadgeBackgroundColor({ color: '#d93025' });
    chrome.action.setBadgeText({ text: unreadCount ? String(unreadCount) : '' });

    // 计算互关与未回关数量，便于界面直接判断展示
    const followerHandles = new Set(
      Object.values(followers).map((u) => (u && u.handle ? u.handle.toLowerCase() : ''))
    );
    let mutualCount = 0;
    let notFollowingBackCount = 0;
    for (const [id, u] of Object.entries(following)) {
      const isMutual =
        Boolean(followers[id]) ||
        Boolean(u && u.handle && followerHandles.has(u.handle.toLowerCase()));
      if (isMutual) mutualCount++;
      else notFollowingBackCount++;
    }

    const totalChanges =
      summary.newFollowers + summary.unfollowers + summary.newFollowing + summary.unfollowing;

    currentScanStatus = '';
    broadcast({
      type: 'scan-done',
      firstScan,
      prevScanAt,
      scanEngine,
      durationMs: Date.now() - scanStartedAt,
      hasChanges: totalChanges > 0,
      totalChanges,
      summary,
      state: newState,
      totals: {
        followers: followersCount,
        following: followingCount,
        mutual: mutualCount,
        notFollowingBack: notFollowingBackCount
      }
    });
  } catch (e) {
    currentScanStatus = '';
    if (e && e.code === 'SCAN_CANCELLED') {
      broadcast({ type: 'scan-cancelled', text: tr('bgScanCancelled') });
    } else {
      broadcast({ type: 'scan-error', text: (e && e.message) || String(e) });
    }
  } finally {
    scanning = false;
    cancelRequested = false;
    scanAbortController = null;
  }
}

/* ---------- 定时自动扫描与语言设置 ---------- */

const DEFAULT_SETTINGS = {
  autoScanMinutes: 0,
  floatingVisible: true,
  floatingCollapsed: false,
  language: 'auto'
};

async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return Object.assign({}, DEFAULT_SETTINGS, settings || {});
}

async function applyAutoScanAlarm(minutes) {
  await chrome.alarms.clear(AUTO_SCAN_ALARM);
  const mins = Number(minutes) || 0;
  if (mins >= 30) {
    chrome.alarms.create(AUTO_SCAN_ALARM, { periodInMinutes: mins });
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm && alarm.name === AUTO_SCAN_ALARM) {
    runScan({ silent: true });
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  const s = await getSettings();
  await applyAutoScanAlarm(s.autoScanMinutes);
});

chrome.runtime.onStartup.addListener(async () => {
  const s = await getSettings();
  await applyAutoScanAlarm(s.autoScanMinutes);
});

/* ---------- 消息入口 ---------- */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;
  const senderTabId = sender && sender.tab ? sender.tab.id : null;

  if (msg.type === 'captured-bearer' && msg.bearer) {
    chrome.storage.local.set({ capturedBearer: msg.bearer });
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'captured-profile' && msg.profile) {
    (async () => {
      const p = msg.profile;
      let uid = p.userId ? String(p.userId) : null;
      if (!uid) {
        const raw = await getRawAuth(senderTabId);
        uid = raw ? raw.userId : null;
      }
      if (uid) {
        const res = await saveProfileToCacheAndAuth(uid, p);
        if (res && res.authChanged) {
          const auth = await getAuthStatus(senderTabId);
          broadcast({ type: 'auth-updated', auth });
        }
      }
    })();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'captured-endpoint') {
    recordCapturedGraphqlUrl(msg.url, msg.bearer || null).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'learned-endpoint' && msg.listType && msg.spec) {
    chrome.storage.local.get('learnedEndpoints').then(async ({ learnedEndpoints }) => {
      const map = learnedEndpoints || {};
      const prev = map[msg.listType];
      // 优先保留带翻页游标且返回用户数更多的接口定义
      if (!prev || msg.spec.hasCursor || (msg.spec.userCount || 0) >= (prev.userCount || 0)) {
        map[msg.listType] = Object.assign({}, msg.spec, { at: Date.now() });
        const toSave = { learnedEndpoints: map };
        if (msg.spec.bearer) toSave.capturedBearer = msg.spec.bearer;
        await chrome.storage.local.set(toSave);
      }
    });
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'get-bootstrap') {
    (async () => {
      const [auth, storage, settings] = await Promise.all([
        getAuthStatus(senderTabId),
        chrome.storage.local.get('state'),
        getSettings()
      ]);
      sendResponse({
        ok: true,
        auth,
        state: storage.state || null,
        settings,
        scanning,
        scanStatus: currentScanStatus
      });
    })();
    return true;
  }

  if (msg.type === 'check-auth') {
    getAuthStatus(senderTabId).then((auth) => {
      sendResponse({ ok: true, auth });
    });
    return true;
  }

  if (msg.type === 'start-login') {
    startLoginFlow({ tabId: senderTabId, forceSwitch: !!msg.forceSwitch })
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e.message || String(e) }));
    return true;
  }

  if (msg.type === 'cancel-login') {
    cancelLoginFlow().then((res) => sendResponse(res));
    return true;
  }

  if (msg.type === 'confirm-auth') {
    confirmLocalAuth(senderTabId).then((res) => sendResponse(res));
    return true;
  }

  if (msg.type === 'revoke-auth') {
    revokeLocalAuth().then((res) => sendResponse(res));
    return true;
  }

  if (msg.type === 'scan') {
    if (scanning) {
      sendResponse({ ok: false, text: tr('bgScanInProgress') });
    } else {
      runScan({ tabId: senderTabId, forceDom: !!msg.forceDom });
      sendResponse({ ok: true });
    }
    return false;
  }

  if (msg.type === 'cancel-scan') {
    if (scanning) {
      cancelRequested = true;
      if (scanAbortController) {
        try {
          scanAbortController.abort();
        } catch (e) {}
      }
      setProgress(tr('stoppingScan'));
    } else {
      broadcast({ type: 'scan-cancelled', text: tr('bgStopped') });
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'get-state') {
    chrome.storage.local.get('state').then(({ state }) => {
      sendResponse({ state: state || null, scanning, scanStatus: currentScanStatus });
    });
    return true;
  }

  if (msg.type === 'mark-viewed') {
    chrome.storage.local.get('state').then(async ({ state }) => {
      if (state) {
        state.lastViewedAt = Date.now();
        await chrome.storage.local.set({ state });
      }
      chrome.action.setBadgeText({ text: '' });
      broadcast({ type: 'badge-cleared' });
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'update-settings') {
    (async () => {
      const current = await getSettings();
      const next = Object.assign({}, current, msg.patch || {});
      await chrome.storage.local.set({ settings: next });
      if ('language' in (msg.patch || {})) {
        cachedLang = XFW_I18N.resolveLang(next.language);
      }
      if ('autoScanMinutes' in (msg.patch || {})) {
        await applyAutoScanAlarm(next.autoScanMinutes);
      }
      broadcast({ type: 'settings-updated', settings: next });
      if ('language' in (msg.patch || {})) {
        const auth = await getAuthStatus(senderTabId);
        broadcast({ type: 'auth-updated', auth });
      }
      sendResponse({ ok: true, settings: next });
    })();
    return true;
  }

  if (msg.type === 'open-x-tab') {
    (async () => {
      const tabs = await queryXTabs();
      if (tabs.length) {
        const t = tabs[0];
        await chrome.tabs.update(t.id, { active: true });
        if (t.windowId) chrome.windows.update(t.windowId, { focused: true }).catch(() => {});
        sendResponse({ ok: true, reused: true });
      } else {
        await chrome.tabs.create({ url: msg.url || 'https://x.com/home', active: true });
        sendResponse({ ok: true, reused: false });
      }
    })();
    return true;
  }

  if (msg.type === 'clear-data') {
    chrome.storage.local.remove(['state', 'endpointCache', 'endpointCapture', 'learnedEndpoints', 'restV1BlockedAt']).then(() => {
      chrome.action.setBadgeText({ text: '' });
      broadcast({ type: 'data-cleared' });
      sendResponse({ ok: true });
    });
    return true;
  }

  return false;
});
