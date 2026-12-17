/* 在 x.com / twitter.com 页面主世界运行：
 * 1. 记录页面自身发出的 Followers/Following/UserByRestId 等 GraphQL 请求 URL 与 Bearer 令牌；
 * 2. 被动读取页面自身收到的登录账号基础资料（screen_name / name / avatar），零额外请求；
 * 3. 协助隔离世界读取 window.__INITIAL_STATE__。
 * 仅在浏览器本地使用，绝不上传任何数据。
 */
(function () {
  if (window.__XFW_CAPTURE_INSTALLED__) return;
  window.__XFW_CAPTURE_INSTALLED__ = true;

  try {
    const GQL_RE =
      /(?:\/i\/api)?\/graphql\/([^/?#]+)\/([A-Za-z0-9_]+)(?:[/?#]|$)/;
    const PROFILE_API_RE =
      /\/(?:1\.1\/account\/(?:settings|verify_credentials)\.json|graphql\/[^/?#]+\/(?:Viewer|UserByRestId|UserByScreenName))/;

    let lastBearer = null;

    function detectCurrentListType() {
      const p = (window.location && window.location.pathname || '').toLowerCase();
      if (/^\/[^/]+\/followers(?:\/|$)/.test(p)) return 'Followers';
      if (/^\/[^/]+\/following(?:\/|$)/.test(p)) return 'Following';
      return null;
    }

    function headerValue(headers, targetKey) {
      if (!headers) return null;
      const lower = targetKey.toLowerCase();
      try {
        if (typeof headers.get === 'function') {
          return headers.get(targetKey) || headers.get(lower);
        } else if (Array.isArray(headers)) {
          for (const pair of headers) {
            if (pair && String(pair[0]).toLowerCase() === lower) return String(pair[1]);
          }
        } else if (typeof headers === 'object') {
          for (const k of Object.keys(headers)) {
            if (k.toLowerCase() === lower) return String(headers[k]);
          }
        }
      } catch (e) {}
      return null;
    }

    // 深度检测任意 X 接口响应是否包含“用户列表 + 翻页游标”，从而自动学习新版 x-web / Relay / REST 接口
    function analyzeUserListResponse(data) {
      if (!data || typeof data !== 'object') return null;
      // 1. REST v1.1 风格：{ users: [...], next_cursor_str: "..." }
      if (Array.isArray(data.users) && data.users.length >= 1 && data.users[0] && (data.users[0].screen_name || data.users[0].id_str)) {
        return { kind: 'rest_v1', userCount: data.users.length, hasCursor: Boolean(data.next_cursor_str) };
      }
      // 2. GraphQL / Relay 深度扫描：查找含多个用户节点或 user- entryId 的数组
      let userCount = 0;
      let hasCursor = false;
      const queue = [data];
      let visited = 0;
      while (queue.length && visited < 8000) {
        const node = queue.shift();
        visited++;
        if (!node || typeof node !== 'object') continue;
        if (Array.isArray(node)) {
          for (const item of node) {
            if (item && typeof item === 'object') {
              if (typeof item.entryId === 'string') {
                if (item.entryId.startsWith('user-')) userCount++;
                else if (item.entryId.startsWith('cursor-bottom')) hasCursor = true;
              } else if (
                (item.__typename === 'User' || item.rest_id) &&
                ((item.core && item.core.screen_name) || (item.legacy && item.legacy.screen_name) || item.screen_name)
              ) {
                userCount++;
              }
            }
            queue.push(item);
          }
        } else {
          if (typeof node.cursor === 'string' || typeof node.next_cursor === 'string' || typeof node.endCursor === 'string') {
            hasCursor = true;
          }
          if (
            (node.__typename === 'User' || node.rest_id) &&
            ((node.core && node.core.screen_name) || (node.legacy && node.legacy.screen_name))
          ) {
            userCount++;
          }
          for (const v of Object.values(node)) {
            if (v && typeof v === 'object') queue.push(v);
          }
        }
        if (userCount >= 5 && hasCursor) break;
      }
      if (userCount >= 2) {
        return { kind: 'graphql_or_relay', userCount, hasCursor };
      }
      return null;
    }

    function reportLearnedEndpoint(listType, reqMeta, analysis) {
      try {
        window.postMessage(
          {
            source: 'xfw-capture',
            kind: 'learned-endpoint',
            listType,
            spec: {
              method: reqMeta.method || 'GET',
              url: reqMeta.url,
              body: typeof reqMeta.body === 'string' ? reqMeta.body : null,
              bearer: reqMeta.bearer || lastBearer || null,
              hasTxId: !!reqMeta.hasTxId,
              responseKind: analysis.kind,
              userCount: analysis.userCount,
              hasCursor: analysis.hasCursor
            }
          },
          window.location.origin
        );
      } catch (e) {}
    }

    function resolveUrl(input) {
      if (!input) return '';
      if (typeof input === 'string') return input;
      if (input instanceof URL) return input.href;
      if (typeof input.url === 'string') return input.url;
      return '';
    }

    function toAbsoluteUrl(raw) {
      if (!raw) return '';
      try {
        return new URL(raw, window.location.origin).href;
      } catch (e) {
        return raw;
      }
    }

    function getCookieUserId() {
      try {
        const m = document.cookie.match(/(?:^|;\s*)twid=([^;]+)/);
        if (!m) return null;
        const decoded = decodeURIComponent(m[1]);
        const um = decoded.match(/u=(\d+)/);
        return um ? um[1] : null;
      } catch (e) {
        return null;
      }
    }

    function extractBearerFromHeaders(headers) {
      if (!headers) return null;
      try {
        if (typeof headers.get === 'function') {
          const v = headers.get('authorization') || headers.get('Authorization');
          if (v && v.startsWith('Bearer ')) return v;
        } else if (Array.isArray(headers)) {
          for (const pair of headers) {
            if (pair && String(pair[0]).toLowerCase() === 'authorization' && String(pair[1]).startsWith('Bearer ')) {
              return String(pair[1]);
            }
          }
        } else if (typeof headers === 'object') {
          for (const k of Object.keys(headers)) {
            if (k.toLowerCase() === 'authorization' && String(headers[k]).startsWith('Bearer ')) {
              return String(headers[k]);
            }
          }
        }
      } catch (e) {}
      return null;
    }

    function postProfileHint(profile) {
      if (!profile || (!profile.handle && !profile.name && !profile.avatar)) return;
      try {
        window.postMessage(
          { source: 'xfw-capture', kind: 'profile-hint', profile },
          window.location.origin
        );
      } catch (e) {}
    }

    function inspectProfilePayload(url, data) {
      if (!data || typeof data !== 'object') return;
      const myUid = getCookieUserId();
      try {
        // 1.1/account/settings.json
        if (url.includes('account/settings.json') && data.screen_name) {
          postProfileHint({ userId: myUid, handle: data.screen_name });
          return;
        }
        // 1.1/account/verify_credentials.json
        if (url.includes('verify_credentials.json') && (data.screen_name || data.id_str)) {
          if (!myUid || !data.id_str || String(data.id_str) === myUid) {
            postProfileHint({
              userId: data.id_str ? String(data.id_str) : myUid,
              handle: data.screen_name || null,
              name: data.name || null,
              avatar: data.profile_image_url_https || null
            });
          }
          return;
        }
        // GraphQL Viewer / UserByRestId / UserByScreenName
        const candidates = [
          data?.data?.viewer?.user_results?.result,
          data?.data?.viewer_v2?.user_results?.result,
          data?.data?.user?.result
        ].filter(Boolean);
        for (const r of candidates) {
          const rid = r.rest_id ? String(r.rest_id) : null;
          if (myUid && rid && rid !== myUid) continue;
          const core = r.core || {};
          const legacy = r.legacy || {};
          const handle = core.screen_name || legacy.screen_name || null;
          const name = core.name || legacy.name || null;
          const avatar = (r.avatar && r.avatar.image_url) || legacy.profile_image_url_https || null;
          if (handle || name || avatar) {
            postProfileHint({ userId: rid || myUid, handle, name, avatar });
            return;
          }
        }
      } catch (e) {}
    }

    function reportEndpoint(rawUrl, bearer) {
      try {
        const abs = toAbsoluteUrl(rawUrl);
        if (!abs) return;
        if (bearer && bearer !== lastBearer) {
          lastBearer = bearer;
          window.postMessage(
            { source: 'xfw-capture', kind: 'bearer', bearer },
            window.location.origin
          );
        }
        const m = abs.match(GQL_RE);
        if (m) {
          window.postMessage(
            {
              source: 'xfw-capture',
              kind: 'endpoint',
              op: m[2],
              id: m[1],
              url: abs,
              bearer: bearer || lastBearer || null
            },
            window.location.origin
          );
        }
      } catch (e) {}
    }

    // 拦截 fetch
    const origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = function (input, init) {
        let absUrl = '';
        let reqMeta = null;
        try {
          const url = resolveUrl(input);
          absUrl = toAbsoluteUrl(url);
          const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
          const hdrs = (init && init.headers) || (input && typeof input === 'object' ? input.headers : null);
          const bearer = extractBearerFromHeaders(hdrs);
          const hasTxId = Boolean(headerValue(hdrs, 'x-client-transaction-id'));
          const body = init && typeof init.body === 'string' ? init.body : null;
          reqMeta = { method, url: absUrl, body, bearer, hasTxId };
          reportEndpoint(absUrl, bearer);
        } catch (e) {}

        const listTypeAtStart = detectCurrentListType();
        const isXApi = absUrl && /https?:\/\/(?:api\.|www\.)?(?:x|twitter)\.com\/(?:i\/api|graphql|2\/|1\.1\/)/i.test(absUrl);
        const promise = origFetch.apply(this, arguments);

        if (promise && typeof promise.then === 'function' && (PROFILE_API_RE.test(absUrl) || (listTypeAtStart && isXApi))) {
          promise
            .then((resp) => {
              try {
                if (!resp || !resp.ok) return;
                resp
                  .clone()
                  .json()
                  .then((json) => {
                    if (PROFILE_API_RE.test(absUrl)) {
                      inspectProfilePayload(absUrl, json);
                    }
                    if (listTypeAtStart && reqMeta && !/Notification|Explore|Grok|Badge|Sidebar|TweetResult/i.test(absUrl)) {
                      const analysis = analyzeUserListResponse(json);
                      if (analysis) {
                        reportLearnedEndpoint(listTypeAtStart, reqMeta, analysis);
                      }
                    }
                  })
                  .catch(() => {});
              } catch (e) {}
            })
            .catch(() => {});
        }
        return promise;
      };
    }

    // 拦截 XMLHttpRequest
    const origOpen = XMLHttpRequest.prototype.open;
    const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    const origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url) {
      try {
        this.__xfwMethod = String(method || 'GET').toUpperCase();
        this.__xfwUrl = toAbsoluteUrl(resolveUrl(url));
        this.__xfwBearer = null;
        this.__xfwHasTxId = false;
      } catch (e) {}
      return origOpen.apply(this, arguments);
    };

    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      try {
        const lower = String(name).toLowerCase();
        if (lower === 'authorization' && String(value).startsWith('Bearer ')) {
          this.__xfwBearer = String(value);
        } else if (lower === 'x-client-transaction-id') {
          this.__xfwHasTxId = true;
        }
      } catch (e) {}
      return origSetHeader.apply(this, arguments);
    };

    XMLHttpRequest.prototype.send = function (body) {
      try {
        if (this.__xfwUrl) {
          reportEndpoint(this.__xfwUrl, this.__xfwBearer);
          const url = this.__xfwUrl;
          const listTypeAtStart = detectCurrentListType();
          const isXApi = /https?:\/\/(?:api\.|www\.)?(?:x|twitter)\.com\/(?:i\/api|graphql|2\/|1\.1\/)/i.test(url);
          const shouldInspectProfile = PROFILE_API_RE.test(url);
          const shouldLearn = Boolean(
            listTypeAtStart &&
            isXApi &&
            !/Notification|Explore|Grok|Badge|Sidebar|TweetResult/i.test(url)
          );
          if (shouldInspectProfile || shouldLearn) {
            const reqMeta = {
              method: this.__xfwMethod || 'GET',
              url,
              body: typeof body === 'string' ? body : null,
              bearer: this.__xfwBearer,
              hasTxId: !!this.__xfwHasTxId
            };
            this.addEventListener('load', () => {
              try {
                if (this.status >= 200 && this.status < 300 && this.responseText) {
                  const json = JSON.parse(this.responseText);
                  if (shouldInspectProfile) inspectProfilePayload(url, json);
                  if (shouldLearn) {
                    const analysis = analyzeUserListResponse(json);
                    if (analysis) {
                      reportLearnedEndpoint(listTypeAtStart, reqMeta, analysis);
                    }
                  }
                }
              } catch (e) {}
            });
          }
        }
      } catch (e) {}
      return origSend.apply(this, arguments);
    };

    // 从 window.__INITIAL_STATE__ 提取当前登录用户信息（若有）
    function readInitialProfile() {
      try {
        const st = window.__INITIAL_STATE__;
        if (!st) return null;
        const userId =
          (st.session && st.session.user_id && String(st.session.user_id)) ||
          getCookieUserId();
        if (!userId) return null;
        const entities = st.entities && st.entities.users && st.entities.users.entities;
        const u = entities && entities[userId];
        if (!u) return { userId };
        return {
          userId,
          handle: u.screen_name || null,
          name: u.name || null,
          avatar: u.profile_image_url_https || null,
          followersCount: typeof u.followers_count === 'number' ? u.followers_count : undefined,
          followingCount: typeof u.friends_count === 'number' ? u.friends_count : undefined
        };
      } catch (e) {
        return null;
      }
    }

    window.addEventListener('message', (e) => {
      if (e.source !== window || !e.data) return;
      if (e.data.source === 'xfw-relay' && e.data.kind === 'get-initial-profile') {
        const profile = readInitialProfile();
        window.postMessage(
          {
            source: 'xfw-capture',
            kind: 'initial-profile',
            reqId: e.data.reqId,
            profile
          },
          window.location.origin
        );
      }
    });
  } catch (e) {}
})();
