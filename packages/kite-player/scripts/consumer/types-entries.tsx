// 单元素与 hooks 入口的声明:各自单独可用,标签名能推断出元素类型。
import { KitePlayerElement } from "@violetjs/kite-player/element/player";
import { KitePlaylistElement } from "@violetjs/kite-player/element/playlist";
import { KiteTrackElement } from "@violetjs/kite-player/element/track";
import {
  type PlayerState,
  type UsePlayerOptions,
  usePlaybackTime,
  usePlayer,
  usePlayerState,
} from "@violetjs/kite-player/react/hooks";

export const player: KitePlayerElement = document.createElement("kite-player");
export const track: KiteTrackElement = document.createElement("kite-track");
export const playlist: KitePlaylistElement = document.createElement("kite-playlist");
export const classes = [KitePlayerElement, KiteTrackElement, KitePlaylistElement];

export function Headless(options: UsePlayerOptions) {
  const core = usePlayer(options);
  const state: PlayerState = usePlayerState();
  const time: number = usePlaybackTime();
  return (
    <button type="button" data-time={time} onClick={() => void core.toggle()}>
      {state.current?.title}
    </button>
  );
}
