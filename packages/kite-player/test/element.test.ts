import { beforeEach, describe, expect, it } from "vitest";
import "../src/element";
import { Player } from "../src/core/player";
import type { Playlist, Track } from "../src/core/types";
import { KitePlayerElement } from "../src/element";
import { withDark } from "../src/element/styles/dark";
import { FakeAudio, fakeSource, flush, track } from "./helpers";

const playlist: Playlist = {
  id: "100",
  name: "写作时听",
  cover: "https://p1.music.126.net/a.jpg",
  trackCount: 3,
  tracks: [
    track("1", { title: "纸飞机" }),
    track("2", { title: "慢车" }),
    track("3", { title: "雨季来信", access: "vip", playable: false }),
  ],
};

let player: Player;
let audio: FakeAudio;

beforeEach(() => {
  document.body.innerHTML = "";
  audio = new FakeAudio();
  player = new Player({ audio, source: fakeSource(playlist), storageKey: false, mediaSession: false });
  (globalThis as { __kitePlayer?: Player }).__kitePlayer = player;
});

type Lit = HTMLElement & { updateComplete: Promise<boolean> };

async function mount<T extends Lit = Lit>(html: string): Promise<T> {
  document.body.innerHTML = html;
  await flush();
  await flush();
  const el = document.body.firstElementChild as T;
  await el.updateComplete;
  return el;
}

/** settle 等播放核心的异步操作和元素的重新渲染都结束。 */
async function settle(el: Lit): Promise<void> {
  await flush();
  await el.updateComplete;
}

const shadow = (el: Element) => el.shadowRoot as ShadowRoot;

/** touch 在元素上派发一次触摸的指针事件(冒泡并穿出 shadow DOM,与真实触摸一样)。 */
function touch(el: Element, type: string, clientX: number, clientY: number): void {
  el.dispatchEvent(
    new PointerEvent(type, { pointerId: 7, pointerType: "touch", clientX, clientY, bubbles: true, composed: true }),
  );
}

describe("样式", () => {
  it("暗色变量展开成强制暗色与跟随系统两份", () => {
    expect(withDark(":host{--kite-fg:#fff}")).toBe(
      ':host([theme="dark"]){--kite-fg:#fff}@media (prefers-color-scheme: dark){:host(:not([theme="light"])){--kite-fg:#fff}}',
    );
  });

  it("元素的样式来自 .css 源文件", () => {
    const css = String(KitePlayerElement.styles);
    expect(css).toContain("--kite-accent");
    expect(css).toContain('theme="dark"');
  });
});

describe("自定义元素", () => {
  it("注册三个元素", () => {
    expect(customElements.get("kite-player")).toBeDefined();
    expect(customElements.get("kite-track")).toBeDefined();
    expect(customElements.get("kite-playlist")).toBeDefined();
  });
});

