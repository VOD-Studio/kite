import { KitePlayerElement } from "./kite-player";
import { KitePlaylistElement } from "./kite-playlist";
import { KiteTrackElement } from "./kite-track";
import { register } from "./register";

/**
 * define 注册全部元素:<kite-player> / <kite-track> / <kite-playlist>。可以重复调用,服务端渲染时什么也不做。
 * 它引用三个元素的实现,只需要其中一个时改用 `/element/player` 等单元素入口。
 */
export function define(): void {
  register("kite-player", KitePlayerElement);
  register("kite-track", KiteTrackElement);
  register("kite-playlist", KitePlaylistElement);
}
