import { KitePlaylistElement } from "./kite-playlist";
import { register } from "./register";

export * from "../index";
export { KitePlaylistElement };

// 只注册 <kite-playlist>。导入即注册,因此列在 package.json 的 sideEffects 里。
register("kite-playlist", KitePlaylistElement);

declare global {
  interface HTMLElementTagNameMap {
    "kite-playlist": KitePlaylistElement;
  }
}
