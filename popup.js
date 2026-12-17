/* X 关注观测 / X Follower Watch - 工具栏弹窗 UI (支持中/英文切换) */

const I18N = window.XFW_I18N;
const TAB_KEYS = ['new_follower', 'unfollower', 'new_following', 'unfollowing', 'not_following_back'];

let auth = null;
let state = null;
let settings = { autoScanMinutes: 0, floatingVisible: true, floatingCollapsed: false, language: 'auto' };
let activeTab = 'new_follower';
let searchQuery = '';
let isScanning = false;
let isCalibrating = false;

const $ = (id) => document.getElementById(id);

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

function sendMsg(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(payload, (resp) => {
      if (chrome.runtime.lastError) resolve(null);
      else resolve(resp || null);
    });
  });
}

function makeAvatar(account) {
  if (account && account.avatar) {
    const img = document.createElement('img');
    img.className = 'avatar';
    img.src = account.avatar.replace('_normal.', '_bigger.');
    img.alt = '';
    img.onerror = () => img.replaceWith(makeFallbackAvatar(account));
    return img;
  }
  return makeFallbackAvatar(account);
}

function makeFallbackAvatar(account) {
  const div = document.createElement('div');
  div.className = 'avatar-fallback';
  const ch = (account && (account.name || account.handle) || 'X').trim().charAt(0).toUpperCase();
  div.textContent = ch || 'X';
  return div;
}

