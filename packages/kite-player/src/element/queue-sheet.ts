import { html, nothing, type ReactiveController, type ReactiveControllerHost, type TemplateResult } from "lit";
import { classMap } from "lit/directives/class-map.js";
import { repeat } from "lit/directives/repeat.js";
import { styleMap } from "lit/directives/style-map.js";
import { formatTime } from "../core/lyrics";
import { modeLabels, type Player } from "../core/player";
import type { PlayerState, Playlist, Track } from "../core/types";
import { eq, icons } from "./icons";
import { cubicBezier } from "./morph";
import { artists, canPlay, unplayableMessage } from "./util";

/** tabs 滚动与指示条共用的缓动与时长:与 CSS 变量 --ease、.tabs .ind 的 transition 保持一致,两个动画才能锁定同步。 */
const tabsEase = cubicBezier(0.2, 0.85, 0.25, 1);
const tabsDur = 460;

/** 抽屉需要宿主提供的全部能力;抽屉不接触宿主的其它状态。 */
export interface QueueSheetDeps {
  /** 抽屉模板所在的 shadow root。 */
  root(): ParentNode;
  /** 当前的播放核心(宿主挂载后才有)。 */
  player(): Player;
  /** 宿主 playlists 属性列出的歌单 ID。 */
  playlistIds(): string[];
  toast(message: string): void;
  /** 切换播放模式,不显示提示气泡(抽屉里已经写着模式名)。 */
  cycleMode(): void;
  onClose(): void;
}

interface SheetState {
  open: boolean;
  /** 选中的标签:歌单 ID,或 "queue"(没有歌单来源的当前队列)。 */
  tab: string;
  /** 第一次打开后才渲染抽屉内容。 */
  ready: boolean;
  /** 选中 tab 指示条的实测位置与宽度(px,相对 .tabs)。 */
  indX: number;
  indW: number;
  status: "ready" | "loading" | "error";
  message: string;
  tracks: Track[];
  name: string;
}

/**
 * QueueSheet 是 <kite-player> 的播放列表抽屉:标签与歌曲的加载、选中指示条、标签条滚动。
 * 作为 Lit 控制器随宿主挂载 / 更新 / 移除,自己创建的观察器、监听与动画帧都由自己停止。
 */
export class QueueSheet implements ReactiveController {
  private ui: SheetState = {
    open: false,
    tab: "",
    ready: false,
    indX: 0,
    indW: 0,
    status: "ready",
    message: "",
    tracks: [],
    name: "",
  };
  /** 已取到的歌单,用于标签名和从抽屉切换队列。 */
  private playlists = new Map<string, Playlist>();
  private connected = false;
  /** 停止观察标签条尺寸;没有在观察时为空。 */
  private unwatch?: () => void;
  /** 进行中的标签条滚动动画帧;0 表示空闲。 */
  private anim = 0;
  /** 点击切换 tab 后、居中动画接手前的窗口里挂起瞬时对齐(pickTab 置位,slideTabs 解除)。 */
  private hold = false;

  constructor(
    private readonly host: ReactiveControllerHost,
    private readonly deps: QueueSheetDeps,
  ) {
    host.addController(this);
  }

  private get player(): Player {
    return this.deps.player();
  }

  get isOpen(): boolean {
    return this.ui.open;
  }

  hostConnected(): void {
    this.connected = true;
    // 打开着被移走又放回:重新渲染一次,hostUpdated 会恢复观察。
    if (this.ui.open) this.host.requestUpdate();
  }

  hostDisconnected(): void {
    this.connected = false;
    this.stop();
  }

  hostUpdated(): void {
    if (this.ui.open && this.ui.ready) this.sync();
  }

  /** reload 在宿主的歌单列表变化后重新取当前标签;抽屉没打开时不取。 */
  reload(): void {
    if (this.ui.open) void this.load();
  }

  /** open 打开抽屉并选中指定歌单;不指定时选中正在播放的歌单。没有任何可列的内容时不打开。 */
  async open(playlist?: string): Promise<void> {
    if (!this.player.state.current && !this.deps.playlistIds().length && !playlist) return;
    this.patch({
      open: true,
      tab: playlist ?? this.player.state.playlist?.id ?? this.deps.playlistIds()[0] ?? "queue",
    });
    await this.load();
    await this.host.updateComplete;
    this.deps.root().querySelector<HTMLElement>(".close-queue")?.focus({ preventScroll: true });
  }

  close = (): void => {
    if (!this.ui.open) return;
    this.patch({ open: false });
    this.deps.onClose();
  };

