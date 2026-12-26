import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "../src/element";
import { Player } from "../src/core/player";
import type { Playlist } from "../src/core/types";
import { FakeAudio, fakeSource, flush, track } from "./helpers";

interface FakeImg {
  src: string;
  crossOrigin: string;
  decoding: string;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  savedOnload: (() => void) | null;
  savedOnerror: (() => void) | null;
}

const playlist: Playlist = {
  id: "100",
  name: "光感背景测试",
  cover: "https://p1.music.126.net/a.jpg",
  trackCount: 4,
  tracks: [
    track("1", { title: "第一首", album: { id: "a1", name: "专辑一", cover: "https://p1.music.126.net/cover-a.jpg" } }),
    track("2", { title: "第二首", album: { id: "a2", name: "专辑二", cover: "https://p1.music.126.net/cover-b.jpg" } }),
    track("3", { title: "第三首", album: { id: "a3", name: "专辑三", cover: "https://cdn.example.com/cover-c.jpg" } }),
    track("4", { title: "无封面", album: { id: "a4", name: "专辑四", cover: "" } }),
  ],
};

type Lit = HTMLElement & { updateComplete: Promise<boolean> };

let player: Player;
let audio: FakeAudio;
let images: FakeImg[];
let drawCalls: unknown[][];
let clearCalls: number;
let pixelColor: [number, number, number];
let origImage: typeof Image;
let origGetContext: typeof HTMLCanvasElement.prototype.getContext;

const shadow = (el: Element) => el.shadowRoot as ShadowRoot;

async function mount(): Promise<Lit> {
  document.body.innerHTML = `<kite-player playlists="100"></kite-player>`;
  await flush();
  await flush();
  const el = document.body.firstElementChild as Lit;
  await el.updateComplete;
  return el;
}

async function settle(el: Lit): Promise<void> {
  await flush();
  await el.updateComplete;
}

function makeFakeContext(): CanvasRenderingContext2D {
  return {
    imageSmoothingQuality: "low",
    clearRect: () => {
      clearCalls++;
    },
    drawImage: (...args: unknown[]) => {
      drawCalls.push(args);
    },
    getImageData: (_x: number, _y: number, w: number, h: number) => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < data.length; i += 4) {
        data[i] = pixelColor[0];
        data[i + 1] = pixelColor[1];
        data[i + 2] = pixelColor[2];
        data[i + 3] = 255;
      }
      return { data } as ImageData;
    },
  } as unknown as CanvasRenderingContext2D;
}

beforeEach(() => {
  document.body.innerHTML = "";
  images = [];
  drawCalls = [];
  clearCalls = 0;
  pixelColor = [200, 120, 60];

  origImage = globalThis.Image;
  origGetContext = HTMLCanvasElement.prototype.getContext;

  HTMLCanvasElement.prototype.getContext = ((type: string) =>
    type === "2d" ? makeFakeContext() : null) as typeof HTMLCanvasElement.prototype.getContext;

  globalThis.Image = class {
    crossOrigin = "";
    decoding = "";
    private _src = "";
    private _onload: (() => void) | null = null;
    private _onerror: (() => void) | null = null;
    savedOnload: (() => void) | null = null;
    savedOnerror: (() => void) | null = null;

    constructor() {
      images.push(this as unknown as FakeImg);
    }

    get onload() {
      return this._onload;
    }
    set onload(fn: (() => void) | null) {
      this._onload = fn;
      if (fn) this.savedOnload = fn;
    }
    get onerror() {
      return this._onerror;
    }
    set onerror(fn: (() => void) | null) {
      this._onerror = fn;
      if (fn) this.savedOnerror = fn;
    }
    get src() {
      return this._src;
    }
    set src(value: string) {
      this._src = value;
    }
  } as unknown as typeof Image;

  audio = new FakeAudio();
  player = new Player({ audio, source: fakeSource(playlist), storageKey: false, mediaSession: false });
  (globalThis as { __kitePlayer?: Player }).__kitePlayer = player;
});

afterEach(() => {
  globalThis.Image = origImage;
  HTMLCanvasElement.prototype.getContext = origGetContext;
});

