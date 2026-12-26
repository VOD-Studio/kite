package cloud

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/spf13/cobra"
	"github.com/stretchr/testify/require"
	"google.golang.org/protobuf/encoding/protojson"

	mmpb "github.com/VOD-Studio/kite/gen/go/netease/music/v1"
	"github.com/VOD-Studio/kite/internal/cli/kit"
	"github.com/VOD-Studio/kite/internal/netease/engine"
)

func newTestKit(t *testing.T, baseURL string) (*kit.Kit, *bytes.Buffer) {
	t.Helper()
	var out bytes.Buffer
	k := kit.New()
	k.Out = &out
	k.Err = &bytes.Buffer{}
	if baseURL != "" {
		k.Engine().Apply(engine.WithBaseURL(baseURL))
	}
	return k, &out
}

func newTestCmd(k *kit.Kit, args ...string) *cobra.Command {
	cmd := NewCommand(k)
	cmd.SilenceUsage = true
	cmd.SilenceErrors = true
	cmd.SetArgs(args)
	return cmd
}

func TestNewCommand_StructureAndAnnotations(t *testing.T) {
	t.Parallel()

	k, _ := newTestKit(t, "")
	cmd := NewCommand(k)
	require.Equal(t, "cloud", cmd.Name())
	require.NotEmpty(t, cmd.Short)

	wantRPCs := map[string][]string{
		"list":   {"CloudService/GetCloudSongs"},
		"detail": {"CloudService/GetCloudSongDetail"},
		"del":    {"CloudService/DeleteCloudSongs"},
		"match":  {"CloudService/MatchCloudSong"},
	}
	gotRPCs := make(map[string][]string)
	for _, sub := range cmd.Commands() {
		val, annotated := sub.Annotations[kit.RpcsAnnotationKey]
		require.True(t, annotated, "子命令 %s 缺少 rpc 注解", sub.Name())
		gotRPCs[sub.Name()] = kit.ParseRpcs(val)
	}
	require.Equal(t, wantRPCs, gotRPCs)
}

func TestResolveSongIDs(t *testing.T) {
	t.Parallel()

	ids, err := resolveSongIDs("", []string{"123"})
	require.NoError(t, err)
	require.Equal(t, []int64{123}, ids)

	ids, err = resolveSongIDs("", []string{"123", "456", "123"})
	require.NoError(t, err)
	require.Equal(t, []int64{123, 456}, ids)

	ids, err = resolveSongIDs(" 10, 20 ,10 ", nil)
	require.NoError(t, err)
	require.Equal(t, []int64{10, 20}, ids)

	_, err = resolveSongIDs("10", []string{"20"})
	require.ErrorIs(t, err, kit.ErrUsage)

	_, err = resolveSongIDs("", nil)
	require.ErrorIs(t, err, kit.ErrUsage)

	_, err = resolveSongIDs("10,,20", nil)
	require.ErrorIs(t, err, kit.ErrUsage)

	_, err = resolveSongIDs("abc", nil)
	require.ErrorIs(t, err, kit.ErrUsage)

	_, err = resolveSongIDs("0", nil)
	require.ErrorIs(t, err, kit.ErrUsage)

	_, err = resolveSongIDs("", []string{"-1"})
	require.ErrorIs(t, err, kit.ErrUsage)
}

func TestListCmd(t *testing.T) {
	t.Run("参数校验与未登录拦截", func(t *testing.T) {
		t.Setenv("NETEASE_COOKIE", "")
		t.Setenv("XDG_CONFIG_HOME", t.TempDir())
		t.Setenv("HOME", t.TempDir())

		k, _ := newTestKit(t, "")
		require.ErrorIs(t, newTestCmd(k, "list", "--limit", "0").Execute(), kit.ErrUsage)
		require.ErrorIs(t, newTestCmd(k, "list", "--offset", "-1").Execute(), kit.ErrUsage)
		require.ErrorIs(t, newTestCmd(k, "list").Execute(), kit.ErrNotLogin)
	})

	t.Run("protojson 渲染与请求路径", func(t *testing.T) {
		t.Setenv("NETEASE_COOKIE", "MUSIC_U=cloud-test")

		var gotPath string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotPath = r.URL.Path
			_, _ = w.Write([]byte(`{
				"code": 200,
				"count": 1,
				"size": "1048576",
				"maxSize": "10737418240",
				"hasMore": false,
				"data": [{"songId": 1001, "songName": "夜曲", "artist": "周杰伦", "album": "十一月的萧邦", "fileSize": 1048576, "addTime": 1700000000000}]
			}`))
		}))
		defer srv.Close()

		k, out := newTestKit(t, srv.URL)
		k.JSON = true
		cmd := NewCommand(k)
		cmd.SetArgs([]string{"list", "--limit", "10", "--offset", "0"})
		require.NoError(t, cmd.Execute())
		require.Equal(t, "/weapi/v1/cloud/get", gotPath)

		var got mmpb.GetCloudSongsResponse
		require.NoError(t, protojson.Unmarshal(out.Bytes(), &got))
		require.Equal(t, int64(1), got.GetCount())
		require.Equal(t, int64(1048576), got.GetSize())
		require.Len(t, got.GetSongs(), 1)
		require.Equal(t, "夜曲", got.GetSongs()[0].GetSongName())
	})
}

