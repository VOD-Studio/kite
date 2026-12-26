package server

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/metadata"
	"google.golang.org/protobuf/encoding/protojson"

	mmpb "github.com/VOD-Studio/kite/gen/go/netease/music/v1"
	"github.com/VOD-Studio/kite/internal/netease/engine"
)

// TestCloudService_GRPCAndREST 验证 CloudService 全部 4 个接口经 gRPC 与 REST 端到端可用:
//   - GET /api/v1/cloud/songs 分页参数与 cookie 透传
//   - GET /api/v1/cloud/songs/detail 重复查询参数 ?song_ids=101&song_ids=202 正确绑定
//   - POST /api/v1/cloud/songs/delete 与 POST /api/v1/cloud/songs/match JSON body 与写操作透传
//   - 私有云盘数据即使配置缓存也不命中缓存,每次直达上游
func TestCloudService_GRPCAndREST(t *testing.T) {
	t.Parallel()

	var mu sync.Mutex
	var gotPaths, gotCookies []string
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		gotPaths = append(gotPaths, r.URL.Path)
		gotCookies = append(gotCookies, r.Header.Get("Cookie"))
		mu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/weapi/v1/cloud/get":
			_, _ = w.Write([]byte(`{
				"code": 200,
				"count": 1,
				"size": "1048576",
				"maxSize": "10737418240",
				"hasMore": false,
				"data": [{"songId": 101, "songName": "晴天", "artist": "周杰伦", "fileSize": 1048576}]
			}`))
		case "/weapi/v1/cloud/get/byids":
			_, _ = w.Write([]byte(`{
				"code": 200,
				"data": [{"songId": 101, "songName": "晴天", "artist": "周杰伦"}],
				"failSongIds": ["202"]
			}`))
		case "/weapi/cloud/del":
			_, _ = w.Write([]byte(`{"code":200,"succIds":["101"],"failIds":[202]}`))
		case "/weapi/cloud/user/song/match":
			_, _ = w.Write([]byte(`{"code":200,"data":{"songId":101,"songName":"七里香","artist":"周杰伦"}}`))
		default:
			t.Errorf("unexpected upstream path %s", r.URL.Path)
		}
	}))
	t.Cleanup(up.Close)

	// 即使注入可用缓存,云盘接口也不得缓存私有数据。
	eng := engine.New(engine.WithCache(&memCache{m: map[string][]byte{}}), engine.WithBaseURL(up.URL))
	app, err := NewApp(Options{GRPCAddr: "127.0.0.1:0", HTTPAddr: "127.0.0.1:0"}, eng, nil)
	require.NoError(t, err)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = app.Shutdown(ctx)
	})

	doREST := func(method, path, body string) []byte {
		t.Helper()
		var r io.Reader
		if body != "" {
			r = strings.NewReader(body)
		}
		req, reqErr := http.NewRequestWithContext(bg(t), method, "http://"+app.HTTPAddr()+path, r)
		require.NoError(t, reqErr)
		req.Header.Set("Grpc-Metadata-X-Netease-Cookie", "MUSIC_U=cloud-e2e")
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, doErr := http.DefaultClient.Do(req)
		require.NoError(t, doErr)
		defer func() { _ = resp.Body.Close() }()
		out, readErr := io.ReadAll(resp.Body)
		require.NoError(t, readErr)
		require.Equal(t, http.StatusOK, resp.StatusCode, string(out))
		return out
	}

	// 1. GET /api/v1/cloud/songs
	listBody := doREST(http.MethodGet, "/api/v1/cloud/songs?limit=10&offset=0", "")
	var listResp mmpb.GetCloudSongsResponse
	require.NoError(t, protojson.Unmarshal(listBody, &listResp))
	require.Equal(t, int64(1), listResp.GetCount())
	require.Len(t, listResp.GetSongs(), 1)
	require.Equal(t, int64(101), listResp.GetSongs()[0].GetSongId())

	// 2. GET /api/v1/cloud/songs/detail?song_ids=101&song_ids=202 (验证 repeated int64 query 绑定)
	detailBody := doREST(http.MethodGet, "/api/v1/cloud/songs/detail?song_ids=101&song_ids=202", "")
	var detailResp mmpb.GetCloudSongDetailResponse
	require.NoError(t, protojson.Unmarshal(detailBody, &detailResp))
	require.Len(t, detailResp.GetSongs(), 1)
	require.Equal(t, []int64{202}, detailResp.GetFailSongIds())

	// 3. POST /api/v1/cloud/songs/delete
	delBody := doREST(http.MethodPost, "/api/v1/cloud/songs/delete", `{"song_ids":[101,202]}`)
	var delResp mmpb.DeleteCloudSongsResponse
	require.NoError(t, protojson.Unmarshal(delBody, &delResp))
	require.Equal(t, []int64{101}, delResp.GetSuccIds())
	require.Equal(t, []int64{202}, delResp.GetFailIds())

	// 4. POST /api/v1/cloud/songs/match
	matchBody := doREST(http.MethodPost, "/api/v1/cloud/songs/match", `{"user_id":10086,"song_id":101,"adjust_song_id":186016}`)
	var matchResp mmpb.MatchCloudSongResponse
	require.NoError(t, protojson.Unmarshal(matchBody, &matchResp))
	require.Equal(t, "七里香", matchResp.GetSong().GetSongName())

	// 5. gRPC 客户端再调一次 GetCloudSongs,验证同样穿透到上游(不走缓存)且携带 cookie。
	cli := mmpb.NewCloudServiceClient(dialApp(t, app))
	grpcCtx := metadata.AppendToOutgoingContext(bg(t), cookieMetadataKey, "MUSIC_U=cloud-grpc")
	grpcResp, err := cli.GetCloudSongs(grpcCtx, &mmpb.GetCloudSongsRequest{Limit: 10, Offset: 0})
	require.NoError(t, err)
	require.Equal(t, int64(1), grpcResp.GetCount())

	mu.Lock()
	defer mu.Unlock()
	require.Equal(t, []string{
		"/weapi/v1/cloud/get",
		"/weapi/v1/cloud/get/byids",
		"/weapi/cloud/del",
		"/weapi/cloud/user/song/match",
		"/weapi/v1/cloud/get",
	}, gotPaths)
	require.Contains(t, gotCookies[0], "MUSIC_U=cloud-e2e")
	require.Contains(t, gotCookies[1], "MUSIC_U=cloud-e2e")
	require.Contains(t, gotCookies[2], "MUSIC_U=cloud-e2e")
	require.Contains(t, gotCookies[3], "MUSIC_U=cloud-e2e")
	require.Contains(t, gotCookies[4], "MUSIC_U=cloud-grpc")
}
