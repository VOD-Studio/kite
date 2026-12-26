import { html, LitElement, nothing, type PropertyValues, type TemplateResult } from "lit";
import { classMap } from "lit/directives/class-map.js";
import { ifDefined } from "lit/directives/if-defined.js";
import { keyed } from "lit/directives/keyed.js";
import { styleMap } from "lit/directives/style-map.js";
import { firstSungIndex, formatTime } from "../core/lyrics";
import { modeLabels, type Player } from "../core/player";
import type { PlayerState, Quality, Track } from "../core/types";
import { AmbientBg } from "./ambient-bg";
import { blob, coverPh, icons } from "./icons";
import { LyricsView } from "./lyrics-view";
import { PanelTransition, type PanelView } from "./panel-transition";
import { QueueSheet } from "./queue-sheet";
import { playerSheet } from "./styles/player";
import {
  $,
  artists,
  canAnimate,
  canPlay,
  type FlyDetail,
  flyEvent,
  type OpenDetail,
  onCoverError,
  onCoverLoad,
  openEvent,
  openQueueEvent,
  playerFor,
  toastEvent,
} from "./util";

type Position = "left" | "center" | "right";

/** 歌词页没有操作多久后隐藏播放控制:桌面鼠标一动就回来,所以短一些;手机要点歌词才回来。 */
const idleDelay = { desktop: 3000, mobile: 5000 };
/** 向下滚动多少像素后收起为圆形。 */
const collapseScroll = 24;
/** 音质标签规格滑出的缓动。 */
const easeOut = "cubic-bezier(.2,.85,.25,1)";

/**
 * 封面左下角的音质标签(参考网易云):[音质名, 规格]。只有极高及以上才标,标准音质、试听片段、没有信息时不显示。
 * 开启高音质时是金色音质名 + 斜切的深色规格;关掉时只剩描边的音质名。
 */
const qualityBadges: Partial<Record<Quality, [string, string]>> = {
  exhigh: ["极高音质", "320kbps"],
  lossless: ["无损音质", "16bit FLAC"],
  hires: ["Hi-Res", "24bit FLAC"],
};

function qualityBadge(t: Track | null | undefined): [string, string] | null {
  if (!t || t.trial || !t.quality) return null;
  return qualityBadges[t.quality] ?? null;
}

interface Ui {
  idle: boolean;
  toastText: string;
  toastOn: boolean;
  tipText: string;
  tipOn: boolean;
  dragging: boolean;
  dragPct: number;
  /** 上一次显示过的音质标签:标签淡出时文字不能先变空。 */
  lastBadge: [string, string];
}

/**
 * <kite-player>:页面级的悬浮播放器。迷你条 → 面板(桌面)/ 全屏(手机)→ 沉浸模式,
 * 外加播放列表抽屉。页面里的 <kite-track> / <kite-playlist> 与它共用同一个播放核心。
 *
 * 属性:api(公开模式地址)、playlists(播放列表里列出的歌单 ID,逗号分隔;第一个作为初始队列)、
 * theme(auto / light / dark)、collapse(scroll:滚动时自动收起;none:不收起)、
 * initial(bar:默认悬浮条;orb:默认收起成圆盘)、
 * position(桌面上放在 left / center / right,默认 right;手机始终底部通栏)。
 */
export class KitePlayerElement extends LitElement {
  static override styles = playerSheet;
  static override properties = {
    api: { type: String, reflect: true },
    playlists: { type: String },
    theme: { type: String, reflect: true },
    collapse: { type: String },
    initial: { type: String },
    position: { type: String, reflect: true },
  };

  declare api: string | null;
  declare playlists: string;
  declare theme: string | null;
  declare collapse: string | null;
  declare initial: string | null;
  declare position: Position | null;