describe("AmbientBg 控制器", () => {
  it("快速切歌时抑制过期图片响应:晚到的旧封面既不覆盖新色值也不触发 CORS 降级重试", async () => {
    const el = await mount();
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".bar-text")?.click();
    await settle(el);

    expect(images).toHaveLength(1);
    const imgA = images[0];
    if (!imgA) throw new Error("缺少第一张图片请求");
    expect(imgA.src).toBe("https://p1.music.126.net/cover-a.jpg?param=96y96");
    expect(imgA.crossOrigin).toBe("anonymous");

    // 切到第二首歌:旧请求应被取消(回调已清空且令牌递增)。
    player.next();
    await settle(el);
    expect(images).toHaveLength(2);
    const imgB = images[1];
    if (!imgB) throw new Error("缺少第二张图片请求");
    expect(imgB.src).toBe("https://p1.music.126.net/cover-b.jpg?param=96y96");
    expect(imgA.onload).toBeNull();
    expect(imgA.onerror).toBeNull();

    // 第二首成功加载并写入主色与压暗。
    pixelColor = [10, 200, 120];
    imgB.onload?.();
    const amb = root.querySelector<HTMLElement>(".amb");
    expect(amb?.hasAttribute("data-empty")).toBe(false);
    expect(amb?.style.getPropertyValue("--amb-tint")).toBe("rgb(10, 200, 120)");
    expect(amb?.style.getPropertyValue("--amb-dim")).not.toBe("");
    const drawsAfterB = drawCalls.length;

    // 即使测试强制调用旧请求的原始 onload / onerror,也会被令牌拦截:不覆盖颜色也不发新请求。
    pixelColor = [255, 0, 0];
    imgA.savedOnload?.();
    imgA.savedOnerror?.();
    expect(images).toHaveLength(2);
    expect(drawCalls).toHaveLength(drawsAfterB);
    expect(amb?.style.getPropertyValue("--amb-tint")).toBe("rgb(10, 200, 120)");
  });

  it("A -> B -> A 切回同封面时,第一轮旧 A 晚到不会覆盖新一轮 A", async () => {
    const el = await mount();
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".bar-text")?.click();
    await settle(el);

    const firstA = images[0];
    if (!firstA) throw new Error("缺少首次 A 请求");

    player.next();
    await settle(el);
    player.prev();
    await settle(el);

    expect(images).toHaveLength(3);
    const secondA = images[2];
    if (!secondA) throw new Error("缺少再次 A 请求");

    // 先让新 A 画完,再强行触发旧 A 的 onerror:不能把背景打成 data-empty。
    pixelColor = [60, 100, 220];
    secondA.onload?.();
    const amb = root.querySelector<HTMLElement>(".amb");
    expect(amb?.hasAttribute("data-empty")).toBe(false);
    expect(amb?.style.getPropertyValue("--amb-tint")).toBe("rgb(60, 100, 220)");

    firstA.savedOnerror?.();
    expect(amb?.hasAttribute("data-empty")).toBe(false);
    expect(amb?.style.getPropertyValue("--amb-tint")).toBe("rgb(60, 100, 220)");
  });

  it("封面加载失败进入兜底状态后,切到下一首正常封面能完全恢复绘制与取色", async () => {
    const el = await mount();
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".bar-text")?.click();
    await settle(el);

    // 第一首 CORS 失败 -> 自动降级普通加载 -> 再次失败 -> 进入 data-empty 兜底态。
    expect(images).toHaveLength(1);
    images[0]?.onerror?.();
    expect(images).toHaveLength(2);
    expect(images[1]?.crossOrigin).toBe("");
    images[1]?.onerror?.();

    const amb = root.querySelector<HTMLElement>(".amb");
    expect(amb?.hasAttribute("data-empty")).toBe(true);
    expect(amb?.style.getPropertyValue("--amb-dim")).toBe("");
    expect(amb?.style.getPropertyValue("--amb-tint")).toBe("");

    // 切到第三首(非网易云域名,地址不拼 param)并成功加载:移除 data-empty 并写入色值。
    player.setQueue(playlist.tracks, 2, { id: playlist.id, name: playlist.name }, false);
    await settle(el);
    expect(images).toHaveLength(3);
    expect(images[2]?.src).toBe("https://cdn.example.com/cover-c.jpg");

    pixelColor = [240, 180, 90];
    images[2]?.onload?.();
    expect(amb?.hasAttribute("data-empty")).toBe(false);
    expect(amb?.style.getPropertyValue("--amb-tint")).toBe("rgb(240, 180, 90)");
    expect(amb?.style.getPropertyValue("--amb-dim")).not.toBe("");
  });

  it("首曲无封面时立即进入 data-empty 中性底色,不发起图片请求", async () => {
    player.setQueue(playlist.tracks, 3, { id: playlist.id, name: playlist.name }, false);
    const el = await mount();
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".bar-text")?.click();
    await settle(el);

    expect(images).toHaveLength(0);
    expect(clearCalls).toBeGreaterThan(0);
    expect(root.querySelector<HTMLElement>(".amb")?.hasAttribute("data-empty")).toBe(true);
  });

  it("卸载时取消在途加载与交叉淡化动画,重连后重新加载并完成绘制", async () => {
    const el = await mount();
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".bar-text")?.click();
    await settle(el);

    expect(images).toHaveLength(1);
    const pending = images[0];
    if (!pending) throw new Error("缺少在途图片");

    // 加载中途移除元素:在途加载取消,旧回调即使晚到也不绘制。
    el.remove();
    expect(pending.onload).toBeNull();
    expect(pending.onerror).toBeNull();
    pending.savedOnload?.();
    expect(drawCalls).toHaveLength(0);

    // 放回页面后自动重新拉取封面并绘制。
    document.body.append(el);
    await settle(el);
    expect(images).toHaveLength(2);
    images[1]?.onload?.();
    expect(drawCalls.length).toBeGreaterThan(0);

    // 切歌触发交叉淡化动画,中途移除元素应取消动画并清理 .xfade 画布。
    const amb = root.querySelector<HTMLElement>(".amb");
    const canvas = amb?.querySelector<HTMLCanvasElement>("canvas");
    if (!amb || !canvas) throw new Error("缺少画布");
    let cancelled = false;
    const origAnimate = HTMLElement.prototype.animate;
    HTMLElement.prototype.animate = (() => ({
      finished: new Promise(() => undefined),
      cancel() {
        cancelled = true;
      },
    })) as unknown as HTMLElement["animate"];
    try {
      player.next();
      await settle(el);
      expect(images).toHaveLength(3);
      images[2]?.onload?.();
      expect(amb.querySelector("canvas.xfade")).not.toBeNull();

      el.remove();
      expect(cancelled).toBe(true);
      expect(amb.querySelector("canvas.xfade")).toBeNull();
    } finally {
      HTMLElement.prototype.animate = origAnimate;
    }
  });
});
