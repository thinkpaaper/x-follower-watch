/* 隔离世界桥接脚本：
 * 1. 把主世界捕获到的 GraphQL 接口、Bearer 令牌与账号资料线索转发给后台；
 * 2. 响应后台指令：读取当前页面登录信息（多选择器 + SSR 内联状态）、前端脚本清单，并在同源页面上下文中代发带超时的请求。
 */
(function () {
  if (window.__XFW_RELAY_INSTALLED__) return;
  window.__XFW_RELAY_INSTALLED__ = true;

  const pendingInitialReqs = new Map();

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d.source !== 'xfw-capture') return;

    if (d.kind === 'initial-profile' && d.reqId && pendingInitialReqs.has(d.reqId)) {
      const resolve = pendingInitialReqs.get(d.reqId);
      pendingInitialReqs.delete(d.reqId);
      resolve(d.profile || null);
      return;
    }

    if (d.kind === 'endpoint') {
      try {
        chrome.runtime
          .sendMessage({
            type: 'captured-endpoint',
            op: d.op,
            id: d.id,
            url: d.url,
            bearer: d.bearer || null
          })
          .catch(() => {});
      } catch (err) {}
    } else if (d.kind === 'bearer' && d.bearer) {
      try {
        chrome.runtime
          .sendMessage({
            type: 'captured-bearer',
            bearer: d.bearer
          })
          .catch(() => {});
      } catch (err) {}
    } else if (d.kind === 'profile-hint' && d.profile) {
      try {
        chrome.runtime
          .sendMessage({
            type: 'captured-profile',
            profile: d.profile
          })
          .catch(() => {});
      } catch (err) {}
    } else if (d.kind === 'learned-endpoint' && d.listType && d.spec) {
      try {
        chrome.runtime
          .sendMessage({
            type: 'learned-endpoint',
            listType: d.listType,
            spec: d.spec
          })
          .catch(() => {});
      } catch (err) {}
    }
  });

  function requestInitialProfile(timeoutMs = 350) {
    return new Promise((resolve) => {
      const reqId = Math.random().toString(36).slice(2);
      const timer = setTimeout(() => {
        if (pendingInitialReqs.has(reqId)) {
          pendingInitialReqs.delete(reqId);
          resolve(null);
        }
      }, timeoutMs);
      pendingInitialReqs.set(reqId, (profile) => {
        clearTimeout(timer);
        resolve(profile);
      });
      try {
        window.postMessage(
          { source: 'xfw-relay', kind: 'get-initial-profile', reqId },
          window.location.origin
        );
      } catch (e) {
        clearTimeout(timer);
        pendingInitialReqs.delete(reqId);
        resolve(null);
      }
    });
  }

  function parseDocumentCookies() {
    const out = { ct0: null, twid: null, userId: null };
    try {
      const parts = (document.cookie || '').split(';');
      for (const p of parts) {
        const idx = p.indexOf('=');
        if (idx === -1) continue;
        const k = p.slice(0, idx).trim();
        const v = p.slice(idx + 1).trim();
        if (k === 'ct0') out.ct0 = v;
        if (k === 'twid') {
          out.twid = v;
          const m = decodeURIComponent(v).match(/u=(\d+)/);
          if (m) out.userId = m[1];
        }
      }
    } catch (e) {}
    return out;
  }

  const RESERVED_PATHS = new Set([
    'home', 'explore', 'notifications', 'messages', 'i', 'settings',
    'compose', 'search', 'login', 'logout', 'signup', 'tos', 'privacy',
    'jobs', 'grok', 'bookmarks', 'lists', 'communities', 'premium'
  ]);

  function readInlineUserById(userId) {
    if (!userId) return null;
    try {
      for (const s of document.scripts) {
        if (s.src || !s.textContent) continue;
        const txt = s.textContent;
        if (!txt.includes(userId) || !txt.includes('screen_name')) continue;
        // 查找靠近 userId 的 screen_name / name / profile_image_url_https
        let idx = txt.indexOf(`"${userId}"`);
        if (idx === -1) idx = txt.indexOf(`:${userId}`);
        if (idx === -1) continue;
        const win = txt.slice(Math.max(0, idx - 600), Math.min(txt.length, idx + 2500));
        const sm = win.match(/"screen_name"\s*:\s*"([A-Za-z0-9_]{1,30})"/);
        const nm = win.match(/"name"\s*:\s*"([^"\\]{1,80})"/);
        const av = win.match(/"profile_image_url_https"\s*:\s*"(https?:[^"]+)"/);
        if (sm) {
          return {
            handle: sm[1],
            name: nm ? nm[1] : null,
            avatar: av ? av[1].replace(/\\\//g, '/') : null
          };
        }
      }
    } catch (e) {}
    return null;
  }

  function readDomProfile(userId) {
    const info = { handle: null, name: null, avatar: null };
    try {
      // 1. 侧边栏个人主页链接（标准 selector + 中英文 aria-label 兜底）
      const profileLink =
        document.querySelector('a[data-testid="AppTabBar_Profile_Link"]') ||
        document.querySelector('header nav a[aria-label="Profile"]') ||
        document.querySelector('header nav a[aria-label="个人资料"]') ||
        document.querySelector('header nav a[aria-label="個人資料"]');

      if (profileLink) {
        const href = profileLink.getAttribute('href') || '';
        const m = href.match(/^\/([A-Za-z0-9_]{1,30})(?:\/|$)/);
        if (m && !RESERVED_PATHS.has(m[1].toLowerCase())) {
          info.handle = m[1];
        }
      }

      // 2. 左下角账号切换按钮（包含头像、UserAvatar-Container-<handle>、昵称、@handle）
      const switcher = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
      if (switcher) {
        const avContainer = switcher.querySelector('[data-testid^="UserAvatar-Container-"]');
        if (avContainer && !info.handle) {
          const tid = avContainer.getAttribute('data-testid') || '';
          const h = tid.replace('UserAvatar-Container-', '').trim();
          if (h && /^[A-Za-z0-9_]{1,30}$/.test(h)) info.handle = h;
        }
        const img = switcher.querySelector('img[src*="twimg.com"]');
        if (img && img.src) info.avatar = img.src;

        const text = (switcher.innerText || '').trim();
        const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
        for (const line of lines) {
          if (line.startsWith('@') && !info.handle) {
            const h = line.slice(1).trim();
            if (/^[A-Za-z0-9_]{1,30}$/.test(h)) info.handle = h;
          } else if (!line.startsWith('@') && !info.name) {
            info.name = line;
          }
        }
      }

      // 3. 发文框内的当前用户头像容器（很多窄屏布局侧边栏折叠，但首页发文框可见）
      if (!info.handle || !info.avatar) {
        const composerAvatar = document.querySelector(
          '[data-testid="tweetTextarea_0_label"] [data-testid^="UserAvatar-Container-"], main [data-testid^="UserAvatar-Container-"]'
        );
        // 仅当在首页发文区或侧边 header 中才取主区域头像，避免误取他人推文头像
        const headerAvatar = document.querySelector('header [data-testid^="UserAvatar-Container-"]');
        const targetAv = headerAvatar || (location.pathname === '/home' ? composerAvatar : null);
        if (targetAv) {
          if (!info.handle) {
            const tid = targetAv.getAttribute('data-testid') || '';
            const h = tid.replace('UserAvatar-Container-', '').trim();
            if (h && /^[A-Za-z0-9_]{1,30}$/.test(h)) info.handle = h;
          }
          if (!info.avatar) {
            const img = targetAv.querySelector('img[src*="twimg.com"]');
            if (img && img.src) info.avatar = img.src;
          }
        }
      }

      // 4. 页面内联 SSR 脚本兜底（按 userId 精确匹配）
      if (!info.handle && userId) {
        const inline = readInlineUserById(userId);
        if (inline) {
          info.handle = info.handle || inline.handle;
          info.name = info.name || inline.name;
          info.avatar = info.avatar || inline.avatar;
        }
      }
    } catch (e) {}
    return info;
  }

  /* ---------- 页面可视列表 DOM 提取器（兜底扫描引擎） ---------- */

  function showHelperBanner(text) {
    try {
      let bar = document.getElementById('xfw-scan-banner');
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'xfw-scan-banner';
        bar.style.cssText =
          'position:fixed;top:0;left:0;right:0;z-index:2147483647;background:#1d9bf0;color:#fff;' +
          'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;' +
          'font-size:12px;font-weight:600;text-align:center;padding:8px 12px;box-shadow:0 2px 10px rgba(0,0,0,0.28);' +
          'pointer-events:none;';
        document.documentElement.appendChild(bar);
      }
      bar.textContent = text;
    } catch (e) {}
  }

  function extractUserFromCell(cell) {
    if (!cell) return null;
    try {
      let handle = null;
      let id = null;
      let name = null;
      let avatar = '';

      // 1. 从关注/取关按钮 data-testid 提取数字 userId（如 "44196397-unfollow"）
      const followBtn = cell.querySelector(
        '[data-testid$="-follow"], [data-testid$="-unfollow"], [data-testid$="-pending"], [data-testid$="-blocked"]'
      );
      if (followBtn) {
        const tid = followBtn.getAttribute('data-testid') || '';
        const dm = tid.match(/^(\d+)-/);
        if (dm) id = dm[1];
      }

      // 2. 从头像容器提取 handle
      const avBox = cell.querySelector('[data-testid^="UserAvatar-Container-"]');
      if (avBox) {
        const h = (avBox.getAttribute('data-testid') || '').replace('UserAvatar-Container-', '').trim();
        if (h && /^[A-Za-z0-9_]{1,30}$/.test(h)) handle = h;
      }

      // 3. 从链接与 @文本兜底提取 handle 与昵称
      const links = cell.querySelectorAll('a[href^="/"]');
      for (const a of links) {
        const href = a.getAttribute('href') || '';
        const m = href.match(/^\/([A-Za-z0-9_]{1,30})(?:\/)?$/);
        if (!m || RESERVED_PATHS.has(m[1].toLowerCase())) continue;
        if (!handle) handle = m[1];
        const txt = (a.innerText || '').trim();
        if (txt && !txt.startsWith('@') && !name) {
          name = txt.split('\n')[0].trim();
        }
      }

      if (!handle) {
        const text = (cell.innerText || '').trim();
        const atMatch = text.match(/@([A-Za-z0-9_]{1,30})\b/);
        if (atMatch && !RESERVED_PATHS.has(atMatch[1].toLowerCase())) {
          handle = atMatch[1];
        }
      }

      if (!handle) return null;

      // 4. 头像
      const img = cell.querySelector('img[src*="profile_images"], img[src*="twimg.com"]');
      if (img && img.src) avatar = img.src;

      if (!name) name = handle;
      if (!id) id = 'h:' + handle.toLowerCase();

      return { id, handle, name, avatar };
    } catch (e) {
      return null;
    }
  }

  function scrapeVisibleUserCells() {
    const users = [];
    try {
      const primary =
        document.querySelector('[data-testid="primaryColumn"]') ||
        document.querySelector('main') ||
        document.body;
      if (!primary) return { users, hasEmptyState: false, loading: false };

      const hasEmptyState = !!primary.querySelector('[data-testid="emptyState"]');
      const loading = !!primary.querySelector('[role="progressbar"]');

      // 优先锁定真实的粉丝/关注时间线容器，避免混入页面底部的“推荐关注 / Who to follow”
      let container =
        primary.querySelector('[aria-label*="Timeline: Followers"]') ||
        primary.querySelector('[aria-label*="Timeline: Following"]') ||
        primary.querySelector('[aria-label*="Followers"]') ||
        primary.querySelector('[aria-label*="Following"]') ||
        primary.querySelector('[aria-label*="关注者"]') ||
        primary.querySelector('[aria-label*="正在关注"]') ||
        primary.querySelector('[aria-label*="跟隨"]') ||
        primary.querySelector('[aria-label*="フォロ"]');

      if (!container) {
        const sections = primary.querySelectorAll('section[role="region"], section');
        for (const sec of sections) {
          if (sec.querySelector('[data-testid="UserCell"]')) {
            container = sec;
            break;
          }
        }
      }
      if (!container) container = primary;

      let cells = [...container.querySelectorAll('[data-testid="UserCell"]')];
      // 过滤掉位于侧栏或 aside 内的推荐用户
      cells = cells.filter((c) => !c.closest('[data-testid="sidebarColumn"]') && !c.closest('aside'));

      // 兜底 1：按头像容器向上找行
      if (!cells.length) {
        const avs = [...container.querySelectorAll('[data-testid^="UserAvatar-Container-"]')];
        const seenParents = new Set();
        for (const av of avs) {
          if (av.closest('[data-testid="sidebarColumn"]') || av.closest('aside') || av.closest('header')) continue;
          const row = av.closest('[role="button"], article, li, [role="listitem"]') || av.parentElement?.parentElement;
          if (row && !seenParents.has(row)) {
            seenParents.add(row);
            cells.push(row);
          }
        }
      }

      // 兜底 2（完全不依赖 data-testid，适配 X 新版 x-web 任意 DOM 结构）：
      // 从主区域内带 profile_images 头像或 @username 的链接定位每一行用户
      if (!cells.length) {
        const seenHandles = new Set();
        const links = [...container.querySelectorAll('a[href^="/"]')];
        for (const a of links) {
          if (a.closest('[data-testid="sidebarColumn"]') || a.closest('aside') || a.closest('header') || a.closest('nav')) {
            continue;
          }
          const href = a.getAttribute('href') || '';
          const m = href.match(/^\/([A-Za-z0-9_]{1,30})(?:\/)?$/);
          if (!m || RESERVED_PATHS.has(m[1].toLowerCase())) continue;
          const hLower = m[1].toLowerCase();
          if (seenHandles.has(hLower)) continue;

          // 向上找合理的单行卡片容器（包含头像图或 @handle，且高度不超过 280px）
          let node = a.parentElement;
          let matchedRow = null;
          for (let depth = 0; depth < 7 && node && node !== container && node !== document.body; depth++) {
            const rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
            if (rect && rect.height > 280) break;
            const hasAvatar = !!node.querySelector('img[src*="profile_images"], img[src*="twimg.com"]');
            const txt = (node.innerText || '').toLowerCase();
            if (hasAvatar && txt.includes('@' + hLower)) {
              matchedRow = node;
              break;
            }
            node = node.parentElement;
          }
          if (matchedRow) {
            seenHandles.add(hLower);
            cells.push(matchedRow);
          }
        }
      }

      for (const cell of cells) {
        const u = extractUserFromCell(cell);
        if (u) users.push(u);
      }

      const diag = {
        cellCount: cells.length,
        avatarImgCount: primary.querySelectorAll('img[src*="profile_images"]').length,
        primaryFound: !!document.querySelector('[data-testid="primaryColumn"]'),
        pathname: location.pathname
      };

      return {
        users,
        hasEmptyState,
        loading,
        diag,
        scrollY: window.scrollY,
        innerHeight: window.innerHeight,
        scrollHeight: document.documentElement.scrollHeight
      };
    } catch (e) {
      return { users, hasEmptyState: false, loading: false };
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return false;

    if (msg.type === 'show-helper-banner') {
      const defaultTxt =
        typeof XFW_I18N !== 'undefined'
          ? XFW_I18N.t('auto', 'bgHelperBannerDefault')
          : 'X Follower Watch: Scanning automatically…';
      showHelperBanner(msg.text || defaultTxt);
      window.__XFW_IS_HELPER_WINDOW__ = true;
      // 如果悬浮窗已挂载，隐藏它以免遮挡扫描小窗
      const fl = document.getElementById('xfw-floating-root');
      if (fl) fl.style.display = 'none';
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'dom-scan-step') {
      if (msg.bannerText) {
        showHelperBanner(msg.bannerText);
        window.__XFW_IS_HELPER_WINDOW__ = true;
        const fl = document.getElementById('xfw-floating-root');
        if (fl) fl.style.display = 'none';
      }
      const snap = scrapeVisibleUserCells();
      if (msg.scroll) {
        const delta = Math.max(360, Math.floor(window.innerHeight * 0.72));
        window.scrollBy(0, delta);
      } else if (msg.scrollTop) {
        window.scrollTo(0, 0);
      }
      sendResponse({ ok: true, snap, url: location.href });
      return false;
    }

    if (msg.type === 'read-page-context') {
      (async () => {
        const cookieInfo = parseDocumentCookies();
        const domProfile = readDomProfile(cookieInfo.userId);
        const initialProfile = await requestInitialProfile();
        sendResponse({
          ok: true,
          url: location.href,
          cookieInfo,
          domProfile,
          initialProfile
        });
      })();
      return true;
    }

    if (msg.type === 'page-fetch') {
      (async () => {
        const controller = new AbortController();
        const timeoutMs = Number(msg.timeoutMs) || 12000;
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const fetchOpts = {
            method: msg.method || 'GET',
            headers: msg.headers || {},
            credentials: 'include',
            signal: controller.signal
          };
          if (msg.body != null && fetchOpts.method !== 'GET' && fetchOpts.method !== 'HEAD') {
            fetchOpts.body = msg.body;
          }
          const resp = await fetch(msg.url, fetchOpts);
          const text = await resp.text();
          clearTimeout(timer);
          sendResponse({
            ok: resp.ok,
            status: resp.status,
            statusText: resp.statusText,
            text
          });
        } catch (err) {
          clearTimeout(timer);
          sendResponse({
            ok: false,
            status: 0,
            aborted: err && err.name === 'AbortError',
            error: err && err.message ? err.message : String(err)
          });
        }
      })();
      return true;
    }

    return false;
  });
})();