  private player!: Player;
  private s!: PlayerState;
  /** 上一次 updated() 时的播放状态,用来判断这次哪些部分变了。 */
  private shown: PlayerState | null = null;
  private ui: Ui = {
    idle: false,
    toastText: "",
    toastOn: false,
    tipText: "",
    tipOn: false,
    dragging: false,
    dragPct: 0,
    lastBadge: ["", ""],
  };
  private cleanup: (() => void)[] = [];
  /** 面板过渡与手势:展开 / 收起形变、沉浸模式、跟手拖动与滚动锁都由它自己管理。 */
  private panel: PanelTransition = new PanelTransition(this, {
    root: () => this.renderRoot,
    hasTrack: () => !!this.player.state.current,
    isIdle: () => this.ui.idle,
    resetIdle: () => this.resetIdle(),
    hideControls: () => this.hideControls(),
    onClose: () => this.queue.close(),
    lyrics: () => this.lyrics,
  });
  /** 播放列表抽屉:状态、加载与标签条动画都由它自己管理,随元素挂载 / 移除自动启停。 */
  private queue = new QueueSheet(this, {
    root: () => this.renderRoot,
    player: () => this.player,
    playlistIds: () => this.playlistIds(),
    toast: (message) => this.toast(message),
    cycleMode: () => this.cycleMode(false),
    onClose: () => this.resetIdle(),
  });
  /** 歌词视图:行测量、高亮、逐字进度、拖动惯性与自动回位都由它自己管理。 */
  private lyrics: LyricsView = new LyricsView(this, {
    root: () => this.renderRoot,
    player: () => this.player,
    isOpen: () => this.panel.mode === "open",
    isLyricsVisible: () => this.panel.view === "lyrics" || this.panel.immersive,
    isImmersive: () => this.panel.immersive,
  });
  /** 面板光感背景:封面拉取、柔化画布、主题亮度与光斑取色、交叉淡化与过期拦截都由它自己管理。 */
  private ambient = new AmbientBg(this, {
    root: () => this.renderRoot,
    coverSrc: () => this.player.state.current?.album.cover ?? "",
    isVisible: () => this.panel.stageShown,
  });
  /** initial 属性只在首次挂载生效一次;重连不重置用户已切换的形态。 */
  private bootstrapped = false;
  private timers = { idle: 0, toast: 0, tip: 0 };
  private scrollState = { last: 0, acc: 0 };

  constructor() {
    super();
    this.api = null;
    this.playlists = "";
    this.theme = null;
    this.collapse = null;
    this.position = null;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.player = playerFor(this, this.api);
    this.s = this.player.state;
    if (!this.bootstrapped) {
      this.bootstrapped = true;
      if (this.initial === "orb") this.panel.setMode("orb");
    }
    this.bindGlobal();
    this.cleanup.push(
      this.player.subscribe((s) => {
        this.s = s;
        this.requestUpdate();
      }),
      this.player.onTime((t) => this.onFrame(t)),
    );
    void this.loadInitial();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    for (const fn of this.cleanup) fn();
    this.cleanup = [];
    for (const t of Object.values(this.timers)) clearTimeout(t);
  }

  /** open 展开播放器;view 可指定打开封面还是歌词。收起到一半时再点,从当前位置展开回来。 */
  open(view?: PanelView): Promise<void> {
    return this.panel.open(view);
  }

  /** close 收起回播放条(沉浸模式也一样)。展开到一半时再点,从当前位置收回去。 */
  close(): void {
    this.panel.close();
  }

  // ---- 渲染 ----

  protected override render(): TemplateResult {
    const s = this.s;
    const ui = this.ui;
    const t = s.current;
    return html`<div
      class=${classMap({ kp: true, playing: s.playing })}
      part="root"
      data-mode=${this.panel.mode}
      data-view=${this.panel.view}
      data-pm=${s.mode}
      data-device=${this.panel.mobile ? "mobile" : "desktop"}
      data-pos=${this.position === "left" || this.position === "center" ? this.position : "right"}
      ?data-trans=${this.lyrics.showTrans}
      ?data-immersive=${this.panel.immersive}
      ?data-stage=${this.panel.stageShown}
      ?data-idle=${ui.idle}
      ?data-sheet=${this.queue.isOpen}
      ?data-has-track=${!!t}
    >
      ${this.renderBar(s, t)}
      <div class="stage-shadow" aria-hidden="true"><div class="panel-shadow"></div><div class="bar-shadow"></div></div>
      ${this.renderStage(s, t)}
      <div class="backdrop" @click=${this.queue.close}></div>
      ${this.queue.render(s)}
      <div class=${classMap({ toast: true, on: ui.toastOn })} role="status" aria-live="polite">${ui.toastText}</div>
    </div>`;
  }