describe("<kite-player>", () => {
  it("playlists 属性加载初始队列但不自动播放", async () => {
    const el = await mount(`<kite-player playlists="100"></kite-player>`);
    const root = shadow(el);
    expect(player.state.current?.id).toBe("1");
    expect(player.state.playing).toBe(false);
    expect(root.querySelector(".kp")?.hasAttribute("data-has-track")).toBe(true);
    expect(root.querySelector(".bar-title")?.textContent).toBe("纸飞机");
  });

  it("播放键切换播放,展开与收起面板", async () => {
    const el = await mount(`<kite-player playlists="100"></kite-player>`);
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".bar .toggle")?.click();
    await settle(el);
    expect(player.state.playing).toBe(true);
    expect(root.querySelector(".kp")?.classList.contains("playing")).toBe(true);

    root.querySelector<HTMLButtonElement>(".bar-text")?.click();
    await settle(el);
    expect(root.querySelector(".kp")?.getAttribute("data-mode")).toBe("open");
    expect(root.querySelector<HTMLElement>(".stage")?.hidden).toBe(false);
    expect(root.querySelector(".meta-title")?.textContent).toBe("纸飞机");

    root.querySelector<HTMLButtonElement>(".dots [data-go='lyrics']")?.click();
    await settle(el);
    expect(root.querySelector(".kp")?.getAttribute("data-view")).toBe("lyrics");
    expect(root.querySelectorAll(".lines .line")).toHaveLength(3);

    root.querySelector<HTMLButtonElement>(".stage .close")?.click();
    await new Promise((r) => setTimeout(r, 500));
    await settle(el);
    expect(root.querySelector(".kp")?.getAttribute("data-mode")).toBe("bar");
    expect(root.querySelector<HTMLElement>(".stage")?.hidden).toBe(true);
  });

  it("点歌词跳到那一句", async () => {
    const el = await mount(`<kite-player playlists="100"></kite-player>`);
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".bar-text")?.click();
    await settle(el);
    root.querySelectorAll<HTMLButtonElement>(".lines .line")[1]?.click();
    expect(player.state.time).toBe(4);
    expect(player.state.lyricIndex).toBe(1);
    expect(player.state.playing).toBe(true);
    audio.emit("loadedmetadata");
    expect(audio.currentTime).toBe(4);
  });

  it("触摸点歌词切换播放控制,不跳到那一句", async () => {
    const el = await mount(`<kite-player playlists="100"></kite-player>`);
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".bar-text")?.click();
    await settle(el);
    root.querySelector<HTMLButtonElement>(".dots [data-go='lyrics']")?.click();
    await settle(el);
    const line = root.querySelectorAll<HTMLButtonElement>(".lines .line")[1];
    if (!line) throw new Error("没有歌词行");
    const tap = async () => {
      touch(line, "pointerdown", 100, 300);
      touch(line, "pointerup", 100, 300);
      line.click();
      await settle(el);
    };
    await tap();
    expect(root.querySelector(".kp")?.hasAttribute("data-idle")).toBe(true);
    expect(player.state.time).toBe(0);
    await tap();
    expect(root.querySelector(".kp")?.hasAttribute("data-idle")).toBe(false);
    expect(player.state.time).toBe(0);
  });

  it("横向拖动翻页:过半或甩出去才翻,否则弹回", async () => {
    const el = await mount(`<kite-player playlists="100"></kite-player>`);
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".bar-text")?.click();
    await settle(el);
    const stage = root.querySelector<HTMLElement>(".stage");
    const meta = root.querySelector<HTMLElement>(".meta");
    if (!stage || !meta) throw new Error("没有面板");
    Object.defineProperty(stage, "clientWidth", { value: 400 });
    const drag = async (dx: number) => {
      touch(meta, "pointerdown", 300, 400);
      touch(meta, "pointermove", 300 + dx / 2, 400);
      touch(meta, "pointermove", 300 + dx, 400);
      // 停顿后松手:不算甩动,只看拖了多远。
      await new Promise((r) => setTimeout(r, 120));
      touch(meta, "pointerup", 300 + dx, 400);
      await settle(el);
    };
    await drag(-100);
    expect(root.querySelector(".kp")?.getAttribute("data-view")).toBe("cover");
    expect(stage.classList.contains("paging")).toBe(false);
    expect(stage.style.getPropertyValue("--pg")).toBe("");
    await drag(-260);
    expect(root.querySelector(".kp")?.getAttribute("data-view")).toBe("lyrics");
  });

  it("音质标签只在歌曲支持极高及以上时显示,试听片段不显示", async () => {
    const tracks = [
      track("1", { title: "高", quality: "lossless" }),
      track("2", { title: "标准", quality: "standard" }),
      track("3", { title: "没有信息" }),
      track("4", { title: "试听", quality: "hires", trial: true, playable: false }),
    ];
    player.setSource(fakeSource({ ...playlist, tracks }));
    const el = await mount(`<kite-player playlists="100"></kite-player>`);
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".bar-text")?.click();
    await settle(el);
    const badge = () => root.querySelector<HTMLButtonElement>(".badge");
    expect(badge()?.hasAttribute("data-show")).toBe(true);
    expect(badge()?.textContent?.replace(/\s+/g, "")).toBe("无损音质16bitFLAC");
    expect(badge()?.disabled).toBe(true); // 数据来源不支持 streamUrl:只展示,不能切换
    for (const i of [1, 2, 3]) {
      player.setQueue(tracks, i, null, false);
      await settle(el);
      expect(badge()?.hasAttribute("data-show")).toBe(false);
    }
  });

  it("点音质标签开关高音质:改用标准音质的地址并提示", async () => {
    const source = {
      ...fakeSource({ ...playlist, tracks: [track("1", { quality: "hires" })] }),
      streamUrl: (t: Track, q: string) => `${t.stream}&quality=${q}`,
    };
    player.setSource(source);
    const el = await mount(`<kite-player playlists="100"></kite-player>`);
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".bar-text")?.click();
    await settle(el);
    const badge = () => root.querySelector<HTMLButtonElement>(".badge");
    expect(badge()?.disabled).toBe(false);
    expect(badge()?.hasAttribute("data-on")).toBe(true);
    await player.play();
    badge()?.click();
    await settle(el);
    expect(player.state.highQuality).toBe(false);
    expect(badge()?.hasAttribute("data-on")).toBe(false);
    expect(badge()?.getAttribute("aria-pressed")).toBe("false");
    expect(audio.src).toContain("quality=standard");
    expect(root.querySelector(".toast")?.textContent).toContain("已关闭Hi-Res");
    badge()?.click();
    await settle(el);
    expect(player.state.highQuality).toBe(true);
    expect(audio.src).not.toContain("quality=");
  });

  it("没有封面时显示占位,不留空白图片", async () => {
    player.setSource(
      fakeSource({ ...playlist, tracks: [track("1", { album: { id: "al", name: "专辑", cover: "" } })] }),
    );
    const el = await mount(`<kite-player playlists="100"></kite-player>`);
    const root = shadow(el);
    expect(root.querySelector(".disc-img .ph")).not.toBeNull();
    expect(root.querySelector(".disc-img img")?.hasAttribute("src")).toBe(false);
    expect(root.querySelector(".disc")?.hasAttribute("data-empty")).toBe(true);
  });

  it("position 属性决定播放器贴哪一侧,默认右侧", async () => {
    const el = await mount(`<kite-player playlists="100"></kite-player>`);
    const kp = () => shadow(el).querySelector(".kp");
    expect(kp()?.getAttribute("data-pos")).toBe("right");
    el.setAttribute("position", "left");
    await settle(el);
    expect(kp()?.getAttribute("data-pos")).toBe("left");
    el.setAttribute("position", "nowhere");
    await settle(el);
    expect(kp()?.getAttribute("data-pos")).toBe("right");
  });

  it("拖歌词越过首句有阻力,最多拖出去 80px,松手弹回", async () => {
    const el = await mount(`<kite-player playlists="100"></kite-player>`);
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".bar-text")?.click();
    await settle(el);
    root.querySelector<HTMLButtonElement>(".dots [data-go='lyrics']")?.click();
    await settle(el);
    const line = root.querySelectorAll<HTMLElement>(".lines .line")[0];
    if (!line) throw new Error("没有歌词行");
    const y = () => parseFloat(/translateY\(([-\d.]+)px\)/.exec(line.style.transform)?.[1] ?? "NaN");
    const start = y();
    touch(line, "pointerdown", 100, 100);
    touch(line, "pointermove", 100, 400);
    touch(line, "pointermove", 100, 1100);
    expect(y() - start).toBe(80);
    await new Promise((r) => setTimeout(r, 120));
    touch(line, "pointerup", 100, 1100);
    expect(y()).toBe(start);
  });

  it("播放模式按钮循环切换", async () => {
    const el = await mount(`<kite-player playlists="100"></kite-player>`);
    const root = shadow(el);
    const btn = root.querySelector<HTMLButtonElement>(".ctl .mode");
    btn?.click();
    await settle(el);
    expect(player.state.mode).toBe("one");
    expect(root.querySelector(".kp")?.getAttribute("data-pm")).toBe("one");
    expect(btn?.getAttribute("aria-label")).toContain("单曲循环");
  });

  it("面板封面缺失时隐藏碎图,由占位样式兜底", async () => {
    const bare = track("9", { title: "无封面", album: { id: "al", name: "晴朗的周三", cover: "" } });
    player.setSource(fakeSource({ ...playlist, tracks: [bare, track("2", { title: "慢车" })] }));
    const el = await mount(`<kite-player playlists="100"></kite-player>`);
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".bar .toggle")?.click();
    await settle(el);
    for (const sel of [".cover > img", ".disc-img > img"]) {
      const img = root.querySelector<HTMLImageElement>(sel);
      if (!img) throw new Error(`没有封面图片:${sel}`);
      expect(img.hasAttribute("src"), sel).toBe(false);
      expect(getComputedStyle(img).visibility, sel).toBe("hidden");
    }
  });

  it("封面加载失败后切歌,成功加载的新封面恢复显示", async () => {
    const broken = track("9", { album: { id: "al", name: "损坏封面", cover: "https://example.com/broken.jpg" } });
    const next = track("2", { title: "慢车" });
    player.setSource(fakeSource({ ...playlist, tracks: [broken, next] }));
    const el = await mount(`<kite-player playlists="100"></kite-player>`);
    const root = shadow(el);
    const selectors = [".cover > img", ".disc-img > img"];
    for (const sel of selectors) {
      const img = root.querySelector<HTMLImageElement>(sel);
      if (!img) throw new Error(`没有封面图片:${sel}`);
      img.dispatchEvent(new Event("error"));
      expect(getComputedStyle(img).visibility, sel).toBe("hidden");
    }

    player.next();
    await settle(el);
    expect(player.state.current?.id).toBe("2");
    for (const sel of selectors) {
      const img = root.querySelector<HTMLImageElement>(sel);
      if (!img) throw new Error(`没有封面图片:${sel}`);
      expect(img.getAttribute("src"), sel).toBe(next.album.cover);
      img.dispatchEvent(new Event("load"));
      expect(getComputedStyle(img).visibility, sel).not.toBe("hidden");
    }
  });

  it("播放列表抽屉:列出歌曲,VIP 歌不能播并给出提示", async () => {
    const el = await mount(`<kite-player playlists="100"></kite-player>`);
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".bar .open-queue")?.click();
    await settle(el);
    expect(root.querySelector(".kp")?.hasAttribute("data-sheet")).toBe(true);
    const rows = root.querySelectorAll<HTMLButtonElement>(".list .row");
    expect(rows).toHaveLength(3);
    expect(rows[0]?.classList.contains("cur")).toBe(true);
    expect(rows[2]?.classList.contains("locked")).toBe(true);
    rows[2]?.click();
    await settle(el);
    expect(root.querySelector(".toast")?.textContent).toContain("VIP");
    rows[1]?.click();
    expect(player.state.current?.id).toBe("2");
  });

  it("抽屉打开后,其它歌单的标签显示歌单名", async () => {
    const el = await mount(`<kite-player playlists="100,200"></kite-player>`);
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".bar .open-queue")?.click();
    await settle(el);
    await settle(el);
    const tabs = [...root.querySelectorAll<HTMLButtonElement>(".tabs button")].map((b) => b.textContent);
    expect(tabs).toEqual(["写作时听", "写作时听"]);
  });

  it("快速切换标签:先点的歌单晚返回,不覆盖后点的", async () => {
    const pending = new Map<string, (p: Playlist) => void>();
    player.setSource({
      ...fakeSource(playlist),
      playlist: (id) => (id === "100" ? Promise.resolve(playlist) : new Promise((resolve) => pending.set(id, resolve))),
    });
    const el = await mount(`<kite-player playlists="100,200,300"></kite-player>`);
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".bar .open-queue")?.click();
    await settle(el);
    const tab = (id: string) => root.querySelector<HTMLButtonElement>(`.tabs [data-id="${id}"]`);
    tab("200")?.click();
    tab("300")?.click();
    await settle(el);
    expect(root.querySelector(".list .empty")?.textContent).toContain("加载中");
    pending.get("300")?.({ ...playlist, id: "300", name: "后点的", tracks: [track("9", { title: "后点的歌" })] });
    await settle(el);
    pending.get("200")?.({ ...playlist, id: "200", name: "先点的" });
    await settle(el);
    expect(tab("300")?.getAttribute("aria-selected")).toBe("true");
    expect([...root.querySelectorAll(".list .row-title .ell")].map((n) => n.textContent)).toEqual(["后点的歌"]);
    expect(root.querySelector(".moderow .src")?.textContent).toContain("后点的");
  });

  it("抽屉打开时移除元素:停止观察标签条;放回后重新观察", async () => {
    const original = globalThis.ResizeObserver;
    const watching = new Set<Element>();
    globalThis.ResizeObserver = class {
      private own = new Set<Element>();
      observe(target: Element): void {
        if (!target.classList.contains("tabs")) return;
        this.own.add(target);
        watching.add(target);
      }
      unobserve(): void {}
      disconnect(): void {
        for (const target of this.own) watching.delete(target);
        this.own.clear();
      }
    } as unknown as typeof ResizeObserver;
    try {
      const el = await mount(`<kite-player playlists="100,200"></kite-player>`);
      shadow(el).querySelector<HTMLButtonElement>(".bar .open-queue")?.click();
      await settle(el);
      await settle(el);
      expect(watching.size).toBe(1);
      el.remove();
      expect(watching.size).toBe(0);
      document.body.append(el);
      await settle(el);
      expect(watching.size).toBe(1);
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  it("标签条滚动到一半时移除元素:放回后仍能把选中的标签对齐到中间", async () => {
    const proto = HTMLElement.prototype;
    const sizes = { offsetLeft: 300, offsetWidth: 50, clientWidth: 100 };
    const original = Object.fromEntries(Object.keys(sizes).map((k) => [k, Object.getOwnPropertyDescriptor(proto, k)]));
    for (const [k, value] of Object.entries(sizes)) Object.defineProperty(proto, k, { configurable: true, value });
    try {
      const el = await mount(`<kite-player playlists="100,200"></kite-player>`);
      const root = shadow(el);
      root.querySelector<HTMLButtonElement>(".bar .open-queue")?.click();
      await settle(el);
      await settle(el);
      const tabs = root.querySelector(".tabs") as HTMLElement;
      expect(tabs.scrollLeft).toBe(275);
      tabs.scrollLeft = 0;
      root.querySelector<HTMLButtonElement>('.tabs [data-id="200"]')?.click();
      await el.updateComplete;
      await Promise.resolve();
      el.remove();
      document.body.append(el);
      await settle(el);
      expect(tabs.scrollLeft).toBe(275);
    } finally {
      for (const [k, d] of Object.entries(original)) {
        if (d) Object.defineProperty(proto, k, d);
        else delete (proto as unknown as Record<string, unknown>)[k];
      }
    }
  });

  it("没有 ResizeObserver 时监听窗口 resize:移除后不残留,放回后恢复且只绑一次", async () => {
    const original = globalThis.ResizeObserver;
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = undefined;
    let listeners = 0;
    const { addEventListener, removeEventListener } = window;
    window.addEventListener = ((...args: Parameters<typeof addEventListener>) => {
      if (args[0] === "resize") listeners++;
      addEventListener.apply(window, args);
    }) as typeof addEventListener;
    window.removeEventListener = ((...args: Parameters<typeof removeEventListener>) => {
      if (args[0] === "resize") listeners--;
      removeEventListener.apply(window, args);
    }) as typeof removeEventListener;
    try {
      const el = await mount(`<kite-player playlists="100,200"></kite-player>`);
      const closed = listeners;
      shadow(el).querySelector<HTMLButtonElement>(".bar .open-queue")?.click();
      await settle(el);
      await settle(el);
      expect(listeners).toBe(closed + 1);
      el.remove();
      expect(listeners).toBe(0);
      document.body.append(el);
      await settle(el);
      expect(listeners).toBe(closed + 1);
    } finally {
      globalThis.ResizeObserver = original;
      window.addEventListener = addEventListener;
      window.removeEventListener = removeEventListener;
    }
  });

  it("试听歌:播放条与抽屉行标「仅试听」,不锁定,点击照常播放", async () => {
    const trial = track("9", { title: "远方的信", access: "vip", playable: false, trial: true });
    player.setSource(fakeSource({ ...playlist, tracks: [trial, track("2", { title: "慢车" })] }));
    const el = await mount(`<kite-player playlists="100"></kite-player>`);
    const root = shadow(el);
    expect(player.state.current?.id).toBe("9"); // 初始队列把试听歌当能播的起点
    expect(root.querySelector(".bar-line .rtag.trial")?.textContent).toBe("仅试听");

    root.querySelector<HTMLButtonElement>(".bar .open-queue")?.click();
    await settle(el);
    const rows = root.querySelectorAll<HTMLButtonElement>(".list .row");
    expect(rows[0]?.classList.contains("locked")).toBe(false);
    expect(rows[0]?.querySelector(".rtag.trial")?.textContent).toBe("仅试听");
    expect(rows[0]?.querySelector(".lock")).toBeNull(); // 显示时长而不是锁
    rows[0]?.click();
    await settle(el);
    expect(player.state.playing).toBe(true);
    expect(root.querySelector(".toast")?.textContent ?? "").not.toContain("VIP");

    root.querySelector<HTMLButtonElement>(".bar-text")?.click(); // 展开面板,封面页的标签也带「仅试听」
    await settle(el);
    expect(root.querySelector(".access-tag")?.textContent).toBe("仅试听 · VIP");
  });
});

describe("<kite-track>", () => {
  it("封面缺失或加载失败时隐藏碎图,由占位样式兜底", async () => {
    const bare = track("9", { title: "无封面", album: { id: "al", name: "晴朗的周三", cover: "" } });
    player.setSource(fakeSource({ ...playlist, tracks: [bare] }));
    for (const size of ["s", "m", "l"]) {
      const el = await mount(`<kite-track song="9" size="${size}"></kite-track>`);
      const imgs = [...shadow(el).querySelectorAll<HTMLImageElement>(".cover img, .amb img")];
      expect(imgs.length, size).toBeGreaterThan(0);
      for (const img of imgs) {
        expect(img.hasAttribute("src"), size).toBe(false);
        expect(getComputedStyle(img).visibility, size).toBe("hidden");
      }
    }
  });

  it("封面加载失败后更换歌曲,正常封面和背景恢复显示", async () => {
    const broken = track("9", { album: { id: "al", name: "损坏封面", cover: "https://example.com/broken.jpg" } });
    player.setSource(fakeSource({ ...playlist, tracks: [broken, ...playlist.tracks] }));
    for (const size of ["s", "m", "l"]) {
      const el = await mount(`<kite-track song="9" size="${size}"></kite-track>`);
      const root = shadow(el);
      const images = [...root.querySelectorAll<HTMLImageElement>(".cover img, .amb img")];
      expect(images.length, size).toBeGreaterThan(0);
      for (const img of images) {
        img.dispatchEvent(new Event("error"));
        expect(getComputedStyle(img).visibility, size).toBe("hidden");
      }
      el.setAttribute("song", "2");
      await settle(el);
      for (const img of root.querySelectorAll<HTMLImageElement>(".cover img, .amb img")) {
        expect(img.getAttribute("src"), size).toBe(playlist.tracks[1]?.album.cover);
        img.dispatchEvent(new Event("load"));
        expect(getComputedStyle(img).visibility, size).not.toBe("hidden");
      }
    }
  });

  it("三种尺寸都能渲染,点播放与播放器同步", async () => {
    for (const size of ["s", "m", "l"]) {
      const el = await mount(`<kite-track song="2" size="${size}"></kite-track>`);
      const root = shadow(el);
      expect(root.querySelector(`.card.${size}`)).not.toBeNull();
      expect(root.textContent).toContain("慢车");
    }
    const el = await mount(`<kite-track song="2" size="m"></kite-track>`);
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".play")?.click();
    await settle(el);
    expect(player.state.current?.id).toBe("2");
    expect(root.querySelector(".card")?.classList.contains("cur")).toBe(true);
    expect(root.querySelector(".card")?.classList.contains("playing")).toBe(true);
  });

  it("署名行期间预览第一句,开始播放后不会变空", async () => {
    const credited = {
      lines: [
        { time: 0, text: "作词 : 林间" },
        { time: 1000, text: "风吹过来" },
      ],
      chorus: [],
      instrumental: false,
    };
    player.setSource({ ...fakeSource(playlist), lyrics: async () => credited });
    const el = await mount(`<kite-track song="2" size="m"></kite-track>`);
    const root = shadow(el);
    expect(root.querySelector(".lyric-line")?.textContent).toBe("风吹过来");
    root.querySelector<HTMLButtonElement>(".play")?.click();
    await settle(el);
    await settle(el);
    expect(player.state.lyricIndex).toBe(0);
    expect(root.querySelector(".lyric-line")?.textContent).toBe("风吹过来");
    expect(root.querySelector(".lyric-line")?.classList.contains("live")).toBe(false);
  });

  it("VIP 歌标为不可播,不会开始播放", async () => {
    const el = await mount(`<kite-track song="3" size="s"></kite-track>`);
    const root = shadow(el);
    expect(root.querySelector(".card")?.classList.contains("locked")).toBe(true);
    expect(root.textContent).toContain("VIP 歌曲");
    root.querySelector<HTMLButtonElement>(".play")?.click();
    await settle(el);
    expect(player.state.current?.id).not.toBe("3");
  });

  it("试听歌卡片:不锁定,带「仅试听」标签,点击照常播放", async () => {
    const trial = track("9", { title: "远方的信", access: "vip", playable: false, trial: true });
    player.setSource(fakeSource({ ...playlist, tracks: [...playlist.tracks, trial] }));
    for (const size of ["s", "m", "l"]) {
      const el = await mount(`<kite-track song="9" size="${size}"></kite-track>`);
      const root = shadow(el);
      expect(root.querySelector(".card")?.classList.contains("locked"), size).toBe(false);
      expect(root.querySelector(".tg.trial")?.textContent, size).toBe("仅试听");
    }
    const el = await mount(`<kite-track song="9" size="m"></kite-track>`);
    const root = shadow(el);
    root.querySelector<HTMLButtonElement>(".play")?.click();
    await settle(el);
    expect(player.state.current?.id).toBe("9");
    expect(player.state.playing).toBe(true);
  });

  it("加载失败时显示原因", async () => {
    const el = await mount(`<kite-track song="404"></kite-track>`);
    expect(shadow(el).textContent).toContain("暂时无法显示");
  });
});

