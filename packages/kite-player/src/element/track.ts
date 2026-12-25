import { KiteTrackElement } from "./kite-track";
import { register } from "./register";

export * from "../index";
export { KiteTrackElement };

// 只注册 <kite-track>。导入即注册,因此列在 package.json 的 sideEffects 里。
register("kite-track", KiteTrackElement);

declare global {
  interface HTMLElementTagNameMap {
    "kite-track": KiteTrackElement;
  }
}
