// 样式源码是同目录的 .css 文件。Shadow DOM 的样式必须随 JS 分发(<script> 引入时也只需要一个文件),
// 所以构建时把它们压缩后内联成字符串(见 tsup.config.ts 的 rawCss)。
// 播放器与卡片各一个模块、共用 base.css:只用其中一类的页面不会带上另一类的样式。
// 使用方只需覆盖 --kite-* 变量,或用 ::part() 微调;内部类名不是公开接口。
import { unsafeCSS } from "lit";
import base from "./base.css?raw";
import { withDark } from "./dark";
import player from "./player.css?raw";
import playerDark from "./player.dark.css?raw";

/** <kite-player>的样式表(浏览器支持时用 adoptedStyleSheets,同类元素共享一份)。源码是本包自己的 CSS。 */
export const playerSheet = unsafeCSS(base + player + withDark(playerDark));
