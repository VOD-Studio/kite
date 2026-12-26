import type { ReactiveController, ReactiveControllerHost } from "lit";
import {
  apply as applyMorph,
  clear as clearMorph,
  cubicBezier,
  type MorphGeo,
  type MorphParts,
  measure,
  frame as morphFrame,
  play as playMorph,
} from "./morph";
import { $, canAnimate, clamp } from "./util";

export type PanelMode = "bar" | "orb" | "open";
export type PanelView = "cover" | "lyrics";

/** 手指移动多少像素后判定为拖动(之前算点按)。 */
const dragSlop = 8;
/** 松手时横向速度超过它(px/ms)就翻到下一页,不看拖了多远。 */
const flingSpeed = 0.35;
/** 上拉展开 / 下拉收起:松手时甩动速度超过它(px/ms)就按方向完成,不看拖了多远。 */
const pullSpeed = 0.5;
/** 展开 / 收起的时长与缓动(见 morph.ts)。 */
const easeOut = "cubic-bezier(.2,.85,.25,1)";
const morphOpen = { duration: 460, ease: cubicBezier(0.2, 0.85, 0.25, 1) };
const morphClose = { duration: 420, ease: cubicBezier(0.2, 0.85, 0.25, 1) };

// 封面页 ↔ 歌词页的进度。注册成不继承的属性:只写在用到它的几个元素上,改动时不会让整棵歌词树重新计算样式。
// 浏览器不支持时退回普通变量,照样能用。同一页面加载两份本包时第二次注册会抛错,忽略即可。
try {
  globalThis.CSS?.registerProperty?.({ name: "--kite-pg", syntax: "<number>", inherits: false, initialValue: "0" });
} catch {
  // 已经注册过。
}

/** 面板与歌词视图之间的最小协作接口。 */
export interface PanelLyricsBridge {
  readonly hasLines: boolean;
  stopInertia(): void;
  startDrag(): void;
  drag(dy: number): void;
  endDrag(vy: number): void;
  tapLine(line: HTMLElement | null): boolean;
  resetManual(): void;
  layout(): void;
  scheduleLayout(): void;
}

/** 面板过渡控制器需要宿主提供的全部能力;不接触宿主的其它状态。 */
export interface PanelTransitionDeps {
  /** 宿主所在的 shadow root。 */
  root(): ParentNode;
  /** 当前是否有已加载曲目(无曲目时不允许展开或上拉)。 */
  hasTrack(): boolean;
  /** 歌词页播放控制当前是否隐藏。 */
  isIdle(): boolean;
  /** 显示播放控制并重置隐藏计时器(非歌词页或已收起时只负责清除 idle)。 */
  resetIdle(): void;
  /** 立即隐藏歌词页播放控制(拖动或点按歌词时调用)。 */
  hideControls(): void;
  /** 收起面板前关闭播放列表抽屉等浮层。 */
  onClose(): void;
  /** 歌词视图控制器。 */
  lyrics(): PanelLyricsBridge;
}

interface PullState {
  pointer: number;
  opening: boolean;
  startY: number;
  lastY: number;
  lastT: number;
  vy: number;
  p: number;
  geo: MorphGeo | null;
}

/**
 * PanelTransition 是 <kite-player> 的面板过渡与手势控制器:
 * 管理 mode / view / stageShown / immersive / mobile 状态,协调 morph.ts 展开、收起、
 * 中途折返与沉浸模式切换,处理手机上拉展开 / 下拉收起 / 封面与歌词横向滑动跟手手势,
 * 以及全屏展开时的页面滚动锁定。作为 Lit 控制器随宿主挂载 / 移除,卸载时停止全部动画、
 * 动画帧、计时器、窗口监听并释放滚动锁。
 */
export class PanelTransition implements ReactiveController {
  private _mode: PanelMode = "bar";
  private _view: PanelView = "cover";
  private _stageShown = false;
  private _immersive = false;
  private _mobile = false;

  private connected = false;
  private dirty = false;
  private mq: MediaQueryList | null = null;
  private scrollLocked = false;