  private renderBar(s: PlayerState, t: Track | null): TemplateResult {
    const pct = s.duration > 0 ? Math.min(1, s.time / s.duration) : 0;
    const ticker = this.tickerText(s);
    const cover = t?.album.cover || undefined;
    return html`<div class="bar" part="bar" @pointerdown=${this.panel.onBarDown} @click=${{ handleEvent: this.panel.onClickCapture, capture: true }}>
      <button class="disc expand" aria-label="展开播放器" ?data-empty=${!cover} @click=${this.onExpand}>
        <span class="ring" style=${styleMap({ "--pct": String(pct) })}></span
        ><span class="disc-img">${coverPh}<img alt="" draggable="false" src=${ifDefined(cover)} @error=${onCoverError} @load=${onCoverLoad} /></span>
      </button>
      <div class="bar-content">
      <button class="bar-text expand" aria-label="展开播放器" @click=${this.onExpand}>
        <span class="bar-line"
          ><span class="bar-title ell">${t?.title ?? ""}</span>${t?.trial ? html`<span class="rtag trial">仅试听</span>` : nothing}</span
        ><span class="bar-sub">${keyed(ticker, html`<span class="ell">${ticker}</span>`)}</span>
      </button>
      <div class="bar-ctl">
        <button class="ib desk prev" aria-label="上一首" @click=${this.prev}>${icons.prev}</button>
        <button class="blob toggle" aria-label=${s.playing ? "暂停" : "播放"} @click=${this.toggle}>${blob}</button>
        <button class="ib next" aria-label="下一首" @click=${this.next}>${icons.next}</button>
        <span class="bar-sep desk"></span>
        <button class="ib open-queue" aria-label="播放列表" @click=${this.onOpenQueue}>${icons.queue}</button>
      </div>
      </div>
    </div>`;
  }

