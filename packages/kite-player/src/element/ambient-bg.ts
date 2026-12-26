import { html, type ReactiveController, type ReactiveControllerHost, type TemplateResult } from "lit";
import { canAnimate } from "./util";

/** 光感背景需要宿主提供的全部能力;不接触宿主的其它状态。 */
export interface AmbientBgDeps {
  /** 光感背景所在的 shadow root。 */
  root(): ParentNode;
  /** 当前曲目的封面地址(无曲目或无封面时为空字符串)。 */
  coverSrc(): string;
  /** 面板当前是否显示在页面里。 */
  isVisible(): boolean;
}

type AmbientStatus = "idle" | "loading" | "ready" | "error";

/**
 * AmbientBg 是 <kite-player> 面板的光感背景:封面图加载与跨域降级、过期请求拦截、
 * 离屏小画布双线性柔化、平均亮度压暗与右下角光斑取色、换歌交叉淡化及失败恢复。
 * 作为 Lit 控制器随宿主挂载 / 更新 / 移除,卸载时取消在途加载与淡出动画。
 */
export class AmbientBg implements ReactiveController {
  private connected = false;
  private wasVisible = false;
  private activeSrc: string | null = null;
  private status: AmbientStatus = "idle";
  /** 每次发起或取消加载递增;过期图片回调据此放弃,不覆盖新曲目。 */
  private token = 0;
  private loading: HTMLImageElement | null = null;
  private fadeAnim: Animation | null = null;
  private fadeEl: HTMLCanvasElement | null = null;

  constructor(
    private readonly host: ReactiveControllerHost,
    private readonly deps: AmbientBgDeps,
  ) {
    host.addController(this);
  }

  hostConnected(): void {
    this.connected = true;
    // 面板显示着被移走又放回:重新检查一次,若上次加载被中断则重新拉图绘制。
    if (this.deps.isVisible()) this.host.requestUpdate();
  }

  hostDisconnected(): void {
    this.connected = false;
    this.wasVisible = false;
    this.cancelLoad();
    this.clearFade();
    if (this.status !== "ready") {
      this.activeSrc = null;
      this.status = "idle";
    }
  }

  hostUpdated(): void {
    if (!this.connected) return;
    const visible = this.deps.isVisible();
    if (!visible) {
      this.wasVisible = false;
      this.cancelLoad();
      this.clearFade();
      if (this.status !== "ready") {
        this.activeSrc = null;
        this.status = "idle";
      }
      return;
    }
    const fade = this.wasVisible;
    this.wasVisible = true;
    this.sync(fade);
  }

  /** render 返回面板的光感背景模板(小画布、薄雾、两处光斑、压暗、颗粒与局部压暗层),由宿主嵌入。 */
  render(): TemplateResult {
    return html`<div class="stage-amb">
      <div class="amb"><canvas width="32" height="48"></canvas><span class="veil"></span><span class="spot spot-a"></span><span class="spot spot-b"></span><span class="dim"></span><span class="grain"></span></div>
      <div class="scrim"></div>
    </div>`;
  }

  /**
   * sync 用当前封面画面板的光感背景:整张封面缩到 40×40,取中间一块缩到 8×12,再放大到 32×48 的画布,
   * 画布由 CSS 拉满面板。两次双线性缩放就是一层很重的模糊,不需要每帧做滤镜,展开动画不掉帧。
   * 封面允许跨域读取(网易云图床返回 Access-Control-Allow-Origin: *)时,再取右下角的颜色作为光斑,
   * 并按平均亮度算出还要压暗多少,让背景落到主题的目标亮度(--kite-amb-target),白字和小字都看得清;
   * 不允许读取时按 --kite-amb-dim 的默认值压暗。没有封面或加载失败时显示中性底色。
   * fade 时旧背景淡出(面板开着时换歌)。
   */
  private sync(fade: boolean): void {
    const amb = this.deps.root().querySelector<HTMLElement>(".amb");
    const canvas = amb?.querySelector<HTMLCanvasElement>(":scope > canvas:not(.xfade)");
    const ctx = canvas?.getContext("2d");
    if (!amb || !canvas || !ctx) return;

    const src = this.deps.coverSrc();
    if (src === this.activeSrc && this.status !== "idle") return;

    this.cancelLoad();
    const token = ++this.token;
    this.activeSrc = src;

    if (!src) {
      this.draw(amb, canvas, ctx, null, false, fade, false);
      return;
    }

    this.status = "loading";
    // 先按跨域方式加载以便取色;图床不允许跨域时改用普通方式,只画背景。
    const load = (cors: boolean) => {
      const img = new Image();
      this.loading = img;
      if (cors) img.crossOrigin = "anonymous";
      img.decoding = "async";
      img.onload = () => {
        if (!this.connected || token !== this.token) return;
        this.loading = null;
        this.draw(amb, canvas, ctx, img, cors, fade, false);
      };
      img.onerror = () => {
        if (!this.connected || token !== this.token) return;
        this.loading = null;
        if (cors) load(false);
        else this.draw(amb, canvas, ctx, null, false, fade, true);
      };
      img.src = ambientUrl(src);
    };
    load(true);
  }

