// Package cloud 提供音乐云盘命令(issue #30)。
//
// 云盘歌曲字段与配额摘要通用表格放不下,人类可读输出自渲染;--json 与其它命令一致(protojson)。
// 全部子命令均需登录态;写操作(del/match)强制走 kit.ConfirmFatal(--yes / 非 TTY 安全 / TTY y/N 确认)。
package cloud

import (
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"

	"github.com/mattn/go-runewidth"
	"github.com/spf13/cobra"
	"google.golang.org/protobuf/proto"

	mmpb "github.com/VOD-Studio/kite/gen/go/netease/music/v1"
	"github.com/VOD-Studio/kite/internal/cli/kit"
	authendpoint "github.com/VOD-Studio/kite/internal/netease/endpoint/auth"
	cloudendpoint "github.com/VOD-Studio/kite/internal/netease/endpoint/cloud"
)

// NewCommand 创建 cloud 命令组。
func NewCommand(k *kit.Kit) *cobra.Command {
	c := &cobra.Command{
		Use:   "cloud",
		Short: "音乐云盘相关命令",
		Args:  cobra.NoArgs,
	}
	c.AddCommand(newList(k), newDetail(k), newDel(k), newMatch(k))
	rpcs := map[string][]string{
		"list":   {"CloudService/GetCloudSongs"},
		"detail": {"CloudService/GetCloudSongDetail"},
		"del":    {"CloudService/DeleteCloudSongs"},
		"match":  {"CloudService/MatchCloudSong"},
	}
	for _, sub := range c.Commands() {
		if r, ok := rpcs[sub.Name()]; ok {
			kit.AnnotateRpcs(sub, r...)
		}
	}
	return c
}

// render 双态输出:人类可读走 human,其余(--json / 管道)走 kit 的统一 JSON。
func render[T proto.Message](k *kit.Kit, v T, human func(io.Writer, T)) error {
	if k.HumanOutput() {
		human(k.OutWriter(), v)
		return nil
	}
	return k.Render(v)
}

func newList(k *kit.Kit) *cobra.Command {
	var limit int
	var offset int
	c := &cobra.Command{
		Use:   "list",
		Short: "云盘歌曲列表(登录态)",
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			if limit <= 0 {
				return fmt.Errorf("%w:--limit 必须大于 0", kit.ErrUsage)
			}
			if offset < 0 {
				return fmt.Errorf("%w:--offset 不能为负数", kit.ErrUsage)
			}
			if err := k.RequireLogin(); err != nil {
				return err
			}
			req := &mmpb.GetCloudSongsRequest{Limit: int32(limit), Offset: int32(offset)}
			resp, err := kit.Exec(k, k.CookieCtx(), cloudendpoint.List, req)
			if err != nil {
				return err
			}
			return render(k, resp, renderCloudListHuman)
		},
	}
	c.Flags().IntVar(&limit, "limit", 30, "每页数量")
	c.Flags().IntVar(&offset, "offset", 0, "偏移量")
	return c
}

func newDetail(k *kit.Kit) *cobra.Command {
	var idsFlag string
	c := &cobra.Command{
		Use:   "detail [id...]",
		Short: "云盘歌曲详情(登录态)",
		RunE: func(_ *cobra.Command, args []string) error {
			ids, err := resolveSongIDs(idsFlag, args)
			if err != nil {
				return err
			}
			if err := k.RequireLogin(); err != nil {
				return err
			}
			resp, err := kit.Exec(k, k.CookieCtx(), cloudendpoint.Detail, &mmpb.GetCloudSongDetailRequest{SongIds: ids})
			if err != nil {
				return err
			}
			return render(k, resp, renderCloudDetailHuman)
		},
	}
	c.Flags().StringVar(&idsFlag, "ids", "", "云盘歌曲 ID,逗号分隔")
	return c
}