  private pickTab(id: string): void {
    // 只挂起瞬时对齐,不动 anim:进行中的动画句柄留给 slideTabs 取消,避免两个回调同时写 scrollLeft
    this.hold = true;
    this.patch({ tab: id });
    void this.load();
    void this.host.updateComplete.then(() => this.sync(true));
  }

  private tabIds(): string[] {
    const ids = this.deps.playlistIds();
    const cur = this.player.state.playlist?.id;
    if (cur && !ids.includes(cur)) ids.unshift(cur);
    if (!cur && this.player.state.queue.length) ids.unshift("queue");
    return ids;
  }

  /** load 取当前标签的歌曲:当前队列直接用,其它歌单向数据来源取。 */
  private async load(): Promise<void> {
    const ids = this.tabIds();
    const tab = ids.includes(this.ui.tab) ? this.ui.tab : (ids[0] ?? "queue");
    const s = this.player.state;
    this.prefetchTabNames(ids);
    if (tab === "queue" || tab === s.playlist?.id) {
      this.patch({
        tab,
        ready: true,
        status: "ready",
        tracks: s.queue,
        name: s.playlist?.name ?? "",
      });
      return;
    }
    this.patch({ tab, ready: true, status: "loading", name: "" });
    try {
      const pl = await this.player.loadPlaylist(tab);
      this.playlists.set(tab, pl);
      if (this.ui.tab !== tab) return;
      this.patch({ status: "ready", tracks: pl.tracks, name: pl.name });
    } catch (err) {
      if (this.ui.tab !== tab) return;
      this.patch({ status: "error", message: (err as Error).message || "歌单加载失败" });
    }
  }

  /** prefetchTabNames 取其它标签的歌单(播放核心会缓存),标签上显示歌单名而不是「歌单」。 */
  private prefetchTabNames(ids: string[]): void {
    for (const id of ids) {
      if (id === "queue" || id === this.player.state.playlist?.id || this.playlists.has(id)) continue;
      this.player.loadPlaylist(id).then(
        (pl) => {
          this.playlists.set(id, pl);
          this.host.requestUpdate();
        },
        () => {
          // 取不到时标签显示「歌单」,点开时再报错。
        },
      );
    }
  }

  private tabName(id: string): string {
    if (id === "queue") return "当前播放";
    const cur = this.player.state.playlist;
    if (id === cur?.id) return cur.name;
    return this.playlists.get(id)?.name ?? "歌单";
  }

  private pickRow(i: number): void {
    const t = this.ui.tracks[i];
    if (!t) return;
    if (!canPlay(t)) {
      this.deps.toast(unplayableMessage(t));
      return;
    }
    const s = this.player.state;
    if (s.current?.id === t.id) {
      void this.player.toggle();
      return;
    }
    if (this.ui.tab === "queue" || this.ui.tab === s.playlist?.id) {
      this.player.setQueue(s.queue, i, s.playlist, true);
    } else {
      const pl = this.playlists.get(this.ui.tab);
      this.player.setQueue(this.ui.tracks, i, pl ? { id: pl.id, name: pl.name } : null, true);
    }
  }

  /** render 返回抽屉模板,由宿主的 render() 嵌入。 */
  render(s: PlayerState): TemplateResult {
    const ui = this.ui;
    const ids = ui.ready ? this.tabIds() : [];
    return html`<div class="sheet" part="queue" role="dialog" aria-label="播放列表" @keydown=${this.onKey}>
      <div class="sheet-head">
        <div class="sheet-title"><span>播放列表</span><button class="ib close-queue" aria-label="关闭" @click=${this.close}>${icons.close}</button></div>
        <div class="tabs" role="tablist" ?hidden=${ui.ready && ids.length < 2}>
          <span
            class="ind"
            style=${styleMap(ui.ready && ui.indW > 0 ? { width: `${ui.indW}px`, transform: `translateX(${ui.indX}px)` } : {})}
          ></span
          >${ids.map((id) => html`<button role="tab" data-id=${id} aria-selected=${String(id === ui.tab)} @click=${() => this.pickTab(id)}>${this.tabName(id)}</button>`)}
        </div>
        <button class="moderow mode-row" title=${ui.name || nothing} @click=${() => this.deps.cycleMode()}>
          <span class="mode-icon">${icons[s.mode]}</span><span class="mode-label">${modeLabels[s.mode]}</span><span class="src">${ui.name ? `来自「${ui.name}」` : ""}</span>
        </button>
      </div>
      <div class="list" role="list">${this.renderRows(s)}</div>
    </div>`;
  }

