import { html, nothing, type ReactiveController, type ReactiveControllerHost, type TemplateResult } from "lit";
import { guard } from "lit/directives/guard.js";
import { keyed } from "lit/directives/keyed.js";
import { formatTime, lineUnits, wordProgress } from "../core/lyrics";
import type { Player } from "../core/player";
import type { Lyrics, PlayerState, Track } from "../core/types";
import { eq, icons } from "./icons";
import { $, canAnimate, clamp, readFlag, writeFlag } from "./util";

/** 歌词行怎么移到新位置:瞬间、跟随(无错开)、换句的逐行波浪、以当前句为中心向两侧错开(翻译开关)。 */
export type LyricMotion = "instant" | "follow" | "wave" | "center";

/** 换句时每往下一行多晚 35ms 开始移动,形成逐行错开的波浪。 */
const lyricStagger = 35;
/** 手动拖动歌词后多久回到当前行。 */
const resumeDelay = 2500;
/** 歌词拖过首句 / 末句之后的跟手比例与最多能拖出去多远。 */
const rubberRatio = 0.35;
const rubberMax = 80;
/** 拖歌词松手后的惯性:速度按这个时间常数(ms)指数衰减,最多滑这么久。 */
const flingTau = 325;
const flingMax = 1200;

/** 歌词视图需要宿主提供的全部能力;不接触宿主的其它状态。 */
export interface LyricsViewDeps {
  /** 歌词模板所在的 shadow root。 */
  root(): ParentNode;
  /** 当前的播放核心(宿主挂载后才有)。 */
  player(): Player;
  /** 面板是否处于展开状态。 */
  isOpen(): boolean;
  /** 当前是否展示歌词(歌词页或沉浸模式)。 */
  isLyricsVisible(): boolean;
  /** 当前是否处于沉浸模式(决定锚点位置)。 */
  isImmersive(): boolean;
}

/**
 * LyricsView 是 <kite-player> 的歌词视图:歌词节点缓存、行高测量、当前句与焦点句高亮、
 * 逐字进度、滚轮 / 触摸拖动、越界橡皮筋阻力、惯性滑行、2.5s 自动回位与翻译开关波浪动画。
 * 作为 Lit 控制器随宿主挂载 / 更新 / 移除,自己创建的监听、计时器、动画帧与动画都由自己停止。
 */
export class LyricsView implements ReactiveController {
  private trans = readFlag("kite-player:trans", true);
  private targetTrans = this.trans;
  private transToken = 0;
  private transAnims: Animation[] = [];

  private lineEls: HTMLElement[] = [];
  private unitEls: HTMLElement[][] = [];
  private unitValues: number[] = [];
  private tops: number[] = [];
  private lastLine = -1;
  private manual = { active: false, offset: 0, startOffset: 0 };
  private hintLine = -1;

  private connected = false;
  private wasOpen = false;
  private needsLayout = false;
  private momentum = 0;
  private layoutRaf = 0;
  private resumeTimer = 0;

  private hasShown = false;
  private shownTrack: Track | null = null;
  private shownLyrics: Lyrics | null = null;
  private shownLyricsStatus: PlayerState["lyricsStatus"] = "idle";
  private shownIndex = -1;

  constructor(
    private readonly host: ReactiveControllerHost,
    private readonly deps: LyricsViewDeps,
  ) {
    host.addController(this);
  }

  private get player(): Player {
    return this.deps.player();
  }

  get showTrans(): boolean {
    return this.trans;
  }

  get hasLines(): boolean {
    return this.lineEls.length > 0;
  }

  hostConnected(): void {
    if (this.connected) return;
    this.connected = true;
    window.addEventListener("resize", this.onResize, { passive: true });
    // 打开着被移走又放回:重新渲染并量一次行高,把所有行放回当前句锚点。
    if (this.deps.isOpen()) {
      this.needsLayout = true;
      this.host.requestUpdate();
    }
  }

  hostDisconnected(): void {
    this.connected = false;
    this.wasOpen = false;
    window.removeEventListener("resize", this.onResize);
    this.cancelLayoutRaf();
    this.cancelTrans(false);
    this.endManual(false);
  }