func newDel(k *kit.Kit) *cobra.Command {
	var idsFlag string
	c := &cobra.Command{
		Use:   "del [id...]",
		Short: "删除云盘歌曲(写操作,登录态)",
		RunE: func(_ *cobra.Command, args []string) error {
			ids, err := resolveSongIDs(idsFlag, args)
			if err != nil {
				return err
			}
			if err := k.RequireLogin(); err != nil {
				return err
			}
			if err := k.ConfirmFatal(fmt.Sprintf("从云盘删除歌曲 %s(不可恢复)", formatIDList(ids))); err != nil {
				return err
			}
			resp, err := kit.Exec(k, k.CookieCtx(), cloudendpoint.Delete, &mmpb.DeleteCloudSongsRequest{SongIds: ids})
			if err != nil {
				return err
			}
			return render(k, resp, func(w io.Writer, v *mmpb.DeleteCloudSongsResponse) {
				renderCloudDeleteHuman(w, ids, v)
			})
		},
	}
	c.Flags().StringVar(&idsFlag, "ids", "", "待删除的云盘歌曲 ID,逗号分隔")
	return c
}

func newMatch(k *kit.Kit) *cobra.Command {
	var sid, asid, uid int64
	c := &cobra.Command{
		Use:   "match",
		Short: "匹配/纠偏云盘歌曲信息(写操作,登录态)",
		Long: `将云盘歌曲匹配到官方曲库歌曲以修正封面、歌词与元数据。

--asid 传 0 表示取消已有匹配;--uid 省略时自动通过当前登录态获取用户 ID。`,
		Args: cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			if sid <= 0 {
				return fmt.Errorf("%w:--sid 必须为正整数", kit.ErrUsage)
			}
			if asid < 0 {
				return fmt.Errorf("%w:--asid 不能为负数(0 表示取消匹配)", kit.ErrUsage)
			}
			if uid < 0 {
				return fmt.Errorf("%w:--uid 不能为负数", kit.ErrUsage)
			}
			if err := k.RequireLogin(); err != nil {
				return err
			}
			action := fmt.Sprintf("将云盘歌曲 %d 匹配到曲库歌曲 %d", sid, asid)
			if asid == 0 {
				action = fmt.Sprintf("取消云盘歌曲 %d 的信息匹配", sid)
			}
			if err := k.ConfirmFatal(action); err != nil {
				return err
			}
			resolvedUID := uid
			if resolvedUID == 0 {
				var err error
				resolvedUID, err = resolveCurrentUID(k)
				if err != nil {
					return err
				}
			}
			req := &mmpb.MatchCloudSongRequest{
				UserId:       resolvedUID,
				SongId:       sid,
				AdjustSongId: asid,
			}
			resp, err := kit.Exec(k, k.CookieCtx(), cloudendpoint.Match, req)
			if err != nil {
				return err
			}
			return render(k, resp, func(w io.Writer, v *mmpb.MatchCloudSongResponse) {
				renderCloudMatchHuman(w, sid, asid, v)
			})
		},
	}
	c.Flags().Int64Var(&sid, "sid", 0, "云盘歌曲 ID")
	c.Flags().Int64Var(&asid, "asid", 0, "目标曲库歌曲 ID(0 表示取消匹配)")
	c.Flags().Int64Var(&uid, "uid", 0, "用户 ID(省略时自动从当前登录账号获取)")
	_ = c.MarkFlagRequired("sid")
	_ = c.MarkFlagRequired("asid")
	return c
}

// resolveCurrentUID 通过登录态接口获取当前账号的 userId。
func resolveCurrentUID(k *kit.Kit) (int64, error) {
	status, err := kit.Exec(k, k.CookieCtx(), authendpoint.LoginStatus, &mmpb.LoginStatusRequest{})
	if err != nil {
		return 0, fmt.Errorf("获取当前用户 ID 失败: %w", err)
	}
	uid := status.GetSession().GetUserId()
	if uid <= 0 {
		return 0, fmt.Errorf("%w:无法获取当前用户 ID,请重新登录或通过 --uid 指定", kit.ErrNotLogin)
	}
	return uid, nil
}

