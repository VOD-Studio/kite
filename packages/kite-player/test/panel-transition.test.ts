import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../src/element";
import { Player } from "../src/core/player";
import type { Playlist } from "../src/core/types";
import type { KitePlayerElement } from "../src/element";
import { FakeAudio, fakeSource, flush, track } from "./helpers";

interface MockAnim {
  el: HTMLElement;
  keyframes: Record<string, string>[];
  duration: number;
  currentTime: number;
  playState: "running" | "paused" | "finished" | "idle";
  cancelled: boolean;
  finished: Promise<void>;
  resolveFinished: () => void;
  pause: () => void;
  play: () => void;
  cancel: () => void;
}

const playlist: Playlist = {
  id: "100",
  name: "面板过渡测试",
  cover: "https://p1.music.126.net/a.jpg",
  trackCount: 2,
  tracks: [track("1", { title: "纸飞机" }), track("2", { title: "慢车" })],
};

let player: Player;
let audio: FakeAudio;
let anims: MockAnim[];
let mobileMatch = false;
let mqListeners: Set<(e: MediaQueryListEvent) => void>;
let origMatchMedia: typeof window.matchMedia;
let origAnimate: typeof HTMLElement.prototype.animate;
let origGetAnimations: typeof HTMLElement.prototype.getAnimations;
let origGetRect: typeof HTMLElement.prototype.getBoundingClientRect;

const shadow = (el: Element) => el.shadowRoot as ShadowRoot;

async function mount(): Promise<KitePlayerElement> {
  document.body.innerHTML = `<kite-player playlists="100"></kite-player>`;
  await flush();
  await flush();
  const el = document.body.firstElementChild as KitePlayerElement;
  await el.updateComplete;
  return el;
}

async function settle(el: KitePlayerElement): Promise<void> {
  await flush();
  await el.updateComplete;
}

function rectOf(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}

function touch(target: EventTarget, type: string, clientX: number, clientY: number, timeStamp?: number): void {
  const ev = new PointerEvent(type, {
    pointerId: 11,
    pointerType: "touch",
    clientX,
    clientY,
    bubbles: true,
    composed: true,
  });
  if (timeStamp !== undefined) Object.defineProperty(ev, "timeStamp", { value: timeStamp });
  target.dispatchEvent(ev);
}

beforeEach(() => {
  document.body.innerHTML = "";
  document.documentElement.style.overflow = "";
  anims = [];
  mobileMatch = false;
  mqListeners = new Set();

  origMatchMedia = window.matchMedia;
  origAnimate = HTMLElement.prototype.animate;
  origGetAnimations = HTMLElement.prototype.getAnimations;
  origGetRect = HTMLElement.prototype.getBoundingClientRect;

  window.matchMedia = ((query: string) => {
    const isMobile = query.includes("max-width");
    return {
      matches: isMobile ? mobileMatch : false,
      media: query,
      onchange: null,
      addEventListener: (_type: string, fn: EventListenerOrEventListenerObject) => {
        if (isMobile && typeof fn === "function") mqListeners.add(fn as (e: MediaQueryListEvent) => void);
      },
      removeEventListener: (_type: string, fn: EventListenerOrEventListenerObject) => {
        if (isMobile && typeof fn === "function") mqListeners.delete(fn as (e: MediaQueryListEvent) => void);
      },
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => true,
    } as unknown as MediaQueryList;
  }) as typeof window.matchMedia;

  HTMLElement.prototype.animate = function (
    this: HTMLElement,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions,
  ): Animation {
    let resolveFinished!: () => void;
    const finished = new Promise<void>((r) => {
      resolveFinished = r;
    });
    const duration = typeof options === "number" ? options : Number(options?.duration ?? 0);
    const anim: MockAnim = {
      el: this,
      keyframes: Array.isArray(keyframes) ? (keyframes as Record<string, string>[]) : [],
      duration,
      currentTime: 0,
      playState: "running",
      cancelled: false,
      finished,
      resolveFinished,
      pause() {
        this.playState = "paused";
      },
      play() {
        this.playState = "running";
      },
      cancel() {
        this.cancelled = true;
        this.playState = "idle";
        resolveFinished();
      },
    };
    anims.push(anim);
    return anim as unknown as Animation;
  };

  HTMLElement.prototype.getAnimations = () => [];

  // 提供稳定的几何尺寸,让 morph.measure 在 happy-dom 下返回真实 MorphGeo。
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
    if (this.classList.contains("stage")) return rectOf(0, 0, 390, 844);
    if (this.classList.contains("bar")) return rectOf(10, 774, 370, 58);
    if (this.classList.contains("disc")) return rectOf(15, 779, 48, 48);
    if (this.classList.contains("cover")) return rectOf(24, 72, 342, 342);
    if (this.classList.contains("top")) return rectOf(10, 10, 370, 40);
    if (this.classList.contains("meta")) return rectOf(24, 440, 342, 60);
    if (this.classList.contains("ctl")) return rectOf(24, 620, 342, 184);
    return rectOf(20, 20, 100, 40);
  };

  audio = new FakeAudio();
  player = new Player({ audio, source: fakeSource(playlist), storageKey: false, mediaSession: false });
  (globalThis as { __kitePlayer?: Player }).__kitePlayer = player;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.matchMedia = origMatchMedia;
  HTMLElement.prototype.animate = origAnimate;
  HTMLElement.prototype.getAnimations = origGetAnimations;
  HTMLElement.prototype.getBoundingClientRect = origGetRect;
  document.documentElement.style.overflow = "";
});

