import { KitePlayerElement } from "./kite-player";
import { register } from "./register";

export * from "../index";
export { KitePlayerElement };

// 只注册 <kite-player>。导入即注册,因此列在 package.json 的 sideEffects 里。
register("kite-player", KitePlayerElement);

declare global {
  interface HTMLElementTagNameMap {
    "kite-player": KitePlayerElement;
  }
}