function setStatus(text, kind = '') {
  const el = $('status');
  if (!el) return;
  el.textContent = '';
  el.className = 'status' + (kind ? ' ' + kind : '');
  if (!text) return;
  if (isScanning || isCalibrating) {
    const sp = document.createElement('span');
    sp.className = 'spinner';
    el.appendChild(sp);
  }
  el.appendChild(document.createTextNode(text));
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

function applyStaticI18n() {
  document.documentElement.lang = curLang() === 'en' ? 'en' : 'zh-CN';
  document.title = tr('appName');
  $('appTitle').textContent = tr('appName');
  $('langBtn').textContent = tr('langSwitchShort');
  $('langBtn').title = tr('langSwitchTitle');
  $('floatingSwitchLbl').textContent = tr('floatingSwitchLabel');
  $('floatingSwitchWrap').title = tr('floatingSwitchTitle');
  $('openXBtn').title = tr('openXTitle');
  $('switchAccBtn').textContent = tr('switchBtn');
  $('revokeBtn').textContent = tr('revokeBtn');
  $('recheckBtn').textContent = tr('recheckBtn');
  $('recheckBtn').title = tr('recheckBtnTitle');
  $('statFollowersLbl').textContent = tr('statFollowers');
  $('statFollowingLbl').textContent = tr('statFollowing');
  $('statNotBackLbl').textContent = tr('statNotBack');
  for (const k of TAB_KEYS) {
    const el = $('lbl-' + k);
    if (el) el.textContent = tr('tab_' + k);
  }
  $('searchInput').placeholder = tr('searchPlaceholder');
  $('autoLabel').textContent = tr('autoLabel');
  $('optAuto0').textContent = tr('autoManual');
  $('optAuto360').textContent = tr('auto6h');
  $('optAuto720').textContent = tr('auto12h');
  $('optAuto1440').textContent = tr('auto24h');
  $('exportBtn').textContent = tr('exportCsv');
  $('clearBtn').textContent = tr('clearData');
}

function updateHeaderChip() {
  const chip = $('authChip');
  const st = auth ? auth.status : 'checking';
  if (isScanning) {
    chip.className = 'chip warn';
    chip.textContent = tr('chipScanning');
  } else if (st === 'authorized') {
    chip.className = 'chip ok';
    chip.textContent = tr('chipAuthorized');
  } else if (st === 'authorizing') {
    chip.className = 'chip warn';
    chip.textContent = tr('chipAuthorizingLong');
  } else if (st === 'pending_consent' || st === 'account_switched') {
    chip.className = 'chip warn';
    chip.textContent = tr('chipPendingLong');
  } else if (st === 'not_logged_in') {
    chip.className = 'chip err';
    chip.textContent = tr('chipNotLoggedInLong');
  } else {
    chip.className = 'chip';
    chip.textContent = tr('chipChecking');
  }
}

function renderAuthSection() {
  const sec = $('authSection');
  sec.textContent = '';
  const card = document.createElement('div');
  card.className = 'auth-card';
  const st = auth ? auth.status : 'checking';

  if (st === 'authorizing') {
    const title = document.createElement('div');
    title.className = 'auth-title';
    const sp = document.createElement('span');
    sp.className = 'spinner';
    title.appendChild(sp);
    title.appendChild(document.createTextNode(tr('authAuthorizingTitle')));

    const sub = document.createElement('div');
    sub.className = 'auth-sub';
    sub.textContent = tr('authAuthorizingDesc');
    const row = document.createElement('div');
    row.className = 'btn-row';
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'btn btn-soft';
    cancelBtn.textContent = tr('authCancelLogin');
    cancelBtn.addEventListener('click', async () => {
      const resp = await sendMsg({ type: 'cancel-login' });
      if (resp && resp.auth) auth = resp.auth;
      render();
    });
    row.appendChild(cancelBtn);
    card.appendChild(title);
    card.appendChild(sub);
    card.appendChild(row);
  } else if (st === 'pending_consent' || st === 'account_switched') {
    const acc = auth.account || {};
    const head = document.createElement('div');
    head.className = 'auth-head';
    head.appendChild(makeAvatar(acc));
    const info = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'auth-title';
    title.textContent = acc.name || (acc.handle ? '@' + acc.handle : 'UID ' + acc.userId);
    const sub = document.createElement('div');
    sub.className = 'auth-sub';
    sub.textContent =
      (acc.handle ? '@' + acc.handle + ' · ' : '') +
      (st === 'account_switched' ? tr('authSwitchedSub') : tr('authDetectedSub'));
    info.appendChild(title);
    info.appendChild(sub);
    head.appendChild(info);

    const perms = document.createElement('ul');
    perms.className = 'perm-list';
    [tr('authPerm1'), tr('authPerm2'), tr('authPerm3')].forEach((t) => {
      const li = document.createElement('li');
      li.textContent = t;
      perms.appendChild(li);
    });

    const row = document.createElement('div');
    row.className = 'btn-row';

    const confirmBtn = document.createElement('button');
    confirmBtn.className = 'btn btn-accent';
    confirmBtn.textContent =
      st === 'account_switched' ? tr('authConfirmSwitch') : tr('authConfirmConnect');
    confirmBtn.addEventListener('click', async () => {
      confirmBtn.disabled = true;
      confirmBtn.textContent = tr('authAuthorizingBtn');
      const resp = await sendMsg({ type: 'confirm-auth' });
      if (resp && resp.ok && resp.auth) {
        auth = resp.auth;
        render();
        setStatus(tr('authSuccessTip'), 'ok');
      } else {
        confirmBtn.disabled = false;
        confirmBtn.textContent = tr('authConfirmConnect');
      }
    });

    const switchBtn = document.createElement('button');
    switchBtn.className = 'btn btn-soft';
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
    const title = document.createElement('div');
    title.className = 'auth-title';
    title.textContent = st === 'checking' ? tr('authCheckingTitle') : tr('authNotLoggedInTitle');
    const sub = document.createElement('div');
    sub.className = 'auth-sub';
    sub.textContent = (auth && auth.message) || tr('authNotLoggedInDesc');

    const row = document.createElement('div');
    row.className = 'btn-row';

    const loginBtn = document.createElement('button');
    loginBtn.className = 'btn btn-accent';
    loginBtn.textContent = tr('authLoginBtn');
    loginBtn.addEventListener('click', async () => {
      loginBtn.disabled = true;
      const resp = await sendMsg({ type: 'start-login' });
      if (resp && resp.auth) auth = resp.auth;
      render();
    });

    const recheckBtn = document.createElement('button');
    recheckBtn.className = 'btn btn-soft';
    recheckBtn.textContent = tr('authRecheckBtn');
    recheckBtn.addEventListener('click', async () => {
      recheckBtn.disabled = true;
      const resp = await sendMsg({ type: 'check-auth' });
      if (resp && resp.auth) auth = resp.auth;
      render();
    });

    row.appendChild(loginBtn);
    row.appendChild(recheckBtn);
    card.appendChild(title);
    card.appendChild(sub);
    card.appendChild(row);
  }

  sec.appendChild(card);
}

function renderList() {
  const list = $('list');
  list.textContent = '';

  if (!state || !state.baselineAt) {
    const div = document.createElement('div');
    div.className = 'empty';
    div.textContent = tr('emptyNoBaseline');
    list.appendChild(div);
    return;
  }

  const notBackList = computeNotFollowingBack();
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
    const div = document.createElement('div');
    div.className = 'empty';
    div.textContent = q ? tr('emptyNoMatch') : tr('empty_' + activeTab);
    list.appendChild(div);
    return;
  }

  for (const r of rows) {
    const row = document.createElement('div');
    row.className = 'row';
    row.title = tr('rowTitle', { handle: r.user.handle, time: fmtTime(r.at) });

    const img = document.createElement('img');
    img.src = (r.user.avatar || '').replace('_normal.', '_bigger.');
    img.alt = '';
    img.onerror = () => {
      img.style.visibility = 'hidden';
    };

    const info = document.createElement('div');
    info.className = 'info';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = r.user.name || r.user.handle;
    const handle = document.createElement('div');
    handle.className = 'handle';
    handle.textContent = '@' + r.user.handle;
    info.appendChild(name);
    info.appendChild(handle);

    const time = document.createElement('div');
    time.className = 'time';
    time.textContent = activeTab === 'not_following_back' ? tr('badgeNotBack') : relTime(r.at);

    row.appendChild(img);
    row.appendChild(info);
    row.appendChild(time);
    row.addEventListener('click', () => {
      chrome.tabs.create({ url: 'https://x.com/' + r.user.handle });
    });
    list.appendChild(row);
  }
}

