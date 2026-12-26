package cloud

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"

	merrors "github.com/VOD-Studio/kite/errors"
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
}

func TestList_MapRequest(t *testing.T) {
	t.Parallel()

	params, err := List.MapRequest(&ListRequest{Limit: 50, Offset: 10})
	require.NoError(t, err)
	require.Equal(t, map[string]any{"limit": int32(50), "offset": int32(10)}, params)

	// nil 或 limit<=0 回退默认 30。
	pDefault, err := List.MapRequest(nil)
	require.NoError(t, err)
	require.Equal(t, map[string]any{"limit": int32(30), "offset": int32(0)}, pDefault)

	pZero, err := List.MapRequest(&ListRequest{Limit: 0, Offset: 5})
	require.NoError(t, err)
	require.Equal(t, int32(30), pZero["limit"])
	require.Equal(t, int32(5), pZero["offset"])

	_, err = List.MapRequest(&ListRequest{Limit: 10, Offset: -1})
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

		resp, err := List.MapResponse(&ListRequest{}, raw)
		require.NoError(t, err)
		require.Equal(t, int64(2), resp.Count)
		require.Equal(t, int64(524288000), resp.Size)
		require.Equal(t, int64(107374182400), resp.MaxSize)
		require.True(t, resp.HasMore)
		require.Len(t, resp.Songs, 2)

		first := resp.Songs[0]
		require.Equal(t, int64(1901371647), first.SongID)
		require.Equal(t, "孤勇者", first.SongName)
		require.Equal(t, "陈奕迅", first.Artist)
		require.Equal(t, "eason.flac", first.FileName)
		require.Equal(t, int64(31457280), first.FileSize)
		require.Equal(t, int64(999), first.Bitrate)
		require.Equal(t, "1099511666", first.CoverID)
		require.Equal(t, "0", first.LyricID)
		require.NotNil(t, first.SimpleSong)
		require.Equal(t, int64(256000), first.SimpleSong.DurationMs)
		require.Len(t, first.SimpleSong.Artists, 1)
		require.Equal(t, "陈奕迅", first.SimpleSong.Artists[0].Name)

		second := resp.Songs[1]
		require.Equal(t, int64(200000001), second.SongID)
		require.Equal(t, int64(4194304), second.FileSize)
		require.NotNil(t, second.SimpleSong)
		require.Equal(t, "", second.SimpleSong.Artists[0].Name)
	})

	t.Run("数字配额与空列表", func(t *testing.T) {
		t.Parallel()
		raw := json.RawMessage(`{"code":200,"count":0,"size":0,"maxSize":107374182400,"hasMore":false,"data":[]}`)
		resp, err := List.MapResponse(&ListRequest{}, raw)
		require.NoError(t, err)
		require.Empty(t, resp.Songs)
		require.Equal(t, int64(107374182400), resp.MaxSize)
		require.False(t, resp.HasMore)
	})

	t.Run("错误码与非法 JSON", func(t *testing.T) {
		t.Parallel()
		_, err := List.MapResponse(&ListRequest{}, json.RawMessage(`{"code":301,"msg":"需要登录"}`))
		require.ErrorIs(t, err, merrors.ErrUnauthorized)

		_, err = List.MapResponse(&ListRequest{}, json.RawMessage(`{"code":400,"message":"参数错误"}`))
		require.ErrorContains(t, err, "code=400")

		_, err = List.MapResponse(&ListRequest{}, json.RawMessage(`not-json`))
		require.ErrorIs(t, err, merrors.ErrInvalidResponse)

		_, err = List.MapResponse(&ListRequest{}, json.RawMessage(`{"code":200,"size":"bad-number"}`))
		require.ErrorIs(t, err, merrors.ErrInvalidResponse)
	})
}

