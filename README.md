<p align="center">
  <img src="docs/banner.png" alt="Bili Fav Wall" width="100%">
</p>

<h1 align="center">Bili Fav Wall · B 站收藏夹大图墙</h1>

<p align="center">
  <img alt="Node" src="https://img.shields.io/badge/Node.js-%E2%89%A518-3c873a?logo=node.js&logoColor=white">
  <img alt="License" src="https://img.shields.io/badge/license-MIT-fb7299">
  <img alt="Deps" src="https://img.shields.io/badge/dependencies-0-00aeec">
  <img alt="Platform" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-8b90a0">
</p>

<p align="center">
  读取你的 B 站收藏夹，按自定义行列批量铺大图 · 点开即预览 · 勾选后一键导出分享链接与合集大图
</p>

<p align="center">
  <b>纯本地运行</b>：登录态只存在你自己电脑的 <code>data/session.json</code>，不上传任何服务器。
</p>

---

## 目录

- [功能](#功能) · [界面预览](#界面预览) · [快速开始](#快速开始)
- [获取 SESSDATA](#获取-sessdata) · [只读公开收藏夹](#只读公开收藏夹)
- [工作原理](#工作原理) · [目录结构](#目录结构) · [常见问题](#常见问题)

## 功能

| 能力 | 说明 |
| --- | --- |
| **读取收藏夹** | 连接账号后自动列出你创建的全部收藏夹；不登录也能用公开收藏夹链接（`ml` 号 / `fid` / 完整 URL）。 |
| **自定义行列** | 列数 1–8、行数 1–6 独立步进，另有 `3×2 / 4×3 / 5×4 / 6×4 / 8×5` 预设；每页图数 = 列 × 行，封面 16:9 自适应铺满。 |
| **批量大图** | 整本收藏夹一次载入（自动翻页 40 条/页），本地分页 + 标题/UP 主筛选 + 收藏时间/播放量/时长排序。 |
| **视频预览** | 点任意封面用 B 站官方播放器内嵌预览，`←` `→` 切换上一条 / 下一条。 |
| **分享链接** | 勾选后一键复制，一行一个 `https://www.bilibili.com/video/BVxxx`；也可导出 TXT / CSV（标题、UP 主、时长、播放量、收藏时间）。 |
| **合集大图** | 勾选后点「生成大图」，把封面拼成一张可预览、可保存的图片：16:9 / 2K / 4K / 竖屏 / 方图 / 任意宽高，列数、间距、边距、底色、标题栏、时长角标、序号、高度自适应当场可调，导出 PNG / JPG。 |
| **细节** | 翻页 / 改行列 / 改排序后勾选不丢；失效视频默认隐藏、可一键显示并标灰；窄窗口自动收起侧栏。 |

## 界面预览

**4×3 图墙（封面 + 标题）**

![收藏夹图墙](screenshots/01-wall.png)

**8×5 纯封面大图模式**

![纯封面模式](screenshots/02-grid-8x5.png)

**点封面即用官方播放器预览，`←` `→` 切换**

![视频预览](screenshots/03-player.png)

**选中封面拼成合集大图，尺寸 / 列数 / 间距可调，导出 PNG**

![合集大图](screenshots/04-poster.png)

## 快速开始

1. 安装 [Node.js](https://nodejs.org/) 18+（**无需 `npm install`**，零第三方依赖）。
2. 双击 `start.bat`（macOS / Linux 用 `node server.js`），浏览器会自动打开 <http://127.0.0.1:4310>。
3. 左侧「未连接账号」→ 粘贴 `SESSDATA` → 收藏夹列表自动出现。
4. 选收藏夹 → 调行列 → 勾选 → 复制链接 / 生成大图。

```bash
node server.js                     # 默认 4310，被占用自动 +1
set PORT=5000 && node server.js    # 指定端口（Windows）
PORT=5000 node server.js           # 指定端口（macOS / Linux）
set NO_OPEN=1 && node server.js    # 不自动打开浏览器
```

## 获取 SESSDATA

1. 浏览器登录 [bilibili.com](https://www.bilibili.com)。
2. 按 `F12` 打开控制台，输入 `document.cookie` 回车。
3. 复制其中 `SESSDATA=...` 到分号为止的那一段，粘进设置里即可。

也可以在「应用 → Cookies → `.bilibili.com`」里找 `SESSDATA` 的值。过期后重新复制一次即可。

## 只读公开收藏夹

不登录也能用，左侧输入框粘贴下面任一形式都会自动解析出收藏夹 ID：

```
https://www.bilibili.com/medialist/detail/ml1426742484
https://space.bilibili.com/123456/favlist?fid=1426742484&ftype=create
1426742484
http://127.0.0.1:4310/?ml=1426742484      # 深链直达，刷新后自动载入
```

## 工作原理

浏览器直连 `api.bilibili.com` 会被 CORS 拦住（该接口只放行 `https://www.bilibili.com` 自身），封面图还有防盗链与 http/https 混用问题，所以这里跑了一个本地 Node 代理：

| 接口 | 说明 |
| --- | --- |
| `GET /api/session` | 当前登录态 |
| `POST /api/login` | 校验并保存 SESSDATA（调用 `nav` 接口验证） |
| `POST /api/logout` | 清除本地登录态 |
| `GET /api/folders` | 收藏夹列表（WBI 签名 + `up_mid`） |
| `GET /api/fav?media_id=&pn=&ps=` | 收藏夹内容，内存缓存 10 分钟 |
| `GET /api/img?u=` | 封面图代理 + 磁盘缓存（仅允许 `*.hdslb.com`） |

前端零构建：`index.html` 里是原生 CSS + 原生 JS。合集大图用 Canvas 绘制，封面统一走本地代理，画布同源不污染，因此 `toBlob` 导出不会被安全策略拦掉。

## 目录结构

```
bili-fav-wall/
├── index.html          前端页面（单文件，无构建）
├── server.js           本地代理服务（仅 Node 内置模块）
├── start.bat           Windows 一键启动
├── screenshots/        界面截图
├── docs/
│   ├── banner.png      仓库封面图（1280×640）
│   └── banner.html     封面图源文件，可直接改字重渲染
├── data/               运行时生成：session.json、imgs/ 图片缓存（已 gitignore）
├── LICENSE
└── README.md
```

## 常见问题

**Q：为什么必须跑本地服务，不能直接双击 `index.html`？**
A：B 站接口只对 `bilibili.com` 域放行跨域请求，浏览器直连必然失败；封面图也有防盗链与 http/https 混用问题。

**Q：收藏夹列表是空的？**
A：`SESSDATA` 失效或复制不全；另外「私密收藏夹」只有本人登录态能读，接口返回的就是已登录账号自己的列表。

**Q：能导出别人的收藏夹吗？**
A：公开收藏夹可以，填 `ml` 号即可；私密的需要对方账号的登录态。

**Q：数据会被上传吗？**
A：不会。所有请求都由 `127.0.0.1` 本地代理转发，登录态与图片缓存只写在本机 `data/` 目录，`data/` 已在 `.gitignore` 中。

**Q：合集大图导出的图很糊？**
A：预览是等比缩放显示，导出按你设定的真实像素。想要清晰就选 2K / 4K，或把列数调小。

## 声明

仅供个人整理自己的收藏夹使用，请勿用于批量抓取、搬运他人内容。视频版权归原 UP 主与哔哩哔哩所有。

## License

MIT © zouhao2004