  private renderStage(s: PlayerState, t: Track | null): TemplateResult {
    const ui = this.ui;
    const cover = t?.album.cover || undefined;
    const who = artists(t);
    const pct = s.duration > 0 ? Math.min(1, s.time / s.duration) : 0;
    const tag = [t?.trial ? "仅试听" : "", t?.access === "vip" ? "VIP" : t?.access === "paid" ? "数字专辑" : ""]
      .filter(Boolean)
      .join(" · ");
    const badge = qualityBadge(t);
    const chorus = s.lyrics?.chorus[0];
    const chorusStyle =
      chorus && s.duration > 0
        ? {
            left: `${(chorus.start / 1000 / s.duration) * 100}%`,
            width: `${((chorus.end - chorus.start) / 1000 / s.duration) * 100}%`,
          }
        : null;
    return html`<div
      class="stage"
      part="panel"
      role="dialog"
      aria-label="正在播放"
      ?hidden=${!this.panel.stageShown}
      @keydown=${this.onStageKey}
      @pointerdown=${this.panel.onStageDown}
      @pointermove=${this.panel.onStageMove}
      @pointerup=${this.panel.onStageUp}
      @pointercancel=${this.panel.onStageCancel}
      @click=${{ handleEvent: this.panel.onClickCapture, capture: true }}
      @wheel=${{ handleEvent: () => this.resetIdle(), passive: true }}
    >
      <div class="stage-glass"></div>
      ${this.ambient.render()}
      <div class="fg">
        <div class="pages">
          <section class="page page-cover">
            <div class="meta">
              <span class="meta-title ell">${t?.title ?? ""}</span><span class="meta-sub"
                ><span class="ell meta-artist">${t ? [who, t.album.name].filter(Boolean).join(" · ") : ""}</span><span class="tag access-tag" ?hidden=${!tag}>${tag}</span></span
              >
            </div>
          </section>
          <section class="page page-lyrics">
            <button class="head to-cover" aria-label="返回封面" @click=${this.toCover}><span class="head-title ell">${t?.title ?? ""}</span><span class="head-sub ell">${who}</span></button>
            ${this.lyrics.render(s)}
            <button class="ib trans-btn lyr-trans" aria-label="显示翻译" aria-pressed=${String(this.lyrics.showTrans)} @click=${this.lyrics.toggleTrans}>${icons.lyric}</button>
          </section>
        </div>
        <button class="cover" aria-label=${this.panel.view === "cover" ? "查看歌词" : "返回封面"} ?data-badge=${!!badge} @click=${this.onCoverClick}>
          ${coverPh}<img alt="" draggable="false" src=${ifDefined(cover)} @error=${onCoverError} @load=${onCoverLoad} /><span class="cover-finish"><span class="cover-shade"></span><span class="cover-rim"></span></span>
        </button>
        ${this.renderBadge(s, badge)}
        <div class="mini" aria-hidden="true">
          <span class="disc"><span class="ring" style=${styleMap({ "--pct": String(pct) })}></span></span>
          <span class="bar-text"
            ><span class="bar-line"><span class="bar-title ell">${t?.title ?? ""}</span>${t?.trial ? html`<span class="rtag trial">仅试听</span>` : nothing}</span
            ><span class="bar-sub"><span class="ell">${this.tickerText(s)}</span></span></span
          ><span class="bar-ctl"
            ><span class="ib desk">${icons.prev}</span><span class="blob">${blob}</span><span class="ib">${icons.next}</span><span class="bar-sep desk"></span
            ><span class="ib">${icons.queue}</span></span
          >
        </div>
        <div class="top">
          <button class="ib close" aria-label="收起" @click=${this.close}>${icons.chevron}</button>
          <div class="dots"><button data-go="cover" aria-label="封面" @click=${this.toCover}></button><button data-go="lyrics" aria-label="歌词" @click=${this.toLyrics}></button></div>
          <button class="ib immersive" aria-label=${this.panel.immersive ? "退出沉浸模式" : "沉浸模式"} @click=${this.onImmersiveClick}>${this.panel.immersive ? icons.shrink : icons.expand}</button>
        </div>
        <div class="ctl" part="controls">
          <div class="progress">
            <span class="ptrack"></span><span class="pchorus" ?hidden=${!chorusStyle} style=${styleMap(chorusStyle ?? {})}></span><span class="pfill"></span><span class="pknob"><span class="pthumb"></span></span
            ><input type="range" min="0" max="1000" step="1" value="0" aria-label="播放进度" @input=${this.onRangeInput} @change=${this.onRangeChange} />
          </div>
          <div class="times"><span class="t-cur">${formatTime(ui.dragging ? ui.dragPct * s.duration : s.time)}</span><span class="t-dur">${formatTime(s.duration)}</span></div>
          <div class="buttons">
            <button class="ib mode" aria-label=${`播放模式:${modeLabels[s.mode]}`} @click=${this.onModeClick}>
              <span class="m m-sequence">${icons.sequence}</span><span class="m m-loop">${icons.loop}</span><span class="m m-one">${icons.one}</span><span class="m m-shuffle">${icons.shuffle}</span>
            </button>
            <button class="ib big prev" aria-label="上一首" @click=${this.prev}>${icons.prev}</button>
            <button class="blob toggle" aria-label=${s.playing ? "暂停" : "播放"} @click=${this.toggle}>${blob}</button>
            <button class="ib big next" aria-label="下一首" @click=${this.next}>${icons.next}</button>
            <button class="ib open-queue" aria-label="播放列表" @click=${this.onOpenQueue}>${icons.queue}</button>
          </div>
          <div class="extra">
            <button class="ib chorus-btn" aria-label="从副歌开始" ?disabled=${!chorus} @click=${this.playChorus}>${icons.wave}</button>
            <button class="ib trans-btn" aria-label="显示翻译" aria-pressed=${String(this.lyrics.showTrans)} @click=${this.lyrics.toggleTrans}>${icons.lyric}</button>
          </div>
          <div class=${classMap({ tip: true, on: ui.tipOn })}>${ui.tipText}</div>
        </div>
      </div>
    </div>`;
  }