describe("<kite-playlist>", () => {
  it("列出曲目,点某一首从那首开始播放整个歌单", async () => {
    const el = await mount(`<kite-playlist playlist="100"></kite-playlist>`);
    const root = shadow(el);
    expect(root.querySelector(".name")?.textContent).toBe("写作时听");
    const rows = root.querySelectorAll<HTMLButtonElement>(".row");
    expect(rows).toHaveLength(3);
    rows[1]?.click();
    await settle(el);
    expect(player.state.playlist?.id).toBe("100");
    expect(player.state.current?.id).toBe("2");
    expect(rows[1]?.classList.contains("cur")).toBe(true);
  });

  it("试听行带「仅试听」徽标,点击照常播放", async () => {
    const trial = track("9", { title: "远方的信", access: "vip", playable: false, trial: true });
    player.setSource(fakeSource({ ...playlist, tracks: [trial, track("2", { title: "慢车" })] }));
    const el = await mount(`<kite-playlist playlist="100"></kite-playlist>`);
    const root = shadow(el);
    const rows = root.querySelectorAll<HTMLButtonElement>(".row");
    expect(rows[0]?.classList.contains("locked")).toBe(false);
    expect(rows[0]?.querySelector(".tg.trial")?.textContent).toBe("仅试听");
    rows[0]?.click();
    await settle(el);
    expect(player.state.current?.id).toBe("9");
    expect(player.state.playing).toBe(true);
  });
});

describe("紧凑布局", () => {
  it("卡片宽度不超过阈值时宿主带 data-narrow,尺寸变了重新判断", async () => {
    const observers: ((width: number) => void)[] = [];
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(private cb: ResizeObserverCallback) {}
      observe(): void {
        observers.push((width) =>
          this.cb([{ contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver),
        );
      }
      unobserve(): void {}
      disconnect(): void {}
    } as unknown as typeof ResizeObserver;
    try {
      const el = await mount(`<kite-track song="2" size="m"></kite-track>`);
      const resize = observers.at(-1);
      resize?.(500);
      expect(el.hasAttribute("data-narrow")).toBe(true);
      resize?.(600);
      expect(el.hasAttribute("data-narrow")).toBe(false);
      resize?.(490);
      el.setAttribute("size", "s");
      resize?.(490);
      expect(el.hasAttribute("data-narrow"), "小卡片的阈值是 480").toBe(false);
    } finally {
      globalThis.ResizeObserver = original;
    }
  });
});