func TestDetailCmd(t *testing.T) {
	t.Setenv("NETEASE_COOKIE", "MUSIC_U=cloud-test")

	var gotPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		_, _ = w.Write([]byte(`{
			"code": 200,
			"data": [{"songId": 77, "songName": "稻香", "artist": "周杰伦", "fileName": "daoxiang.flac", "fileSize": 20971520, "bitrate": 999}],
			"failSongIds": [88]
		}`))
	}))
	defer srv.Close()

	k, out := newTestKit(t, srv.URL)
	k.JSON = true
	cmd := NewCommand(k)
	cmd.SetArgs([]string{"detail", "--ids", "77,88"})
	require.NoError(t, cmd.Execute())
	require.Equal(t, "/weapi/v1/cloud/get/byids", gotPath)

	var got mmpb.GetCloudSongDetailResponse
	require.NoError(t, protojson.Unmarshal(out.Bytes(), &got))
	require.Len(t, got.GetSongs(), 1)
	require.Equal(t, int64(77), got.GetSongs()[0].GetSongId())
	require.Equal(t, []int64{88}, got.GetFailSongIds())
}

func TestDelCmd_SafetyAndExecution(t *testing.T) {
	t.Run("未登录拦截早于确认", func(t *testing.T) {
		t.Setenv("NETEASE_COOKIE", "")
		t.Setenv("XDG_CONFIG_HOME", t.TempDir())
		t.Setenv("HOME", t.TempDir())

		k, _ := newTestKit(t, "")
		require.ErrorIs(t, newTestCmd(k, "del", "123").Execute(), kit.ErrNotLogin)
	})

	t.Run("非 TTY 无 --yes 拒绝且不触网", func(t *testing.T) {
		t.Setenv("NETEASE_COOKIE", "MUSIC_U=cloud-test")

		called := false
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			called = true
			w.WriteHeader(http.StatusOK)
		}))
		defer srv.Close()

		k, _ := newTestKit(t, srv.URL)
		require.ErrorIs(t, newTestCmd(k, "del", "123").Execute(), kit.ErrUsage)
		require.False(t, called, "非 TTY 无 --yes 不得发请求")
	})

	t.Run("带 --yes 执行位置参数与 --ids 删除", func(t *testing.T) {
		t.Setenv("NETEASE_COOKIE", "MUSIC_U=cloud-test")

		var paths []string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			paths = append(paths, r.URL.Path)
			_, _ = w.Write([]byte(`{"code":200,"succIds":["123","456"],"failIds":[]}`))
		}))
		defer srv.Close()

		k, out := newTestKit(t, srv.URL)
		k.Yes = true
		k.JSON = true
		require.NoError(t, newTestCmd(k, "del", "123").Execute())
		require.Equal(t, []string{"/weapi/cloud/del"}, paths)

		out.Reset()
		require.NoError(t, newTestCmd(k, "del", "--ids", "123,456").Execute())
		require.Equal(t, []string{"/weapi/cloud/del", "/weapi/cloud/del"}, paths)

		var got mmpb.DeleteCloudSongsResponse
		require.NoError(t, protojson.Unmarshal(out.Bytes(), &got))
		require.Equal(t, []int64{123, 456}, got.GetSuccIds())
	})
}