  /**
   * renderBadge 封面左下角的音质标签。数据来源能按较低音质给地址时可以点按切换高音质(参考网易云),
   * 否则只做展示。开关的动画由 CSS 按 data-on 过渡:金色底淡入,规格从音质名后面滑出;
   * 关闭时规格里的数字先变成「-」再收回去。
   */
  private renderBadge(s: PlayerState, badge: [string, string] | null): TemplateResult {
    if (badge) this.ui.lastBadge = badge;
    const [label, detail] = badge ?? this.ui.lastBadge;
    const can = this.player.canSwitchQuality();
    const on = s.highQuality || !can;
    return html`<button
      class="badge"
      ?data-on=${on}
      ?data-show=${!!badge}
      ?disabled=${!can || !badge}
      aria-hidden=${badge ? "false" : "true"}
      aria-pressed=${can ? String(on) : nothing}
      aria-label=${can ? `${label}:${on ? "已开启" : "已关闭"},点按切换` : `${label} ${detail}`}
      @click=${this.onBadgeClick}
    >
      <span class="bq-label"><span class="bq-gold"></span><span class="bq-text">${label}</span><span class="bq-sheen"></span></span
      ><span class="bq-detail">${on ? detail : detail.replace(/\d/g, "-")}</span><span class="bq-streak"></span>
    </button>`;
  }

  /** 点音质标签:开关高音质,提示切换结果(参考网易云「已为您关闭超高清音频」)。 */
  private onBadgeClick = (): void => {
    const badge = qualityBadge(this.player.state.current);
    if (!badge || !this.player.canSwitchQuality()) return;
    const on = !this.player.state.highQuality;
    this.player.setHighQuality(on);
    this.toast(on ? `已开启${badge[0]}` : `已关闭${badge[0]},改用标准音质`);
    if (on) void this.updateComplete.then(() => this.lightUp());
  };

  /** lightUp 开启高音质时:封面描边亮一下,音质名上扫过高光,标签底边跑过一道光。 */
  private lightUp(): void {
    const rim = this.renderRoot.querySelector<HTMLElement>(".cover-rim");
    const streak = this.renderRoot.querySelector<HTMLElement>(".bq-streak");
    const badge = this.renderRoot.querySelector<HTMLElement>(".badge");
    if (rim && canAnimate(rim)) {
      rim.animate([{ opacity: 0 }, { opacity: 1, offset: 0.16 }, { opacity: 1, offset: 0.36 }, { opacity: 0 }], {
        duration: 680,
        easing: "ease-out",
      });
    }
    this.sheen();
    if (streak && badge && canAnimate(streak)) {
      streak.animate(
        [
          { transform: "translateX(-100%)", opacity: 0 },
          { opacity: 1, offset: 0.2 },
          { opacity: 1, offset: 0.75 },
          { transform: `translateX(${badge.offsetWidth}px)`, opacity: 0 },
        ],
        { duration: 460, delay: 200, easing: "cubic-bezier(.4,0,.2,1)" },
      );
    }
  }

  /** sheen 音质标签开启时金色上扫过一道高光。 */
  private sheen(): void {
    const el = this.renderRoot.querySelector<HTMLElement>(".bq-sheen");
    if (!el || !canAnimate(el)) return;
    el.animate([{ transform: "translateX(-120%) skewX(-20deg)" }, { transform: "translateX(260%) skewX(-20deg)" }], {
      duration: 560,
      delay: 160,
      easing: "cubic-bezier(.4,0,.2,1)",
    });
  }