function render() {
  applyStaticI18n();
  updateHeaderChip();
  $('floatingToggle').checked = settings.floatingVisible !== false;
  $('autoScanSelect').value = String(settings.autoScanMinutes || 0);

  if (!auth || auth.status !== 'authorized') {
    $('authSection').classList.remove('hidden');
    $('mainSection').classList.add('hidden');
    $('meta').textContent = tr('metaLocal');
    renderAuthSection();
    return;
  }

  $('authSection').classList.add('hidden');
  $('mainSection').classList.remove('hidden');

  const acc = auth.account || {};
  const avWrap = $('accAvatarWrap');
  avWrap.textContent = '';
  avWrap.appendChild(makeAvatar(acc));
  $('accName').textContent = acc.name || (acc.handle ? '@' + acc.handle : 'UID ' + acc.userId);
  $('accHandle').textContent =
    (acc.handle ? '@' + acc.handle : 'ID: ' + acc.userId) +
    ' · ' +
    (state && state.lastScanAt ? tr('lastScanRel', { time: relTime(state.lastScanAt) }) : tr('notScannedYet'));

  $('meta').textContent =
    state && state.lastScanAt
      ? tr('metaLastScan', { time: fmtTime(state.lastScanAt) })
      : tr('metaConnected');

  // 扫描与页面扫描按钮状态
  const scanBtn = $('scanBtn');
  scanBtn.disabled = isCalibrating;
  scanBtn.textContent = isScanning ? tr('stopScanBtn') : tr('scanBtn');
  scanBtn.className = isScanning ? 'btn btn-danger' : 'btn btn-primary';

  const calBtn = $('calibrateBtn');
  calBtn.disabled = isScanning || isCalibrating;
  calBtn.textContent = tr('pageScanBtn');
  calBtn.title = tr('pageScanTitle');

  // 统计数字
  const notBackList = computeNotFollowingBack();
  const hasBaseline = !!(state && state.baselineAt);
  $('statsBar').classList.toggle('hidden', !hasBaseline);
  $('subBar').classList.toggle('hidden', !hasBaseline);
  $('exportBtn').classList.toggle('hidden', !hasBaseline);

  if (hasBaseline) {
    $('statFollowers').textContent = String(Object.keys(state.followers || {}).length);
    $('statFollowing').textContent = String(Object.keys(state.following || {}).length);
    $('statNotBack').textContent = String(notBackList.length);
  }

  const events = (state && state.events) || [];
  const counts = {
    new_follower: 0,
    unfollower: 0,
    new_following: 0,
    unfollowing: 0,
    not_following_back: notBackList.length
  };
  for (const e of events) if (e.type in counts) counts[e.type]++;
  for (const k of Object.keys(counts)) {
    const el = $('cnt-' + k);
    if (el) el.textContent = String(counts[k]);
  }

  $('tabHint').textContent = tr('hint_' + activeTab);
  renderList();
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

/* ---------- 事件绑定 ---------- */

$('langBtn').addEventListener('click', async () => {
  const nextLang = curLang() === 'zh' ? 'en' : 'zh';
  settings.language = nextLang;
  setStatus('');
  await sendMsg({ type: 'update-settings', patch: { language: nextLang } });
  render();
});

$('floatingToggle').addEventListener('change', async (e) => {
  const visible = !!e.target.checked;
  settings.floatingVisible = visible;
  await sendMsg({ type: 'update-settings', patch: { floatingVisible: visible } });
});

$('openXBtn').addEventListener('click', () => {
  sendMsg({ type: 'open-x-tab', url: 'https://x.com/home' });
});

$('switchAccBtn').addEventListener('click', async () => {
  const resp = await sendMsg({ type: 'start-login', forceSwitch: true });
  if (resp && resp.auth) auth = resp.auth;
  render();
});

$('revokeBtn').addEventListener('click', async () => {
  const resp = await sendMsg({ type: 'revoke-auth' });
  if (resp && resp.auth) auth = resp.auth;
  render();
});

$('scanBtn').addEventListener('click', async () => {
  if (isScanning) {
    setStatus(tr('stoppingScan'));
    await sendMsg({ type: 'cancel-scan' });
    return;
  }
  isScanning = true;
  render();
  setStatus(tr('startingScan'));
  const resp = await sendMsg({ type: 'scan' });
  if (!resp || !resp.ok) {
    isScanning = false;
    render();
    setStatus((resp && resp.text) || tr('startScanFailed'), 'error');
  }
});

$('calibrateBtn').addEventListener('click', async () => {
  isScanning = true;
  render();
  setStatus(tr('startingPageScan'));
  const resp = await sendMsg({ type: 'scan', forceDom: true });
  if (!resp || !resp.ok) {
    isScanning = false;
    render();
    setStatus((resp && resp.text) || tr('startPageScanFailed'), 'error');
  }
});

$('recheckBtn').addEventListener('click', async () => {
  setStatus(tr('authCheckingNow'));
  const resp = await sendMsg({ type: 'check-auth' });
  if (resp && resp.auth) auth = resp.auth;
  render();
  if (auth && auth.status === 'authorized') {
    setStatus(tr('authHealthy'), 'ok');
  }
});

$('searchInput').addEventListener('input', (e) => {
  searchQuery = e.target.value;
  renderList();
});

$('autoScanSelect').addEventListener('change', async (e) => {
  const mins = Number(e.target.value) || 0;
  settings.autoScanMinutes = mins;
  await sendMsg({ type: 'update-settings', patch: { autoScanMinutes: mins } });
  setStatus(mins ? tr('autoSetOn', { hours: mins / 60 }) : tr('autoSetOff'), 'ok');
});

$('exportBtn').addEventListener('click', exportCsv);

$('clearBtn').addEventListener('click', async () => {
  if (!confirm(tr('clearDataConfirm'))) return;
  await sendMsg({ type: 'clear-data' });
  state = null;
  render();
  setStatus(tr('dataCleared'));
});

document.querySelectorAll('#tabs button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    activeTab = btn.dataset.tab;
    render();
  });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || !msg.type) return;
  if (msg.type === 'auth-updated') {
    auth = msg.auth;
    render();
    if (msg.info && !isScanning && !isCalibrating) {
      setStatus(msg.info, msg.justAuthorized ? 'ok' : '');
    }
  } else if (msg.type === 'endpoints-updated') {
    if (auth) auth.endpointsReady = msg.endpointsReady;
    render();
  } else if (msg.type === 'scan-progress') {
    if (typeof msg.scanning === 'boolean') {
      isScanning = msg.scanning;
    }
    render();
    if (msg.text) {
      setStatus(msg.text);
    } else if (!isScanning && !isCalibrating) {
      setStatus('');
    }
  } else if (msg.type === 'scan-done') {
    isScanning = false;
    state = msg.state || state;
    if (msg.firstScan) {
      if (msg.totals && msg.totals.notFollowingBack > 0) activeTab = 'not_following_back';
    } else if (msg.summary) {
      if (msg.summary.unfollowers > 0) activeTab = 'unfollower';
      else if (msg.summary.newFollowers > 0) activeTab = 'new_follower';
      else if (msg.summary.newFollowing > 0) activeTab = 'new_following';
      else if (msg.summary.unfollowing > 0) activeTab = 'unfollowing';
    }
    document.querySelectorAll('#tabs button').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === activeTab);
    });
    render();
    setStatus(formatScanDone(msg), 'ok');
  } else if (msg.type === 'scan-cancelled') {
    isScanning = false;
    render();
    setStatus(msg.text || tr('bgScanCancelled'));
  } else if (msg.type === 'scan-error') {
    isScanning = false;
    render();
    setStatus(msg.text || tr('startScanFailed'), 'error');
  } else if (msg.type === 'settings-updated' && msg.settings) {
    settings = Object.assign({}, settings, msg.settings);
    render();
  } else if (msg.type === 'data-cleared') {
    state = null;
    render();
    setStatus(tr('dataCleared'));
  }
});

async function bootstrap() {
  const resp = await sendMsg({ type: 'get-bootstrap' });
  if (resp && resp.ok) {
    auth = resp.auth;
    state = resp.state;
    settings = Object.assign({}, settings, resp.settings || {});
    isScanning = !!resp.scanning;
    render();
    if (resp.scanStatus) setStatus(resp.scanStatus);
  }
  sendMsg({ type: 'mark-viewed' });
}

bootstrap();