  private draw(
    amb: HTMLElement,
    canvas: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D,
    img: HTMLImageElement | null,
    readable: boolean,
    fade: boolean,
    failed: boolean,
  ): void {
    const wasEmpty = amb.hasAttribute("data-empty");
    this.clearFade();
    this.status = failed ? "error" : "ready";
    if (fade && !wasEmpty && canAnimate(canvas)) {
      const old = canvas.cloneNode() as HTMLCanvasElement;
      old.classList.add("xfade");
      old.getContext("2d")?.drawImage(canvas, 0, 0);
      canvas.after(old);
      const anim = old.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 600,
        easing: "ease-out",
        fill: "forwards",
      });
      this.fadeEl = old;
      this.fadeAnim = anim;
      const finish = () => {
        old.remove();
        if (this.fadeEl === old) {
          this.fadeEl = null;
          this.fadeAnim = null;
        }
      };
      anim.finished.then(finish, finish);
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    amb.toggleAttribute("data-empty", !img);
    amb.style.removeProperty("--amb-dim");
    amb.style.removeProperty("--amb-tint");
    if (!img) return;
    const mid = document.createElement("canvas");
    mid.width = mid.height = 40;
    const tiny = document.createElement("canvas");
    tiny.width = 8;
    tiny.height = 12;
    const mctx = mid.getContext("2d", { willReadFrequently: true });
    const tctx = tiny.getContext("2d");
    if (!mctx || !tctx) return;
    mctx.imageSmoothingQuality = tctx.imageSmoothingQuality = ctx.imageSmoothingQuality = "high";
    mctx.drawImage(img, 0, 0, 40, 40);
    tctx.drawImage(mid, 8, 4, 24, 32, 0, 0, tiny.width, tiny.height);
    ctx.drawImage(tiny, 0, 0, canvas.width, canvas.height);
    if (!readable) return;
    try {
      const css = getComputedStyle(amb);
      const veil = parseVeil(css.getPropertyValue("--kite-amb-veil"));
      const target = parseFloat(css.getPropertyValue("--kite-amb-target")) || 0.12;
      const { luminance, tint } = palette(mctx.getImageData(0, 0, 40, 40).data, veil);
      // 叠黑色 a 后各通道乘以 (1 - a),亮度约乘以 (1 - a)^2.2。
      const dim = luminance > target ? 1 - (target / luminance) ** (1 / 2.2) : 0;
      amb.style.setProperty("--amb-dim", String(Math.round(Math.min(dim, 0.7) * 100) / 100));
      amb.style.setProperty("--amb-tint", tint);
    } catch {
      // 画布被跨域图片污染时读不到像素,只用默认的压暗。
    }
  }

  private cancelLoad(): void {
    this.token++;
    if (!this.loading) return;
    this.loading.onload = null;
    this.loading.onerror = null;
    this.loading = null;
  }

  private clearFade(): void {
    this.fadeAnim?.cancel();
    this.fadeAnim = null;
    this.fadeEl?.remove();
    this.fadeEl = null;
  }
}

/** ambientUrl 背景只需要很小的图:网易云图床支持 ?param=宽y高 缩略,其它地址原样使用。 */
function ambientUrl(src: string): string {
  if (!/(^|\.)music\.126\.net\//.test(src.replace(/^https?:\/\//, ""))) return src;
  return `${src}${src.includes("?") ? "&" : "?"}param=96y96`;
}

/** parseVeil 读出薄雾的颜色与不透明度(rgba(...)),读不出来时当作没有薄雾。 */
function parseVeil(value: string): [number, number, number, number] {
  const m = value.match(/rgba?\(([^)]+)\)/);
  const n = m?.[1]?.split(",").map((v) => parseFloat(v)) ?? [];
  return n.length >= 3 ? [n[0] ?? 0, n[1] ?? 0, n[2] ?? 0, n[3] ?? 1] : [0, 0, 0, 0];
}

/** palette 从 40×40 的像素里算叠上薄雾之后的平均相对亮度,以及右下四分之一的平均色(光斑颜色)。 */
function palette(px: Uint8ClampedArray, veil: [number, number, number, number]): { luminance: number; tint: string } {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  let lum = 0;
  let n = 0;
  let tr = 0;
  let tg = 0;
  let tb = 0;
  let tn = 0;
  for (let y = 0; y < 40; y++) {
    for (let x = 0; x < 40; x++) {
      const i = (y * 40 + x) * 4;
      const r = px[i] ?? 0;
      const g = px[i + 1] ?? 0;
      const b = px[i + 2] ?? 0;
      const [vr, vg, vb, va] = veil;
      lum +=
        0.2126 * lin(r * (1 - va) + vr * va) +
        0.7152 * lin(g * (1 - va) + vg * va) +
        0.0722 * lin(b * (1 - va) + vb * va);
      n++;
      if (x >= 20 && y >= 20) {
        tr += r;
        tg += g;
        tb += b;
        tn++;
      }
    }
  }
  const avg = (c: number) => Math.round(c / Math.max(tn, 1));
  return { luminance: lum / Math.max(n, 1), tint: `rgb(${avg(tr)}, ${avg(tg)}, ${avg(tb)})` };
}