  /** revealBadge 换歌后标签出现或换了规格:规格从音质名后面重新滑出,再扫一道高光。 */
  private revealBadge(): void {
    const detail = this.renderRoot.querySelector<HTMLElement>(".badge[data-on] .bq-detail");
    if (!detail || !canAnimate(detail)) return;
    detail.animate(
      [
        { transform: "translateX(-100%)", opacity: 0 },
        { transform: "translateX(-100%)", opacity: 1, offset: 0.15 },
        { transform: "none", opacity: 1 },
      ],
      { duration: 340, delay: 120, easing: easeOut, fill: "backwards" },
    );
    this.sheen();
  }

  private tickerText(s: PlayerState): string {
    // 署名行(作词 / 作曲)期间播放条仍显示歌手,唱到第一句才换成歌词。
    const lines = s.lyrics?.lines ?? [];
    const line = s.lyricIndex >= 0 && s.lyricIndex >= firstSungIndex(lines) ? lines[s.lyricIndex]?.text : "";
    return line || artists(s.current);
  }

  /** updated:模板更新之后的命令式部分——封面淡入、进度条、提示。 */
  protected override updated(changed: PropertyValues): void {
    super.updated(changed);
    const s = this.s;
    const prev = this.shown;
    this.shown = s;
    if (changed.has("playlists")) this.queue.reload();
    if (!prev || s.current !== prev.current) {
      // 换歌时封面交叉淡化(参考网易云:标题立即换,封面约 300ms 淡入);音质标签换了就重新展开。
      const old = prev?.current;
      if (old) {
        const oldCover = old.album.cover || "";
        const newBadge = qualityBadge(s.current);
        if (oldCover !== (s.current?.album.cover || "")) {
          this.crossfade(".disc-img", oldCover);
          if (this.panel.stageShown) this.crossfade(".cover", oldCover);
        }
        if (this.panel.stageShown && newBadge && String(newBadge) !== String(qualityBadge(old))) this.revealBadge();
      }
    }
    if (!prev || s.time !== prev.time || s.duration !== prev.duration) {
      if (!this.ui.dragging) {
        const pct = s.duration > 0 ? Math.min(1, s.time / s.duration) : 0;
        this.setPct(pct);
        this.q<HTMLInputElement>(".progress input").value = String(Math.round(pct * 1000));
      }
    }
    if (prev && s.playing !== prev.playing && !s.playing) this.resetIdle();
    if (prev && s.error && s.error !== prev.error) this.toast(s.error.message);
  }

  // ---- 事件 ----

  private onExpand = (): void => {
    if (this.panel.mode === "orb") this.panel.setMode("bar");
    else void this.open("cover");
  };
  private toggle = (): void => void this.player.toggle();
  private prev = (): void => this.player.prev();
  private next = (): void => this.player.next();
  private playChorus = (): void => this.player.playChorus();
  private onOpenQueue = (): void => void this.queue.open();
  private toCover = (): void => this.panel.setView("cover");
  private toLyrics = (): void => this.panel.setView("lyrics");
  private onCoverClick = (): void => {
    if (!this.panel.immersive) this.panel.setView(this.panel.view === "cover" ? "lyrics" : "cover");
  };
  private onImmersiveClick = (): void => void this.panel.setImmersive(!this.panel.immersive, true);
  private onModeClick = (): void => this.cycleMode(true);

  private onRangeInput = (e: Event): void => {
    const pct = Number((e.target as HTMLInputElement).value) / 1000;
    this.patch({ dragging: true, dragPct: pct });
    this.setPct(pct);
  };

  private onRangeChange = (e: Event): void => {
    const pct = Number((e.target as HTMLInputElement).value) / 1000;
    this.patch({ dragging: false });
    this.player.seek(pct * this.player.state.duration);
  };

  private onStageKey = (e: KeyboardEvent): void => {
    this.resetIdle();
    if (e.key !== "Escape") return;
    e.stopPropagation();
    if (this.queue.isOpen) this.queue.close();
    else this.close();
  };