func TestDetail_MapRequestAndResponse(t *testing.T) {
	t.Parallel()

	params, err := Detail.MapRequest(&DetailRequest{SongIDs: []int64{101, 202}})
	require.NoError(t, err)
	require.Equal(t, map[string]any{"songIds": []int64{101, 202}}, params)

	_, err = Detail.MapRequest(nil)
	require.Error(t, err)
	_, err = Detail.MapRequest(&DetailRequest{})
	require.Error(t, err)
	_, err = Detail.MapRequest(&DetailRequest{SongIDs: []int64{101, 0}})
	require.Error(t, err)
	_, err = Detail.MapRequest(&DetailRequest{SongIDs: []int64{-5}})
	require.Error(t, err)

	raw := json.RawMessage(`{
		"code": 200,
		"data": [{"songId": 101, "songName": "晴天", "artist": "周杰伦", "fileSize": 10485760}],
		"failSongIds": ["202"]
	}`)
	resp, err := Detail.MapResponse(&DetailRequest{SongIDs: []int64{101, 202}}, raw)
	require.NoError(t, err)
	require.Len(t, resp.Songs, 1)
	require.Equal(t, int64(101), resp.Songs[0].SongID)
	require.Equal(t, []int64{202}, resp.FailSongIDs)

	_, err = Detail.MapResponse(&DetailRequest{}, json.RawMessage(`{"code":404,"message":"不存在"}`))
	require.ErrorIs(t, err, merrors.ErrNotFound)

	_, err = Detail.MapResponse(&DetailRequest{}, json.RawMessage(`{invalid`))
	require.ErrorIs(t, err, merrors.ErrInvalidResponse)
}

func TestDelete_MapRequestAndResponse(t *testing.T) {
	t.Parallel()

	params, err := Delete.MapRequest(&DeleteRequest{SongIDs: []int64{11, 22}})
	require.NoError(t, err)
	require.Equal(t, map[string]any{"songIds": []int64{11, 22}}, params)

	_, err = Delete.MapRequest(nil)
	require.Error(t, err)
	_, err = Delete.MapRequest(&DeleteRequest{})
	require.Error(t, err)
	_, err = Delete.MapRequest(&DeleteRequest{SongIDs: []int64{0}})
	require.Error(t, err)

	// 字符串与数字 ID 数组均可解析。
	resp, err := Delete.MapResponse(&DeleteRequest{SongIDs: []int64{11, 22}},
		json.RawMessage(`{"code":200,"succIds":["11"],"failIds":[22]}`))
	require.NoError(t, err)
	require.Equal(t, []int64{11}, resp.SuccIDs)
	require.Equal(t, []int64{22}, resp.FailIDs)

	// 仅 code=200 合法。
	respEmpty, err := Delete.MapResponse(&DeleteRequest{SongIDs: []int64{11}}, json.RawMessage(`{"code":200}`))
	require.NoError(t, err)
	require.Empty(t, respEmpty.SuccIDs)
	require.Empty(t, respEmpty.FailIDs)

	// 业务错误不能吞掉。
	_, err = Delete.MapResponse(&DeleteRequest{SongIDs: []int64{11}}, json.RawMessage(`{"code":400,"message":"删除失败"}`))
	require.ErrorContains(t, err, "删除失败")

	_, err = Delete.MapResponse(&DeleteRequest{SongIDs: []int64{11}}, json.RawMessage(`bad`))
	require.ErrorIs(t, err, merrors.ErrInvalidResponse)
}

