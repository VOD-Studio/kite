package cloud

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"

	merrors "github.com/VOD-Studio/kite/errors"
	mmpb "github.com/VOD-Studio/kite/gen/go/netease/music/v1"
	"github.com/VOD-Studio/kite/internal/netease/engine"
	"github.com/VOD-Studio/kite/internal/netease/session"
)

func TestCloudEndpoints_MetaAndAuth(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name  string
		meta  engine.Meta
		path  string
		write bool
	}{
		{"List", List.Meta, "/weapi/v1/cloud/get", false},
		{"Detail", Detail.Meta, "/weapi/v1/cloud/get/byids", false},
		{"Delete", Delete.Meta, "/weapi/cloud/del", true},
		{"Match", Match.Meta, "/weapi/cloud/user/song/match", true},
	}
	for _, tc := range cases {
		require.Equal(t, tc.path, tc.meta.Path, tc.name)
		require.Equal(t, "POST", tc.meta.Method, tc.name)
		require.Equal(t, engine.CryptoWeAPI, tc.meta.Crypto, tc.name)
		require.Equal(t, session.AuthLoggedIn, tc.meta.Auth, tc.name)
		require.Equal(t, tc.write, tc.meta.Write, tc.name)
	}
	require.Nil(t, List.Cache)
	require.Nil(t, Detail.Cache)
	require.Nil(t, Delete.Cache)
	require.Nil(t, Match.Cache)
	require.NotNil(t, List.NewResp)
	require.NotNil(t, Detail.NewResp)
	require.NotNil(t, Delete.NewResp)
	require.NotNil(t, Match.NewResp)
}

func TestList_MapRequest(t *testing.T) {
	t.Parallel()

	params, err := List.MapRequest(&mmpb.GetCloudSongsRequest{Limit: 50, Offset: 10})
	require.NoError(t, err)
	require.Equal(t, map[string]any{"limit": int32(50), "offset": int32(10)}, params)

	// nil 或 limit<=0 回退默认 30。
	pDefault, err := List.MapRequest(nil)
	require.NoError(t, err)
	require.Equal(t, map[string]any{"limit": int32(30), "offset": int32(0)}, pDefault)

	pZero, err := List.MapRequest(&mmpb.GetCloudSongsRequest{Limit: 0, Offset: 5})
	require.NoError(t, err)
	require.Equal(t, int32(30), pZero["limit"])
	require.Equal(t, int32(5), pZero["offset"])

	_, err = List.MapRequest(&mmpb.GetCloudSongsRequest{Limit: 10, Offset: -1})
	require.ErrorContains(t, err, "offset")
}

