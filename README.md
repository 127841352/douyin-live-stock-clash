# 抖音直播 弹幕游戏 股票大作战

中文 | [English](./README.en.md)

一个给抖音竖屏直播（9:16，`1080×1920`）用的弹幕互动小游戏。观众在公屏扣数字选方向，实时影响盘面走势、攒虚拟积分、送礼加推力、爆了去送外卖点赞复活。

自带舞台页面、导播中控台、OBS 透明背景支持、macOS 独立窗口，以及内置的无视频 Chrome 抖音弹幕采集。

> 说明：纯虚拟积分娱乐互动游戏，无现实价值，不涉及真实行情。推流画面默认用了防机审文案皮肤（显示为「能量大乱斗」），减少开播误判。

## 运行截图

<table>
  <tr>
    <td width="38%" align="center" valign="top">
      <img src="./docs/assets/stage-vertical.png" alt="9:16 竖屏舞台" width="100%" />
      <br />
      <sub>竖屏舞台 (<code>/stage</code>)</sub>
    </td>
    <td width="62%" align="center" valign="top">
      <img src="./docs/assets/studio-preview.png" alt="分屏演播室" width="100%" />
      <br />
      <sub>分屏演播室 (<code>/studio</code>)</sub>
      <br /><br />
      <img src="./docs/assets/console-director.png" alt="导播中控台" width="100%" />
      <br />
      <sub>导播中控台 (<code>/console</code>)</sub>
    </td>
  </tr>
</table>

## 玩法规则

- 默认免关注直接玩，首次发指令自动给 `1,000` 虚拟分（中控台也可切回「关注后再玩」）。
- **买涨**：扣 `1`（投 500 分）或 `11`（投 1000 分）
- **买跌**：扣 `2`（投 500 分）或 `22`（投 1000 分）
- **落袋收分**：扣 `3`（收一半）或 `33`（全收），扣反方向直接换边
- **查分**：扣 `查` 或 `积分`，界面会弹出当前分数和排名
- **送外卖复活**：逆向走满 5 点清零后进入「送外卖中」冷却，点赞可减 CD（点满立刻返场）
- **点赞 / 礼物 / 关注**：点赞给己方蓄力点赞炮；礼物按档位加阵营推力；点关注额外送 `+200` 分

## 技术亮点

- **零视频 Chrome CDP 直抓 + 手写 Proto3 解码**：不依赖 Puppeteer / Playwright，走原生 CDP 在页面加载前拦截 `flv/m3u8/mp4` 等音视频流（0 Mbps 带宽占用）；零第三方库手写 `BigInt` Proto3 + gzip 解码器解析抖音二进制 WebSocket 帧，单帧解码约 `0.03–0.12 ms`，并针对 macOS Keychain Cookie、App Nap 与长挂内存做了处理。
- **60/40 混合走势引擎**：60% 由 12 套经典 K 线结构分段推进，40% 叠加观众实时买卖单与 7 档礼物推力；后端 `250ms` 物理帧计算（实测单 tick 约 `0.8 ms`），前端 Canvas 60fps 插值绘制。
- **延迟写库 + 防刷分账本**：直接使用 Node 22.5 原生 `node:sqlite`（WAL 模式，无 C++ 编译依赖）。纯进场、闲聊、点屏幕赞全部走内存缓冲，0 次写库、不污染榜单；首次有效指令才落库建账，配合单局本金封顶与周转分结算回扣，防止反复复活刷分。
- **前后端多核并发**：服务端用 `node:worker_threads` 工作池卸载重计算（11 小时连续运行 JS 堆稳在 `~22 MB`）；前端用 Web Worker 解包/折叠高频 WS 快照，用 `OffscreenCanvas` 后台绘制环境粒子，避免主线程掉帧。
- **纯 WebAudio 合成音效 + FFT 音乐踩点**：交互音效及跟随 K 线涨跌速度实时变调加速的蓄力音均由 WebAudio 程序化合成，零外部音效包依赖；自定义 `bgm/` 支持 HTTP `Range` 播放与 8 频段 FFT 低频检测，边框和角色随鼓点律动。
- **macOS 原生独立舞台 App**：Swift（Cocoa + WKWebView + Metal）无边框窗口，支持透明 Alpha / 绿幕 / 2× Retina，并支持突破 1080p 横屏高度限制输出 1:1 `1080×1920` 原画供直播伴侣抓窗。
- **多源弹幕桥接 & 自动化测试**：统一兼容 7 种弹幕源（内置 CDP、油猴脚本、dyhub、douyinLive Go、DouyinBarrageGrab、dycast、模拟器），带 O(1) LRU 去重、礼物连击增量追踪、画面敏感词过滤，以及 31 个测试套件 / 476 项自动化测试。

