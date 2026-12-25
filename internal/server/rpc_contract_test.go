package server

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/require"
	"google.golang.org/genproto/googleapis/api/annotations"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/reflect/protoregistry"

	mmpb "github.com/VOD-Studio/kite/gen/go/netease/music/v1"
	"github.com/VOD-Studio/kite/internal/cache"
	"github.com/VOD-Studio/kite/internal/netease/engine"
)

// 本文件从 proto descriptor 枚举全部 rpc,逐个对真实装配的 server 断言契约。
// 新增 service / rpc 自动纳入,不需要在这里登记。

// eachRPC 遍历 netease.music.v1 包里的全部 rpc。
func eachRPC(t *testing.T, fn func(svc protoreflect.ServiceDescriptor, m protoreflect.MethodDescriptor)) {
	t.Helper()
	pkg := mmpb.File_netease_music_v1_song_proto.Package()
	n := 0
	protoregistry.GlobalFiles.RangeFilesByPackage(pkg, func(fd protoreflect.FileDescriptor) bool {
		for i := 0; i < fd.Services().Len(); i++ {
			svc := fd.Services().Get(i)
			for j := 0; j < svc.Methods().Len(); j++ {
				fn(svc, svc.Methods().Get(j))
				n++
			}
		}
		return true
	})
	require.NotZero(t, n, "没有枚举到任何 rpc")
}

// httpRule 取 rpc 的 REST 映射(方法与路径模板)。
func httpRule(t *testing.T, m protoreflect.MethodDescriptor) (method, path string) {
	t.Helper()
	rule, ok := proto.GetExtension(m.Options(), annotations.E_Http).(*annotations.HttpRule)
	require.True(t, ok && rule != nil, "rpc %s 没有 google.api.http 映射", m.FullName())
	switch p := rule.GetPattern().(type) {
	case *annotations.HttpRule_Get:
		return http.MethodGet, p.Get
	case *annotations.HttpRule_Post:
		return http.MethodPost, p.Post
	case *annotations.HttpRule_Put:
		return http.MethodPut, p.Put
	case *annotations.HttpRule_Patch:
		return http.MethodPatch, p.Patch
	case *annotations.HttpRule_Delete:
		return http.MethodDelete, p.Delete
	}
	t.Fatalf("rpc %s 的 HTTP 映射形式未支持", m.FullName())
	return "", ""
}

// filledRequest 构造一个各字段都合法非零的请求,让 rpc 能通过参数校验走到上游。
func filledRequest(t *testing.T, m protoreflect.MethodDescriptor) proto.Message {
	t.Helper()
	mt, err := protoregistry.GlobalTypes.FindMessageByName(m.Input().FullName())
	require.NoError(t, err)
	msg := mt.New()
	fields := m.Input().Fields()
	for i := 0; i < fields.Len(); i++ {
		fd := fields.Get(i)
		var v protoreflect.Value
		switch fd.Kind() {
		case protoreflect.Int64Kind:
			v = protoreflect.ValueOfInt64(1)
		case protoreflect.Int32Kind:
			v = protoreflect.ValueOfInt32(1)
		case protoreflect.StringKind:
			v = protoreflect.ValueOfString("x")
		case protoreflect.BoolKind:
			v = protoreflect.ValueOfBool(true)
		case protoreflect.EnumKind:
			v = protoreflect.ValueOfEnum(1)
		default:
			t.Fatalf("%s: 未支持的请求字段类型 %s", fd.FullName(), fd.Kind())
		}
		if fd.IsList() {
			msg.Mutable(fd).List().Append(v)
			continue
		}
		msg.Set(fd, v)
	}
	return msg.Interface()
}

// callRPC 按 descriptor 调一次 rpc,带调用方 cookie。
func callRPC(t *testing.T, app *App, m protoreflect.MethodDescriptor) error {
	t.Helper()
	ctx := metadata.AppendToOutgoingContext(bg(t), cookieMetadataKey, "MUSIC_U=x")
	out, err := protoregistry.GlobalTypes.FindMessageByName(m.Output().FullName())
	require.NoError(t, err)
	full := "/" + string(m.Parent().FullName()) + "/" + string(m.Name())
	return dialApp(t, app).Invoke(ctx, full, filledRequest(t, m), out.New().Interface())
}

