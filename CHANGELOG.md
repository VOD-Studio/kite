# Changelog

本项目所有值得注意的变更都会记录在此文件。

格式基于 [Keep a Changelog 2.0.0](https://keepachangelog.com/zh-CN/2.0.0/),
版本号遵循 [Semantic Versioning 2.0.0](https://semver.org/lang/zh-CN/)。

`v0.x` 阶段 API 不保证稳定;`BREAKING CHANGE` 只 bump minor(semver 0.x 规则)。

## Unreleased

### 持续集成与交付

- Go 与 player 独立生成版本、release PR 和变更记录;Go 发布、BSR 与部署不消费 player tag。
- CI 以完整变更计划驱动检查,唯一 `CI OK` 门禁拒绝意外跳过、取消及未注册任务。
- npm 发布复用准确 main CI 已验收的 tarball,校验来源、摘要和已有版本,不重新打包或覆盖公开产物。
- 覆盖根 Go、Go SDK 消费者、npm 和 Rust 的依赖安全检查;扫描故障与可修复漏洞明确失败。
- 升级 Go SDK 消费者的 gRPC / x/net 依赖,修复全模块扫描发现的六个可达漏洞。
- 提供 `make docker-run` / `make docker-check` 隔离工具链入口,不要求宿主机安装 Go 或 Node。
- 移除 AI Review 工作流及其专用配置。
- 发布 PR 标题显式区分 kite / player;按真实合并结果阻止版本回退和跨产品覆盖,避免重复生成同一版本。

## [0.9.0](https://github.com/VOD-Studio/kite/compare/v0.8.0...v0.9.0) (2026-12-26)


### 新功能

* **cli:** 新增 kite cloud 命令组(列表/详情/删除/匹配) ([3d0857d](https://github.com/VOD-Studio/kite/commit/3d0857d77c82f588f7bc91c6b06f644e9674e8f9)), refs [#30](https://github.com/VOD-Studio/kite/issues/30)
* **netease:** 接入云盘域 Phase A 接口声明与模型解码 ([45db7e2](https://github.com/VOD-Studio/kite/commit/45db7e2881d4066765ebf55bc156d3a003f807ec)), refs [#30](https://github.com/VOD-Studio/kite/issues/30)
* **netease:** 接入云盘域 Phase A(endpoint 声明与 kite cloud 命令) ([2bd6f70](https://github.com/VOD-Studio/kite/commit/2bd6f7075680665c71cc09857dd209ae0a943015))
* **player:** 按需入口与单元素注册,hooks 不再带上界面 ([e8a8924](https://github.com/VOD-Studio/kite/commit/e8a89248a9b35d07606232d48b6884edece7bde8)), refs [#154](https://github.com/VOD-Studio/kite/issues/154)
* **proto:** 云盘域接入 gRPC 与 REST ([8610a42](https://github.com/VOD-Studio/kite/commit/8610a423109057fc6c3c44218aaa0a771a19ee7c))
* **proto:** 云盘域接入 gRPC 与 REST ([10667e7](https://github.com/VOD-Studio/kite/commit/10667e759eeb6aa2506b1a063b1f842dc0de52a9)), refs [#30](https://github.com/VOD-Studio/kite/issues/30) [#34](https://github.com/VOD-Studio/kite/issues/34)
* **proto:** 排行榜 / MV / 评论 / 主播电台提供 gRPC 与 REST ([efeba0d](https://github.com/VOD-Studio/kite/commit/efeba0ddbbc7b5db98a1903b04011343893c1d40))
* **proto:** 排行榜 / MV / 评论 / 电台接入 gRPC 与 REST,修正写操作重试并拆分播放器入口 ([65d59a7](https://github.com/VOD-Studio/kite/commit/65d59a76c980d1ae921fd33908a796d9fdd85646))


### 问题修复

* **ci:** 修正 govulncheck 多模块解析、排除 Dockerfile.dev 并升级撤回 Rust 依赖 ([a43bcf3](https://github.com/VOD-Studio/kite/commit/a43bcf3062839a5a1b35cbe0a532fb9568559cb9))
* **ci:** 兼容单漏洞命中多模块的 govulncheck 报告解析 ([0609620](https://github.com/VOD-Studio/kite/commit/0609620f28cffc0559667b470072e0991453e00d))
* **deps:** 升级 Go 工具链与依赖,修复定时扫描报出的漏洞 ([0d41d49](https://github.com/VOD-Studio/kite/commit/0d41d49492621eb429e34d21b7c790ba7c5231e7)), refs [#142](https://github.com/VOD-Studio/kite/issues/142)
* **netease:** 写操作不再自动重试,上游拒绝不再报成功 ([06c4e33](https://github.com/VOD-Studio/kite/commit/06c4e337d7e96f94152e7c2142074adfbf688025))


### 代码重构

* **server:** service 注册收敛为一张表,守护自动发现新 rpc ([8b26165](https://github.com/VOD-Studio/kite/commit/8b261656f1ad35e5858753f9d0c56b028e3253f7))


### 构建与依赖

* **deps:** 升级 Go 根模块依赖并适配 grpc-gateway、otel 与 go-redis 变更 ([fc0db60](https://github.com/VOD-Studio/kite/commit/fc0db60f53bf5f38008c75a0b202c9d853ac7c56))
* **deps:** 升级 Go 根模块依赖并适配 grpc-gateway、otel 与 go-redis 变更 ([22c72af](https://github.com/VOD-Studio/kite/commit/22c72af4858eb476ee13afc23538692b7adbb6d4))

## [0.8.0](https://github.com/VOD-Studio/kite/compare/v0.7.1...v0.8.0) (2026-10-23)


### 新功能

* **player:** 音质切换与 position 属性,修订展开收起、歌词滚动与光感背景 ([41386c2](https://github.com/VOD-Studio/kite/commit/41386c2a8a7bff8be53ab6b70e6e2ac05c45478e))

## [0.7.1](https://github.com/VOD-Studio/kite/compare/v0.7.0...v0.7.1) (2026-10-23)


### 构建与依赖

* **dev:** 增加隔离的 Docker 开发工具链与 Make 入口 ([d9e36d5](https://github.com/VOD-Studio/kite/commit/d9e36d554c1cf9dc2b7a4ada987589c945ee5a64))
* **player:** 验收真实 npm 成品并修复构建链漏洞 ([689c420](https://github.com/VOD-Studio/kite/commit/689c4207fdba869082b2739c409e1cce57ff9115))

## 0.7.0 (2026-10-22)

## What's Changed
* feat(server): 支持按调用方隔离的持久化多账号 by @DefectingCat in https://github.com/VOD-Studio/kite/pull/120
* feat(public): 支持多个服务账号轮询播放 by @DefectingCat in https://github.com/VOD-Studio/kite/pull/121


**Full Changelog**: https://github.com/VOD-Studio/kite/compare/v0.6.0...v0.7.0

## 0.6.0 (2026-10-22)

## What's Changed
* chore(deps): 升级 Go toolchain 至 go1.26.10 修复 GO-2026-6809 by @xunrua in https://github.com/VOD-Studio/kite/pull/111
* fix(netease): SongURL 保留上游试听信息与逐条状态 by @xunrua in https://github.com/VOD-Studio/kite/pull/112
* feat(player): Track 支持试听标记与「仅试听」徽标 by @xunrua in https://github.com/VOD-Studio/kite/pull/113
* feat(server): 服务内置 TLS、按调用方限流与多令牌 by @xunrua in https://github.com/VOD-Studio/kite/pull/115
* feat(toplist): 官方榜单列表与详情接入 by @xunrua in https://github.com/VOD-Studio/kite/pull/106
* feat(netease): MV 域接口接入(endpoint 声明 + CLI 直连) by @xunrua in https://github.com/VOD-Studio/kite/pull/107
* feat(netease): 电台域接口接入(endpoint 声明 + CLI 直连) by @xunrua in https://github.com/VOD-Studio/kite/pull/108
* refactor(netease): P1 去重——收敛 engine 入口与各层胶水 by @xunrua in https://github.com/VOD-Studio/kite/pull/116
* feat(netease): 评论域 Phase A:endpoint 声明 + CLI 直连 by @xunrua in https://github.com/VOD-Studio/kite/pull/114


**Full Changelog**: https://github.com/VOD-Studio/kite/compare/v0.5.3...v0.6.0

## 0.5.3 (2026-10-21)

## What's Changed
* chore(gitignore): 忽略 scripts-check 产生的 Python 字节码缓存 by @xunrua in https://github.com/VOD-Studio/kite/pull/105
* fix(auth): 补全扫码确认后的登录会话 by @xunrua in https://github.com/VOD-Studio/kite/pull/109


**Full Changelog**: https://github.com/VOD-Studio/kite/compare/v0.5.2...v0.5.3

## 0.5.2 (2026-10-21)

## What's Changed
* fix(ci): imagetools 模板输入无 .Manifests 字段,改从 .Manifest.manifests 取子清单 by @DefectingCat in https://github.com/VOD-Studio/kite/pull/100
* chore(deps): bump the go-minor group across 1 directory with 16 updates by @dependabot[bot] in https://github.com/VOD-Studio/kite/pull/61
* chore(deps): bump golang from 1.26.9-alpine to 1.27.2-alpine by @dependabot[bot] in https://github.com/VOD-Studio/kite/pull/50


**Full Changelog**: https://github.com/VOD-Studio/kite/compare/v0.5.1...v0.5.2

## 0.5.1 (2026-10-21)

## What's Changed
* fix(ci): 逐架构镜像校验改按各自 manifest digest 拉取 by @DefectingCat in https://github.com/VOD-Studio/kite/pull/98

## New Contributors
* @DefectingCat made their first contribution in https://github.com/VOD-Studio/kite/pull/98

**Full Changelog**: https://github.com/VOD-Studio/kite/compare/v0.5.0...v0.5.1

## 0.5.0 (2026-10-21)

## What's Changed
* feat(player): 网页播放器 @violetjs/kite-player 与 kite-server 公开模式 by @xunrua in https://github.com/VOD-Studio/kite/pull/95


**Full Changelog**: https://github.com/VOD-Studio/kite/compare/v0.4.2...v0.5.0

## 0.4.2 (2026-10-21)

## What's Changed
* fix(ci): 发布闸门从 release 列表里找 draft by @xunrua in https://github.com/VOD-Studio/kite/pull/93
* fix(netease): 修复账号歌单的分页与登录上下文 by @xunrua in https://github.com/VOD-Studio/kite/pull/94


**Full Changelog**: https://github.com/VOD-Studio/kite/compare/v0.4.1...v0.4.2

## 0.4.1 (2026-10-20)

## What's Changed
* ci(deploy): kite-server 改用专用网络 kite_network by @xunrua in https://github.com/VOD-Studio/kite/pull/87
* fix(ci): 重构发布与部署信任边界 by @xunrua in https://github.com/VOD-Studio/kite/pull/91


**Full Changelog**: https://github.com/VOD-Studio/kite/compare/v0.4.0...v0.4.1

## [0.4.0](https://github.com/VOD-Studio/kite/compare/v0.3.1...v0.4.0) (2026-10-19)


### Features

* **cli:** 新增 kite mcp,以 stdio MCP 服务暴露只读接口 ([#84](https://github.com/VOD-Studio/kite/issues/84)) ([c329322](https://github.com/VOD-Studio/kite/commit/c32932211ba9a0228f52c203b047d7dcaa1a7455))
* **netease:** 播放链接可选登录与 RefreshLogin 登录态续期 ([#82](https://github.com/VOD-Studio/kite/issues/82)) ([6545ec3](https://github.com/VOD-Studio/kite/commit/6545ec3e968fb2a4915937d5409ea3ec1ffe703c))

## [0.3.1](https://github.com/VOD-Studio/kite/compare/v0.3.0...v0.3.1) (2026-10-17)


### Bug Fixes

* **netease:** 修复 5 个对真实上游不可用的 RPC,新增真实上游冒烟 ([#77](https://github.com/VOD-Studio/kite/issues/77)) ([89ed8ef](https://github.com/VOD-Studio/kite/commit/89ed8efe34eb4b2d67b11f1c074eefb311a68cdf))
* **proto:** BSR 补推早于接入的历史 tag 时补上模块名 ([#71](https://github.com/VOD-Studio/kite/issues/71)) ([13c606e](https://github.com/VOD-Studio/kite/commit/13c606ef97195a0cb3f64a0dd76e3f28c6d79ce1))

## [0.3.0](https://github.com/VOD-Studio/kite/compare/v0.2.2...v0.3.0) (2026-10-17)


### Features

* **server:** gRPC 错误映射为标准 status + ErrorInfo ([#55](https://github.com/VOD-Studio/kite/issues/55)) ([803391c](https://github.com/VOD-Studio/kite/commit/803391c33de7df3625ef9e9d142c646b6a81f880))
* **server:** 访问令牌鉴权、默认绑回环、gRPC 健康检查 ([#59](https://github.com/VOD-Studio/kite/issues/59)) ([57d49f3](https://github.com/VOD-Studio/kite/commit/57d49f3de1760e0b2971181af30a22ec57da0d06))


### Bug Fixes

* **ci:** workflow_dispatch 下 Lint 改用显式基线 ([#57](https://github.com/VOD-Studio/kite/issues/57)) ([109515b](https://github.com/VOD-Studio/kite/commit/109515b79ae8dbc032144723021dc5135ce1e422))
* **ci:** 自动批准 release PR 上等待批准的 CI 运行 ([#58](https://github.com/VOD-Studio/kite/issues/58)) ([a1dd911](https://github.com/VOD-Studio/kite/commit/a1dd9112976af1e4233d1195f36d9ef1c3265988))
* **netease:** 私人 FM 不缓存 ([#53](https://github.com/VOD-Studio/kite/issues/53)) ([46d8b38](https://github.com/VOD-Studio/kite/commit/46d8b38579443a1053c5ec5984fc7713024e69aa))
* **release:** 镜像签名改按 digest ([#62](https://github.com/VOD-Studio/kite/issues/62)) ([7004996](https://github.com/VOD-Studio/kite/commit/70049966f3dc088dda57dd5efcb3a3309ba57b63))

## [0.2.2](https://github.com/VOD-Studio/kite/compare/v0.2.1...v0.2.2) (2026-10-17)


### Bug Fixes

* **ci:** 固定 buf 插件版本并升级 x/net,消除无关 PR 的红灯 ([#46](https://github.com/VOD-Studio/kite/issues/46)) ([9d08821](https://github.com/VOD-Studio/kite/commit/9d08821c1e91d3240d3a7f231c71a160d1c9229d))
* **cli:** TestDocsFreshness 归一化 cobra 生成日期页脚 ([#41](https://github.com/VOD-Studio/kite/issues/41)) ([d2d1708](https://github.com/VOD-Studio/kite/commit/d2d17085b0a7c5c2b797bd01a1de048027e6a812))
* **netease:** 修复服务端登录态凭据、缓存串数据与熔断误触发 ([#51](https://github.com/VOD-Studio/kite/issues/51)) ([f7bac42](https://github.com/VOD-Studio/kite/commit/f7bac42dc1f7fd5015dc0e6c67d31448ba8fba92))

## [0.2.1](https://github.com/VOD-Studio/kite/compare/v0.2.0...v0.2.1) (2026-08-27)


### Bug Fixes

* **ci:** 弃用 MiniMax,默认评审模型改 glm5.3 flash(GLM Coding Plan) ([d1f01b7](https://github.com/VOD-Studio/kite/commit/d1f01b7a2befc6b4ae067e604e26abb938d17349))

## [0.2.0](https://github.com/VOD-Studio/kite/compare/v0.1.0...v0.2.0) (2026-08-16)


### Features

* **cli:** Phase B 配置——config.toml 与 config 命令组(PRD-0017) ([#23](https://github.com/VOD-Studio/kite/issues/23)) ([ce0771a](https://github.com/VOD-Studio/kite/commit/ce0771ada571727cba64e13ef70f5095275717cb))
* **netease:** 代理支持——engine/CLI 双路径与 --proxy flag(PRD-0018) ([#24](https://github.com/VOD-Studio/kite/issues/24)) ([6de0c38](https://github.com/VOD-Studio/kite/commit/6de0c38465152ed13c7da4ebd177b8ebd8d2be5c))

## [Unreleased]

后续版本由 release-please 从 Conventional Commits 自动维护。

### Fixed

- **ci**:支持业务 PR 自选合并方式,以 release PR 的 Squash 合并作为发版批准;发布先完成并验证全部产物再公开,补旧版不覆盖字节或倒退浮动标签。
- **security**:升级 Go 安全补丁工具链,修复将高于当前工具链的已发布修复误判为 advisory 的漏洞门禁;固定工具 / Action / 镜像来源,故障不再静默跳过;开发镜像上下文排除本地凭据、Git 历史和构建产物。
- **deploy**:production 环境隔离部署凭据,增加签名及发布来源验证、宿主机互斥、不可变 digest 历史和确定性失败回滚;管理员通过签名安装包维护版本化部署器,真实 REST/gRPC 探针不访问网易云。

## [0.1.0] - 2026-07-27

kite 从 mimo-music 独立后的首个版本基线。确立双产物架构与网易云核心能力。

### Added

- **双产物架构**:gRPC + grpc-gateway 服务(`cmd/server`)+ 直连 engine 的 CLI(`cmd/kite`),共享 `internal/netease/` 核心与 service 层
- **网易云 9 域全接入** CLI:登录(`auth`)、歌曲(`song`)、专辑(`album`)、歌手(`artist`)、歌单(`playlist`)、用户(`user`)、搜索(`search`)、推荐(`recommend`)、私人 FM(`fm`)
- **gRPC 服务**:网易云 RPC 契约(`proto/netease/music/v1/`),grpc-gateway REST 暴露(`:3721`),gRPC 端口 `:3722`,SIGINT/SIGTERM 优雅关闭
- **CLI 输出层**:TTY 人类可读(表格 / 键值对,runewidth CJK 对齐)+ 非 TTY 自动回退 JSON;全局 `--json` / `--yes`;退出码规范(0 成功 / 1 错误 / 2 用法 / 3 未登录)
- **实用功能**:单曲/歌单下载(带 ID3 元数据)
- **可观测性**:OpenTelemetry(OTLP exporter)+ Prometheus 指标 + 结构化日志
- **基础设施**:MIT LICENSE、CI(lint + test + gen/ 守护)、Dependabot、SECURITY.md、CONTRIBUTING.md、AGENTS.md 开发规范

[Unreleased]: https://github.com/VOD-Studio/kite/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/VOD-Studio/kite/releases/tag/v0.1.0