## 快速开始

需要 **Node.js >= 22.5**（直接用内置 `node:sqlite`，不用装原生编译依赖）。

```bash
npm install

# 开发模式（前端 5173 + 后端 3001，默认带模拟观众）
npm run dev

# 生产构建并启动（单端口 3001）
npm run build
npm start
```

启动后打开：
- 分屏演播室（左舞台 + 右中控）：`http://127.0.0.1:3001/studio`
- 纯净竖屏舞台（给 OBS / 直播伴侣采集）：`http://127.0.0.1:3001/stage?layout=vertical&obs=1&bg=dark&audio=1&hd=2`
- 独立中控台：`http://127.0.0.1:3001/console`

需要改端口、数据库路径或 Chrome 路径时，把 `.env.example` 复制一份改名成 `.env` 即可。

### macOS 独立舞台窗口（可选）

如果直播伴侣不方便抓浏览器，可以编一个无边框的 macOS 独立窗口：

```bash
npm run desktop:build
npm run desktop:open
```

## 接入抖音直播间 & 推流

1. **接弹幕**：进 `/console` → `抖音接入`，填抖音网页版房间号（`live.douyin.com/` 后面的数字），优先用内置的 **零视频 Chrome 直抓**（不拉视频流，不占带宽）。第一次点「打开可见窗口登录/验证」扫一次码，之后切后台静默就行。
   也兼容油猴脚本（`bridge/userscript/douyin-livestock-bridge.user.js`）、`dyhub`、`douyinLive Go`、`DouyinBarrageGrab`、`dycast`。
2. **推流画面**：
   - **OBS / 支持网页源的软件**：添加浏览器源，填 `/stage?...&obs=1`，尺寸设 `1080×1920`；需要叠在真人画面上时把 `bg=dark` 改成 `bg=transparent`。
   - **直播伴侣窗口采集**：启动 `desktop/能量大乱斗舞台.app` 采集窗口（1080p 非 Retina 屏按 `⌘ + 4` 切 1:1 原画）。
3. **正式开播前**：在中控台顶部点「正式开播清场」清掉模拟人。

## 自定义 BGM

把 `.mp3` / `.wav` / `.ogg` / `.m4a` 文件放进 `bgm/` 目录就会自动识别（支持 `bgm/bull/` 大涨曲库、`bgm/bear/` 大跌曲库），波动大时自动播放并带画面节奏动效。仓库里带了几首测试音频，开播前建议换成你自己有版权的纯音乐。

## 目录结构

```text
├── shared/    # 共享类型、指令解析、赛道配置、敏感词过滤
├── server/    # 后端服务、K 线与撮合逻辑、内置 Chrome 弹幕直抓、SQLite 存储
├── bridge/    # 外部抖音弹幕工具适配器 & 油猴脚本
├── client/    # React 竖屏舞台 & 导播中控台
├── desktop/   # macOS 独立舞台 App（Swift）
├── bgm/       # 战歌音频目录
└── scripts/   # 辅助脚本
```

常用命令：`npm test`（跑测试）、`npm run typecheck`（类型检查）、`npm run clean`（清构建产物）。

## License

[MIT](./LICENSE)