// resolveSongIDs 从位置参数或 --ids 逗号列表解析云盘歌曲 ID(互斥,去重保序,均须 >0)。
func resolveSongIDs(idsFlag string, args []string) ([]int64, error) {
	hasFlag := strings.TrimSpace(idsFlag) != ""
	hasPos := len(args) > 0
	if hasFlag && hasPos {
		return nil, fmt.Errorf("%w:不能同时指定 --ids 和位置参数", kit.ErrUsage)
	}
	if !hasFlag && !hasPos {
		return nil, fmt.Errorf("%w:缺少云盘歌曲 ID(用位置参数或 --ids 指定)", kit.ErrUsage)
	}

	var tokens []string
	if hasFlag {
		tokens = strings.Split(idsFlag, ",")
	} else {
		tokens = args
	}

	seen := make(map[int64]bool, len(tokens))
	ids := make([]int64, 0, len(tokens))
	for _, raw := range tokens {
		tok := strings.TrimSpace(raw)
		if tok == "" {
			return nil, fmt.Errorf("%w:歌曲 ID 不能为空", kit.ErrUsage)
		}
		id, err := strconv.ParseInt(tok, 10, 64)
		if err != nil || id <= 0 {
			return nil, fmt.Errorf("%w:无效的歌曲 ID %q", kit.ErrUsage, tok)
		}
		if !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	return ids, nil
}

func renderCloudListHuman(w io.Writer, page *mmpb.GetCloudSongsResponse) {
	if page == nil || len(page.GetSongs()) == 0 {
		if page != nil && page.GetMaxSize() > 0 {
			fmt.Fprintf(w, "云盘暂无歌曲(已用 %s / %s)\n", fmtBytes(page.GetSize()), fmtBytes(page.GetMaxSize()))
			return
		}
		fmt.Fprintln(w, "云盘暂无歌曲")
		return
	}
	quota := ""
	if page.GetMaxSize() > 0 {
		quota = fmt.Sprintf(",已用 %s / %s", fmtBytes(page.GetSize()), fmtBytes(page.GetMaxSize()))
	}
	fmt.Fprintf(w, "共 %d 首(本页 %d%s,%s)\n\n", page.GetCount(), len(page.GetSongs()), quota, pageState(page.GetHasMore()))
	writeRow(w, padRight("ID", 12), padRight("歌曲", 28), padRight("歌手", 18), padRight("专辑", 18), padRight("大小", 9), "上传时间")
	for _, s := range page.GetSongs() {
		writeRow(w,
			padRight(fmt.Sprintf("%d", s.GetSongId()), 12),
			padRight(truncate(songTitle(s), 26), 28),
			padRight(truncate(songArtist(s), 16), 18),
			padRight(truncate(songAlbum(s), 16), 18),
			padRight(fmtBytes(s.GetFileSize()), 9),
			fmtDateMs(s.GetAddTimeMs()),
		)
	}
}

func renderCloudDetailHuman(w io.Writer, res *mmpb.GetCloudSongDetailResponse) {
	if res == nil || (len(res.GetSongs()) == 0 && len(res.GetFailSongIds()) == 0) {
		fmt.Fprintln(w, "未找到云盘歌曲")
		return
	}
	for i, s := range res.GetSongs() {
		if i > 0 {
			fmt.Fprintln(w)
		}
		fmt.Fprintf(w, "songId: %d\n", s.GetSongId())
		fmt.Fprintf(w, "songName: %s\n", songTitle(s))
		fmt.Fprintf(w, "artist: %s\n", songArtist(s))
		fmt.Fprintf(w, "album: %s\n", songAlbum(s))
		if s.GetFileName() != "" {
			fmt.Fprintf(w, "fileName: %s\n", s.GetFileName())
		}
		fmt.Fprintf(w, "fileSize: %s\n", fmtBytes(s.GetFileSize()))
		if s.GetBitrate() > 0 {
			fmt.Fprintf(w, "bitrate: %d kbps\n", s.GetBitrate())
		}
		fmt.Fprintf(w, "addTime: %s\n", fmtDateMs(s.GetAddTimeMs()))
	}
	if len(res.GetFailSongIds()) > 0 {
		fmt.Fprintf(w, "\n未找到的 ID: %s\n", formatIDList(res.GetFailSongIds()))
	}
}

func renderCloudDeleteHuman(w io.Writer, reqIDs []int64, res *mmpb.DeleteCloudSongsResponse) {
	if res == nil || (len(res.GetSuccIds()) == 0 && len(res.GetFailIds()) == 0) {
		fmt.Fprintf(w, "已从云盘删除 %d 首歌曲(%s)\n", len(reqIDs), formatIDList(reqIDs))
		return
	}
	if len(res.GetSuccIds()) > 0 {
		fmt.Fprintf(w, "已从云盘删除 %d 首歌曲(%s)\n", len(res.GetSuccIds()), formatIDList(res.GetSuccIds()))
	}
	if len(res.GetFailIds()) > 0 {
		fmt.Fprintf(w, "删除失败 %d 首(%s)\n", len(res.GetFailIds()), formatIDList(res.GetFailIds()))
	}
}

func renderCloudMatchHuman(w io.Writer, sid, asid int64, res *mmpb.MatchCloudSongResponse) {
	if res != nil && res.GetSong() != nil {
		fmt.Fprintf(w, "已匹配云盘歌曲 %d: %s - %s\n", res.GetSong().GetSongId(), songTitle(res.GetSong()), songArtist(res.GetSong()))
		return
	}
	if asid == 0 {
		fmt.Fprintf(w, "已取消云盘歌曲 %d 的信息匹配\n", sid)
		return
	}
	fmt.Fprintf(w, "已将云盘歌曲 %d 匹配到曲库歌曲 %d\n", sid, asid)
}

func songTitle(s *mmpb.CloudSong) string {
	if s == nil {
		return "-"
	}
	if s.GetSongName() != "" {
		return s.GetSongName()
	}
	if s.GetSimpleSong().GetName() != "" {
		return s.GetSimpleSong().GetName()
	}
	if s.GetFileName() != "" {
		return s.GetFileName()
	}
	return "-"
}

func songArtist(s *mmpb.CloudSong) string {
	if s == nil {
		return "-"
	}
	if s.GetArtist() != "" {
		return s.GetArtist()
	}
	if artists := s.GetSimpleSong().GetArtists(); len(artists) > 0 {
		names := make([]string, 0, len(artists))
		for _, a := range artists {
			if a.GetName() != "" {
				names = append(names, a.GetName())
			}
		}
		if len(names) > 0 {
			return strings.Join(names, "/")
		}
	}
	return "-"
}

func songAlbum(s *mmpb.CloudSong) string {
	if s == nil {
		return "-"
	}
	if s.GetAlbum() != "" {
		return s.GetAlbum()
	}
	if name := s.GetSimpleSong().GetAlbum().GetName(); name != "" {
		return name
	}
	return "-"
}

func formatIDList(ids []int64) string {
	parts := make([]string, len(ids))
	for i, id := range ids {
		parts[i] = strconv.FormatInt(id, 10)
	}
	return strings.Join(parts, ",")
}

func fmtBytes(n int64) string {
	if n < 0 {
		n = 0
	}
	const unit = 1024
	if n < unit {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := int64(unit), 0
	for x := n / unit; x >= unit && exp < 4; x /= unit {
		div *= unit
		exp++
	}
	units := []string{"KB", "MB", "GB", "TB", "PB"}
	return fmt.Sprintf("%.1f %s", float64(n)/float64(div), units[exp])
}

func fmtDateMs(ms int64) string {
	if ms <= 0 {
		return "-"
	}
	return time.UnixMilli(ms).Format("2006-01-02")
}

func pageState(more bool) string {
	if more {
		return "还有更多"
	}
	return "已到末页"
}

func writeRow(w io.Writer, cols ...string) {
	fmt.Fprintln(w, strings.Join(cols, "  "))
}

func padRight(s string, width int) string {
	return runewidth.FillRight(s, width)
}

func truncate(s string, width int) string {
	return runewidth.Truncate(s, width, "…")
}