  hostUpdated(): void {
    if (!this.connected) return;
    const s = this.player.state;
    const open = this.deps.isOpen();
    const opened = !this.wasOpen && open;
    this.wasOpen = open;
    const trackChanged = this.hasShown && s.current !== this.shownTrack;
    const lyricsChanged = !this.hasShown || s.lyrics !== this.shownLyrics || s.lyricsStatus !== this.shownLyricsStatus;
    const indexChanged = this.hasShown && s.lyricIndex !== this.shownIndex;
    this.hasShown = true;
    this.shownTrack = s.current;
    this.shownLyrics = s.lyrics;
    this.shownLyricsStatus = s.lyricsStatus;
    this.shownIndex = s.lyricIndex;

    if (trackChanged) {
      this.cancelTrans(true);
      this.lastLine = -1;
      this.endManual(false);
    }
    if (lyricsChanged) {
      this.needsLayout = false;
      this.rebuild();
    } else if (this.needsLayout || opened) {
      this.needsLayout = false;
      this.layout("instant");
    } else if (indexChanged) {
      this.position("wave");
    }
  }

  /** render 返回歌词区域模板,由宿主的 render() 嵌入。 */
  render(s: PlayerState): TemplateResult {
    const lyr = s.lyrics;
    const empty = !lyr || lyr.instrumental || lyr.lines.length === 0;
    return html`<div class="lyrics" part="lyrics" @wheel=${{ handleEvent: (e: WheelEvent) => this.onWheel(e), passive: false }}>
      <div class="lines" role="list" @click=${this.onLineClick}>${guard([lyr], () => renderLines(lyr))}</div>
      <div class="lyr-empty" ?hidden=${!empty}>${eq}<span class="lyr-empty-text">${empty ? emptyText(s) : ""}</span></div>
      <button class="seek" aria-label="跳到这一句" @click=${this.seekToHint}>${icons.play}<span></span></button>
    </div>`;
  }

  /** scheduleLayout 在下一帧重新量行高并排布(用于面板刚展开、切页、设备宽度变化)。 */
  scheduleLayout(): void {
    if (!this.connected) return;
    this.cancelLayoutRaf();
    this.layoutRaf = requestAnimationFrame(() => {
      this.layoutRaf = 0;
      if (this.connected) this.layout();
    });
  }

  /** layout 量出每行的高度,算好每行的位置。面板隐藏时量不到,打开后再算。 */
  layout(motion: LyricMotion = "instant"): void {
    if (!this.connected || !this.lineEls.length || !this.deps.isOpen()) return;
    let top = 0;
    this.tops = this.lineEls.map((el) => {
      const t = top;
      top += el.offsetHeight + 14;
      return t;
    });
    if (this.manual.active) {
      const [lo, hi] = this.manualBounds();
      this.manual.offset = clamp(this.manual.offset, lo, hi);
    }
    this.position(motion);
  }

  /** onTime 按当前播放时间推进逐字高亮进度。 */
  onTime(t: number): void {
    if (!this.connected || !this.deps.isOpen() || !this.deps.isLyricsVisible()) return;
    const s = this.player.state;
    const line = s.lyrics?.lines[s.lyricIndex];
    const units = this.unitEls[s.lyricIndex];
    if (!line || !units) return;
    const p = wordProgress(line, t * 1000);
    units.forEach((u, k) => {
      const v = Math.round((p[k] ?? 0) * 100) / 100;
      if (this.unitValues[k] === v) return;
      this.unitValues[k] = v;
      u.style.setProperty("--p", String(v));
    });
  }

  /** stopInertia 正在惯性滑行的歌词被按住时立即停下。 */
  stopInertia(): void {
    if (!this.momentum) return;
    cancelAnimationFrame(this.momentum);
    this.momentum = 0;
  }

  /** startDrag 开始纵向触摸拖动歌词。 */
  startDrag(): void {
    this.stopInertia();
    this.beginManual();
    this.manual.startOffset = this.manual.offset;
  }

  /** drag 触摸拖动过程:首句到末句都能停在锚点;再往外拖有阻力,最多拖出去 80px。 */
  drag(dy: number): void {
    this.manual.offset = this.rubber(this.manual.startOffset + dy);
    this.position("instant");
  }

