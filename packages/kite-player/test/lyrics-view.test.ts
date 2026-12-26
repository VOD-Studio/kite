import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../src/element";
import { Player } from "../src/core/player";
import type { Lyrics, Playlist } from "../src/core/types";
import { FakeAudio, fakeSource, flush, track } from "./helpers";

const longLyrics: Lyrics = {
  lines: [
    { time: 1000, duration: 3000, text: "第一句", translation: "first" },
    { time: 4000, duration: 3000, text: "第二句", translation: "second" },
    { time: 7000, duration: 3000, text: "第三句", translation: "third" },
    { time: 10000, duration: 3000, text: "第四句", translation: "fourth" },
    { time: 13000, duration: 3000, text: "第五句", translation: "fifth" },
  ],
  chorus: [],
  instrumental: false,
};

const altLyrics: Lyrics = {
  lines: [
    { time: 500, duration: 2000, text: "新歌第一句", translation: "new first" },
    { time: 2500, duration: 2000, text: "新歌第二句", translation: "new second" },
  ],
  chorus: [],
  instrumental: false,
};

const playlist: Playlist = {
  id: "100",
  name: "歌词测试",
  cover: "https://p1.music.126.net/a.jpg",
  trackCount: 2,
  tracks: [track("1", { title: "纸飞机" }), track("2", { title: "慢车" })],
};

type Lit = HTMLElement & { updateComplete: Promise<boolean> };

let player: Player;
let audio: FakeAudio;

const shadow = (el: Element) => el.shadowRoot as ShadowRoot;

async function mount(html = `<kite-player playlists="100"></kite-player>`): Promise<Lit> {
  document.body.innerHTML = html;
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

async function openLyrics(el: Lit): Promise<ShadowRoot> {
  const root = shadow(el);
  root.querySelector<HTMLButtonElement>(".bar-text")?.click();
  await settle(el);
  root.querySelector<HTMLButtonElement>(".dots [data-go='lyrics']")?.click();
  await settle(el);
  return root;
}

function lineY(line: HTMLElement): number {
  return parseFloat(/translateY\(([-\d.]+)px\)/.exec(line.style.transform)?.[1] ?? "NaN");
}

function touch(el: Element, type: string, clientX: number, clientY: number, timeStamp?: number): void {
  const ev = new PointerEvent(type, {
    pointerId: 9,
    pointerType: "touch",
    clientX,
    clientY,
    bubbles: true,
    composed: true,
  });
  if (timeStamp !== undefined) Object.defineProperty(ev, "timeStamp", { value: timeStamp });
  el.dispatchEvent(ev);
}

/** patchMetrics 给 happy-dom 里的歌词行和容器固定尺寸,方便验证测量与边界。 */
function patchMetrics(): () => void {
  const proto = HTMLElement.prototype;
  const origHeight = Object.getOwnPropertyDescriptor(proto, "offsetHeight");
  const origClientHeight = Object.getOwnPropertyDescriptor(proto, "clientHeight");
  Object.defineProperty(proto, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains("line") ? 36 : 0;
    },
  });
  Object.defineProperty(proto, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.classList.contains("stage")) return 500;
      if (this.classList.contains("lyrics")) return 300;
      return 0;
    },
  });
  return () => {
    if (origHeight) Object.defineProperty(proto, "offsetHeight", origHeight);
    else delete (proto as unknown as Record<string, unknown>).offsetHeight;
    if (origClientHeight) Object.defineProperty(proto, "clientHeight", origClientHeight);
    else delete (proto as unknown as Record<string, unknown>).clientHeight;
  };
}

let restoreMetrics: (() => void) | undefined;

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = "";
  restoreMetrics = patchMetrics();
  audio = new FakeAudio();
  player = new Player({
    audio,
    source: {
      ...fakeSource(playlist),
      lyrics: async (t) => (t.id === "1" ? longLyrics : altLyrics),
    },
    storageKey: false,
    mediaSession: false,
  });
  (globalThis as { __kitePlayer?: Player }).__kitePlayer = player;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  restoreMetrics?.();
  restoreMetrics = undefined;
});