func TestMatchCmd_SafetyAndUIDResolution(t *testing.T) {
	t.Run("未登录拦截早于确认", func(t *testing.T) {
		t.Setenv("NETEASE_COOKIE", "")
		t.Setenv("XDG_CONFIG_HOME", t.TempDir())
		t.Setenv("HOME", t.TempDir())

		k, _ := newTestKit(t, "")
		require.ErrorIs(t, newTestCmd(k, "match", "--sid", "1", "--asid", "2").Execute(), kit.ErrNotLogin)
	})

	t.Run("参数校验与非 TTY 安全", func(t *testing.T) {
		t.Setenv("NETEASE_COOKIE", "MUSIC_U=cloud-test")

		called := false
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			called = true
			w.WriteHeader(http.StatusOK)
		}))
		defer srv.Close()

		k, _ := newTestKit(t, srv.URL)
		// 缺必填 flag 报错。
		require.Error(t, newTestCmd(k, "match", "--sid", "1").Execute())
		// --sid<=0 / --asid<0 / --uid<0 报用法错。
		require.ErrorIs(t, newTestCmd(k, "match", "--sid", "0", "--asid", "10").Execute(), kit.ErrUsage)
		require.ErrorIs(t, newTestCmd(k, "match", "--sid", "1", "--asid", "-1").Execute(), kit.ErrUsage)
		require.ErrorIs(t, newTestCmd(k, "match", "--sid", "1", "--asid", "2", "--uid", "-3").Execute(), kit.ErrUsage)

		// 非 TTY 无 --yes 拒绝且不调用 LoginStatus 或 Match。
		require.ErrorIs(t, newTestCmd(k, "match", "--sid", "1", "--asid", "2").Execute(), kit.ErrUsage)
		require.False(t, called, "非 TTY 无 --yes 不得发任何请求")
	})

	t.Run("显式 --uid 直接调用 match", func(t *testing.T) {
		t.Setenv("NETEASE_COOKIE", "MUSIC_U=cloud-test")

		var paths []string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			paths = append(paths, r.URL.Path)
			_, _ = w.Write([]byte(`{"code":200,"data":{"songId":555,"songName":"晴天","artist":"周杰伦"}}`))
		}))
		defer srv.Close()

		k, out := newTestKit(t, srv.URL)
		k.Yes = true
		k.JSON = true
		cmd := NewCommand(k)
		cmd.SetArgs([]string{"match", "--sid", "555", "--asid", "186016", "--uid", "10086"})
		require.NoError(t, cmd.Execute())
		require.Equal(t, []string{"/weapi/cloud/user/song/match"}, paths)

		var got mmpb.MatchCloudSongResponse
		require.NoError(t, protojson.Unmarshal(out.Bytes(), &got))
		require.NotNil(t, got.GetSong())
		require.Equal(t, "晴天", got.GetSong().GetSongName())
	})

	t.Run("省略 --uid 时自动通过 LoginStatus 获取 uid", func(t *testing.T) {
		t.Setenv("NETEASE_COOKIE", "MUSIC_U=cloud-test")

		var paths []string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			paths = append(paths, r.URL.Path)
			switch r.URL.Path {
			case "/weapi/w/nuser/account/get":
				_, _ = w.Write([]byte(`{"code":200,"account":{"id":424242},"profile":{"userId":424242,"nickname":"tester"}}`))
			case "/weapi/cloud/user/song/match":
				_, _ = w.Write([]byte(`{"code":200,"data":null}`))
			default:
				w.WriteHeader(http.StatusNotFound)
			}
		}))
		defer srv.Close()

		k, out := newTestKit(t, srv.URL)
		k.Yes = true
		k.JSON = true
		cmd := NewCommand(k)
		cmd.SetArgs([]string{"match", "--sid", "555", "--asid", "0"})
		require.NoError(t, cmd.Execute())
		require.Equal(t, []string{"/weapi/w/nuser/account/get", "/weapi/cloud/user/song/match"}, paths)

		var got mmpb.MatchCloudSongResponse
		require.NoError(t, protojson.Unmarshal(out.Bytes(), &got))
		require.Nil(t, got.GetSong())
	})

	t.Run("LoginStatus 拿不到 uid 返回 ErrNotLogin", func(t *testing.T) {
		t.Setenv("NETEASE_COOKIE", "MUSIC_U=expired")

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(`{"code":200,"account":null,"profile":null}`))
		}))
		defer srv.Close()

		k, _ := newTestKit(t, srv.URL)
		k.Yes = true
		require.ErrorIs(t, newTestCmd(k, "match", "--sid", "555", "--asid", "666").Execute(), kit.ErrNotLogin)
	})
}

