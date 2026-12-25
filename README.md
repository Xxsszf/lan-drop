# 局域网快传 · LAN Drop

同一 Wi‑Fi 下，手机和电脑打开一个网页就能互传文件、图片和文字。它由三部分组成：零依赖 Node.js 远程服务、浏览器网页客户端，以及可选的 Windows 桌面入口和 Android WebView 壳 App。

## 为什么做这个工具

为了满足我自己的局域网传输文件需求：手机和电脑之间传照片、文件和一段文字，不想每次都找数据线、登录聊天软件或经过公网云盘。我描述需求、让 AI 写出实现，把一台常在线的局域网小主机当作中转站——手机扫码或打开地址即可上传，电脑浏览器里马上能看到。

## 能解决什么问题

- **文件互传**：拖拽、多选或粘贴上传；显示上传进度和错误提示，支持单文件上限和磁盘剩余空间预检。
- **先预览、再下载**：图片、视频、音频、PDF 和文本可在线预览，点「下载」才保存到当前设备；下载支持 Range 和大文件流式传输。
- **文字剪贴板**：把网址、验证码、笔记发进去，所有在线设备实时同步，可一键复制。
- **实时刷新**：使用 Server-Sent Events（SSE），上传、删除和发文字后各端秒级同步，不用手动刷新。
- **扫码加入**：电脑端用白底二维码展示服务地址，并列出可用的局域网地址。
- **历史与筛选**：按天分组记录，支持按全部 / 图片 / 视频 / 音频 / 文档 / 压缩包 / 其他筛选。
- **容量自动管理**：顶栏显示磁盘剩余空间；未被保护且超过保留期的文件自动清理，单文件或全部文件可标记为「备份」以免被自动清理。
- **深色主题与 PWA**：桌面和移动端都适配；还有独立桌面入口和 Android 壳 App，减少每次输入地址的麻烦。

> 「备份」只是**保留在这台主机上、不参与自动清理**，不等同于外置硬盘或云端备份。需要长期保存的重要文件仍应另行做异地备份。
>
> 这是面向可信局域网的个人工具：**服务没有账号或访问控制，也不自带 HTTPS**。同一网络内知道地址的人都能访问上传内容。不要把它直接暴露到公网，也不要通过它传输你不希望被同网设备看到的敏感文件；如需跨公网使用，请自行放在经过认证和加密的反向代理之后。

## 目录结构

```text
.
├── server/                 # 服务端 + 网页前端（主要入口）
│   ├── server.js           # 零依赖 Node.js HTTP 服务
│   ├── package.json
│   ├── launch.sh           # 可选的 Linux 后台启动辅助脚本
│   ├── start.sh            # 可选的 Linux 前台启动脚本
│   └── public/             # 页面、样式、脚本、PWA 图标和本地二维码库
├── desktop/
│   ├── launcher.py         # Windows 桌面入口：检查服务，用独立 Edge 窗口打开网页
│   └── icon.ico
└── android/
    ├── MainActivity.java   # WebView 壳 App
    ├── AndroidManifest.xml
    ├── build.ps1           # 本地构建与签名脚本
    ├── res/                # Android 资源
    └── tools/make-icons.js
```

## 快速开始

### 1. 启动服务端（必需）

要求：Node.js 18 或更高版本，**不需要 `npm install`**，没有第三方依赖。

```powershell
cd server
node server.js
```

也可以 `npm start`。默认监听 `0.0.0.0:8787`，数据目录为 `server/data/`（首次运行自动创建）。启动后在同一局域网的设备上打开：

```text
http://<运行服务的主机的局域网 IP>:8787/
```

网页里的文字、文件状态和上传内容都只保存在上面这个数据目录里。

### 2. 配置项

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | HTTP 端口 |
| `HOST` | `0.0.0.0` | 监听地址；只想本机访问可设为 `127.0.0.1` |
| `MAX_FILE_MB` | `2048` | 单个上传文件大小上限（MB） |
| `RETENTION_DAYS` | `7` | 未标记备份文件的自动清理天数 |
| `DATA_DIR` | `server/data` | 状态与文件存放目录，建议指向大容量磁盘 |
| `PUBLIC_URL` | 自动探测 | 在页面中对外展示的访问地址，适合反向代理或自定义域名场景 |

其他固定限制：文字上限 20,000 字、最多保留 300 条文字记录、最多 100 个 SSE 连接。保留策略由服务端定时执行，并随配置变化。

### 3. 可选：Linux 后台启动

`server/launch.sh` 用于需要长时间运行服务的 Linux 主机，使用 `nohup` 后台运行，并基于 `flock` / PID 文件避免重复启动：

```bash
bash server/launch.sh              # 后台启动
bash server/launch.sh --stop       # 停止
LAN_DROP_NO_BROWSER=1 bash server/launch.sh   # 不尝试打开浏览器
```

可以通过 `PORT`、`DATA_DIR` 等环境变量调整参数。`server/start.sh` 是前台启动版本。

## 各客户端

### Windows 桌面入口

```powershell
python desktop\launcher.py
```

它先检测 `/api/info` 确认服务可达，然后用独立的 Microsoft Edge `--app` 窗口（单独的 profile，不干扰日常浏览器）打开网页。默认地址是通用占位 `http://192.168.1.100:8787/`，可用环境变量 `LAN_DROP_URL` 或界面上的「修改服务地址」改为你的实际地址，地址保存在 `%LOCALAPPDATA%\LANDropDesktop\`。需要系统已安装 Microsoft Edge。

### Android WebView 壳 App（可选）

`android/MainActivity.java` 是一个轻量 WebView 壳：可修改并记住服务地址；网页内点下载会交给系统 `DownloadManager` 存到系统下载目录下的 `LanDrop` 文件夹。最低支持 Android 8.0（API 26）。

从源码构建需要 JDK 21、Android SDK Build-Tools 和对应平台的 `android.jar`。PowerShell 示例：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\android\build.ps1 `
  -Jdk "C:\path\to\jdk-21" `
  -BuildTools "C:\path\to\android-sdk\build-tools\35.0.0" `
  -AndroidJar "C:\path\to\android-sdk\platforms\android-35\android.jar"
```

构建脚本会在本机生成调试签名用的 `android/signing/`，并在 `android/lan-drop.apk` 输出 APK。**签名文件、APK 和构建目录没有包含在仓库里，也不应该提交。** 仓库只分发源码。

## 设计取舍与已知限制

- **零依赖优先**：后端只使用 Node.js 标准库，前端不依赖在线 CDN（二维码库已放在 `public/vendor/`），断网的局域网环境也能正常打开页面。
- **没有账号系统**：换来的是打开即用；安全边界依赖你对局域网和主机的信任，以及 `HOST` 绑定范围。不要将本服务当成公网网盘。
- **「备份保护」不是异地备份**：它只会阻止自动清理。空间不足时仍需手动整理。
- **不内置 TLS**：默认走明文 HTTP。若设备之间网络不可信，请自建 HTTPS 反向代理；网页侧的具体行为取决于部署方式。
- **未附自动化测试/容器配置**：仓库是自用工具快照。首次部署建议只放一个测试文件验证上传、预览、下载和设备间可见性。

## 许可与来源

本项目为个人自用工具，在 AI 辅助下按需求开发；仓库未附开源许可证。网页中的二维码库等第三方文件若带独立许可，以其文件内的声明为准。