func TestMatch_MapRequestAndResponse(t *testing.T) {
	t.Parallel()

	params, err := Match.MapRequest(&MatchRequest{UserID: 10001, SongID: 555, AdjustSongID: 666})
	require.NoError(t, err)
	require.Equal(t, map[string]any{
		"userId":       int64(10001),
		"songId":       int64(555),
		"adjustSongId": int64(666),
	}, params)

	// AdjustSongID=0 合法(取消匹配)。
	pUnmatch, err := Match.MapRequest(&MatchRequest{UserID: 10001, SongID: 555, AdjustSongID: 0})
	require.NoError(t, err)
	require.Equal(t, int64(0), pUnmatch["adjustSongId"])

	_, err = Match.MapRequest(nil)
	require.Error(t, err)
	_, err = Match.MapRequest(&MatchRequest{UserID: 0, SongID: 555, AdjustSongID: 666})
	require.ErrorContains(t, err, "用户 ID")
	_, err = Match.MapRequest(&MatchRequest{UserID: 1, SongID: 0, AdjustSongID: 666})
	require.ErrorContains(t, err, "云盘歌曲 ID")
	_, err = Match.MapRequest(&MatchRequest{UserID: 1, SongID: 2, AdjustSongID: -1})
	require.ErrorContains(t, err, "目标歌曲 ID")

	// 带匹配后歌曲对象。
	resp, err := Match.MapResponse(&MatchRequest{}, json.RawMessage(`{
		"code": 200,
		"data": {"songId": 555, "songName": "七里香", "artist": "周杰伦", "album": "七里香"}
	}`))
	require.NoError(t, err)
	require.NotNil(t, resp.Song)
	require.Equal(t, int64(555), resp.Song.SongID)
	require.Equal(t, "七里香", resp.Song.SongName)

	// 取消匹配时 data 为 null。
	respNil, err := Match.MapResponse(&MatchRequest{}, json.RawMessage(`{"code":200,"data":null}`))
	require.NoError(t, err)
	require.Nil(t, respNil.Song)

	// 业务错。
	_, err = Match.MapResponse(&MatchRequest{}, json.RawMessage(`{"code":400,"message":"歌曲不存在"}`))
	require.ErrorContains(t, err, "歌曲不存在")

	_, err = Match.MapResponse(&MatchRequest{}, json.RawMessage(`{"code":404}`))
	require.ErrorIs(t, err, merrors.ErrNotFound)

	_, err = Match.MapResponse(&MatchRequest{}, json.RawMessage(`broken`))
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
	page, err := engine.ExecuteWithCookie(eng, ctx, List, &ListRequest{Limit: 10, Offset: 0})
	require.NoError(t, err)
	require.Equal(t, "/weapi/v1/cloud/get", gotPath)
	require.Equal(t, http.MethodPost, gotMethod)
	require.Contains(t, gotCookie, "MUSIC_U=test-token")
	require.Equal(t, int64(1), page.Count)
	require.Equal(t, int64(1024), page.Size)

	// 301 → ErrUnauthorized。
	respBody = `{"code":301,"msg":"需要登录"}`
	_, err = engine.ExecuteWithCookie(eng, ctx, Delete, &DeleteRequest{SongIDs: []int64{9}})
	require.ErrorIs(t, err, merrors.ErrUnauthorized)
	require.Equal(t, "/weapi/cloud/del", gotPath)

	// 400 → Write 写操作经 engine.checkWriteAccepted 返回 ErrRejected。
	respBody = `{"code":400,"message":"非法参数"}`
	_, err = engine.ExecuteWithCookie(eng, ctx, Match, &MatchRequest{UserID: 1, SongID: 9, AdjustSongID: 10})
	require.ErrorIs(t, err, merrors.ErrRejected)
	require.ErrorContains(t, err, "非法参数")
	require.Equal(t, "/weapi/cloud/user/song/match", gotPath)

	// MapRequest 参数错误归类为 ErrInvalidArgument,不发网络请求。
	_, err = engine.ExecuteWithCookie(eng, ctx, Delete, &DeleteRequest{})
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
	_, err := engine.ExecuteWithCookie(eng, ctx, Delete, &DeleteRequest{SongIDs: []int64{9}})
	require.ErrorIs(t, err, merrors.ErrUpstreamUnavailable)
	require.Equal(t, 1, calls, "Delete 标记 Meta.Write 后 503 不得自动重试")

	calls = 0
	_, err = engine.ExecuteWithCookie(eng, ctx, Match, &MatchRequest{UserID: 1, SongID: 9, AdjustSongID: 10})
	require.ErrorIs(t, err, merrors.ErrUpstreamUnavailable)
	require.Equal(t, 1, calls, "Match 标记 Meta.Write 后 503 不得自动重试")
}