func TestHumanRenderers(t *testing.T) {
	t.Parallel()

	t.Run("list 含配额与回退字段", func(t *testing.T) {
		t.Parallel()
		var buf bytes.Buffer
		renderCloudListHuman(&buf, &mmpb.GetCloudSongsResponse{
			Count:   2,
			Size:    524288000,
			MaxSize: 107374182400,
			HasMore: true,
			Songs: []*mmpb.CloudSong{
				{
					SongId:    1001,
					SongName:  "晴天",
					Artist:    "周杰伦",
					Album:     "叶惠美",
					FileSize:  31457280,
					AddTimeMs: 1700000000000,
				},
				{
					SongId:   1002,
					FileName: "local-demo.mp3",
					FileSize: 2048,
					SimpleSong: &mmpb.Song{
						Name:    "曲库名",
						Artists: []*mmpb.Artist{{Name: "歌手A"}, {Name: "歌手B"}},
						Album:   &mmpb.Album{Name: "专辑X"},
					},
				},
			},
		})
		out := buf.String()
		require.Contains(t, out, "共 2 首")
		require.Contains(t, out, "500.0 MB / 100.0 GB")
		require.Contains(t, out, "还有更多")
		require.Contains(t, out, "晴天")
		require.Contains(t, out, "歌手A/歌手B")
		require.Contains(t, out, "专辑X")
	})

	t.Run("list 空列表", func(t *testing.T) {
		t.Parallel()
		var buf bytes.Buffer
		renderCloudListHuman(&buf, &mmpb.GetCloudSongsResponse{Size: 0, MaxSize: 1073741824})
		require.Contains(t, buf.String(), "云盘暂无歌曲")
		require.Contains(t, buf.String(), "1.0 GB")
	})

	t.Run("detail 含失败 ID", func(t *testing.T) {
		t.Parallel()
		var buf bytes.Buffer
		renderCloudDetailHuman(&buf, &mmpb.GetCloudSongDetailResponse{
			Songs: []*mmpb.CloudSong{
				{SongId: 77, SongName: "稻香", Artist: "周杰伦", Album: "魔杰座", FileName: "dx.flac", FileSize: 20971520, Bitrate: 999, AddTimeMs: 1700000000000},
			},
			FailSongIds: []int64{88, 99},
		})
		out := buf.String()
		require.Contains(t, out, "songId: 77")
		require.Contains(t, out, "bitrate: 999 kbps")
		require.Contains(t, out, "未找到的 ID: 88,99")
	})

	t.Run("del 成功与部分失败", func(t *testing.T) {
		t.Parallel()
		var buf bytes.Buffer
		renderCloudDeleteHuman(&buf, []int64{1, 2}, &mmpb.DeleteCloudSongsResponse{SuccIds: []int64{1}, FailIds: []int64{2}})
		require.Contains(t, buf.String(), "已从云盘删除 1 首歌曲(1)")
		require.Contains(t, buf.String(), "删除失败 1 首(2)")

		buf.Reset()
		renderCloudDeleteHuman(&buf, []int64{3}, &mmpb.DeleteCloudSongsResponse{})
		require.Contains(t, buf.String(), "已从云盘删除 1 首歌曲(3)")
	})

	t.Run("match 匹配与取消匹配", func(t *testing.T) {
		t.Parallel()
		var buf bytes.Buffer
		renderCloudMatchHuman(&buf, 555, 666, &mmpb.MatchCloudSongResponse{
			Song: &mmpb.CloudSong{SongId: 555, SongName: "七里香", Artist: "周杰伦"},
		})
		require.Contains(t, strings.TrimSpace(buf.String()), "已匹配云盘歌曲 555: 七里香 - 周杰伦")

		buf.Reset()
		renderCloudMatchHuman(&buf, 555, 0, &mmpb.MatchCloudSongResponse{})
		require.Contains(t, buf.String(), "已取消云盘歌曲 555 的信息匹配")

		buf.Reset()
		renderCloudMatchHuman(&buf, 555, 666, &mmpb.MatchCloudSongResponse{})
		require.Contains(t, buf.String(), "已将云盘歌曲 555 匹配到曲库歌曲 666")
	})
}