func TestList_MapResponse(t *testing.T) {
	t.Parallel()

	t.Run("字符串配额与完整曲目", func(t *testing.T) {
		t.Parallel()
		raw := json.RawMessage(`{
			"code": 200,
			"count": 2,
			"size": "524288000",
			"maxSize": "107374182400",
			"hasMore": true,
			"upgradeSign": 0,
			"data": [
				{
					"songId": 1901371647,
					"songName": "孤勇者",
					"artist": "陈奕迅",
					"album": "孤勇者",
					"fileName": "eason.flac",
					"fileSize": 31457280,
					"bitrate": 999,
					"addTime": 1700000000000,
					"cover": 1,
					"coverId": "1099511666",
					"lyricId": 0,
					"version": 1,
					"simpleSong": {
						"id": 1901371647,
						"name": "孤勇者",
						"dt": 256000,
						"ar": [{"id": 2116, "name": "陈奕迅"}],
						"al": {"id": 137142551, "name": "孤勇者", "picUrl": "https://p1.music.126.net/a.jpg"},
						"fee": 8
					}
				},
				{
					"songId": "200000001",
					"songName": "",
					"artist": "",
					"album": "",
					"fileName": "demo-track.mp3",
					"fileSize": "4194304",
					"bitrate": 320,
					"addTime": 1700000001000,
					"simpleSong": {
						"id": 200000001,
						"name": "Demo",
						"ar": [{"id": 0, "name": null}],
						"al": {"id": 0, "name": null}
					}
				}
			]
		}`)

		resp, err := List.MapResponse(&mmpb.GetCloudSongsRequest{}, raw)
		require.NoError(t, err)
		require.Equal(t, int64(2), resp.GetCount())
		require.Equal(t, int64(524288000), resp.GetSize())
		require.Equal(t, int64(107374182400), resp.GetMaxSize())
		require.True(t, resp.GetHasMore())
		require.Len(t, resp.GetSongs(), 2)

		first := resp.GetSongs()[0]
		require.Equal(t, int64(1901371647), first.GetSongId())
		require.Equal(t, "孤勇者", first.GetSongName())
		require.Equal(t, "陈奕迅", first.GetArtist())
		require.Equal(t, "eason.flac", first.GetFileName())
		require.Equal(t, int64(31457280), first.GetFileSize())
		require.Equal(t, int64(999), first.GetBitrate())
		require.Equal(t, "1099511666", first.GetCoverId())
		require.Equal(t, "0", first.GetLyricId())
		require.NotNil(t, first.GetSimpleSong())
		require.Equal(t, int64(256000), first.GetSimpleSong().GetDurationMs())
		require.Len(t, first.GetSimpleSong().GetArtists(), 1)
		require.Equal(t, "陈奕迅", first.GetSimpleSong().GetArtists()[0].GetName())
		require.Equal(t, int32(8), first.GetSimpleSong().GetFee())

		second := resp.GetSongs()[1]
		require.Equal(t, int64(200000001), second.GetSongId())
		require.Equal(t, int64(4194304), second.GetFileSize())
		require.NotNil(t, second.GetSimpleSong())
		require.Equal(t, "", second.GetSimpleSong().GetArtists()[0].GetName())
	})

	t.Run("数字配额与空列表", func(t *testing.T) {
		t.Parallel()
		raw := json.RawMessage(`{"code":200,"count":0,"size":0,"maxSize":107374182400,"hasMore":false,"data":[]}`)
		resp, err := List.MapResponse(&mmpb.GetCloudSongsRequest{}, raw)
		require.NoError(t, err)
		require.Empty(t, resp.GetSongs())
		require.Equal(t, int64(107374182400), resp.GetMaxSize())
		require.False(t, resp.GetHasMore())
	})

	t.Run("错误码与非法 JSON", func(t *testing.T) {
		t.Parallel()
		_, err := List.MapResponse(&mmpb.GetCloudSongsRequest{}, json.RawMessage(`{"code":301,"msg":"需要登录"}`))
		require.ErrorIs(t, err, merrors.ErrUnauthorized)

		_, err = List.MapResponse(&mmpb.GetCloudSongsRequest{}, json.RawMessage(`{"code":400,"message":"参数错误"}`))
		require.ErrorContains(t, err, "code=400")

		_, err = List.MapResponse(&mmpb.GetCloudSongsRequest{}, json.RawMessage(`not-json`))
		require.ErrorIs(t, err, merrors.ErrInvalidResponse)

		_, err = List.MapResponse(&mmpb.GetCloudSongsRequest{}, json.RawMessage(`{"code":200,"size":"bad-number"}`))
		require.ErrorIs(t, err, merrors.ErrInvalidResponse)
	})
}

func TestDetail_MapRequestAndResponse(t *testing.T) {
	t.Parallel()

	params, err := Detail.MapRequest(&mmpb.GetCloudSongDetailRequest{SongIds: []int64{101, 202}})
	require.NoError(t, err)
	require.Equal(t, map[string]any{"songIds": []int64{101, 202}}, params)

	_, err = Detail.MapRequest(nil)
	require.Error(t, err)
	_, err = Detail.MapRequest(&mmpb.GetCloudSongDetailRequest{})
	require.Error(t, err)
	_, err = Detail.MapRequest(&mmpb.GetCloudSongDetailRequest{SongIds: []int64{101, 0}})
	require.Error(t, err)
	_, err = Detail.MapRequest(&mmpb.GetCloudSongDetailRequest{SongIds: []int64{-5}})
	require.Error(t, err)

	raw := json.RawMessage(`{
		"code": 200,
		"data": [{"songId": 101, "songName": "晴天", "artist": "周杰伦", "fileSize": 10485760}],
		"failSongIds": ["202"]
	}`)
	resp, err := Detail.MapResponse(&mmpb.GetCloudSongDetailRequest{SongIds: []int64{101, 202}}, raw)
	require.NoError(t, err)
	require.Len(t, resp.GetSongs(), 1)
	require.Equal(t, int64(101), resp.GetSongs()[0].GetSongId())
	require.Equal(t, []int64{202}, resp.GetFailSongIds())

	_, err = Detail.MapResponse(&mmpb.GetCloudSongDetailRequest{}, json.RawMessage(`{"code":404,"message":"不存在"}`))
	require.ErrorIs(t, err, merrors.ErrNotFound)

	_, err = Detail.MapResponse(&mmpb.GetCloudSongDetailRequest{}, json.RawMessage(`{invalid`))
	require.ErrorIs(t, err, merrors.ErrInvalidResponse)
}

