# Changelog

All notable changes to `@violetjs/kite-player` are documented here. Versions follow [Semantic Versioning](https://semver.org/); before 1.0.0, a minor version may include breaking changes.

## [0.4.3](https://github.com/VOD-Studio/kite/compare/player-v0.4.2...player-v0.4.3) (2026-12-27)


### 新功能

* **player:** 按需入口与单元素注册,hooks 不再带上界面 ([e8a8924](https://github.com/VOD-Studio/kite/commit/e8a89248a9b35d07606232d48b6884edece7bde8)), refs [#154](https://github.com/VOD-Studio/kite/issues/154)
* **proto:** 排行榜 / MV / 评论 / 电台接入 gRPC 与 REST,修正写操作重试并拆分播放器入口 ([65d59a7](https://github.com/VOD-Studio/kite/commit/65d59a76c980d1ae921fd33908a796d9fdd85646))


### 问题修复

* **deps:** 升级 Go 工具链与依赖,修复定时扫描报出的漏洞 ([0d41d49](https://github.com/VOD-Studio/kite/commit/0d41d49492621eb429e34d21b7c790ba7c5231e7)), refs [#142](https://github.com/VOD-Studio/kite/issues/142)


### 代码重构

* **player:** 光感背景拆成独立控制器,补齐过期请求拦截与失败恢复 ([da1cb94](https://github.com/VOD-Studio/kite/commit/da1cb94f88af0fc52f36db6c5140bfee0276403f)), refs [#154](https://github.com/VOD-Studio/kite/issues/154)
* **player:** 拆出歌词、光感背景与面板过渡控制器 ([6484432](https://github.com/VOD-Studio/kite/commit/6484432556b2a557c7c228e465c52249472e2ee5))
* **player:** 播放列表抽屉拆成独立控制器,自己管理资源 ([8376844](https://github.com/VOD-Studio/kite/commit/83768445f7c42697ec710e62827d9f92475ae1fb)), refs [#154](https://github.com/VOD-Studio/kite/issues/154)
* **player:** 歌词视图拆成独立控制器,统一管理计时器与惯性帧 ([735a9f8](https://github.com/VOD-Studio/kite/commit/735a9f8cbb6545721930a7f09939a428fb289599)), refs [#154](https://github.com/VOD-Studio/kite/issues/154)
* **player:** 面板展开收起与跟手手势拆成独立控制器,统一清理资源与滚动锁 ([5ad675a](https://github.com/VOD-Studio/kite/commit/5ad675a5768edf0b37dcd438b44c7b03a416ec1c)), refs [#154](https://github.com/VOD-Studio/kite/issues/154)


### 文档

* **player:** 将静态页面示例更新至播放器 0.4.3 ([f90d64d](https://github.com/VOD-Studio/kite/commit/f90d64d638e9516dde7596f053de0f483e9470e6))


### 构建与依赖

* **deps:** bump the player-minor group across 1 directory with 3 updates ([#171](https://github.com/VOD-Studio/kite/issues/171)) ([215dd44](https://github.com/VOD-Studio/kite/commit/215dd44e56c9a66a95114c95cb5065d2571acbae))

## [0.4.2](https://github.com/VOD-Studio/kite/compare/player-v0.4.1...player-v0.4.2) (2026-10-28)


### 问题修复

* **player:** 修复播放条尺寸与收起动画 ([3b9bab5](https://github.com/VOD-Studio/kite/commit/3b9bab59ae0377c647605cf2e827f3a806722678))
* **player:** 修复播放条收拢重叠并加入横向回弹 ([e49e9e1](https://github.com/VOD-Studio/kite/commit/e49e9e1c4f54e3cf706981f7e54f2e94f676584c))
* **player:** 修复面板收回播放条的连续形变 ([c4b382d](https://github.com/VOD-Studio/kite/commit/c4b382d8b1d660ababdd8f851a6213c716e1ee9a))
* **player:** 统一桌面播放条与圆形态高度 ([a85dbc1](https://github.com/VOD-Studio/kite/commit/a85dbc1a7d2d2776fd086ed8ae099d80596f125a))

## [0.4.1](https://github.com/VOD-Studio/kite/compare/player-v0.4.0...player-v0.4.1) (2026-10-27)


### 问题修复

* **player:** React 组件声明补上 initial 属性 ([#152](https://github.com/VOD-Studio/kite/issues/152)) ([163627d](https://github.com/VOD-Studio/kite/commit/163627dfbded7d6992048ca196cf48b05a757b41))

## [0.4.0](https://github.com/VOD-Studio/kite/compare/player-v0.3.0...player-v0.4.0) (2026-10-27)


### 新功能

* **player:** 新增 initial 属性支持默认收起为圆盘 ([d26f6cc](https://github.com/VOD-Studio/kite/commit/d26f6cc5c35fd7e598cf2477f2cde430afaec598))


### 问题修复

* **player:** 兼容无 ResizeObserver 内核并修复连点 tab 的滚动竞态 ([895f90c](https://github.com/VOD-Studio/kite/commit/895f90ce69ed66682438293bc2ccbb25568471fa))
* **player:** 抽屉歌单标签改横滑并修复模式行对齐 ([a973ec5](https://github.com/VOD-Studio/kite/commit/a973ec5f70a534a09f032bc213a35c601562f0f9))
* **player:** 抽屉歌单标签改横滑并修复模式行对齐 ([9a1b57d](https://github.com/VOD-Studio/kite/commit/9a1b57d6dacfe47addb8420e2ce8e6e946181909))
* **player:** 歌单标签放得下时恢复均分布局 ([d80ec03](https://github.com/VOD-Studio/kite/commit/d80ec03d7056fbcc8ff15c5989ac013a86a0bfb1))


### 构建与依赖

* **deps:** bump happy-dom from 20.14.6 to 21.0.4 in /packages/kite-player ([17fc183](https://github.com/VOD-Studio/kite/commit/17fc1830373013764712594fa3c6abadb43ece4e))
* **deps:** bump happy-dom in /packages/kite-player ([824284d](https://github.com/VOD-Studio/kite/commit/824284d5dad43f1860469c008522f892cb0a1055))

## [0.3.0](https://github.com/VOD-Studio/kite/compare/player-v0.2.0...player-v0.3.0) (2026-10-23)


### 新功能

* **player:** 音质切换与 position 属性,修订展开收起、歌词滚动与光感背景 ([41386c2](https://github.com/VOD-Studio/kite/commit/41386c2a8a7bff8be53ab6b70e6e2ac05c45478e))

## [0.2.0](https://github.com/VOD-Studio/kite/compare/player-v0.1.0...player-v0.2.0) (2026-10-23)


### 新功能

* **player:** React 组件 KitePlayer / KiteTrack / KitePlaylist ([78e07fa](https://github.com/VOD-Studio/kite/commit/78e07fa7392c3f95729ff008afb10099119ebdaa))
* **player:** Track 支持试听标记与「仅试听」徽标 ([2b5277f](https://github.com/VOD-Studio/kite/commit/2b5277fab6ca1241e45e65382c1198dee701cd4f))
* **player:** Track 支持试听标记与「仅试听」徽标 ([a42d829](https://github.com/VOD-Studio/kite/commit/a42d8296d373985b95cdbc29b9e8e7e7217bfddc))
* **player:** 封面缺失或加载失败时显示占位 ([157fd73](https://github.com/VOD-Studio/kite/commit/157fd739727e74b937167a17839658aed5d580b8))
* **player:** 组件内禁划选文字与拖出图片 ([537b7d9](https://github.com/VOD-Studio/kite/commit/537b7d9c32e1d37e98aa2d419e4f884bef6ad847))
* **player:** 网页播放器 @violetjs/kite-player 与 kite-server 公开模式 ([621e44a](https://github.com/VOD-Studio/kite/commit/621e44a5e702f0a2819b40b87f7191b5054455af))
* **public:** 支持多个服务账号轮询播放 ([0523e04](https://github.com/VOD-Studio/kite/commit/0523e04cdbfa5ad47d009895d682101357e11db9))
* **public:** 支持多个服务账号轮询播放 ([527225e](https://github.com/VOD-Studio/kite/commit/527225e9e7271275c4db2d61129e59314bb15cdf)), closes [#119](https://github.com/VOD-Studio/kite/issues/119)


### 问题修复

* **player:** 封面加载失败后恢复后续歌曲图片 ([c4dae00](https://github.com/VOD-Studio/kite/commit/c4dae00f959f5c7c784c9ee9dc80ac66d7922fce))
* **player:** 抽屉标签显示歌单名,数字专辑标出原因,注册调用留在 element 入口 ([35190bb](https://github.com/VOD-Studio/kite/commit/35190bb12998fb76060f63f80f63be40015dcfaf))


### 代码重构

* **player:** element 入口移到 src/element/index.ts ([91c8ccc](https://github.com/VOD-Studio/kite/commit/91c8cccea0881bd4ee3b679e3c10fd97b47f8693))
* **player:** 三个元素改用 Lit,补旧内核降级 ([50cd382](https://github.com/VOD-Studio/kite/commit/50cd382c3c79efd564e4b91389687c690f2b25ad))
* **player:** 包目录挪到 packages/kite-player ([b6294df](https://github.com/VOD-Studio/kite/commit/b6294df79340d88a03754ebca6d1006e0caeae50))
* **player:** 样式拆成 CSS 文件,构建时压缩内联 ([7bada48](https://github.com/VOD-Studio/kite/commit/7bada4849897bf4a0bec3bad411f0a0b4bedc650))


### 构建与依赖

* **player:** 验收真实 npm 成品并修复构建链漏洞 ([689c420](https://github.com/VOD-Studio/kite/commit/689c4207fdba869082b2739c409e1cce57ff9115))

## 0.1.0

First public release.

### Added

- `<kite-player>`: a floating bar that shrinks to a disc while scrolling, an expanded panel on desktop and a full screen on phones, an immersive mode, and a queue sheet with one tab per playlist.
- Word-by-word lyrics with translations, a staggered scroll on line changes, drag-to-seek and a jump to the chorus.
- `<kite-track>` cards in three sizes (`s`, `m`, `l`) and `<kite-playlist>` cards in two (`m`, `l`), switching to a compact layout in narrow containers.
- A shared playback core: four play modes, skipping unplayable tracks, one retry with a fresh stream link, Media Session controls, and the queue and position remembered across pages without autoplaying.
- Light and dark themes (following the system by default), CSS custom properties and `::part()` for styling.
- React components (`KitePlayer`, `KiteTrack`, `KitePlaylist`) and hooks (`usePlayer`, `usePlayerState`, `usePlaybackTime`).
- `createKiteSource` for the kite-server public mode (`/player/v1`) and a `DataSource` interface for custom backends.
- ESM entry points with TypeScript declarations, and a single-file build for `<script>` tags.