describe("LyricsView 控制器", () => {
  it("移除元素时解绑 window resize 监听,放回后恢复且只绑一次并重新排版", async () => {
    let resizeListeners = 0;
    const { addEventListener, removeEventListener } = window;
    window.addEventListener = ((...args: Parameters<typeof addEventListener>) => {
      if (args[0] === "resize") resizeListeners++;
      addEventListener.apply(window, args);
    }) as typeof addEventListener;
    window.removeEventListener = ((...args: Parameters<typeof removeEventListener>) => {
      if (args[0] === "resize") resizeListeners--;
      removeEventListener.apply(window, args);
    }) as typeof removeEventListener;

    try {
      const el = await mount();
      expect(resizeListeners).toBe(1);
      const root = await openLyrics(el);
      const line0 = root.querySelectorAll<HTMLElement>(".lines .line")[0];
      if (!line0) throw new Error("缺少歌词行");
      const baseline = lineY(line0);
      expect(baseline).toBe(80); // stage.clientHeight (500) * 0.16

      el.remove();
      expect(resizeListeners).toBe(0);

      // 移出后篡改行位置,验证放回后能重新测量并排回锚点。
      line0.style.transform = "translateY(999px)";
      document.body.append(el);
      await settle(el);
      expect(resizeListeners).toBe(1);
      expect(lineY(line0)).toBe(baseline);
    } finally {
      window.addEventListener = addEventListener;
      window.removeEventListener = removeEventListener;
    }
  });

  it("滚轮滚动后 2.5s 自动回位;移除元素时清理自动回位计时器与手动状态", async () => {
    const el = await mount();
    const root = await openLyrics(el);
    const lyricsEl = root.querySelector<HTMLElement>(".lyrics");
    const lines = root.querySelectorAll<HTMLElement>(".lines .line");
    if (!lyricsEl || !lines[0]) throw new Error("缺少歌词元素");
    const startY = lineY(lines[0]);

    vi.useFakeTimers();
    lyricsEl.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, cancelable: true, bubbles: true }));
    expect(lyricsEl.classList.contains("manual")).toBe(true);
    expect(lineY(lines[0])).toBe(startY - 100);
    expect(lines[2]?.classList.contains("focus")).toBe(true);
    expect(root.querySelector(".seek span")?.textContent).toBe("0:07");

    // 2.5s 后自动退出手动模式并回到当前句。
    vi.advanceTimersByTime(2500);
    expect(lyricsEl.classList.contains("manual")).toBe(false);
    expect(lineY(lines[0])).toBe(startY);
    expect(lines[2]?.classList.contains("focus")).toBe(false);

    // 再次滚轮进入手动模式,在 2.5s 到期前移除元素:计时器立即清除,到期后不触发回调。
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");
    lyricsEl.dispatchEvent(new WheelEvent("wheel", { deltaY: 50, cancelable: true, bubbles: true }));
    expect(lyricsEl.classList.contains("manual")).toBe(true);
    el.remove();
    expect(clearSpy).toHaveBeenCalled();
    expect(lyricsEl.classList.contains("manual")).toBe(false);
    expect(root.querySelector(".line.focus")).toBeNull();

    // 篡改 transform,确认原 2.5s 计时器已取消不会在离屏时再次写回样式。
    lines[0].style.transform = "translateY(-123px)";
    vi.advanceTimersByTime(3000);
    expect(lines[0].style.transform).toBe("translateY(-123px)");
  });

  it("惯性滑行在移除元素时取消 rAF,不再继续推进偏移或安排恢复计时器", async () => {
    const el = await mount();
    const root = await openLyrics(el);
    const lyricsEl = root.querySelector<HTMLElement>(".lyrics");
    const line0 = root.querySelectorAll<HTMLElement>(".lines .line")[0];
    if (!lyricsEl || !line0) throw new Error("缺少歌词元素");

    // happy-dom 下给 .lyrics 补 animate 使 canAnimate 返回 true,让 fling 真正进入 rAF 惯性循环。
    lyricsEl.animate = (() => ({ finished: Promise.resolve(), cancel() {} })) as unknown as HTMLElement["animate"];

    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextId = 100;
    const cancelSpy = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => {
      rafQueue.delete(id);
    });
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      const id = ++nextId;
      rafQueue.set(id, cb);
      return id;
    });

    const t0 = performance.now();
    touch(line0, "pointerdown", 100, 300, t0);
    touch(line0, "pointermove", 100, 260, t0 + 10);
    touch(line0, "pointermove", 100, 220, t0 + 20);
    touch(line0, "pointerup", 100, 220, t0 + 25);

    expect(rafQueue.size).toBe(1);
    const firstId = [...rafQueue.keys()][0];
    if (firstId === undefined) throw new Error("缺少惯性帧");
    expect(lyricsEl.classList.contains("manual")).toBe(true);

    // 滑行一帧后偏移继续向下移动。
    const step1 = rafQueue.get(firstId);
    rafQueue.delete(firstId);
    const beforeStep = lineY(line0);
    step1?.(t0 + 41);
    expect(lineY(line0)).toBeLessThan(beforeStep);
    expect(rafQueue.size).toBe(1);

    // 滑行中途移除元素:取消进行中的 rAF,清空手动状态。
    el.remove();
    expect(cancelSpy).toHaveBeenCalled();
    expect(rafQueue.size).toBe(0);
    expect(lyricsEl.classList.contains("manual")).toBe(false);
  });

  it("快速切歌时取消旧歌的惯性 rAF 与 2.5s 回位计时器,不污染新歌歌词", async () => {
    const el = await mount();
    const root = await openLyrics(el);
    const lyricsEl = root.querySelector<HTMLElement>(".lyrics");
    const oldLines = root.querySelectorAll<HTMLElement>(".lines .line");
    if (!lyricsEl || !oldLines[0]) throw new Error("缺少歌词元素");

    lyricsEl.animate = (() => ({ finished: Promise.resolve(), cancel() {} })) as unknown as HTMLElement["animate"];

    // 先滚轮安排 2.5s 计时器,再触发一次惯性滑行。
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextId = 200;
    const cancelSpy = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => {
      rafQueue.delete(id);
    });
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      const id = ++nextId;
      rafQueue.set(id, cb);
      return id;
    });
    lyricsEl.dispatchEvent(new WheelEvent("wheel", { deltaY: 60, cancelable: true, bubbles: true }));
    expect(lyricsEl.classList.contains("manual")).toBe(true);

    const t0 = performance.now();
    touch(oldLines[0], "pointerdown", 100, 300, t0);
    touch(oldLines[0], "pointermove", 100, 270, t0 + 10);
    touch(oldLines[0], "pointerup", 100, 270, t0 + 15);
    expect(rafQueue.size).toBe(1);
    const inertiaId = [...rafQueue.keys()][0];
    if (inertiaId === undefined) throw new Error("缺少惯性帧");

    // 切到下一首歌:立即取消旧惯性与旧回位计时器,重建新歌节点缓存。
    player.next();
    await vi.advanceTimersByTimeAsync(0);
    await el.updateComplete;
    await vi.advanceTimersByTimeAsync(0);
    await el.updateComplete;

    expect(player.state.current?.id).toBe("2");
    expect(lyricsEl.classList.contains("manual")).toBe(false);
    expect(cancelSpy).toHaveBeenCalledWith(inertiaId);
    expect(rafQueue.has(inertiaId)).toBe(false);

    const newLines = root.querySelectorAll<HTMLElement>(".lines .line");
    const firstNewLine = newLines[0];
    if (!firstNewLine) throw new Error("缺少新歌歌词行");
    expect(newLines).toHaveLength(2);
    expect(firstNewLine.textContent).toContain("新歌第一句");
    expect(lineY(firstNewLine)).toBe(80);

    // 等超过 2.5s,新歌排版不受旧歌计时器影响。
    vi.advanceTimersByTime(3000);
    expect(lineY(firstNewLine)).toBe(80);
  });

  it("手动滚动中触摸点按焦点句会跳到该句,点其它行只切换控制显隐", async () => {
    const el = await mount();
    const root = await openLyrics(el);
    const lyricsEl = root.querySelector<HTMLElement>(".lyrics");
    const lines = root.querySelectorAll<HTMLElement>(".lines .line");
    if (!lyricsEl || !lines[1] || !lines[2]) throw new Error("缺少歌词行");

    // 滚动 100px 使索引 2(0:07)成为焦点句。
    lyricsEl.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, cancelable: true, bubbles: true }));
    expect(lines[2].classList.contains("focus")).toBe(true);

    // 触摸点非焦点句(索引 1):不跳转,切换控制显隐。
    touch(lines[1], "pointerdown", 100, 200);
    touch(lines[1], "pointerup", 100, 200);
    await settle(el);
    expect(player.state.time).toBe(0);
    expect(root.querySelector(".kp")?.hasAttribute("data-idle")).toBe(true);

    // 触摸点焦点句(索引 2):跳到 7s 并退出手动模式。
    touch(lines[2], "pointerdown", 100, 200);
    touch(lines[2], "pointerup", 100, 200);
    await settle(el);
    expect(player.state.time).toBe(7);
    expect(lyricsEl.classList.contains("manual")).toBe(false);
  });

  it("翻译开关以当前句为中心错开排布,隐藏淡出中途移除元素不报错且状态一致", async () => {
    const el = await mount();
    const root = await openLyrics(el);
    const lyricsEl = root.querySelector<HTMLElement>(".lyrics");
    const transBtn = root.querySelector<HTMLButtonElement>(".lyr-trans");
    if (!lyricsEl || !transBtn) throw new Error("缺少翻译开关");

    const cancelCalls: number[] = [];
    let resolveFade: (() => void) | undefined;
    const pendingFade = new Promise<void>((r) => {
      resolveFade = r;
    });
    const fakeAnimate = (target: HTMLElement) => {
      target.animate = (() => ({
        finished: pendingFade,
        cancel() {
          cancelCalls.push(1);
        },
      })) as unknown as HTMLElement["animate"];
      target.getAnimations = () => [];
    };
    fakeAnimate(lyricsEl);
    for (const tr of root.querySelectorAll<HTMLElement>(".lines .tr")) fakeAnimate(tr);

    // 点击隐藏翻译:在 160ms 淡出完成前移除元素,动画应被取消且最终 trans 与持久化一致。
    transBtn.click();
    expect(localStorage.getItem("kite-player:trans")).toBe("0");
    el.remove();
    expect(cancelCalls.length).toBeGreaterThan(0);
    resolveFade?.();
    await flush();

    // 放回后状态保持关闭。
    document.body.append(el);
    await settle(el);
    expect(root.querySelector(".kp")?.hasAttribute("data-trans")).toBe(false);
    expect(transBtn.getAttribute("aria-pressed")).toBe("false");
  });
});