  /** bindGlobal 绑定 window 上的事件,每次挂载都绑,卸载时解绑。 */
  private bindGlobal(): void {
    const listen = (target: EventTarget, type: string, fn: (e: Event) => void, opts?: AddEventListenerOptions) => {
      target.addEventListener(type, fn, opts);
      this.cleanup.push(() => target.removeEventListener(type, fn, opts));
    };
    this.scrollState.last = scrollY;
    listen(window, "scroll", () => this.onScroll(), { passive: true });
    listen(window, flyEvent, (e) => this.fly((e as CustomEvent<FlyDetail>).detail));
    listen(
      window,
      openQueueEvent,
      (e) => void this.queue.open((e as CustomEvent<{ playlist?: string }>).detail?.playlist),
    );
    listen(window, toastEvent, (e) => this.toast(String((e as CustomEvent<string>).detail ?? "")));
    listen(window, openEvent, (e) => {
      const d = (e as CustomEvent<OpenDetail>).detail ?? {};
      void this.open(d.view).then(() => {
        if (d.immersive && !this.panel.mobile) void this.panel.setImmersive(true, true);
      });
    });
  }

  // ---- 状态 ----

  /** patch 改界面状态并安排一次重新渲染。 */
  private patch(p: Partial<Ui>): void {
    Object.assign(this.ui, p);
    this.requestUpdate();
  }

  /** q 取 shadow DOM 里必定存在的元素。 */
  private q<T extends Element = HTMLElement>(sel: string): T {
    return $<T>(this.renderRoot, sel);
  }

  private cycleMode(showTip: boolean): void {
    const mode = this.player.cycleMode();
    if (!showTip) return;
    this.patch({ tipText: modeLabels[mode], tipOn: true });
    clearTimeout(this.timers.tip);
    this.timers.tip = window.setTimeout(() => this.patch({ tipOn: false }), 1400);
  }

  /**
   * resetIdle 显示歌词页的播放控制,一段时间没操作后再隐藏。桌面上鼠标一动就调用;
   * 手机上只有点歌词、碰控制区才调用,拖动歌词时立即隐藏(hideControls)。
   */
  private resetIdle = (): void => {
    if (this.ui.idle) this.patch({ idle: false });
    clearTimeout(this.timers.idle);
    if (this.panel.mode !== "open" || this.panel.view !== "lyrics" || this.panel.immersive) return;
    this.timers.idle = window.setTimeout(
      () => {
        if (!this.player.state.playing || this.panel.view !== "lyrics" || this.panel.immersive || this.queue.isOpen)
          return;
        this.patch({ idle: true });
      },
      this.panel.mobile ? idleDelay.mobile : idleDelay.desktop,
    );
  };

  private hideControls(): void {
    clearTimeout(this.timers.idle);
    if (this.panel.mode === "open" && this.panel.view === "lyrics" && !this.panel.immersive && !this.ui.idle)
      this.patch({ idle: true });
  }

  private onScroll(): void {
    const y = scrollY;
    const dy = y - this.scrollState.last;
    this.scrollState.last = y;
    if (this.collapse === "none" || this.panel.mode === "open" || !this.player.state.current) return;
    this.scrollState.acc = Math.sign(dy) === Math.sign(this.scrollState.acc) ? this.scrollState.acc + dy : dy;
    if (this.scrollState.acc > collapseScroll && this.panel.mode === "bar") this.panel.setMode("orb");
    else if (this.scrollState.acc < -collapseScroll && this.panel.mode === "orb") this.panel.setMode("bar");
  }

  private async loadInitial(): Promise<void> {
    const first = this.playlistIds()[0];
    if (!first || this.player.state.queue.length > 0) return;
    await this.player.whenSource();
    try {
      const pl = await this.player.loadPlaylist(first);
      if (this.player.state.queue.length > 0) return;
      const i = pl.tracks.findIndex(canPlay);
      this.player.setQueue(pl.tracks, Math.max(i, 0), { id: pl.id, name: pl.name }, false);
    } catch (err) {
      this.toast((err as Error).message || "歌单加载失败");
    }
  }