// startAppWithUpstream 起一个上游固定返回 (status, body) 的服务。
// 每个用例独立一个 engine,熔断状态互不影响。
func startAppWithUpstream(t *testing.T, statusCode int, body string) (*App, *atomic.Int32) {
	t.Helper()
	hits := &atomic.Int32{}
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(statusCode)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(up.Close)
	eng := engine.New(engine.WithCache(cache.Noop{}), engine.WithBaseURL(up.URL))
	app, err := NewApp(Options{GRPCAddr: "127.0.0.1:0", HTTPAddr: "127.0.0.1:0"}, eng, nil)
	require.NoError(t, err)
	t.Cleanup(func() { _ = app.Shutdown(context.Background()) })
	return app, hits
}

// retriableNonGET 登记「REST 用非 GET、但重发无副作用」的 rpc 及理由;
// 其余非 GET rpc 都必须按写操作执行(Meta.Write)。
var retriableNonGET = map[string]string{
	"AuthService/Logout": "幂等:重复退出结果不变",
}

// 写 rpc 的结果不明时(超时 / 5xx)不得自动重发,否则一次发评论 / 建歌单会变成多次;
// 上游明确拒绝(业务码非 200)时不得报成功。REST 方法非 GET 即视为写。
func TestWriteRPCs_NoAutoRetryAndRejectionSurfaces(t *testing.T) {
	eachRPC(t, func(svc protoreflect.ServiceDescriptor, m protoreflect.MethodDescriptor) {
		if method, _ := httpRule(t, m); method == http.MethodGet {
			return
		}
		name := string(svc.Name()) + "/" + string(m.Name())
		if _, ok := retriableNonGET[name]; ok {
			return
		}
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			app, hits := startAppWithUpstream(t, http.StatusServiceUnavailable, `{}`)
			err := callRPC(t, app, m)
			require.Equal(t, ReasonUpstreamUnavailable, errorInfoOf(t, err).GetReason())
			require.Equal(t, int32(1), hits.Load(), "写操作必须恰好请求上游一次:endpoint 是否漏标 Meta.Write?")

			app, _ = startAppWithUpstream(t, http.StatusOK, `{"code":400,"message":"参数错误"}`)
			err = callRPC(t, app, m)
			require.Equal(t, codes.FailedPrecondition, status.Code(err), "上游拒绝的写操作不得报成功")
			require.Equal(t, ReasonUpstreamRejected, errorInfoOf(t, err).GetReason())
		})
	})
}

// proto 里声明的每个 rpc 都必须同时注册到 gRPC server 和 REST gateway:
// 漏注册时 gRPC 返回 Unimplemented、REST 返回 404,这里直接变红。
func TestEveryRPCIsServedOverGRPCAndREST(t *testing.T) {
	app, _ := startApp(t, "") // 上游恒 301 → LOGIN_REQUIRED(少数接口宽容处理成空响应)
	base := "http://" + app.HTTPAddr()

	var missing []string
	eachRPC(t, func(svc protoreflect.ServiceDescriptor, m protoreflect.MethodDescriptor) {
		name := string(svc.Name()) + "/" + string(m.Name())
		if status.Code(callRPC(t, app, m)) == codes.Unimplemented {
			missing = append(missing, name+"(gRPC)")
		}

		method, tmpl := httpRule(t, m)
		segs := strings.Split(tmpl, "/")
		for i, s := range segs {
			if strings.HasPrefix(s, "{") {
				segs[i] = "1"
			}
		}
		req, err := http.NewRequestWithContext(bg(t), method, base+strings.Join(segs, "/"), strings.NewReader("{}"))
		require.NoError(t, err)
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		body, err := io.ReadAll(resp.Body)
		require.NoError(t, err)
		_ = resp.Body.Close()
		// 固定段路由(/mvs/top)被 /mvs/{mv_id} 抢先匹配时,gateway 会报路径参数类型错误。
		require.NotContains(t, string(body), "type mismatch", "%s 的 REST 路由被带参数的路由遮住:%s", name, tmpl)
		if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusNotImplemented {
			missing = append(missing, name+"(REST "+method+" "+tmpl+")")
		}
	})
	sort.Strings(missing)
	require.Empty(t, missing, "proto 声明了但没有对外提供:在 internal/server 的 services 表登记")
}
