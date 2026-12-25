import { createElement, forwardRef, type HTMLAttributes } from "react";
import { KitePlayerElement } from "../element/kite-player";
import { KitePlaylistElement } from "../element/kite-playlist";
import { KiteTrackElement } from "../element/kite-track";
import { register } from "../element/register";

// 三个组件只是对应自定义元素的薄封装:属性都是字符串,React 18 / 19 都按 attribute 传下去。
// 元素在第一次渲染时注册(服务端渲染时 customElements 不存在,register 会跳过)。
// 每个组件只引用自己的元素;wrap 调用标成纯调用,使用方的打包器才能去掉没用到的组件连同它的元素实现。

type Theme = "auto" | "light" | "dark";
type ElementProps = Omit<HTMLAttributes<HTMLElement>, "children">;

export interface KitePlayerProps extends ElementProps {
  /** 公开模式地址,如 https://music.example.com。 */
  api?: string;
  /** 播放列表里列出的歌单 ID,逗号分隔;第一个是初始队列。 */
  playlists?: string;
  theme?: Theme;
  /**
   * 页面向下滚动时自动收成圆盘;设为 "none" 则保持展开。
   * @defaultValue "scroll"
   */
  collapse?: "scroll" | "none";
  /**
   * 首次挂载时的初始形态,仅在挂载时读取一次,之后不随属性变化重置。
   * @defaultValue "bar"
   */
  initial?: "bar" | "orb";
  /**
   * 播放器在桌面上的停靠侧;手机上始终固定为底部通栏。
   * @defaultValue "right"
   */
  position?: "right" | "left" | "center";
}

export interface KiteTrackProps extends ElementProps {
  /** 歌曲 ID。 */
  song: string;
  size?: "s" | "m" | "l";
  theme?: Theme;
  api?: string;
}

export interface KitePlaylistProps extends ElementProps {
  /** 歌单 ID。 */
  playlist: string;
  size?: "m" | "l";
  theme?: Theme;
  api?: string;
}

function wrap<E extends HTMLElement, P extends object>(
  tag: string,
  ctor: CustomElementConstructor & { prototype: E },
  displayName: string,
) {
  const component = forwardRef<E, P>((props, ref) => {
    register(tag, ctor);
    return createElement(tag, { ...props, ref });
  });
  component.displayName = displayName;
  return component;
}

/** <KitePlayer>:页面级的悬浮播放器,ref 拿到元素后可以调 open() / close()。 */
export const KitePlayer = /* @__PURE__ */ wrap<KitePlayerElement, KitePlayerProps>(
  "kite-player",
  KitePlayerElement,
  "KitePlayer",
);
/** <KiteTrack>:单曲卡片。 */
export const KiteTrack = /* @__PURE__ */ wrap<KiteTrackElement, KiteTrackProps>(
  "kite-track",
  KiteTrackElement,
  "KiteTrack",
);
/** <KitePlaylist>:歌单卡片。 */
export const KitePlaylist = /* @__PURE__ */ wrap<KitePlaylistElement, KitePlaylistProps>(
  "kite-playlist",
  KitePlaylistElement,
  "KitePlaylist",
);