  private playlistIds(): string[] {
    return (this.playlists ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  private setPct(pct: number): void {
    this.q(".progress").style.setProperty("--pct", String(pct));
  }

  private onFrame(t: number): void {
    const s = this.player.state;
    if (!this.hasUpdated) return;
    if (s.duration > 0 && !this.ui.dragging && this.panel.mode === "open") this.setPct(Math.min(1, t / s.duration));
    this.lyrics.onTime(t);
  }

  // ---- 其它 ----

  private toast(message: string): void {
    this.patch({ toastText: message, toastOn: true });
    clearTimeout(this.timers.toast);
    this.timers.toast = window.setTimeout(() => this.patch({ toastOn: false }), 2600);
  }

  /**
   * crossfade 换歌时把上一首的封面(没有封面时是占位)盖在新的上面淡出。
   * 等新图加载好再淡,否则网络慢时中间会露出占位又跳回。临时元素不进模板。
   */
  private crossfade(sel: string, oldSrc: string): void {
    const box = this.renderRoot.querySelector<HTMLElement>(sel);
    const img = box?.querySelector<HTMLImageElement>(":scope > img");
    if (!box || !img || !canAnimate(box)) return;
    box.querySelectorAll(":scope > .xfade").forEach((el) => {
      el.remove();
    });
    const ghost = document.createElement("span");
    ghost.className = "xfade";
    if (oldSrc && !img.hasAttribute("data-err")) {
      const old = document.createElement("img");
      old.alt = "";
      old.draggable = false;
      old.src = oldSrc;
      ghost.append(old);
    } else {
      const ph = box.querySelector(":scope > .ph");
      if (ph) ghost.append(ph.cloneNode(true));
    }
    box.append(ghost);
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      ghost
        .animate([{ opacity: 1 }, { opacity: 0 }], { duration: 320, easing: "ease-out", fill: "forwards" })
        .finished.then(
          () => ghost.remove(),
          () => ghost.remove(),
        );
    };
    if (!img.getAttribute("src") || img.complete) start();
    else {
      img.addEventListener("load", start, { once: true });
      img.addEventListener("error", start, { once: true });
      setTimeout(start, 1500);
    }
  }

  /** fly:卡片的封面沿弧线飞进播放器(横向先快后慢、纵向先慢后快)。 */
  private fly(d: FlyDetail): void {
    const kp = this.renderRoot.querySelector<HTMLElement>(".kp");
    if (!d?.rect || !kp || !canAnimate(kp)) return;
    requestAnimationFrame(() => {
      const target = this.q(this.panel.mode === "open" ? ".cover" : ".disc").getBoundingClientRect();
      if (!target.width) return;
      // 动画期间的临时元素,不进模板。
      const ghost = document.createElement("div");
      ghost.className = "ghost";
      const y = document.createElement("div");
      y.className = "ghost-y";
      const inner = document.createElement("div");
      inner.className = "ghost-in";
      const img = document.createElement("img");
      img.alt = "";
      img.draggable = false;
      img.src = d.src;
      inner.append(img);
      y.append(inner);
      ghost.append(y);
      kp.append(ghost);
      const opts = { duration: 600, fill: "forwards" as const };
      ghost.animate([{ transform: `translateX(${d.rect.left}px)` }, { transform: `translateX(${target.left}px)` }], {
        ...opts,
        easing: "cubic-bezier(.25,.8,.35,1)",
      });
      y.animate([{ transform: `translateY(${d.rect.top}px)` }, { transform: `translateY(${target.top}px)` }], {
        ...opts,
        easing: "cubic-bezier(.55,0,.85,.45)",
      });
      inner
        .animate(
          [
            { width: `${d.rect.width}px`, height: `${d.rect.height}px`, borderRadius: "12px" },
            { width: `${target.width}px`, height: `${target.height}px`, borderRadius: `${target.width / 2}px` },
          ],
          { ...opts, easing: "cubic-bezier(.2,.85,.25,1)" },
        )
        .finished.then(
          () => {
            ghost.remove();
            this.q(this.panel.mode === "open" ? ".cover" : ".disc").animate(
              [{ transform: "scale(1)" }, { transform: "scale(1.14)" }, { transform: "scale(1)" }],
              {
                duration: 460,
                easing: "cubic-bezier(.2,.85,.25,1)",
              },
            );
          },
          () => ghost.remove(),
        );
    });
  }
}
