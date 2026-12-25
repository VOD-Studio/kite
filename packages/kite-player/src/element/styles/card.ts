import { unsafeCSS } from "lit";
import base from "./base.css?raw";
import card from "./card.css?raw";
import cardDark from "./card.dark.css?raw";
import { withDark } from "./dark";

/** <kite-track> 与 <kite-playlist> 共用的样式表(浏览器支持时用 adoptedStyleSheets,同类元素共享一份)。源码是本包自己的 CSS。 */
export const cardSheet = unsafeCSS(base + card + withDark(cardDark));
