# Privacy Policy / 隐私政策 — Follower Watch for X (Local)

**Last Updated / 最后更新**: 2026-12-17

## English

### 1. Overview
**Follower Watch for X (Local)** ("the Extension") is an independent, read-only browser extension that helps you track changes in your own X (formerly Twitter) followers and following lists. It is **not affiliated with, endorsed by, or sponsored by X Corp.**

### 2. Data Collection & Local-Only Processing
The Extension operates **100% locally** inside your browser:
- **What is read locally**: When you explicitly authorize the Extension, it reads your active `x.com` / `twitter.com` session identifiers (`ct0` CSRF token and `twid` numeric user ID — never your password and never `auth_token`) and fetches your own followers and following lists (public usernames, display names, numeric IDs, and avatar URLs).
- **Where data is stored**: All snapshots, change history, and preferences (language, floating panel state, optional auto-scan interval) are stored exclusively in your local browser via `chrome.storage.local` and `chrome.storage.session`.
- **Zero external servers**: The Extension **does not** operate any backend server, **does not** transmit any user data to the developer or any third party, **does not** use analytics, telemetry, ads, or tracking SDKs, and **does not** sell or share data.

### 3. Permissions Used
- `storage`: Store local follower/following snapshots, change events, and UI preferences on your device.
- `cookies`: Check whether you are signed in on `x.com` / `twitter.com` (`ct0`, `twid`) to support local authorization and same-origin requests.
- `tabs`: Detect active `x.com` tabs, monitor the sign-in popup window during authorization, and run the optional dedicated page-scan window.
- `alarms`: Support optional user-configured periodic scan intervals (disabled / manual by default).
- Host permissions (`https://x.com/*`, `https://api.x.com/*`, `https://twitter.com/*`): Display the floating panel on X pages and fetch your own follower/following lists using your browser's active session.

### 4. User Control & Data Deletion
You remain in full control at all times:
- Click **Disconnect** to revoke local authorization immediately.
- Click **Clear Data** to permanently delete all locally stored snapshots and history.
- Uninstalling the Extension removes all local extension storage automatically.

### 5. Contact
For privacy questions or support, please contact the developer via the support email listed on the Chrome Web Store page.

---

## 简体中文

### 1. 概述
「关注观测助手 for X（本地版）」是一款独立的只读浏览器扩展，用于帮助您本地观测个人 X（原 Twitter）账号的粉丝与关注变动。本扩展**与 X Corp 没有任何隶属、背书或合作关系**。

### 2. 数据收集与纯本地处理
本扩展 **100% 在您的本地浏览器内运行**：
- **本地读取内容**：仅在您主动确认本地授权后，读取 `x.com` / `twitter.com` 的会话标识（`ct0` 与 `twid`，绝不读取您的密码，也不读取 `auth_token`），并拉取您个人账号的粉丝与关注列表（公开用户名、昵称、数字 ID 与头像地址）。
- **存储位置**：所有基线快照、变化记录与界面偏好均仅保存在本机 `chrome.storage.local` / `chrome.storage.session`。
- **零外部传输**：本扩展没有任何云端服务器，不向开发者或任何第三方上传数据，不含任何统计埋点、广告或追踪代码，绝不出售或共享用户数据。

### 3. 权限用途说明
- `storage`：在本机保存粉丝/关注快照、变动历史及界面设置。
- `cookies`：检测 `x.com` / `twitter.com` 的登录态（`ct0`、`twid`），用于本地授权确认与同源请求。
- `tabs`：识别已打开的 X 标签页、监听授权登录弹窗完成状态以及管理专用页面扫描小窗。
- `alarms`：支持用户可选开启的定时扫描任务（默认关闭/手动）。
- 站点权限（`https://x.com/*`、`https://api.x.com/*`、`https://twitter.com/*`）：在 X 页面右上角渲染悬浮面板并拉取您个人的粉丝/关注列表。

### 4. 用户控制与数据清除
您可以随时点击「退出授权」解除本地绑定，或点击「清空数据」彻底删除全部本地记录；卸载扩展后浏览器也会自动清理全部存储数据。