  private renderRows(s: PlayerState): unknown {
    const ui = this.ui;
    if (!ui.ready) return nothing;
    if (ui.status === "loading") return html`<div class="empty">加载中…</div>`;
    if (ui.status === "error") return html`<div class="empty">${ui.message}</div>`;
    if (!ui.tracks.length) return html`<div class="empty">这里还没有歌</div>`;
    const cur = s.current?.id;
    return repeat(
      ui.tracks,
      (t, i) => `${i}:${t.id}`,
      (t, i) => {
        const isCur = t.id === cur;
        const tag = [
          t.trial ? html`<span class="rtag trial">仅试听</span>` : nothing,
          t.access === "vip"
            ? html`<span class="rtag vip">VIP</span>`
            : t.access === "paid"
              ? html`<span class="rtag paid">数字专辑</span>`
              : nothing,
        ];
        const sub = [artists(t), t.album.name].filter(Boolean).join(" · ");
        return html`<button class=${classMap({ row: true, locked: !canPlay(t), cur: isCur })} role="listitem" data-i=${i} @click=${() => this.pickRow(i)}>
          <span class="row-main"
            ><span class="row-title"><span class="ell">${t.title}</span>${isCur ? eq : nothing}</span><span class="row-sub">${tag}<span class="ell">${sub}</span></span></span
          >${canPlay(t) ? html`<span class="row-dur">${formatTime(t.durationMs / 1000)}</span>` : html`<span class="lock">${icons.lock}</span>`}
        </button>`;
      },
    );
  }

  /** sync 让指示条贴合选中的 tab,并把选中项滚进可视区(tab 多时横向滚动)。 */
  private sync(animate = false): void {
    if (!this.connected) return;
    const tabs = this.deps.root().querySelector<HTMLElement>(".tabs");
    if (!tabs || tabs.hidden) {
      this.stop();
      return;
    }
    this.watchTabs(tabs);
    const sel = tabs.querySelector<HTMLButtonElement>("button[aria-selected='true']");
    if (!sel) return;
    const x = sel.offsetLeft;
    const w = sel.offsetWidth;
    if (!w) return;
    if (x !== this.ui.indX || w !== this.ui.indW) this.patch({ indX: x, indW: w });
    const target = Math.max(x - (tabs.clientWidth - w) / 2, 0);
    if (animate) this.slideTabs(tabs, target);
    else if (this.anim === 0 && !this.hold && Math.abs(tabs.scrollLeft - target) > 1) tabs.scrollLeft = target;
  }

  /** watchTabs 观察标签条尺寸变化(旋转屏幕、抽屉重开)重新贴合;没有 ResizeObserver 的老内核降级监听窗口 resize。 */
  private watchTabs(tabs: HTMLElement): void {
    if (this.unwatch) return;
    if (typeof ResizeObserver === "undefined") {
      const onResize = () => this.sync();
      window.addEventListener("resize", onResize, { passive: true });
      this.unwatch = () => window.removeEventListener("resize", onResize);
      return;
    }
    const observer = new ResizeObserver(() => this.sync());
    observer.observe(tabs);
    this.unwatch = () => observer.disconnect();
  }

  /** stop 停掉标签条的观察与动画并清空句柄;下次 sync 会重新开始。 */
  private stop(): void {
    this.unwatch?.();
    this.unwatch = undefined;
    cancelAnimationFrame(this.anim);
    this.anim = 0;
    this.hold = false;
  }

  /**
   * slideTabs 平滑滚动标签条。容器滚动与指示条的 transform 用同一条 --ease 曲线与时长,
   * 两个动画逐帧同步,pill 相对选中按钮才不会因为缓动不同而漂移、甩动。
   */
  private slideTabs(tabs: HTMLElement, to: number): void {
    this.hold = false; // 滚动交给本次动画管理,解除 pickTab 挂起的瞬时对齐
    cancelAnimationFrame(this.anim);
    const from = tabs.scrollLeft;
    if (Math.abs(to - from) < 1 || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      tabs.scrollLeft = to;
      this.anim = 0;
      return;
    }
    const t0 = performance.now();
    const step = (now: number): void => {
      const p = Math.min(1, (now - t0) / tabsDur);
      tabs.scrollLeft = from + (to - from) * tabsEase(p);
      this.anim = p < 1 ? requestAnimationFrame(step) : 0;
    };
    this.anim = requestAnimationFrame(step);
  }

  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") this.close();
  };

  private patch(p: Partial<SheetState>): void {
    Object.assign(this.ui, p);
    this.host.requestUpdate();
  }
}