func TestDelete_MapRequestAndResponse(t *testing.T) {
	t.Parallel()

	params, err := Delete.MapRequest(&mmpb.DeleteCloudSongsRequest{SongIds: []int64{11, 22}})
	require.NoError(t, err)
	require.Equal(t, map[string]any{"songIds": []int64{11, 22}}, params)

	_, err = Delete.MapRequest(nil)
	require.Error(t, err)
	_, err = Delete.MapRequest(&mmpb.DeleteCloudSongsRequest{})
	require.Error(t, err)
	_, err = Delete.MapRequest(&mmpb.DeleteCloudSongsRequest{SongIds: []int64{0}})
	require.Error(t, err)

	// 字符串与数字 ID 数组均可解析。
	resp, err := Delete.MapResponse(&mmpb.DeleteCloudSongsRequest{SongIds: []int64{11, 22}},
		json.RawMessage(`{"code":200,"succIds":["11"],"failIds":[22]}`))
	require.NoError(t, err)
	require.Equal(t, []int64{11}, resp.GetSuccIds())
	require.Equal(t, []int64{22}, resp.GetFailIds())

	// 仅 code=200 合法。
	respEmpty, err := Delete.MapResponse(&mmpb.DeleteCloudSongsRequest{SongIds: []int64{11}}, json.RawMessage(`{"code":200}`))
	require.NoError(t, err)
	require.Empty(t, respEmpty.GetSuccIds())
	require.Empty(t, respEmpty.GetFailIds())

	// 业务错误不能吞掉。
	_, err = Delete.MapResponse(&mmpb.DeleteCloudSongsRequest{SongIds: []int64{11}}, json.RawMessage(`{"code":400,"message":"删除失败"}`))
	require.ErrorContains(t, err, "删除失败")

	_, err = Delete.MapResponse(&mmpb.DeleteCloudSongsRequest{SongIds: []int64{11}}, json.RawMessage(`bad`))
	require.ErrorIs(t, err, merrors.ErrInvalidResponse)
}

func TestMatch_MapRequestAndResponse(t *testing.T) {
	t.Parallel()

	params, err := Match.MapRequest(&mmpb.MatchCloudSongRequest{UserId: 10001, SongId: 555, AdjustSongId: 666})
	require.NoError(t, err)
	require.Equal(t, map[string]any{
		"userId":       int64(10001),
		"songId":       int64(555),
		"adjustSongId": int64(666),
	}, params)

	// AdjustSongId=0 合法(取消匹配)。
	pUnmatch, err := Match.MapRequest(&mmpb.MatchCloudSongRequest{UserId: 10001, SongId: 555, AdjustSongId: 0})
	require.NoError(t, err)
	require.Equal(t, int64(0), pUnmatch["adjustSongId"])

	_, err = Match.MapRequest(nil)
	require.Error(t, err)
	_, err = Match.MapRequest(&mmpb.MatchCloudSongRequest{UserId: 0, SongId: 555, AdjustSongId: 666})
	require.ErrorContains(t, err, "用户 ID")
	_, err = Match.MapRequest(&mmpb.MatchCloudSongRequest{UserId: 1, SongId: 0, AdjustSongId: 666})
	require.ErrorContains(t, err, "云盘歌曲 ID")
	_, err = Match.MapRequest(&mmpb.MatchCloudSongRequest{UserId: 1, SongId: 2, AdjustSongId: -1})
	require.ErrorContains(t, err, "目标歌曲 ID")

	// 带匹配后歌曲对象。
	resp, err := Match.MapResponse(&mmpb.MatchCloudSongRequest{}, json.RawMessage(`{
		"code": 200,
		"data": {"songId": 555, "songName": "七里香", "artist": "周杰伦", "album": "七里香"}
	}`))
	require.NoError(t, err)
	require.NotNil(t, resp.GetSong())
	require.Equal(t, int64(555), resp.GetSong().GetSongId())
	require.Equal(t, "七里香", resp.GetSong().GetSongName())

	// 取消匹配时 data 为 null。
	respNil, err := Match.MapResponse(&mmpb.MatchCloudSongRequest{}, json.RawMessage(`{"code":200,"data":null}`))
	require.NoError(t, err)
	require.Nil(t, respNil.GetSong())

	// 业务错。
	_, err = Match.MapResponse(&mmpb.MatchCloudSongRequest{}, json.RawMessage(`{"code":400,"message":"歌曲不存在"}`))
	require.ErrorContains(t, err, "歌曲不存在")

	_, err = Match.MapResponse(&mmpb.MatchCloudSongRequest{}, json.RawMessage(`{"code":404}`))
	require.ErrorIs(t, err, merrors.ErrNotFound)

	_, err = Match.MapResponse(&mmpb.MatchCloudSongRequest{}, json.RawMessage(`broken`))
	require.ErrorIs(t, err, merrors.ErrInvalidResponse)
}