describe("PanelTransition 控制器", () => {
  it("展开 / 收起 / 中途折返:从当前形变进度接续,过期收起回调被令牌拦截", async () => {
    const el = await mount();
    const root = shadow(el);

    // 1. 展开:生成形变动画并先暂停等首帧绘制。
    await el.open("cover");
    expect(root.querySelector(".kp")?.getAttribute("data-mode")).toBe("open");
    expect(root.querySelector<HTMLElement>(".stage")?.hidden).toBe(false);
    expect(anims.length).toBeGreaterThan(0);
    const openAnims = [...anims];
    expect(openAnims[0]?.playState).toBe("paused");
    expect(openAnims[0]?.duration).toBe(460);

    // 2. 展开走到一半(currentTime = 230ms)时立即收起:按中途进度折返,旧展开动画全部取消。
    if (openAnims[0]) openAnims[0].currentTime = 230;
    anims = [];
    el.close();
    await el.updateComplete;

    expect(openAnims.every((a) => a.cancelled)).toBe(true);
    expect(root.querySelector(".kp")?.getAttribute("data-mode")).toBe("bar");
    expect(root.querySelector<HTMLElement>(".stage")?.hidden).toBe(false);
    expect(anims.length).toBeGreaterThan(0);
    const closeAnims = [...anims];
    // 折返时长短于完整收起(420ms),大于保底 120ms。
    expect(closeAnims[0]?.duration).toBeGreaterThan(120);
    expect(closeAnims[0]?.duration).toBeLessThan(420);

    // 3. 收起到一半(currentTime 过半)时再次展开:取消收起并从当前进度展开回来。
    const closeFirst = closeAnims[0];
    if (closeFirst) closeFirst.currentTime = closeFirst.duration * 0.5;
    anims = [];
    await el.open("cover");
    expect(closeAnims.every((a) => a.cancelled)).toBe(true);
    expect(root.querySelector(".kp")?.getAttribute("data-mode")).toBe("open");
    expect(root.querySelector<HTMLElement>(".stage")?.hidden).toBe(false);
    // 从中途接续展开时时长小于 460ms,且不再暂停首帧。
    expect(anims[0]?.duration).toBeLessThan(460);
    expect(anims[0]?.playState).toBe("running");

    // 4. 晚到的旧收起动画 finished 回调不会把重新展开的面板隐藏掉。
    closeFirst?.resolveFinished();
    await settle(el);
    expect(root.querySelector(".kp")?.getAttribute("data-mode")).toBe("open");
    expect(root.querySelector<HTMLElement>(".stage")?.hidden).toBe(false);

    // 5. 完整收起后隐藏面板。
    anims = [];
    el.close();
    anims[0]?.resolveFinished();
    await settle(el);
    expect(root.querySelector(".kp")?.getAttribute("data-mode")).toBe("bar");
    expect(root.querySelector<HTMLElement>(".stage")?.hidden).toBe(true);
  });

  it("移动端上拉展开与下拉收起中途被 pointercancel 打断时清理跟手样式并安全归位", async () => {
    mobileMatch = true;
    const el = await mount();
    const root = shadow(el);
    const bar = root.querySelector<HTMLElement>(".bar");
    const stage = root.querySelector<HTMLElement>(".stage");
    const meta = root.querySelector<HTMLElement>(".meta");
    if (!bar || !stage || !meta) throw new Error("缺少播放条或面板");

    // 上拉展开超过 dragSlop(8px) 进入跟手状态。
    touch(bar, "pointerdown", 180, 800, 100);
    touch(window, "pointermove", 180, 760, 110);
    await settle(el);
    expect(stage.classList.contains("morph")).toBe(true);
    expect(stage.style.clipPath).not.toBe("");

    // pointercancel 取消上拉:去掉 .morph,触发收起并隐藏面板。
    anims = [];
    touch(window, "pointercancel", 180, 760, 120);
    anims[0]?.resolveFinished();
    await settle(el);
    expect(stage.classList.contains("morph")).toBe(false);
    expect(stage.style.clipPath).toBe("");
    expect(root.querySelector(".kp")?.getAttribute("data-mode")).toBe("bar");
    expect(stage.hidden).toBe(true);

    // 正常展开后在封面页下拉收起,被 pointercancel 打断:回到展开态且不残留跟手样式。
    await el.open("cover");
    touch(meta, "pointerdown", 180, 300, 200);
    touch(meta, "pointermove", 180, 360, 210);
    await settle(el);
    expect(stage.classList.contains("morph")).toBe(true);

    anims = [];
    touch(meta, "pointercancel", 180, 360, 220);
    anims[0]?.resolveFinished();
    await settle(el);
    expect(stage.classList.contains("morph")).toBe(false);
    expect(stage.style.clipPath).toBe("");
    expect(root.querySelector(".kp")?.getAttribute("data-mode")).toBe("open");
    expect(stage.hidden).toBe(false);
  });

  it("移动端展开锁定页面滚动;卸载时立刻释放滚动锁与媒体查询监听,重连后恢复", async () => {
    mobileMatch = true;
    const el = await mount();
    const root = shadow(el);
    expect(mqListeners.size).toBe(1);
    expect(document.documentElement.style.overflow).toBe("");

    await el.open("cover");
    expect(document.documentElement.style.overflow).toBe("hidden");

    // 展开着移除元素:必须立刻释放滚动锁并解绑媒体查询监听。
    el.remove();
    expect(document.documentElement.style.overflow).toBe("");
    expect(mqListeners.size).toBe(0);

    // 放回页面后恢复监听与移动端滚动锁。
    document.body.append(el);
    await settle(el);
    expect(mqListeners.size).toBe(1);
    expect(document.documentElement.style.overflow).toBe("hidden");

    // 正常收起后再次释放滚动锁。
    anims = [];
    el.close();
    anims[0]?.resolveFinished();
    await settle(el);
    expect(root.querySelector<HTMLElement>(".stage")?.hidden).toBe(true);
    expect(document.documentElement.style.overflow).toBe("");
  });

  it("上拉跟手、收起动画或横向翻页中途移除元素:清理窗口监听、计时器与内联样式,重连后可正常操作", async () => {
    mobileMatch = true;
    let pointerListeners = 0;
    const { addEventListener, removeEventListener } = window;
    window.addEventListener = ((...args: Parameters<typeof addEventListener>) => {
      if (args[0] === "pointermove" || args[0] === "pointerup" || args[0] === "pointercancel") pointerListeners++;
      addEventListener.apply(window, args);
    }) as typeof addEventListener;
    window.removeEventListener = ((...args: Parameters<typeof removeEventListener>) => {
      if (args[0] === "pointermove" || args[0] === "pointerup" || args[0] === "pointercancel") pointerListeners--;
      removeEventListener.apply(window, args);
    }) as typeof removeEventListener;

    try {
      const el = await mount();
      const root = shadow(el);
      const bar = root.querySelector<HTMLElement>(".bar");
      const stage = root.querySelector<HTMLElement>(".stage");
      const meta = root.querySelector<HTMLElement>(".meta");
      if (!bar || !stage || !meta) throw new Error("缺少元素");

      // 场景 A:上拉跟手中途移除元素 -> 解绑全部 window 指针监听、清除 .morph 与滚动锁、回退到 bar。
      touch(bar, "pointerdown", 180, 800, 100);
      touch(window, "pointermove", 180, 740, 110);
      await settle(el);
      expect(pointerListeners).toBe(3);
      expect(stage.classList.contains("morph")).toBe(true);
      expect(document.documentElement.style.overflow).toBe("hidden");

      el.remove();
      expect(pointerListeners).toBe(0);
      expect(stage.classList.contains("morph")).toBe(false);
      expect(stage.style.clipPath).toBe("");
      expect(document.documentElement.style.overflow).toBe("");

      // 重连后处于干净的收起态,可正常再次展开。
      document.body.append(el);
      await settle(el);
      expect(root.querySelector(".kp")?.getAttribute("data-mode")).toBe("bar");
      expect(stage.hidden).toBe(true);

      // 场景 B:横向滑页中途移除元素 -> 清除 .paging 与 --kite-pg。
      await el.open("cover");
      Object.defineProperty(stage, "clientWidth", { configurable: true, value: 390 });
      touch(meta, "pointerdown", 300, 300, 200);
      touch(meta, "pointermove", 180, 300, 210);
      expect(stage.classList.contains("paging")).toBe(true);
      expect(root.querySelector<HTMLElement>(".cover")?.style.getPropertyValue("--kite-pg")).not.toBe("");

      el.remove();
      expect(stage.classList.contains("paging")).toBe(false);
      expect(root.querySelector<HTMLElement>(".cover")?.style.getPropertyValue("--kite-pg")).toBe("");

      // 场景 C:收起动画中途移除元素 -> 取消收起动画和兜底计时器,重连后直接落位为隐藏。
      document.body.append(el);
      await settle(el);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const clearSpy = vi.spyOn(globalThis, "clearTimeout");
      anims = [];
      el.close();
      const pendingClose = [...anims];
      expect(pendingClose.length).toBeGreaterThan(0);

      el.remove();
      expect(pendingClose.every((a) => a.cancelled)).toBe(true);
      expect(clearSpy).toHaveBeenCalled();

      vi.useRealTimers();
      document.body.append(el);
      await settle(el);
      expect(root.querySelector(".kp")?.getAttribute("data-mode")).toBe("bar");
      expect(stage.hidden).toBe(true);
      expect(document.documentElement.style.overflow).toBe("");
    } finally {
      window.addEventListener = addEventListener;
      window.removeEventListener = removeEventListener;
    }
  });
});
