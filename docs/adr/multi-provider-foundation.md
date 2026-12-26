# P2 多源地基:三类源纸面验证、领域模型与架构分层

- **状态**:**提议中 / 待 owner 拍板**(Issue #65,路线图 #63)
- **生效前提**:本 ADR 处于纸面验证与方案评审阶段,**尚未取代** [`docs/adr/shared-boundary-engine.md`](shared-boundary-engine.md)。待文末「待拍板决策」全部确认并启动 P2 实现时,本文件转为「已采纳」,届时再正式 supersede `shared-boundary-engine.md` 并同步更新 `AGENTS.md`、`CONTEXT.md` 与 `internal/archtest`。
- **范围**:只冻结领域模型、能力边界、注册装配、状态命名空间与 proto 拆分策略;**不含 Go 实现代码**,不改动既有契约。

## Context

P0(稳定与对外契约)和 P1(去重与样板守护,#64)完成后,kite 在单源范围内已收敛,但「网易云专用」假设仍渗透到每一层:

1. **标识硬编码**:歌单/歌曲/专辑/歌手/用户 ID 全链路为 `int64`(`kit.ResolveID`、`recall.Event.ID`、`account.Record.UserID`、`public.Options.Playlists/Songs`、`proto/netease/music/v1`)。
2. **共享边界绑定网易云实现**:CLI(`internal/cli`)、MCP(`internal/cli/mcp`)、公开播放器(`internal/public`)、gRPC 适配器(`internal/service`)全部直接 `import` `internal/netease/{engine,endpoint,compose}`,前端无法脱离网易云类型工作。
3. **状态与凭据单源化**:本地只有单个 `<ConfigDir>/session.json`(固定存 `cookie` 与 `int64` `user_id`),服务端 `internal/netease/account` 只存 `Cookie string` 且假设显式 `RefreshLogin` RPC,无法承载 OAuth2 自动刷新或自托管服务器地址+密钥。
4. **Proto 耦合**:`netease.music.v1` 把通用音乐能力(搜索、歌曲、歌单、歌词)与网易云专有语义(`fee`、私人 FM、评论、MV、云盘、手机号/二维码登录)混在同一包名下,已发布至 BSR(`buf.build/vod-studio/kite`)并被 Rust / Go 互操作消费。

Issue #65 要求在冻结接口前,用**三类差异最大的音乐源各选一个做纸面验证**,证明抽象既撑得住差异,又不退化成「最小公分母」或「网易云换皮」。

---

## 一、三类音乐源纸面验证

选定三个典型原型覆盖所有已知维度:

| 维度 | 原型 A:非官方加密 HTTP + Cookie / QR | 原型 B:官方 OAuth2 + 严格 Scope | 原型 C:自托管 + API Key / Salted Token |
|---|---|---|---|
| 代表源 | **Netease Cloud Music**(`netease`) | **Spotify**(`spotify`) | **Subsonic / Navidrome**(`subsonic`) |
| 传输与协议 | 私有 EAPI/WEAPI 加密 JSON over HTTP | 官方 REST JSON + Bearer Token | OpenSubsonic REST(JSON/XML),用户自定义任意 `base_url`(含内网/自签 TLS) |
| 实例基数 | 全局单一上游 | 全局单一上游(按 `client_id` / `market` 区分) | **多实例**(用户可同时接入家庭 Navidrome 与公司 Gonic) |
| 匿名访问 | 多数读接口支持匿名;VIP 权益与个人数据需登录 | **无真正匿名**:公开目录至少需应用级 `client_credentials` token;用户数据需 OAuth2 | **无匿名**:所有接口必须带凭据 |

### 1.1 能力对照矩阵与边界判定

> 判定准则:**高交集且语义可对齐**的能力进通用可选接口;**仅单源存在或语义强耦合上游机制**的能力留在源专有扩展,绝不靠 `map[string]any` 硬塞。

| 能力域 | Netease (`netease`) | Spotify (`spotify`) | Subsonic / Navidrome (`subsonic`) | 抽象结论(通用接口 vs 专有扩展) |
|---|---|---|---|---|
| **ID 形状** | 正整数 `int64` 字符串(`1973665667`),不同实体可重号 | 22 位 Base62(`4cOdK2wGLETKBW3PvgPWqT`),URI 含冒号 `spotify:track:...` | 服务端自定义不透明串(Navidrome 22 位哈希,Gonic 如 `tr-123`,老实现可含 `:` 或 `/`) | **`Ref{Provider, ID string}`**:ID 恒为不透明非空串;文本 `provider:id` **只按首个 `:` 切分** |
| **Search** | 单类型 `limit+offset`,返回近似 `total` | 单/多类型 `limit+offset`(上限 `offset+limit<=1000`),需 `market` 与 app token | `search3` 按实体分 `count+offset`,**不返回 `total`** | **通用 `Searcher`**:分页用不透明 `PageToken` + 可选 `Total`(缺省不伪造 `0`) |
| **TrackDetail** | 批量最多 1000(`song/v3/detail`),含 `fee` / 最高音质 | 单曲或批量最多 50(`GET /v1/tracks`),含 ISRC / `is_playable`(随 `market`) | `getSong` **仅单曲**,无批量接口(adapter 内并发扇出或限并发),含码率/格式/ReplayGain | **通用 `TrackReader`**:提供 `GetTrack` 与 `GetTracks`(批量由 adapter 按上游上限分片或扇出) |
| **Album / Artist** | 详情 + 歌手热门/全部歌曲/专辑(多接口) | `GET /v1/albums/{id}`、`artists/{id}/top-tracks`、`albums` | `getAlbum`、`getArtist`(专辑与曲目嵌套返回,无服务端分页) | **通用 `AlbumReader` / `ArtistReader`**;歌手粉丝数/相似歌手等归 Netease 专有 |
| **StreamURL / 音质 / 试听** | 短效 HTTPS 直链(20–60 min),支持 4 档音质;无 VIP 时返回约 30s **试听片段**(`FreeTrialInfo`) | **官方 Web API 无合法音频直链**(仅 DRM Spotify Connect / Web Playback SDK;30s `preview_url` 已基本废弃/为空) | `stream?id=&maxBitRate=&format=` 或 `download`;URL **内嵌认证参数(`u/t/s` 或 API key)**,无试听概念 | **可选 `StreamResolver`**:Spotify **不实现**(返 `ErrUnsupported`)。返回体区分 `DirectURL`(可 302)与 `ProxyStream`(含上游鉴权头/参数,**严禁 302 泄露给浏览器**) |
| **Lyric** | 原文 LRC + 翻译 + 音译 + 逐字 YRC + 副歌区间 | **官方 Web API 无歌词接口** | OpenSubsonic `getLyricsBySongId`(结构化逐行/纯文本)与旧 `getLyrics`;无逐字/副歌 | **可选 `LyricReader`**:Spotify **不实现**。通用 `Lyrics` 含行列表 + 可选翻译/逐字/副歌字段 |
| **Playlist Read** | 需两步组合(`trackIds` → 批量 `Details`,`compose.PlaylistTracks`) | `GET /v1/playlists/{id}` + 分页 `items`(上限 100/页,`next` 游标) | `getPlaylist` 一次返回全部曲目(无曲目分页) | **通用 `PlaylistReader`**:`GetPlaylist`(元信息)与 `ListPlaylistTracks`(分页),各自在 adapter 内部隐藏两步组合或全量切片 |
| **Playlist Write** | 建/删/改名/改简介/改标签/增删曲(按 song ID)/收藏与取消收藏 | 建/改元信息/增曲(URI)/删曲(`snapshot_id`)/关注;**无真删除**(仅取消关注),需 `playlist-modify-*` scope | `createPlaylist`/`deletePlaylist`/`updatePlaylist`;**删曲按 0-based 索引**(`songIndexToRemove`),无「收藏他人歌单」概念 | **可选 `PlaylistWriter`**:方法级细粒度允许单操作返 `ErrUnsupported`(如 Spotify `Delete`、Subsonic `Subscribe`);Subsonic 按 ID 删曲由 adapter 读列表映射索引 |
| **UserLibrary** | 红心 ID 列表 + 红心开关、用户歌单(需全量拉取再筛选)、收藏专辑、关注歌手 | `/me/tracks`、`/me/albums`、`/me/following`、`/me/playlists`,按资源细分严格 scope | `getStarred2`(曲/专/歌手同返)、`star`/`unstar`、`getPlaylists`;无社交关注关系 | **可选 `LibraryReader` / `LibraryWriter`**:收藏曲目/专辑/歌手与个人歌单列表统一;Subsonic「关注歌手」映射到 `star` 或返 `ErrUnsupported` |
| **扩展域** | 评论、MV、排行榜、播客/电台、云盘、私人 FM、签到、动态封面、相似推荐、社交关注/动态 | Spotify Connect 设备播控、种子推荐、音频特征、播客/有声书 | 曲库扫描(`startScan`)、目录树浏览、网络电台、Scrobble、Jukebox、1–5 星评分、分享链接、跨端队列同步 | **全部不进通用接口**:归各自专有包与 proto(`kite.netease.v1` / 未来 `kite.spotify.v1` / `kite.subsonic.v1`) |

### 1.2 三类认证与凭据生命周期对比

```text
[Netease: Cookie / QR]
  CLI/Server ──▶ StartQR() ──▶ PollQR() ──▶ Set-Cookie(MUSIC_U) + UserID
  运行时: 随请求透传 Cookie; 需周期显式 RefreshLogin; 失效返回 code=301 ──▶ 标 Expired, 需重新扫码。

[Spotify: OAuth2 + PKCE + Scopes]
  公开读(可选): client_credentials ──▶ app access_token (1h, 进程内缓存自动续期)
  用户登录: StartOAuth(redirect_uri, scopes) ──▶ 浏览器授权 ──▶ ExchangeOAuth(code, verifier)
            ──▶ access_token(1h) + refresh_token(可能轮换) + granted_scopes
  运行时: token 临期或遇 401 ──▶ 单飞(singleflight)自动刷新 + Revision CAS 原子落盘;
          遇 403 缺 scope ──▶ 返回 INSUFFICIENT_SCOPE(不得误判为过期去死循环刷新!)。

[Subsonic / Navidrome: BaseURL + Salted Token / API Key]
  配置: base_url (写入 config.toml 非密段) + username + password/api_key (写入独立 0600 凭据文件)
  登录验证: ping.view (每次请求现算 salt + md5(password+salt), 或带 apiKey 头)
  运行时: 无自动过期刷新; 密码改动时上游返 error.code=40 ──▶ 标 Expired; 权限不足返 code=50 ──▶ PERMISSION_DENIED。
```

### 1.3 分页与错误/限流语义纸面验证结论

纸面验证暴露了三个如果按网易云经验硬写一定会踩的坑:

1. **分页不能假设 `offset + total`**:
   - Subsonic `search3` 无 `total`;Spotify `followed artists` 是 `after` 游标而非 `offset`;Netease `AllTracks` / `UserPlaylist` 在服务端内部做多步编排。
   - 结论:通用分页采用 **Google AIP-158 风格的 `PageToken` + `PageSize` → `NextPageToken` + `optional TotalSize`**。offset 型源把数字编码进不透明 `PageToken`,游标型源直接透传游标;拿不到总数的源省略 `TotalSize`。
2. **「未登录」与「权限/Scope 不足」必须分离**:
   - 既有 [`docs/grpc-errors.md`](../grpc-errors.md) 只有 `LOGIN_REQUIRED`。Spotify 在 token 有效但缺 `playlist-modify-private` 时返回 HTTP 403,Subsonic 权限不足返回 `code=50`——若混成 `LOGIN_REQUIRED`,客户端会进入「刷新 token → 再请求 → 再 403」死循环。
   - 结论:需要区分 `LOGIN_REQUIRED`(`UNAUTHENTICATED`)与 `INSUFFICIENT_SCOPE` / `PERMISSION_DENIED`(`PERMISSION_DENIED`)。
3. **「曲目不存在」与「不可播放(无权益/版权/DRM)」必须分离**:
   - 既有网易云 gRPC 在无播放 URL 时归到 `RESOURCE_NOT_FOUND`,而 `/player/v1` 已区分 `NOT_FOUND` 与 `UNPLAYABLE`。多源下 Spotify 曲目存在但无直链、网易云 VIP 曲无权益、Subsonic 转码失败,都需要独立于 `RESOURCE_NOT_FOUND` 的语义(`UNSUPPORTED` vs `UNPLAYABLE`),并且限流响应建议通过 `ErrorInfo.metadata["retry_after_seconds"]` 透传上游 `Retry-After`(如 Spotify 429)。

---

## 二、核心接口与分层草案

### 2.1 `Ref` 领域标识与 CLI 规范形式

```go
// Package music 定义跨音乐源的领域模型与能力接口(零上游实现依赖)。
package music

// Ref 唯一标识某个已注册音乐源实例下的资源。
// Provider 是实例 ID(见命名规则),ID 是该源的不透明字符串标识。
type Ref struct {
    Provider string
    ID       string
}

func (r Ref) String() string // 返回 "provider:id"

// ParseRef 解析 "provider:id" 或裸 "id"(仅当 defaultProvider 非空时补全)。
// 切分规则固定使用 strings.Cut(raw, ":")——只按第一个冒号切分,保留 ID 内部可能出现的冒号。
func ParseRef(raw, defaultProvider string) (Ref, error)
```

命名与 CLI 解析约束:
- `Provider` 语法:`^[a-z][a-z0-9-]{0,31}$`(小写字母开头,允许数字与连字符,禁止冒号/空白,既容纳 `netease`/`spotify` 也容纳自托管多实例名如 `navidrome-home`)。
- `ID` 语法:非空、无前后空白控制字符、不假定为整数。
- CLI 解析顺序(`kit.ResolveRef`,取代 `kit.ResolveID`):
  1. 支持位置参数或 `--id`(沿用现有互斥规则,同时传报 `ErrUsage`)。
  2. 带冒号输入 `p:id` 若同时指定 `--provider q` 且 `p != q` → **硬错误 `ErrUsage`**(禁止静默覆盖)。
  3. 裸输入 `id` 时按 `--provider` > `config.toml` 的 `default_provider` > 内置默认解析。若某源原生 ID 自身含冒号(如老 Subsonic),必须显式写 `provider:id`。
- 明确拒绝启发式猜测(例如看到纯数字就猜网易云、看到 22 位 Base62 就猜 Spotify——Navidrome 同样是 22 位 Base62,必撞车)。

### 2.2 小而可选的能力接口与一等 `ErrUnsupported`

不定义「一个大而全的 `Provider` 接口」。根接口只表达身份与自省,能力通过独立小接口组合:

```go
package music

// Capability 用于能力发现(CLI help、MCP 工具过滤、gRPC ProviderService、TUI 导航灰显)。
type Capability string

const (
    CapSearch         Capability = "search"
    CapTrackRead      Capability = "track.read"
    CapAlbumRead      Capability = "album.read"
    CapArtistRead     Capability = "artist.read"
    CapStreamResolve  Capability = "stream.resolve"
    CapLyricRead      Capability = "lyric.read"
    CapPlaylistRead   Capability = "playlist.read"
    CapPlaylistWrite  Capability = "playlist.write"
    CapLibraryRead    Capability = "library.read"
    CapLibraryWrite   Capability = "library.write"
)

// Provider 是所有音乐源实例必须实现的最小根接口。
type Provider interface {
    ID() string               // 实例唯一键,如 "netease" / "spotify" / "navidrome-home"
    Driver() string           // 驱动类型,如 "netease" / "spotify" / "subsonic"
    Capabilities() []Capability
}

// 各自独立的可选能力接口(调用方按需探测,未实现或子操作不支持统一返回 errors.ErrUnsupported):
type Searcher interface {
    Search(ctx context.Context, req SearchRequest) (SearchPage, error)
}
type TrackReader interface {
    GetTrack(ctx context.Context, id string) (Track, error)
    GetTracks(ctx context.Context, ids []string) ([]Track, error)
}
type AlbumReader interface {
    GetAlbum(ctx context.Context, id string) (AlbumDetail, error)
}
type ArtistReader interface {
    GetArtist(ctx context.Context, id string) (ArtistDetail, error)
    GetArtistTopTracks(ctx context.Context, id string) ([]Track, error)
    GetArtistAlbums(ctx context.Context, id string, page PageRequest) (AlbumPage, error)
}
type StreamResolver interface {
    // Stream.Mode 区分 DirectURL(可安全 302 跳转)与 ProxyStream(含上游鉴权参数,仅服务端代理转发)。
    ResolveStream(ctx context.Context, id string, opts StreamOptions) (Stream, error)
}
type LyricReader interface {
    GetLyrics(ctx context.Context, id string) (Lyrics, error)
}
type PlaylistReader interface {
    GetPlaylist(ctx context.Context, id string) (Playlist, error)
    ListPlaylistTracks(ctx context.Context, id string, page PageRequest) (TrackPage, error)
}
type PlaylistWriter interface {
    CreatePlaylist(ctx context.Context, req CreatePlaylistRequest) (Playlist, error)
    DeletePlaylist(ctx context.Context, id string) error
    UpdatePlaylist(ctx context.Context, id string, patch PlaylistPatch) error
    AddPlaylistTracks(ctx context.Context, id string, trackIDs []string) error
    RemovePlaylistTracks(ctx context.Context, id string, trackIDs []string) error
    SubscribePlaylist(ctx context.Context, id string, subscribed bool) error
}
type LibraryReader interface {
    ListUserPlaylists(ctx context.Context, userID string, filter PlaylistFilter, page PageRequest) (PlaylistPage, error)
    ListLikedTracks(ctx context.Context, page PageRequest) (TrackPage, error)
    ListSavedAlbums(ctx context.Context, page PageRequest) (AlbumPage, error)
    ListFollowedArtists(ctx context.Context, page PageRequest) (ArtistPage, error)
}
type LibraryWriter interface {
    SetTrackLiked(ctx context.Context, id string, liked bool) error
    SetAlbumSaved(ctx context.Context, id string, saved bool) error
    SetArtistFollowed(ctx context.Context, id string, followed bool) error
}
```

关键约束:
- **一等 `ErrUnsupported`**:在 `errors/errors.go` 引入 `ErrUnsupported`(取代或别名兼容 `ErrUnsupportedPlatform`),配结构化包装携带 `Provider` 与 `Capability`,gRPC 统一映射为 `codes.Unimplemented` + `ErrorInfo{reason: "UNSUPPORTED", metadata: {"provider": ..., "capability": ...}}`。
- **一致性测试守护**:`Capabilities()` 与实际 Go 接口实现的对齐由通用 Provider Conformance 测试守护,防止声明与实现漂移。
- **跨源不混单**:`AddPlaylistTracks`、`GetTracks` 等方法入参是源内 `id string` 而非 `Ref`,路由已由 `app` 层按 `Ref.Provider` 完成,天然杜绝把 Spotify 歌曲 ID 误传入 Netease 歌单。

### 2.3 Provider 注册、`internal/app` 装配根与 `internal/archtest` 新规则

#### 目标分层图

```text
cmd/*  (装配入口:加载 config + 凭据存储,注册具体 provider 驱动到 app.Registry)
  │
  ├─ 前端 / 适配器(互相平行,不得互相依赖;通用层只依赖 internal/app + internal/music)
  │    internal/cli/**              CLI + kite mcp(源专有子命令隔离在 internal/cli/ext/<driver>/)
  │    internal/tui/**              P4 TUI 客户端(纯消费 internal/app + internal/music)
  │    internal/server, internal/service/music      通用 gRPC/REST 适配器(kite.music.v1)
  │    internal/service/ext/<driver>                源专有 gRPC/REST 适配器(kite.netease.v1 等)
  │    internal/public              公开只读 HTTP 适配器(/player/v1,消费 internal/app)
  │
  ├─ 应用与路由层(新的共享边界,取代直接消费 netease engine+endpoint)
  │    internal/app                 Registry(实例注册/查找)、按 Ref 路由与能力探测、跨步用例、认证编排
  │
  ├─ 前端共享的本地能力(不得依赖任何前端或 provider 实现)
  │    internal/localstate          config.toml(含 [providers.<id>])、分源 sessions/<id>.json
  │    internal/recall              召回池(history.jsonl 按 provider:id 命名空间)
  │    internal/termqr              终端二维码渲染
  │
  ├─ 领域与认证契约(零外部实现依赖)
  │    internal/music               Ref、通用领域对象、分页、可选能力接口
  │    internal/auth                Credential 信封、三类 AuthFlow 接口、托管账号 Store 接口
  │    errors/   gen/
  │
  └─ Provider 实现层(互相平行隔离,不得依赖前端/app/其它 provider/本地状态)
       internal/provider/netease    封装既有 internal/netease/{engine,endpoint,compose}(完整保留 P1 成果!)
       internal/provider/spotify    (未来)
       internal/provider/subsonic   (未来)
```

要点说明:
- **完整保留 P1 投资**:`internal/netease/{engine,endpoint,compose}` 继续作为网易云驱动的内部实现细节(迁入或收口在 `internal/provider/netease` 之后),`engine.Decode`、`RawDo*` 禁令、`compose` 多步编排全部保留;变化在于**只有 `internal/provider/netease` 与 `internal/service/ext/netease` / `internal/cli/ext/netease` 可见它**,通用层全部切到 `internal/app` + `internal/music`。
- **`internal/app` 职责清晰,不做胖服务**:
  - 持有 `Registry`(按 `provider ID` 索引 `music.Provider` 实例,提供 `Get(id)`、`List()`、`Resolve[T](ref)` 能力探测辅助)。
  - 注入每次调用的凭据上下文(CLI 读本地 `localstate`,gRPC 由 `accountInterceptor` 解析托管账号/直传凭据,`/player/v1` 由服务账号轮询池注入),并通过单飞刷新回调持久化 OAuth2 新 token。
  - 承载真正跨源或跨前端的公共逻辑(如统一音质上限裁剪、下载核心脱离 `kit.Kit`——顺便为 `AGENTS.md` 登记的 `cli/songdl` 已知债务留出归属位置)。
- **`cmd/kite-probe` 约束不变**:继续禁止 import 任何 `internal/`。

#### `internal/archtest/arch_test.go` 规则演进表

| `from` 前缀 | 禁止 `import` 的前缀 | 守护理由 |
|---|---|---|
| `internal/music`, `internal/auth` | `internal/provider`, `internal/netease`, `internal/app`, `internal/cli`, `internal/tui`, `internal/service`, `internal/server`, `internal/public`, `internal/localstate`, `internal/recall` | 领域与认证契约是最底层,零实现与前端依赖 |
| `internal/provider/<x>`(及 `internal/netease`) | 其它 `internal/provider/<y>`, `internal/app`, `internal/cli`, `internal/tui`, `internal/service`, `internal/server`, `internal/public`, `internal/localstate`, `internal/recall` | provider 之间完全隔离,不反向依赖装配层、前端或本地文件 |
| `internal/app` | `internal/provider`, `internal/netease`, `internal/cli`, `internal/tui`, `internal/service`, `internal/server`, `internal/public` | `app` 只面向 `music`/`auth` 抽象,具体驱动只在 `cmd/*` 注册 |
| `internal/cli`(除 `internal/cli/ext/`)、`internal/tui`、`internal/public`、`internal/service/music` | `internal/provider`, `internal/netease`, 以及平行的其它前端 | 通用前端/适配器不得渗漏任何单一音乐源知识 |
| `internal/cli/ext/<x>`、`internal/service/ext/<x>` | 其它 `internal/provider/<y>` 及平行前端 | 源专有扩展只允许接触自己对应的 provider 扩展接口 |

既有的 `TestRawEngineEntriesNotCalledOutsideEngine`、`TestEndpointDecodeUsesEngineDecode` 保留守护网易云驱动内部;`TestCliIdCommandsUseConstructors` 同步更新为检查 `ResolveRef`。

### 2.4 三类认证与状态存储命名空间

#### 1. 认证凭据信封与子接口(`internal/auth`)

凭据存储层把凭据看作**不透明 JSON 信封**,只有对应 driver 编解码 `Payload`:

```go
package auth

type Kind string

const (
    KindCookie       Kind = "cookie"        // Netease
    KindOAuth2       Kind = "oauth2"        // Spotify (access_token, refresh_token, expires_at, scopes)
    KindSubsonicAuth Kind = "subsonic_auth" // Subsonic (username, password 或 api_key)
)

type Credential struct {
    Provider  string          `json:"provider"`   // 实例 ID
    Driver    string          `json:"driver"`     // 驱动类型
    Kind      Kind            `json:"kind"`
    SubjectID string          `json:"subject_id"` // 源内账号 ID(字符串,取代 int64)
    Payload   json.RawMessage `json:"payload"`    // 敏感字段,严禁打日志
    UpdatedAt time.Time       `json:"updated_at"`
}
```

登录流程同样按可选能力拆分,避免把 OAuth2 和 QR 揉成一套扭曲的通用状态机:
- `QRAuthenticator`:`StartQR` / `PollQR`(Netease)
- `OAuthAuthenticator`:`StartOAuth` / `ExchangeOAuth` / `RefreshToken`(Spotify)
- `StaticCredentialAuthenticator`:`ValidateAndSave`(Subsonic `ping.view` 校验)
- `SessionLifecycle`:`Status` / `Refresh` / `Logout`(三类源按需实现)

#### 2. 本地状态(`internal/localstate`)

| 文件 | 变更后路径与结构 | 兼容与安全规则 |
|---|---|---|
| 配置 | `<ConfigDir>/config.toml` | 顶层新增 `default_provider`;非密源配置放 `[providers.<id>]`(如 `driver = "subsonic"`、`base_url = "https://..."`、`client_id = "..."`);沿用「未知 key / 坏文件硬错误」,严禁在 `config.toml` 存放密码/Cookie/Token |
| 会话/凭据 | `<ConfigDir>/sessions/<provider>.json` | 目录 `0700`、文件 `0600`、tmp+rename 原子写。首次读取 `netease` 时惰性迁移旧 `<ConfigDir>/session.json` → `sessions/netease.json`(沿用现有 `migrateLegacySession` 语义,一次提示、不删旧目录) |
| 环境变量 | `NETEASE_COOKIE`(保留别名) + 约定前缀 | 环境变量仅覆盖对应实例当次调用,不落盘 |

#### 3. 召回池(`internal/recall`)

- `<ConfigDir>/history.jsonl` 中 `Event` 的标识字段由 `ID int64` 演进为 `Ref string`(`"netease:1973665667"`)。
- 读取侧兼容历史行:若 JSON 行仅有旧数字字段 `"id"` 且无 `"ref"`,自动归一为 `"netease:<id>"`,用户无需清空历史。
- 补全(`--id <TAB>`)按当前 `--provider` 过滤候选或输出规范 `provider:id`,frecency 聚合键改为 `Ref`。

#### 4. 服务端多账号隔离(`internal/auth/account`,由 `internal/netease/account` 泛化)

- `Record` 字段演进:`ID`(`acct_<hex>` 不变)、`Owner`、`Provider`、`SubjectID string`(取代 `UserID int64`)、`Credential auth.Credential`(取代 `Cookie string`)、`Revision uint64`、`Expired bool`。
- 唯一键从 `(owner, user_id)` 升为 `(owner, provider, subject_id)`;文件格式 `version: 2`,启动时可一次性识别 `version: 1` 记录按 `provider="netease"` 迁移(或显式迁移工具),延续 fail-closed 与原子替换语义。
- **OAuth2 自动刷新并发安全**:沿用既有 `Revision` 乐观锁,在 `app` / 服务端托管层对 `(account_id)` 加 `singleflight` 互斥刷新——并发请求遇 Spotify 1h token 过期时只发一次 `refresh_token` 交换,CAS 落盘成功后其余请求复用新 token,防止轮换后的 `refresh_token` 丢失或旧请求覆盖新凭据。
- `x-kite-account-id` 已经是源无关头,直接复用;请求路由时校验所选托管账号的 `record.Provider == ref.Provider`,不匹配返回 `INVALID_CREDENTIALS`(绝不跨源借号)。

#### 5. 公开只读模式 `/player/v1`(`internal/public`)

- **零破坏向后兼容**:`internal/public/dto.go` 早已把所有 ID 设为字符串(`// ID 一律是字符串,为接入其它音乐源时的 provider:id 留余地`)。
  - 白名单 `KITE_PUBLIC_PLAYLISTS` / `KITE_PUBLIC_SONGS`:裸数字仍按 `netease:<id>` 解析,同时接受 `provider:id`(如 `navidrome-home:pl-42`)。
  - 路由 `/player/v1/tracks/{id}`、`/player/v1/playlists/{id}`:裸 ID 默认 `netease`,保证既有 `<kite-track song="1973665667">` 嵌入零改动。
  - `KITE_PUBLIC_ACCOUNTS` 每项新增可选 `"provider"`(默认 `"netease"`),按请求目标 `provider` 独立轮询对应服务账号池,不跨源借用。
- **Stream 安全分流(Subsonic 关键修补)**:
  - 当 `StreamResolver` 返回 `DirectURL`(Netease)时,保持现有 `302` 跳转到上游 CDN 直链及 `X-Kite-Trial` 头。
  - 当返回 `ProxyStream`(Subsonic/Navidrome,上游 URL 含认证参数或位于内网)时,`/player/v1/tracks/{id}/stream` 由服务端流式代理音频响应(透传 `Range` / `Content-Type` / `Content-Length`),**绝不 302 暴露上游地址或凭据**。
  - 当源未实现 `StreamResolver`(Spotify)时,启动配置校验即拒绝将该源列入公开白名单(fail-fast),避免部署后才发现所有曲目不可播。

### 2.5 Proto 拆分策略与 BSR 迁移路径

#### 包布局(同一 BSR 模块 `buf.build/vod-studio/kite`)

```text
proto/
├── kite/
│   ├── music/v1/          # 通用一等公共 API(面向 Rust / Go / TS 消费者)
│   │   ├── common.proto   # Ref, PageRequest, PageInfo, Quality, AccessType
│   │   ├── provider.proto # ProviderService: ListProviders, GetProvider
│   │   ├── search.proto   # SearchService
│   │   ├── track.proto    # TrackService (GetTrack, BatchGetTracks, GetStream, GetLyrics)
│   │   ├── album.proto    # AlbumService
│   │   ├── artist.proto   # ArtistService
│   │   ├── playlist.proto # PlaylistService (含读与可选写 RPC)
│   │   ├── library.proto  # LibraryService (红心/收藏/用户歌单)
│   │   └── auth.proto     # AccountService / 通用会话状态与登出、OAuth 回调入口
│   └── netease/v1/        # 网易云专有扩展(FM、评论、MV、榜单、播客、云盘、QR/手机登录、社交)
└── netease/music/v1/      # 既有契约(过渡期标记 deprecated,见下方迁移路径)
```

设计要点:
- **REST 路径隔离**:`kite.music.v1` 使用 `/v1/...`(或 `/music/v1/...`),`kite.netease.v1` 使用 `/netease/v1/...`,与旧 `netease.music.v1` 路径互不冲突。
- **能力探测成为一等 RPC**:`ProviderService.ListProviders` 返回每个已注册实例的 `id`、`driver`、`capabilities[]`,Rust 等外部客户端启动即可知当前 server 启用了哪些源与能力。
- **`servicegen` 与 `rpc_guard_test` 适配**:
  - `kite.music.v1` 的 gRPC 适配器薄层直接调 `internal/app`,不再绑定 `internal/netease/endpoint`。
  - `kite.netease.v1` 继续复用 `internal/servicegen` 消除一行转发样板。
  - `internal/cli/rpc_guard_test.go` 扩展覆盖 `kite.music.v1` + `kite.netease.v1` ↔ CLI 命令对应关系。
- **`kite mcp` 适配**:工具参数由 `song_id: int64` 演进为 `ref: string` (`provider:id`),只读硬约束不变;启动时按已注册 provider 的 `Capabilities()` 注册/执行只读工具。

#### 既有 BSR 消费者(`netease.music.v1`)的迁移与退场路径

当前 `proto/buf.yaml` 启用了 `breaking: use: [FILE]`,且 CI 的 `Contract Rust Consumer`、`Contract Go Consumer` 与 BSR(`buf.build/vod-studio/kite`)均依赖 `netease.music.v1`。推荐**三阶段平滑退场**:

1. **阶段 A(P2 落地,零破坏新增)**:
   - 新增 `kite.music.v1` 与 `kite.netease.v1`;保留 `netease.music.v1` 并标 `option deprecated = true;`。
   - `kite-server` 同时挂载新旧两套 gRPC/REST 服务(旧 `netease.music.v1` 通过同一套底层 `provider/netease` 执行,无双份业务逻辑)。
   - `interop/go` 与 `interop/rust` 保留旧测试同时新增 `kite.music.v1` 互操作测试,BSR `buf breaking` 全绿。
2. **阶段 B(消费端迁移窗口,1–2 个 minor 版本)**:
   - 更新 `docs/integration.md`、`docs/grpc-errors.md` 与外部下游(如 violet)切到 `kite.music.v1` + `kite.netease.v1`。
3. **阶段 C(正式移除)**:
   - 在单独的 `v0.x` breaking minor 发布中删除 `proto/netease/music/v1` 与旧适配器,Release Notes 显式声明移除记录。

*(备选:趁 v0.x 阶段在 P2 单次硬切删除 `netease.music.v1`,免除过渡期维护成本——列入文末决策项由 owner 拍板。)*

---

## 三、待 owner 拍板的不可逆决策

在编写任何 P2 Go 代码前,以下 7 项设计选择需 owner 明确拍板(每项已给出推荐默认):

1. **自托管多实例标识模型:实例 ID vs 驱动名**
   - **选项 A(推荐)**:`Ref.Provider` 为**实例 ID**(单实例源默认与驱动同名如 `netease`/`spotify`;自托管源在 `config.toml` 配 `[providers.navidrome-home] driver = "subsonic"`),天然支持同进程接多个 Subsonic 服务器。
   - **选项 B**:`Ref.Provider` 固定为驱动名(`subsonic`),每个 kite 实例只允许连接一台自托管服务器(简单,但后续改多实例会破坏已有 ID 与配置)。

2. **裸 ID(无 `provider:` 前缀)在不同入口的解析策略**
   - **推荐**:
     - **CLI**:支持裸 ID,按 `--provider` > `config.toml` `default_provider`(初始默认 `netease`)解析,兼顾日常手感与多源切换。
     - **gRPC `kite.music.v1`**:**强制显式**传 `provider` 与 `id`,服务端不设隐式默认源(避免多客户端共享服务端时产生配置漂移)。
     - **公开模式 `/player/v1`**:裸数字 ID 继续默认解析为 `netease`,保证已部署网页的 `<kite-track>` / `<kite-playlist>` 零破坏升级。
   - **备选**:CLI 也强制全写 `provider:id`(零隐式状态,但单源用户每次都需多打前缀)。

3. **`kite.music.v1` Proto 中资源标识的线缆形态**
   - **选项 A(推荐)**:使用结构化消息 `Ref { string provider = 1; string id = 2; }`(强类型,Rust/Go 客户端免手写字符串拼接与转义;REST 路径映射为 `/v1/providers/{ref.provider}/tracks/{ref.id}`)。
   - **选项 B**:全线用单个 `string ref`(`"provider:id"`),与 CLI/player 文本一致,但把切分校验推给每次请求且 REST 路径中冒号需注意编码。

4. **既有 `netease.music.v1` Proto / BSR 的退场节奏**
   - **选项 A(推荐)**:两步退场(P2 并存 + `deprecated = true`,下一 minor 迁移完 `interop/` 与下游后再删),保持 `buf breaking` 与 BSR 消费者平滑过渡。
   - **选项 B**:P2 一次性硬切删除 `netease.music.v1`(趁 v0.x 代价最低,免去过渡期双份注册与文档维护)。

5. **多源 gRPC 凭据主路径:托管账号优先 vs 全源直传头**
   - **选项 A(推荐)**:`kite.music.v1` 以 `x-kite-account-id` 托管账号为主路径(服务端统一处理 Spotify OAuth2 刷新与 Subsonic 凭据保护);直传头仅在 `kite.netease.v1` 保留 `x-netease-cookie`,或仅对无状态只读提供受控直传。
   - **选项 B**:为每类源各自定义直传 metadata 头(如 `x-spotify-token`、`x-subsonic-auth`),由外部客户端自行管理 token 刷新与密钥传输。

6. **错误契约是否新增 `INSUFFICIENT_SCOPE` 与 `UNPLAYABLE`**
   - **选项 A(推荐)**:在 `docs/grpc-errors.md` 兼容新增两个 `ErrorInfo.reason`:`INSUFFICIENT_SCOPE`(`PERMISSION_DENIED`,防止 Spotify 缺 scope 被误当成过期死循环刷新)与 `UNPLAYABLE`(`FAILED_PRECONDITION`,把「无版权/无 VIP/无直链」与 `RESOURCE_NOT_FOUND` 彻底分开),并在限流错误附带 `metadata["retry_after_seconds"]`。
   - **选项 B**:不扩充 reason,沿用既有 `LOGIN_REQUIRED` 与 `RESOURCE_NOT_FOUND`(语义混淆风险高)。

7. **P3 首个外部验证源的选型(决定 P2 之后最先压测哪条轴)**
   - **选项 A:Subsonic / Navidrome**——端到端验证自托管多实例、无匿名认证、`ProxyStream` 代理播放、无 total 分页、按索引删歌单曲,且可真实落地到 CLI 播放与 `/player/v1` 网页播放器。
   - **选项 B:Spotify**——集中压测官方 OAuth2 + PKCE + 自动刷新并发锁、严格 scope 错误、以及「无 `StreamResolver` / 无 `LyricReader`」下的能力降级体验。

---

## 预期影响(批准进入 P2 后)

本 ADR 经拍板采纳后,将按以下顺序产生联动变更:

1. **文档取代与同步**:本文件标为「已采纳」并正式 supersede [`shared-boundary-engine.md`](shared-boundary-engine.md);同步更新 `AGENTS.md`、`CONTEXT.md`、`docs/grpc-errors.md`、`docs/player.md`、`docs/integration.md`、`docs/mcp.md`。
2. **架构守护升级**:更新 `internal/archtest/arch_test.go` 与 `boilerplate_test.go` 的规则表,保证任何通用前端无法重新引入对 `internal/provider/*` 或 `internal/netease/*` 的直接依赖。
3. **已知债务自然收敛**:`cli/songdl` 可借 P2 落地将下载核心迁出 `internal/cli/kit` 至 `internal/app`(面向 `StreamResolver` + `TrackReader`),为 P4 TUI(#63)铺平道路。
4. **不在 P2 范围内**:不在此阶段实现 Spotify 或 Subsonic 驱动(归 P3),不建 TUI 界面(归 P4),不改造尚未接入二进制的 `redis/` / `observability/` 债务。