// TestExecuteWithCookie_EndToEnd 验证 endpoint 经 engine 完整管线的路径、cookie 与错误映射。
func TestExecuteWithCookie_EndToEnd(t *testing.T) {
	t.Parallel()

	var gotPath, gotMethod, gotCookie string
	var statusCode int
	var respBody string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotMethod = r.Method
		gotCookie = r.Header.Get("Cookie")
		w.WriteHeader(statusCode)
		_, _ = w.Write([]byte(respBody))
	}))
	defer srv.Close()

	eng := engine.New(engine.WithBaseURL(srv.URL))
	ctx := engine.WithCookie(context.Background(), "MUSIC_U=test-token")

	statusCode = http.StatusOK
	respBody = `{"code":200,"count":1,"size":"1024","maxSize":"2048","hasMore":false,"data":[{"songId":9,"songName":"测试"}]}`
	page, err := engine.ExecuteWithCookie(eng, ctx, List, &mmpb.GetCloudSongsRequest{Limit: 10, Offset: 0})
	require.NoError(t, err)
	require.Equal(t, "/weapi/v1/cloud/get", gotPath)
	require.Equal(t, http.MethodPost, gotMethod)
	require.Contains(t, gotCookie, "MUSIC_U=test-token")
	require.Equal(t, int64(1), page.GetCount())
	require.Equal(t, int64(1024), page.GetSize())

	// 301 → ErrUnauthorized。
	respBody = `{"code":301,"msg":"需要登录"}`
	_, err = engine.ExecuteWithCookie(eng, ctx, Delete, &mmpb.DeleteCloudSongsRequest{SongIds: []int64{9}})
	require.ErrorIs(t, err, merrors.ErrUnauthorized)
	require.Equal(t, "/weapi/cloud/del", gotPath)

	// 400 → Write 写操作经 engine.checkWriteAccepted 返回 ErrRejected。
	respBody = `{"code":400,"message":"非法参数"}`
	_, err = engine.ExecuteWithCookie(eng, ctx, Match, &mmpb.MatchCloudSongRequest{UserId: 1, SongId: 9, AdjustSongId: 10})
	require.ErrorIs(t, err, merrors.ErrRejected)
	require.ErrorContains(t, err, "非法参数")
	require.Equal(t, "/weapi/cloud/user/song/match", gotPath)

	// MapRequest 参数错误归类为 ErrInvalidArgument,不发网络请求。
	_, err = engine.ExecuteWithCookie(eng, ctx, Delete, &mmpb.DeleteCloudSongsRequest{})
	require.ErrorIs(t, err, merrors.ErrInvalidArgument)
}

// TestWriteEndpoints_NoAutoRetry 验证云盘写操作(Delete/Match)在上游 503 时只请求一次,不自动重试。
func TestWriteEndpoints_NoAutoRetry(t *testing.T) {
	t.Parallel()

	var calls int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls++
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()

	eng := engine.New(engine.WithBaseURL(srv.URL))
	ctx := engine.WithCookie(context.Background(), "MUSIC_U=test-token")

	calls = 0
	_, err := engine.ExecuteWithCookie(eng, ctx, Delete, &mmpb.DeleteCloudSongsRequest{SongIds: []int64{9}})
	require.ErrorIs(t, err, merrors.ErrUpstreamUnavailable)
	require.Equal(t, 1, calls, "Delete 标记 Meta.Write 后 503 不得自动重试")

	calls = 0
	_, err = engine.ExecuteWithCookie(eng, ctx, Match, &mmpb.MatchCloudSongRequest{UserId: 1, SongId: 9, AdjustSongId: 10})
	require.ErrorIs(t, err, merrors.ErrUpstreamUnavailable)
	require.Equal(t, 1, calls, "Match 标记 Meta.Write 后 503 不得自动重试")
}