  /** 每次显示 / 收起 / 沉浸切换 / 卸载递增,过期的异步回调据此放弃。 */
  private stageToken = 0;
  private morphing: Animation[] = [];
  private morphRun: { from: number; to: number; duration: number; ease: (t: number) => number } | null = null;
  private morphParts: MorphParts | null = null;
  private holdRaf1 = 0;
  private holdRaf2 = 0;
  private collapseTimer = 0;
  private immersiveAnims: Animation[] = [];
  private snapRaf = 0;

  /**
   * 面板上的一次触摸手势:先按移动方向定轴,横向拖动翻页(封面 ↔ 歌词,跟手),
   * 在歌词上纵向拖动是手动滚歌词,没移动就是点按。
   */
  private gesture = {
    pointer: -1,
    x: 0,
    y: 0,
    axis: "" as "" | "x" | "y",
    onLyrics: false,
    from: 0,
    width: 1,
    pg: 0,
    vx: 0,
    vy: 0,
    lastX: 0,
    lastY: 0,
    lastT: 0,
  };
  /**
   * 上拉展开 / 下拉收起的跟手状态(手机):卡片顶边跟着手指,p 是形变进度(0 播放条,1 全屏)。
   * geo 在面板显示出来之后才有,在那之前的移动只记下位置。
   */
  private pull: PullState | null = null;
  /** 播放条上一次按下的位置,用来判断是不是在往上拉。 */
  private barPress = { pointer: -1, x: 0, y: 0 };
  private stopBarListeners: (() => void) | null = null;
  /** 拖动或点按已经处理过时,吞掉随后的 click,避免松手处的按钮再触发一次。 */
  private swallowClick = false;
  private swallowTimer = 0;

  constructor(
    private readonly host: ReactiveControllerHost,
    private readonly deps: PanelTransitionDeps,
  ) {
    host.addController(this);
  }

  get mode(): PanelMode {
    return this._mode;
  }

  get view(): PanelView {
    return this._view;
  }

  get stageShown(): boolean {
    return this._stageShown;
  }

  get immersive(): boolean {
    return this._immersive;
  }

  get mobile(): boolean {
    return this._mobile;
  }

  hostConnected(): void {
    if (this.connected) return;
    this.connected = true;
    if (typeof matchMedia !== "undefined") {
      this.mq = matchMedia("(max-width: 767px)");
      const mobile = this.mq.matches;
      if (this._mobile !== mobile) {
        this._mobile = mobile;
        this.host.requestUpdate();
      }
      this.mq.addEventListener("change", this.onMediaChange);
    }
    // 面板展开着被移走又放回:恢复移动端滚动锁并重新量一次封面缩放比例。
    if (this._stageShown) {
      if (this._mobile) this.lockScroll();
      this.dirty = false;
      this.host.requestUpdate();
      void this.host.updateComplete.then(() => {
        if (this.connected && this._stageShown) this.measureCover();
      });
    } else if (this.dirty) {
      // 卸载期间清理了半途的上拉或收起态:重连后同步一次模板。
      this.dirty = false;
      this.host.requestUpdate();
    }
  }

  hostDisconnected(): void {
    this.connected = false;
    this.stageToken++;
    this.mq?.removeEventListener("change", this.onMediaChange);
    this.mq = null;
    this.stopBarListeners?.();
    this.stopBarListeners = null;
    this.barPress.pointer = -1;
    this.clearCollapseTimer();
    this.clearSwallow();
    this.cancelMorph();
    clearMorph(this.morphParts);
    this.cancelImmersive();
    this.abortPaging();

    const activePull = this.pull;
    this.pull = null;
    if (activePull) {
      this.deps.root().querySelector(".stage")?.classList.remove("morph");
      if (activePull.opening) {
        this._mode = "bar";
        this._stageShown = false;
        this._immersive = false;
        this.dirty = true;
        this.deps.lyrics().resetManual();
      }
    } else if (this._stageShown && this._mode !== "open") {
      // 正在收起动画中途被移除:直接落到已收起态,重连时不再悬在半空。
      this._stageShown = false;
      this._immersive = false;
      this.dirty = true;
      this.deps.lyrics().resetManual();
    }
    this.unlockScroll();
  }

  /** setMode 在 bar 与 orb 之间切换(初始形态、滚屏自动收起、点圆盘展开回条)。 */
  setMode(mode: "bar" | "orb"): void {
    if (this._mode === mode) return;
    this._mode = mode;
    this.host.requestUpdate();
  }

