# Follower Watch for X (Local) / 关注观测助手 for X（本地版）

![Banner](store-assets/en/marquee-1400x560.png)

A 100% local, privacy-first Chrome/Edge (Manifest V3) extension for tracking your X (Twitter) **new followers**, **unfollowers**, **new following**, **unfollowed**, and **non-mutual follows** — right from a theme-adaptive floating panel pinned to the top-right corner of X pages.

一款 100% 本地运行的 Chrome / Edge（Manifest V3）扩展，在 X 页面右上方提供主题自适应悬浮窗，实时追踪你的**新增粉丝**、**取消关注**、**新增关注**、**我的取关**与**未回关名单**。

> **Disclaimer / 免责声明**: This is an independent, read-only local browser tool and is **not affiliated with, endorsed by, or sponsored by X Corp.** All data stays strictly on your own device (`chrome.storage.local`) with zero cloud servers or third-party uploads.

---

## Features / 核心特性

- **Top-Right Floating Panel / 右上角原生悬浮窗**: Shadow DOM isolated widget fixed to the top-right corner of `x.com` / `twitter.com`. Collapsible to a compact pill, draggable (double-click header to snap back), and auto-adapts to X's **Light / Dim / Lights Out** themes.
- **5 Insights Lists / 五类观测榜单**:
  - **New Followers (新增粉丝)**
  - **Unfollowers (取消关注)**
  - **New Following (新增关注)**
  - **Unfollowed (我的取关)**
  - **Not Following Back (未回关)**
- **Guided Local Authorization / 本地授权登录**: Detects active X sessions locally (reads only `ct0` & `twid`, never passwords or `auth_token`) with explicit consent confirmation, login popup monitoring, account switching, and 1-click disconnect.
- **Multi-Engine Fast Scan / 多引擎扫描与防误判保护**: Automatically learns pagination endpoints for fast silent scans with an accelerated page-scan fallback, plus empty-scan and zero-drop safeguards to protect your baseline.
- **Bilingual EN / 中文**: Auto-detects browser language with a 1-click live toggle synced across the floating panel, toolbar popup, background status, and CSV exports.
- **Filter, CSV Export & Optional Schedule / 筛选、导出与定时扫描**: Instant search by name/`@handle`, UTF-8 CSV export, and optional periodic auto-scan (`Manual` / `6h` / `12h` / `Daily`).

---

## Screenshots / 界面预览

| English | 简体中文 |
|---|---|
| ![Floating Panel EN](store-assets/en/01-floating-panel-1280x800.png) | ![Floating Panel ZH](store-assets/zh/01-floating-panel-1280x800.png) |
| ![Insights EN](store-assets/en/02-unfollowers-insights-1280x800.png) | ![Insights ZH](store-assets/zh/02-unfollowers-insights-1280x800.png) |
| ![Privacy & Auth EN](store-assets/en/03-privacy-bilingual-1280x800.png) | ![Privacy & Auth ZH](store-assets/zh/03-privacy-bilingual-1280x800.png) |

---

## Installation (Load Unpacked) / 安装方法

1. Clone or download this repository:
   ```bash
   git clone https://github.com/thinkpaaper/x-follower-watch.git
   ```
2. Open Chrome or Edge and navigate to `chrome://extensions`.
3. Enable **Developer mode / 开发者模式** in the top-right corner.
4. Click **Load unpacked / 加载已解压的扩展程序** and select the repository folder.
5. Open [x.com](https://x.com) — the floating panel will appear at the top-right corner. Complete local authorization and click **Scan Now / 立即扫描**!

---

## Privacy & Security / 隐私与安全

- **Zero backend servers**: No telemetry, no analytics, no ads, no third-party data transfer.
- **Read-only**: Never performs automated likes, follows, unfollows, or posts.
- **Minimal permissions**: `storage`, `cookies` (`ct0`/`twid` only), `tabs`, `alarms`, scoped strictly to `x.com`, `api.x.com`, and `twitter.com`.
- Full policy: [PRIVACY_POLICY.md](PRIVACY_POLICY.md)

---

## License

[MIT](LICENSE)