  /** endDrag 触摸松手或取消:越界回弹,否则按速度惯性滑行并在停下后 2.5s 自动回位。 */
  endDrag(vy: number): void {
    this.fling(vy);
  }

  /** tapLine 触摸点到手动滚动中的焦点句时跳到那一句并返回 true,否则返回 false(交给宿主切控制显隐)。 */
  tapLine(line: HTMLElement | null): boolean {
    if (!this.manual.active || !line || Number(line.dataset.i) !== this.hintLine) return false;
    this.seekToHint();
    return true;
  }

  /** resetManual 立刻退出手动滚动,不播放回位动画(切页、收起面板时用)。 */
  resetManual(): void {
    this.endManual(false);
  }

  /**
   * toggleTrans 显示 / 隐藏翻译(参考网易云):隐藏时译文先淡出,各行再收拢;显示时各行先让位,译文随后淡入。
   * 行的移动以当前句为中心向两侧逐行错开,当前句停在锚点不动。
   */
  toggleTrans = async (): Promise<void> => {
    const token = ++this.transToken;
    this.stopTransAnims();
    const next = !this.targetTrans;
    this.targetTrans = next;
    writeFlag("kite-player:trans", next);
    const lyricsEl = this.deps.root().querySelector<HTMLElement>(".lyrics");
    const animate = this.deps.isOpen() && this.lineEls.length > 0 && !!lyricsEl && canAnimate(lyricsEl);
    const trs = animate ? [...this.deps.root().querySelectorAll<HTMLElement>(".lines .tr")] : [];
    if (!next && trs.length) {
      const anims = trs.map((tr) =>
        tr.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: "ease-in", fill: "forwards" }),
      );
      this.transAnims = anims;
      await Promise.all(anims.map((a) => a.finished)).catch(() => undefined);
      if (!this.connected || token !== this.transToken) return;
    }
    this.trans = next;
    this.host.requestUpdate();
    await this.host.updateComplete;
    if (!this.connected || token !== this.transToken) return;
    this.stopTransAnims();
    for (const tr of trs) for (const a of tr.getAnimations()) a.cancel();
    this.layout(animate ? "center" : "instant");
    if (next && trs.length) {
      this.transAnims = trs.map((tr) =>
        tr.animate(
          [
            { opacity: 0, translate: "0 -4px" },
            { opacity: 1, translate: "0 0" },
          ],
          { duration: 240, delay: 120, easing: "ease-out", fill: "backwards" },
        ),
      );
    }
  };

  private rebuild(): void {
    this.cancelLayoutRaf();
    const root = this.deps.root();
    this.lineEls = [...root.querySelectorAll<HTMLElement>(".lines .line")];
    this.unitEls = this.lineEls.map((el) => [...el.querySelectorAll<HTMLElement>(".u")]);
    this.unitValues = [];
    this.tops = [];
    this.lastLine = -1;
    this.layout("instant");
  }

  /**
   * position 把当前行(手动滚动时加上偏移)移到锚点。motion 决定怎么过去:
   * wave 是换句,锚点以下每行晚 35ms 出发,行距先拉开再合拢(参考网易云);center 是翻译开关,
   * 以当前句为中心向两侧每行错开 25ms;follow 是跟随(滚轮、回弹),没有错开;instant 是跟手。
   */
  private position(motion: LyricMotion = "wave", ms = 0): void {
    if (!this.connected || !this.lineEls.length || !this.tops.length) return;
    const { lyricIndex } = this.player.state;
    const cur = Math.max(lyricIndex, 0);
    // 锚点按面板高度算,不按歌词区:播放控制隐藏时歌词区变高,当前行不能跟着跳。
    const root = this.deps.root();
    const anchor = this.deps.isImmersive()
      ? $(root, ".lyrics").clientHeight * 0.36
      : $(root, ".stage").clientHeight * 0.16;
    const base = anchor - (this.tops[cur] ?? 0) + this.manual.offset;
    const forward = cur >= this.lastLine;
    this.lineEls.forEach((el, i) => {
      let duration = "";
      let delay = 0;
      if (motion === "instant") duration = "0ms";
      else if (motion === "follow") duration = `${ms}ms`;
      else if (motion === "center") {
        duration = "420ms";
        delay = Math.min(Math.abs(i - cur), 12) * 25;
      } else if (!this.manual.active) {
        const steps = forward ? i - cur + 1 : cur - i + 1;
        delay = Math.min(Math.max(steps, 0), 12) * lyricStagger;
      }
      el.style.transitionDuration = duration;
      el.style.transitionDelay = `${delay}ms`;
      el.style.transform = `translateY(${(this.tops[i] ?? 0) + base}px)`;
      el.classList.toggle("cur", i === lyricIndex);
      el.classList.toggle("far", Math.abs(i - cur) >= 3);
    });
    if (lyricIndex !== this.lastLine) {
      this.unitValues = [];
      this.unitEls[this.lastLine]?.forEach((u) => {
        u.style.removeProperty("--p");
      });
    }
    this.lastLine = cur;
    if (this.manual.active) this.updateHint(base, anchor);
  }

  /** manualBounds 手动滚动偏移的范围:首句最多到锚点(上限),末句最多到锚点(下限)。 */
  private manualBounds(): [number, number] {
    const cur = Math.max(this.player.state.lyricIndex, 0);
    const at = this.tops[cur] ?? 0;
    return [at - (this.tops[this.tops.length - 1] ?? 0), at];
  }

  /** rubber 越过首句 / 末句的部分只按 0.35 跟手,最多拖出去 80px。 */
  private rubber(offset: number): number {
    const [lo, hi] = this.manualBounds();
    if (offset > hi) return hi + Math.min(rubberMax, (offset - hi) * rubberRatio);
    if (offset < lo) return lo - Math.min(rubberMax, (lo - offset) * rubberRatio);
    return offset;
  }

  /**
   * fling 拖歌词松手:越界了就回弹;否则按松手速度惯性滑行(指数减速,最长 1.2s),碰到首句或末句停住回弹。
   * 停下后再等 2.5s 滚回当前句。
   */
  private fling(v: number): void {
    this.stopInertia();
    if (!this.connected) return;
    const [lo, hi] = this.manualBounds();
    if (this.manual.offset > hi || this.manual.offset < lo) {
      this.manual.offset = clamp(this.manual.offset, lo, hi);
      this.position("follow", 360);
      this.scheduleResume();
      return;
    }
    const lyricsEl = this.deps.root().querySelector<HTMLElement>(".lyrics");
    if (Math.abs(v) < 0.05 || !lyricsEl || !canAnimate(lyricsEl)) {
      this.scheduleResume();
      return;
    }
    const start = performance.now();
    let last = start;
    let vel = v;
    const step = (now: number) => {
      this.momentum = 0;
      if (!this.connected || !this.manual.active) return;
      const dt = Math.min(32, now - last);
      last = now;
      vel *= Math.exp(-dt / flingTau);
      const [min, max] = this.manualBounds();
      const next = this.manual.offset + vel * dt;
      if (next > max || next < min) {
        this.manual.offset = clamp(next, min, max);
        this.position("follow", 360);
        this.scheduleResume();
        return;
      }
      this.manual.offset = next;
      this.position("instant");
      if (Math.abs(vel) < 0.02 || now - start > flingMax) {
        this.scheduleResume();
        return;
      }
      this.momentum = requestAnimationFrame(step);
    };
    this.momentum = requestAnimationFrame(step);
  }

  /** 滚轮滚歌词:每一格 120ms 平滑过渡,首句和末句停在锚点(滚轮没有回弹,直接停住)。 */
  private onWheel(e: WheelEvent): void {
    if (!this.lineEls.length) return;
    e.preventDefault();
    this.stopInertia();
    this.beginManual();
    const [lo, hi] = this.manualBounds();
    this.manual.offset = clamp(this.manual.offset - e.deltaY, lo, hi);
    this.position("follow", 120);
    this.scheduleResume();
  }

  /** 点歌词跳到那一句:鼠标点击与键盘。触摸的点按在宿主 onStageUp 里切换播放控制,不会走到这里。 */
  private onLineClick = (e: Event): void => {
    const line = (e.target as HTMLElement).closest<HTMLElement>(".line");
    if (!line) return;
    const l = this.player.state.lyrics?.lines[Number(line.dataset.i)];
    if (!l) return;
    this.endManual(true);
    this.player.seek(l.time / 1000);
    void this.player.play();
  };

  private beginManual(): void {
    if (this.manual.active) return;
    this.manual.active = true;
    $(this.deps.root(), ".lyrics").classList.add("manual");
  }

  private scheduleResume(): void {
    this.clearResume();
    if (!this.connected) return;
    this.resumeTimer = window.setTimeout(() => {
      this.resumeTimer = 0;
      if (this.connected) this.endManual(true);
    }, resumeDelay);
  }

  private clearResume(): void {
    if (!this.resumeTimer) return;
    clearTimeout(this.resumeTimer);
    this.resumeTimer = 0;
  }

  /** endManual 结束手动滚动:去掉焦点句,animate 时与换句一样逐行滚回当前句。 */
  private endManual(animate: boolean): void {
    this.clearResume();
    this.stopInertia();
    if (!this.manual.active && this.manual.offset === 0) return;
    this.manual.active = false;
    this.manual.offset = 0;
    this.manual.startOffset = 0;
    this.lineEls[this.hintLine]?.classList.remove("focus");
    this.hintLine = -1;
    this.deps.root().querySelector(".lyrics")?.classList.remove("manual");
    if (animate) this.position("wave");
  }

  /**
   * updateHint 滚动中锚点上的那句是焦点句:用当前句的样式(参考网易云,没有背景色块),
   * 右侧的 ▶ 时间与它垂直居中,点它或点焦点句就跳过去。
   */
  private updateHint(base: number, anchor: number): void {
    let best = 0;
    let bestD = Infinity;
    this.tops.forEach((t, i) => {
      const d = Math.abs(t + base - anchor);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    if (best !== this.hintLine) {
      this.lineEls[this.hintLine]?.classList.remove("focus");
      this.lineEls[best]?.classList.add("focus");
      this.hintLine = best;
    }
    const line = this.player.state.lyrics?.lines[best];
    const hint = $(this.deps.root(), ".seek");
    hint.style.top = `${anchor + (this.lineEls[best]?.offsetHeight ?? 34) / 2 - 11}px`;
    $(hint, "span").textContent = formatTime((line?.time ?? 0) / 1000);
  }

  private seekToHint = (): void => {
    const line = this.player.state.lyrics?.lines[this.hintLine];
    if (!line) return;
    this.endManual(true);
    this.player.seek(line.time / 1000);
    void this.player.play();
  };

  private onResize = (): void => {
    this.layout();
  };

  private cancelLayoutRaf(): void {
    if (!this.layoutRaf) return;
    cancelAnimationFrame(this.layoutRaf);
    this.layoutRaf = 0;
  }

  private stopTransAnims(): void {
    for (const a of this.transAnims) a.cancel();
    this.transAnims = [];
  }

  private cancelTrans(requestUpdate: boolean): void {
    this.transToken++;
    this.stopTransAnims();
    if (this.trans !== this.targetTrans) {
      this.trans = this.targetTrans;
      if (requestUpdate) this.host.requestUpdate();
    }
  }
}

function emptyText(s: PlayerState): string {
  const lyr = s.lyrics;
  if (!s.current) return "";
  if (!lyr) return s.lyricsStatus === "failed" ? "歌词暂时加载不了" : "歌词加载中…";
  return lyr.instrumental ? "纯音乐,请安静欣赏" : "暂无歌词";
}

/** renderLines 渲染歌词行;换一份歌词时整体重建(keyed),不复用上一首的行与逐字状态。 */
function renderLines(lyr: Lyrics | null): unknown {
  if (!lyr || lyr.instrumental || lyr.lines.length === 0) return nothing;
  return keyed(
    lyr,
    lyr.lines.map(
      (line, i) =>
        html`<button class="line" role="listitem" data-i=${i}><span class="lt">${lineUnits(line).map((u) => html`<span class="u">${u}</span>`)}</span>${
          line.translation ? html`<span class="tr">${line.translation}</span>` : nothing
        }</button>`,
    ),
  );
}