  /** setView 切换封面页与歌词页。 */
  setView(view: PanelView): void {
    if (this._view === view) return;
    this._view = view;
    this.host.requestUpdate();
    this.deps.lyrics().resetManual();
    this.deps.resetIdle();
    this.deps.lyrics().scheduleLayout();
  }

  /** open 展开播放器;view 可指定打开封面还是歌词。收起到一半时再点,从当前位置展开回来。 */
  async open(view?: PanelView): Promise<void> {
    if (view) this.setView(view);
    if (!this.connected || this._mode === "open" || !this.deps.hasTrack()) return;
    const from = this._stageShown ? this.currentP() : 0;
    const token = await this.showStage();
    if (!this.connected || token !== this.stageToken) return;
    const geo = this.measureMorph();
    if (geo && this.runMorph(geo, from, 1, morphOpen.duration * (1 - from), morphOpen.ease) && from === 0)
      this.holdFirstFrame(token);
    this.deps.resetIdle();
    this.q(".stage .close").focus({ preventScroll: true });
  }

  /** close 收起回播放条(沉浸模式也一样)。展开到一半时再点,从当前位置收回去。 */
  close(): void {
    if (this._mode !== "open") return;
    this.deps.onClose();
    const p = this.morphing.length ? this.currentP() : 1;
    this.collapseFrom(this.measureMorph(), p, morphClose.duration * p, morphClose.ease);
  }

  /**
   * setImmersive 进入 / 退出沉浸模式。两种布局差别太大,不做逐个元素的位移:先淡出内容,
   * 这一帧直接换布局(去掉过渡),再让容器在面板与整屏之间过渡、内容淡入。
   * 进入时整屏的可见区域从面板的位置长开;退出时面板从整屏大小缩回(背景是模糊色块,拉伸看不出来)。
   */
  async setImmersive(on: boolean, animate = false): Promise<void> {
    if (!this.connected || this._immersive === on || (on && this._mobile)) return;
    const stage = this.q(".stage");
    const fg = this.q(".fg");
    if (!animate || !this._stageShown || !canAnimate(stage)) {
      this._immersive = on;
      this.host.requestUpdate();
      this.deps.resetIdle();
      await this.host.updateComplete;
      if (this.connected) this.deps.lyrics().layout();
      return;
    }
    const token = ++this.stageToken;
    this.cancelMorph();
    this.cancelImmersive();
    const radius = parseFloat(getComputedStyle(stage).borderTopLeftRadius) || 0;
    const before = stage.getBoundingClientRect();
    const fadeOut = fg.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 120,
      easing: "ease-in",
      fill: "forwards",
    });
    this.immersiveAnims = [fadeOut];
    await fadeOut.finished.catch(() => undefined);
    if (!this.connected || token !== this.stageToken) return;
    stage.classList.add("snap");
    this._immersive = on;
    this.host.requestUpdate();
    this.deps.resetIdle();
    await this.host.updateComplete;
    if (!this.connected || token !== this.stageToken) {
      stage.classList.remove("snap");
      return;
    }
    this.deps.lyrics().layout();
    const after = stage.getBoundingClientRect();
    this.snapRaf = requestAnimationFrame(() => {
      this.snapRaf = 0;
      stage.classList.remove("snap");
    });
    for (const a of fg.getAnimations()) a.cancel();
    const anims: Animation[] = [];
    if (on) {
      anims.push(
        stage.animate(
          [{ clipPath: insetFrom(before, after, radius) }, { clipPath: "inset(0px 0px 0px 0px round 0px)" }],
          { duration: 420, easing: easeOut },
        ),
      );
    } else {
      const endRadius = parseFloat(getComputedStyle(stage).borderTopLeftRadius) || 0;
      anims.push(
        stage.animate(
          [
            {
              transformOrigin: "0 0",
              transform: `translate(${before.left - after.left}px, ${before.top - after.top}px) scale(${before.width / after.width}, ${before.height / after.height})`,
              borderRadius: "0px",
            },
            { transformOrigin: "0 0", transform: "none", borderRadius: `${endRadius}px` },
          ],
          { duration: 360, easing: easeOut },
        ),
      );
    }
    anims.push(
      fg.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: on ? 260 : 220,
        delay: on ? 120 : 160,
        easing: "ease-out",
        fill: "backwards",
      }),
    );
    this.immersiveAnims = anims;
  }

  // ---- 手势入口(绑定在宿主的 .bar 与 .stage 上) ----

  /** 播放条上按下:记下位置;往上拉超过判定距离才开始跟手展开,横向或往下就不管。 */
  onBarDown = (e: PointerEvent): void => {
    if (
      e.pointerType === "mouse" ||
      !this._mobile ||
      this._mode === "open" ||
      !this.deps.hasTrack() ||
      this.pull ||
      this.stopBarListeners
    )
      return;
    this.barPress = { pointer: e.pointerId, x: e.clientX, y: e.clientY };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== this.barPress.pointer) return;
      const dx = ev.clientX - this.barPress.x;
      const dy = ev.clientY - this.barPress.y;
      if (this.pull) {
        this.movePull(ev);
        return;
      }
      if (Math.hypot(dx, dy) < dragSlop) return;
      if (dy < 0 && Math.abs(dy) > Math.abs(dx)) {
        this.swallow();
        void this.startPull(ev, true);
      } else stop();
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== this.barPress.pointer) return;
      stop();
      if (this.pull) this.endPull(ev.type === "pointercancel", ev.timeStamp);
    };
    const stop = () => {
      this.barPress.pointer = -1;
      this.stopBarListeners = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    this.stopBarListeners = stop;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  /**
   * 面板上的手势只处理触摸与触控笔。鼠标(桌面)用圆点、点封面切页,用滚轮滚歌词,
   * 鼠标一动播放控制就回来。
   */
  onStageDown = (e: PointerEvent): void => {
    this.swallowClick = false;
    const target = e.target as HTMLElement;
    if (e.pointerType === "mouse" || target.closest(".ctl")) this.deps.resetIdle();
    if (
      e.pointerType === "mouse" ||
      this.gesture.pointer !== -1 ||
      this.pull ||
      target.closest(".ctl, .seek, .lyr-trans")
    )
      return;
    const onLyrics = !!target.closest(".lyrics") && (this._view === "lyrics" || this._immersive);
    // 正在惯性滑行的歌词被按住就停下。
    if (onLyrics) this.deps.lyrics().stopInertia();
    this.gesture = {
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      axis: "",
      onLyrics,
      from: this._view === "lyrics" ? 1 : 0,
      width: this.q(".stage").clientWidth || 1,
      pg: 0,
      vx: 0,
      vy: 0,
      lastX: e.clientX,
      lastY: e.clientY,
      lastT: e.timeStamp,
    };
  };

  onStageMove = (e: PointerEvent): void => {
    if (e.pointerType === "mouse") {
      this.deps.resetIdle();
      return;
    }
    if (this.pull) {
      this.movePull(e);
      return;
    }
    const g = this.gesture;
    if (e.pointerId !== g.pointer) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (!g.axis) {
      if (Math.hypot(dx, dy) < dragSlop) return;
      g.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      const stage = this.q(".stage");
      // 往下拉收起(手机):封面页任何位置,歌词页只在顶栏和歌名上(歌词区的纵向拖动是滚歌词)。
      const onTop = !!(e.target as HTMLElement).closest(".top, .head");
      if (
        g.axis === "y" &&
        dy > 0 &&
        this._mobile &&
        !this._immersive &&
        (!g.onLyrics || onTop) &&
        (this._view === "cover" || onTop)
      ) {
        g.pointer = -1;
        this.capture(stage, e.pointerId);
        this.swallow();
        void this.startPull(e, false);
        return;
      }
      // 沉浸模式没有分页;纵向只在歌词上有意义。
      if ((g.axis === "x" && this._immersive) || (g.axis === "y" && !(g.onLyrics && this.deps.lyrics().hasLines))) {
        g.pointer = -1;
        return;
      }
      this.capture(stage, e.pointerId);
      if (g.axis === "x") {
        stage.classList.add("paging");
      } else {
        this.deps.lyrics().startDrag();
        this.deps.hideControls();
      }
    }
    const dt = e.timeStamp - g.lastT;
    if (dt > 0) {
      g.vx = 0.7 * ((e.clientX - g.lastX) / dt) + 0.3 * g.vx;
      g.vy = 0.7 * ((e.clientY - g.lastY) / dt) + 0.3 * g.vy;
    }
    g.lastX = e.clientX;
    g.lastY = e.clientY;
    g.lastT = e.timeStamp;
    if (g.axis === "x") {
      // 封面与歌词之间的进度跟着手指走(0 封面,1 歌词),CSS 用 --kite-pg 插值页面、封面与控制区。
      g.pg = clamp(g.from - dx / g.width, 0, 1);
      for (const el of this.pagingParts()) el.style.setProperty("--kite-pg", String(g.pg));
    } else {
      this.deps.lyrics().drag(dy);
    }
  };

  onStageUp = (e: PointerEvent): void => {
    if (e.pointerType === "mouse") return;
    if (this.pull && e.pointerId === this.pull.pointer) {
      this.endPull(false, e.timeStamp);
      return;
    }
    const g = this.gesture;
    if (e.pointerId !== g.pointer) return;
    g.pointer = -1;
    // 松手前停顿过就不算甩动。
    const recent = e.timeStamp - g.lastT < 100;
    if (g.axis === "x") {
      // 甩得够快就按方向翻页,否则看过没过一半。
      const fling = recent ? g.vx : 0;
      this.endPaging(fling < -flingSpeed ? "lyrics" : fling > flingSpeed ? "cover" : g.pg > 0.5 ? "lyrics" : "cover");
      this.swallow();
    } else if (g.axis === "y") {
      this.deps.lyrics().endDrag(recent ? g.vy : 0);
      this.swallow();
    } else if (g.onLyrics && this._view === "lyrics" && !this._immersive) {
      // 手机上点歌词切换播放控制的显示(参考网易云);滚动中点焦点句(▶ 时间旁那句)就跳过去。
      const line = (e.target as HTMLElement).closest<HTMLElement>(".line");
      if (!this.deps.lyrics().tapLine(line)) {
        if (this.deps.isIdle()) this.deps.resetIdle();
        else this.deps.hideControls();
      }
      this.swallow();
    }
  };

  onStageCancel = (e: PointerEvent): void => {
    if (this.pull && e.pointerId === this.pull.pointer) {
      this.endPull(true, e.timeStamp);
      return;
    }
    const g = this.gesture;
    if (e.pointerId !== g.pointer) return;
    g.pointer = -1;
    if (g.axis === "x") this.endPaging(this._view);
    else if (g.axis === "y") this.deps.lyrics().endDrag(0);
  };

  onClickCapture = (e: Event): void => {
    if (!this.swallowClick) return;
    this.swallowClick = false;
    e.stopPropagation();
    e.preventDefault();
  };

  // ---- 展开 / 收起形变 ----

  /** showStage 把面板放进页面(还没有动画),每次展开或开始上拉时调用。 */
  private async showStage(): Promise<number> {
    const token = ++this.stageToken;
    this.clearCollapseTimer();
    this.cancelMorph();
    this.cancelImmersive();
    this._mode = "open";
    this._stageShown = true;
    this.host.requestUpdate();
    this.lockScroll();
    await this.host.updateComplete;
    if (!this.connected || token !== this.stageToken) return token;
    this.measureCover();
    this.deps.lyrics().scheduleLayout();
    return token;
  }

  /** hideStage 收起动画结束后把面板移出页面。 */
  private hideStage(): void {
    this.clearCollapseTimer();
    this.cancelMorph();
    clearMorph(this.morphParts);
    this.cancelImmersive();
    this.deps.lyrics().resetManual();
    this._immersive = false;
    this._stageShown = false;
    this.host.requestUpdate();
    this.unlockScroll();
  }

  /** collapseFrom 从进度 p 缩成播放条:面板各部分落位后,才换回真实播放条。 */
  private collapseFrom(geo: MorphGeo | null, p: number, duration: number, ease: (t: number) => number): void {
    const token = ++this.stageToken;
    this.clearCollapseTimer();
    this.cancelImmersive();
    this._mode = "bar";
    this.host.requestUpdate();
    this.deps.resetIdle();
    const finish = () => {
      if (this.connected && token === this.stageToken) this.hideStage();
    };
    const anim = geo ? this.runMorph(geo, p, 0, Math.max(120, duration), ease) : null;
    if (!anim) {
      finish();
      return;
    }
    anim.finished.then(finish, finish);
    // 环境不派发 finished 时也要收起。
    this.collapseTimer = window.setTimeout(finish, Math.max(120, duration) + 80);
  }

  /** measureMorph 去掉形变留下的样式后,量出面板到位时各部分的位置。 */
  private measureMorph(): MorphGeo | null {
    this.cancelMorph();
    clearMorph(this.morphParts);
    const immersive = this._immersive;
    const lyricsView = this._view === "lyrics" && !immersive;
    const badge = this.q(".badge");
    const late: [number, number] = [0.62, 0.33];
    const parts: MorphParts = {
      stage: this.q(".stage"),
      glass: this.q(".stage-glass"),
      ambient: this.q(".stage-amb"),
      bar: this.q(".bar"),
      ring: this.q(".mini .disc"),
      shadow: this.q(".stage-shadow"),
      panelShadow: this.q(".panel-shadow"),
      barShadow: this.q(".bar-shadow"),
      cover: this.q(".cover"),
      coverFinish: this.q(".cover-finish"),
      badge: badge.hasAttribute("data-show") && !lyricsView ? badge : null,
      miniText: this.q<HTMLElement>(".mini .bar-text"),
      miniCtl: this.q<HTMLElement>(".mini .bar-ctl"),
      top: this.q(".top"),
      below: lyricsView
        ? []
        : [
            { el: this.q(".meta"), fade: [0.55, 0.35] },
            { el: this.q(".ctl"), fade: late },
          ],
      beside: lyricsView ? { el: this.q(".head"), fade: [0.3, 0.4] } : null,
      rest: lyricsView
        ? [
            { el: this.q(".lyrics"), fade: [0.55, 0.35] },
            { el: this.q(".lyr-trans"), fade: late },
            { el: this.q(".ctl"), fade: late },
          ]
        : immersive
          ? [{ el: this.q(".lyrics"), fade: [0.55, 0.35] }]
          : [],
    };
    this.morphParts = parts;
    // 唱片转到哪了:封面从唱片长出来时从这个角度转正。
    const spin = this.q(".bar .disc-img").getAnimations?.()[0];
    const turned = ((Number(spin?.currentTime ?? 0) % 9000) / 9000) * 360;
    return measure(parts, {
      disc: this.q(".bar .disc"),
      barText: this.q(".bar .bar-text"),
      barCtl: this.q(".bar .bar-ctl"),
      discAngle: turned > 180 ? turned - 360 : turned,
      midRadius: this._mobile ? 18 : 28,
      anchor: immersive ? "cover" : "card",
    });
  }

  /** runMorph 从进度 from 动到 to。返回卡片的动画,不能做动画时返回 null。 */
  private runMorph(
    geo: MorphGeo,
    from: number,
    to: number,
    duration: number,
    ease: (t: number) => number,
  ): Animation | null {
    this.cancelMorph();
    clearMorph(geo.parts);
    if (!canAnimate(geo.parts.stage)) return null;
    this.morphing = playMorph(geo, from, to, Math.max(1, duration), ease);
    this.morphRun = { from, to, duration: Math.max(1, duration), ease };
    return this.morphing[0] ?? null;
  }

  /** currentP 正在播放的形变走到哪了(0 播放条,1 面板)。 */
  private currentP(): number {
    const run = this.morphRun;
    const anim = this.morphing[0];
    if (!run || !anim) return this._mode === "open" ? 1 : 0;
    const t = clamp(Number(anim.currentTime ?? 0) / run.duration, 0, 1);
    return run.from + (run.to - run.from) * run.ease(t);
  }

  /**
   * holdFirstFrame:面板第一次显示的那一帧要排版、绘制整块内容,可能很慢;先停在起点,
   * 等这一帧画完再开始,否则动画时间在这一帧里就过去了大半,看起来是直接跳到展开。
   */
  private holdFirstFrame(token: number): void {
    this.cancelHoldRaf();
    const anims = this.morphing;
    for (const a of anims) a.pause();
    this.holdRaf1 = requestAnimationFrame(() => {
      this.holdRaf1 = 0;
      if (!this.connected || token !== this.stageToken) return;
      this.holdRaf2 = requestAnimationFrame(() => {
        this.holdRaf2 = 0;
        if (!this.connected || token !== this.stageToken) return;
        for (const a of anims) if (a.playState === "paused") a.play();
      });
    });
  }

  private cancelHoldRaf(): void {
    if (this.holdRaf1) {
      cancelAnimationFrame(this.holdRaf1);
      this.holdRaf1 = 0;
    }
    if (this.holdRaf2) {
      cancelAnimationFrame(this.holdRaf2);
      this.holdRaf2 = 0;
    }
  }

  private cancelMorph(): void {
    this.cancelHoldRaf();
    for (const a of this.morphing) a.cancel();
    this.morphing = [];
    this.morphRun = null;
  }

  private cancelImmersive(): void {
    if (this.snapRaf) {
      cancelAnimationFrame(this.snapRaf);
      this.snapRaf = 0;
    }
    this.deps.root().querySelector(".stage")?.classList.remove("snap");
    for (const a of this.immersiveAnims) a.cancel();
    this.immersiveAnims = [];
  }

  private clearCollapseTimer(): void {
    if (!this.collapseTimer) return;
    clearTimeout(this.collapseTimer);
    this.collapseTimer = 0;
  }

  /** measureCover 算出歌词页小封面与大封面的比例,封面在两页之间只用 transform 缩放。 */
  private measureCover(): void {
    const root = this.deps.root();
    const cover = root.querySelector<HTMLElement>(".cover");
    const stage = root.querySelector<HTMLElement>(".stage");
    if (!cover || !stage || !cover.offsetWidth) return;
    const small = parseFloat(getComputedStyle(stage).getPropertyValue("--ss")) || 48;
    const k = String(Math.round((small / cover.offsetWidth) * 10000) / 10000);
    if (cover.style.getPropertyValue("--kite-ck") !== k) {
      cover.style.setProperty("--kite-ck", k);
      root.querySelector<HTMLElement>(".badge")?.style.setProperty("--kite-ck", k);
    }
  }

  // ---- 上拉展开 / 下拉收起(手机,跟手) ----

  /** startPull 开始跟手:展开时先把面板放进页面(从播放条大小开始),收起时面板已经在。 */
  private async startPull(e: PointerEvent, opening: boolean): Promise<void> {
    this.pull = {
      pointer: e.pointerId,
      opening,
      startY: e.clientY,
      lastY: e.clientY,
      lastT: e.timeStamp,
      vy: 0,
      p: opening ? 0 : 1,
      geo: null,
    };
    const token = opening ? await this.showStage() : this.stageToken;
    if (!this.connected || !this.pull || token !== this.stageToken) return;
    this.pull.geo = this.measureMorph();
    this.q(".stage").classList.add("morph");
    this.updatePull();
  }

  private movePull(e: PointerEvent): void {
    const pl = this.pull;
    if (!pl || e.pointerId !== pl.pointer) return;
    const dt = e.timeStamp - pl.lastT;
    if (dt > 0) pl.vy = 0.7 * ((e.clientY - pl.lastY) / dt) + 0.3 * pl.vy;
    pl.lastY = e.clientY;
    pl.lastT = e.timeStamp;
    this.updatePull();
  }

  /** updatePull 卡片顶边跟着手指:进度 = 顶边移动的距离 ÷ 播放条到面板顶边的距离。 */
  private updatePull(): void {
    const pl = this.pull;
    if (!pl?.geo) return;
    const travel = pl.geo.bar.top - pl.geo.box.top || 1;
    const moved = (pl.lastY - pl.startY) / travel;
    pl.p = clamp(pl.opening ? -moved : 1 - moved, 0, 1);
    applyMorph(morphFrame(pl.geo, pl.p));
  }

  /** endPull 松手:拖过判定距离或甩得够快就完成,否则回到原来的样子;剩下的路程按比例缩短时长。 */
  private endPull(cancelled = false, timeStamp = performance.now()): void {
    const pl = this.pull;
    this.pull = null;
    if (!pl) return;
    this.q(".stage").classList.remove("morph");
    const fling = timeStamp - pl.lastT < 100 ? pl.vy : 0;
    const toOpen = cancelled
      ? !pl.opening
      : pl.opening
        ? pl.p > 1 / 3 || fling < -pullSpeed
        : !(pl.p < 0.75 || fling > pullSpeed);
    if (!pl.geo) {
      if (!toOpen) this.hideStage();
      return;
    }
    if (toOpen) {
      this._mode = "open";
      this.host.requestUpdate();
      if (!this.runMorph(pl.geo, pl.p, 1, Math.max(160, (pl.opening ? 460 : 300) * (1 - pl.p)), morphOpen.ease))
        clearMorph(pl.geo.parts);
      this.deps.resetIdle();
    } else {
      this.collapseFrom(
        pl.geo,
        pl.p,
        Math.max(160, (pl.opening ? 300 : morphClose.duration) * pl.p),
        pl.opening ? morphOpen.ease : morphClose.ease,
      );
    }
  }

  // ---- 辅助 ----

  private capture(el: HTMLElement, pointer: number): void {
    try {
      el.setPointerCapture(pointer);
    } catch {
      // 指针已经结束时拿不到捕获,照常处理。
    }
  }

  /** 手势已经处理过这次按下:吞掉随后的 click(触摸的 click 可能晚于 pointerup 一个任务才到)。 */
  private swallow(): void {
    this.swallowClick = true;
    clearTimeout(this.swallowTimer);
    this.swallowTimer = window.setTimeout(() => {
      this.swallowTimer = 0;
      this.swallowClick = false;
    }, 400);
  }

  private clearSwallow(): void {
    this.swallowClick = false;
    if (!this.swallowTimer) return;
    clearTimeout(this.swallowTimer);
    this.swallowTimer = 0;
  }

  /** pagingParts 随封面页 ↔ 歌词页进度变化的元素(--kite-pg 只写在它们上面)。 */
  private pagingParts(): HTMLElement[] {
    return [...this.deps.root().querySelectorAll<HTMLElement>(".page, .cover, .badge, .ctl, .extra")];
  }

  /** endPaging 松手:去掉跟手的 --kite-pg,交给 CSS 过渡滑到目标页。 */
  private endPaging(view: PanelView): void {
    this.q(".stage").classList.remove("paging");
    for (const el of this.pagingParts()) el.style.removeProperty("--kite-pg");
    this.setView(view);
  }

  private abortPaging(): void {
    if (this.gesture.axis === "x") {
      this.deps.root().querySelector(".stage")?.classList.remove("paging");
      for (const el of this.pagingParts()) el.style.removeProperty("--kite-pg");
    }
    this.gesture.pointer = -1;
    this.gesture.axis = "";
  }

  private onMediaChange = (): void => {
    const mobile = this.mq?.matches ?? false;
    if (this._mobile === mobile) return;
    this._mobile = mobile;
    this.host.requestUpdate();
    if (mobile && this._immersive) void this.setImmersive(false);
    if (this._stageShown) {
      if (mobile) this.lockScroll();
      else this.unlockScroll();
    }
    this.deps.lyrics().scheduleLayout();
  };

  private lockScroll(): void {
    if (!this._mobile || this.scrollLocked) return;
    this.scrollLocked = true;
    document.documentElement.style.overflow = "hidden";
  }

  private unlockScroll(): void {
    if (!this.scrollLocked) return;
    this.scrollLocked = false;
    document.documentElement.style.overflow = "";
  }

  private q<T extends Element = HTMLElement>(sel: string): T {
    return $<T>(this.deps.root(), sel);
  }
}

/** insetFrom 把 inner 矩形表示成相对 outer 的 clip-path inset(用于从迷你条长成面板)。 */
function insetFrom(inner: DOMRect, outer: DOMRect, radius: number): string {
  const t = inner.top - outer.top;
  const r = outer.right - inner.right;
  const b = outer.bottom - inner.bottom;
  const l = inner.left - outer.left;
  return `inset(${t}px ${r}px ${b}px ${l}px round ${radius}px)`;
}
