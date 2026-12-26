// Package server 装配 gRPC server 与 grpc-gateway runtime mux。
//
// gRPC server 监听 gRPC 端口对外提供强类型 RPC；gateway runtime mux 监听 HTTP 端口，
// 通过 dial 连本地 gRPC server，把 REST 请求转成 gRPC 调用。这是双 server 标准架构：
// 跨语言调用方走 gRPC，curl/Postman/前端走 gateway 暴露的 REST。
//
// 对外暴露面:bearer token 鉴权(auth.go)、标准 gRPC 健康检查与 REST /healthz、
// reflection。默认只监听回环地址,对外监听必须配置 token。
package server

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/textproto"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/health"
	healthpb "google.golang.org/grpc/health/grpc_health_v1"
	"google.golang.org/grpc/reflection"

	mmpb "github.com/VOD-Studio/kite/gen/go/netease/music/v1"
	"github.com/VOD-Studio/kite/internal/netease/account"
	"github.com/VOD-Studio/kite/internal/netease/engine"
	"github.com/VOD-Studio/kite/internal/service"

	runtime "github.com/grpc-ecosystem/grpc-gateway/v2/runtime"
)

// serviceBinding 把一个领域 service 的 gRPC 注册与 REST 注册绑在一起,不可能只接一半。
type serviceBinding struct {
	registerGRPC    func(*grpc.Server, *engine.Engine)
	registerGateway func(context.Context, *runtime.ServeMux, string, []grpc.DialOption) error
}

// services 是全部领域 service,新增 service 只在这里登记一处;proto 里有而这里没有的
// 由 TestEveryRPCIsServedOverGRPCAndREST 变红。
var services = []serviceBinding{
	{
		func(s *grpc.Server, eng *engine.Engine) {
			mmpb.RegisterSongServiceServer(s, service.NewSongServer(eng))
		},
		mmpb.RegisterSongServiceHandlerFromEndpoint,
	},
	{
		func(s *grpc.Server, eng *engine.Engine) {
			mmpb.RegisterPlaylistServiceServer(s, service.NewPlaylistServer(eng))
		},
		mmpb.RegisterPlaylistServiceHandlerFromEndpoint,
	},
	{
		func(s *grpc.Server, eng *engine.Engine) {
			mmpb.RegisterAuthServiceServer(s, service.NewAuthServer(eng))
		},
		mmpb.RegisterAuthServiceHandlerFromEndpoint,
	},
	{
		func(s *grpc.Server, eng *engine.Engine) {
			mmpb.RegisterSearchServiceServer(s, service.NewSearchServer(eng))
		},
		mmpb.RegisterSearchServiceHandlerFromEndpoint,
	},
	{
		func(s *grpc.Server, eng *engine.Engine) {
			mmpb.RegisterAlbumServiceServer(s, service.NewAlbumServer(eng))
		},
		mmpb.RegisterAlbumServiceHandlerFromEndpoint,
	},
	{
		func(s *grpc.Server, eng *engine.Engine) {
			mmpb.RegisterArtistServiceServer(s, service.NewArtistServer(eng))
		},
		mmpb.RegisterArtistServiceHandlerFromEndpoint,
	},
	{
		func(s *grpc.Server, eng *engine.Engine) {
			mmpb.RegisterRecommendServiceServer(s, service.NewRecommendServer(eng))
		},
		mmpb.RegisterRecommendServiceHandlerFromEndpoint,
	},
	{
		func(s *grpc.Server, eng *engine.Engine) { mmpb.RegisterFMServiceServer(s, service.NewFMServer(eng)) },
		mmpb.RegisterFMServiceHandlerFromEndpoint,
	},
	{
		func(s *grpc.Server, eng *engine.Engine) {
			mmpb.RegisterUserServiceServer(s, service.NewUserServer(eng))
		},
		mmpb.RegisterUserServiceHandlerFromEndpoint,
	},
	{
		func(s *grpc.Server, eng *engine.Engine) {
			mmpb.RegisterToplistServiceServer(s, service.NewToplistServer(eng))
		},
		mmpb.RegisterToplistServiceHandlerFromEndpoint,
	},
	{
		func(s *grpc.Server, eng *engine.Engine) { mmpb.RegisterMvServiceServer(s, service.NewMvServer(eng)) },
		mmpb.RegisterMvServiceHandlerFromEndpoint,
	},
	{
		func(s *grpc.Server, eng *engine.Engine) {
			mmpb.RegisterCommentServiceServer(s, service.NewCommentServer(eng))
		},
		mmpb.RegisterCommentServiceHandlerFromEndpoint,
	},
	{
		func(s *grpc.Server, eng *engine.Engine) {
			mmpb.RegisterDjRadioServiceServer(s, service.NewDjRadioServer(eng))
		},
		mmpb.RegisterDjRadioServiceHandlerFromEndpoint,
	},
	{
		func(s *grpc.Server, eng *engine.Engine) {
			mmpb.RegisterCloudServiceServer(s, service.NewCloudServer(eng))
		},
		mmpb.RegisterCloudServiceHandlerFromEndpoint,
	},
}

// Options 是服务的运行参数。
type Options struct {
	// GRPCAddr / HTTPAddr 是两个监听地址(host:port)。端口写 0 表示由系统分配(测试用),
	// 实际地址见 App.GRPCAddr / App.HTTPAddr。
	GRPCAddr string
	HTTPAddr string

	// AuthTokens 是全部启用的访问令牌;空列表表示不鉴权,此时只允许监听回环地址。
	// 单令牌部署是一个 Name 为空的条目;多令牌部署每个条目对应一个调用方(限流与吊销的单位)。
	AuthTokens []AuthToken

	// RatePerMinute 是每个调用方每分钟允许的请求数,0 表示不限流(默认,行为与旧版一致)。
	RatePerMinute int

	// TLSCertFile / TLSKeyFile 是 TLS 证书与私钥文件,两者必须同时设置;
	// 设置后 gRPC 与 REST 监听都走 TLS,令牌不再经明文连接传输。
	TLSCertFile string
	TLSKeyFile  string
}

// App 持有 gRPC server 与 gateway HTTP server，统一管理生命周期。
type App struct {
	grpcServer *grpc.Server
	httpServer *http.Server
	health     *health.Server
	grpcLis    net.Listener
	httpLis    net.Listener

	// stopGateway 结束 gateway 到 gRPC 的内部连接。
	stopGateway context.CancelFunc
}

// newGRPCServer 装配 gRPC server(拦截器链 + 全部领域 service + health + reflection),
// 不监听端口,便于测试。auth 为 nil 表示不鉴权;creds 为 nil 表示明文。
//
// 拦截器顺序:ErrorInterceptor 在最外层,保证任何内层(含其它拦截器)返回的错误都被统一映射为
// gRPC status;其后 Auth 先于限流与账号解析,未通过鉴权的请求不会读取托管凭据。
// accountInterceptor 解析显式账号或请求级 cookie,并同步登录态生命周期。
func newGRPCServer(eng *engine.Engine, accounts *account.Store, auth *Auth, limiter *rateLimiter, creds credentials.TransportCredentials) (*grpc.Server, *health.Server) {
	opts := []grpc.ServerOption{
		grpc.ChainUnaryInterceptor(ErrorInterceptor, auth.UnaryInterceptor, limiter.UnaryInterceptor, accountInterceptor(accounts)),
		grpc.ChainStreamInterceptor(auth.StreamInterceptor, limiter.StreamInterceptor),
	}
	if creds != nil {
		opts = append(opts, grpc.Creds(creds))
	}
	grpcServer := grpc.NewServer(opts...)

	for _, b := range services {
		b.registerGRPC(grpcServer, eng)
	}

	// 标准 gRPC 健康检查(grpc.health.v1):整体("")与每个已注册 service 各一项。
	healthServer := health.NewServer()
	healthpb.RegisterHealthServer(grpcServer, healthServer)
	for name := range grpcServer.GetServiceInfo() {
		healthServer.SetServingStatus(name, healthpb.HealthCheckResponse_SERVING)
	}

	// reflection 让 grpcurl 可列出并调用全部 RPC;它是流式 RPC,同样受 Auth 保护。
	reflection.Register(grpcServer)
	return grpcServer, healthServer
}

// dialTarget 把监听地址转成本进程内可拨号的地址:监听全部网卡([::] / 0.0.0.0)时改拨回环。
func dialTarget(a net.Addr) string {
	host, port, err := net.SplitHostPort(a.String())
	if err != nil {
		return a.String()
	}
	if ip := net.ParseIP(host); ip != nil && ip.IsUnspecified() {
		if ip.To4() == nil {
			return net.JoinHostPort("::1", port)
		}
		return net.JoinHostPort("127.0.0.1", port)
	}
	return a.String()
}

// healthzHandler 是 REST 侧的存活探针:在进程内调用 gRPC 健康检查,SERVING 返回 200,否则 503。
// 不鉴权、不走 gRPC 网络栈,方便 LB / 容器探活。
func healthzHandler(h *health.Server) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		resp, err := h.Check(r.Context(), &healthpb.HealthCheckRequest{})
		if err != nil || resp.GetStatus() != healthpb.HealthCheckResponse_SERVING {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"status":"NOT_SERVING"}`))
			return
		}
		_, _ = w.Write([]byte(`{"status":"SERVING"}`))
	}
}

// incomingHeaderMatcher 显式白名单转发 REST 凭据头到 gRPC metadata。
// grpc-gateway v2.35+ 的 DefaultHeaderMatcher 不再自动转发任意 Grpc-Metadata-* 头(防客户端
// 注入内部 metadata),这里只放行对外契约明确声明的两个凭据头,其余交由 DefaultHeaderMatcher 处理。
func incomingHeaderMatcher(key string) (string, bool) {
	switch textproto.CanonicalMIMEHeaderKey(key) {
	case runtime.MetadataHeaderPrefix + "X-Netease-Cookie":
		return cookieMetadataKey, true
	case runtime.MetadataHeaderPrefix + "X-Kite-Account-Id":
		return accountMetadataKey, true
	default:
		return runtime.DefaultHeaderMatcher(key)
	}
}

// NewApp 创建双 server 应用,注入 engine 与可选的托管账号存储。
//
// 两个端口都在返回前完成监听:端口被占用等错误直接从这里返回,而不是启动后只写一行日志。
func NewApp(opts Options, eng *engine.Engine, accounts *account.Store) (*App, error) {
	auth := NewAuth(opts.AuthTokens)
	if err := checkExposure(auth, opts.GRPCAddr, opts.HTTPAddr); err != nil {
		return nil, err
	}
	var limiter *rateLimiter
	if opts.RatePerMinute > 0 {
		limiter = newRateLimiter(opts.RatePerMinute, time.Now)
	}

	grpcLis, err := net.Listen("tcp", opts.GRPCAddr)
	if err != nil {
		return nil, fmt.Errorf("listen grpc %s: %w", opts.GRPCAddr, err)
	}
	httpLis, err := net.Listen("tcp", opts.HTTPAddr)
	if err != nil {
		_ = grpcLis.Close()
		return nil, fmt.Errorf("listen http %s: %w", opts.HTTPAddr, err)
	}

	// TLS:证书加载失败在这里直接拒绝启动,而不是两个端口各自静默退回明文(fail closed)。
	var grpcCreds credentials.TransportCredentials
	if opts.TLSCertFile != "" || opts.TLSKeyFile != "" {
		if opts.TLSCertFile == "" || opts.TLSKeyFile == "" {
			_ = grpcLis.Close()
			_ = httpLis.Close()
			return nil, errors.New("KITE_SERVER_TLS_CERT 与 KITE_SERVER_TLS_KEY 必须同时设置")
		}
		cert, err := tls.LoadX509KeyPair(opts.TLSCertFile, opts.TLSKeyFile)
		if err != nil {
			_ = grpcLis.Close()
			_ = httpLis.Close()
			return nil, fmt.Errorf("加载 TLS 证书: %w", err)
		}
		grpcCreds = credentials.NewServerTLSFromCert(&cert)
		httpLis = tls.NewListener(httpLis, &tls.Config{Certificates: []tls.Certificate{cert}})
	}

	grpcServer, healthServer := newGRPCServer(eng, accounts, auth, limiter, grpcCreds)

	// gateway runtime mux：通过 dial 连本地 gRPC server。Authorization 头由 gateway 原样转成
	// gRPC metadata,鉴权统一在 gRPC 侧完成,REST 与 gRPC 不会出现两套规则。
	// gRPC 启用 TLS 后 gateway 同样走 TLS:目标是本进程的回环地址,证书域名不必匹配,跳过验证。
	gwCtx, stopGateway := context.WithCancel(context.Background())
	gwMux := runtime.NewServeMux(runtime.WithIncomingHeaderMatcher(incomingHeaderMatcher))
	dialCreds := insecure.NewCredentials()
	if grpcCreds != nil {
		dialCreds = credentials.NewTLS(&tls.Config{InsecureSkipVerify: true}) //nolint:gosec // 仅本进程回环自拨,证书签给外部域名属正常部署
	}
	muxOpts := []grpc.DialOption{grpc.WithTransportCredentials(dialCreds)}
	target := dialTarget(grpcLis.Addr())
	for _, b := range services {
		if err := b.registerGateway(gwCtx, gwMux, target, muxOpts); err != nil {
			stopGateway()
			_ = grpcLis.Close()
			_ = httpLis.Close()
			return nil, fmt.Errorf("register gateway handler: %w", err)
		}
	}

	httpMux := http.NewServeMux()
	httpMux.Handle("GET /healthz", healthzHandler(healthServer))
	httpMux.Handle("/", gwMux)
	httpServer := &http.Server{
		Handler:      httpMux,
		ReadTimeout:  10 * time.Second,
		WriteTimeout: 10 * time.Second,
		IdleTimeout:  60 * time.Second,
	}

	go func() {
		slog.InfoContext(context.Background(), "grpc server starting",
			slog.String("addr", grpcLis.Addr().String()), slog.Bool("auth", auth.Enabled()), slog.Bool("tls", grpcCreds != nil))
		if err := grpcServer.Serve(grpcLis); err != nil {
			slog.ErrorContext(context.Background(), "grpc server failed", slog.String("error", err.Error()))
		}
	}()
	go func() {
		slog.InfoContext(context.Background(), "gateway server starting",
			slog.String("addr", httpLis.Addr().String()), slog.Bool("auth", auth.Enabled()), slog.Bool("tls", grpcCreds != nil))
		if err := httpServer.Serve(httpLis); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.ErrorContext(context.Background(), "gateway server failed", slog.String("error", err.Error()))
		}
	}()

	return &App{
		grpcServer:  grpcServer,
		httpServer:  httpServer,
		health:      healthServer,
		grpcLis:     grpcLis,
		httpLis:     httpLis,
		stopGateway: stopGateway,
	}, nil
}

// GRPCAddr 返回 gRPC 实际监听地址。
func (a *App) GRPCAddr() string { return a.grpcLis.Addr().String() }

// HTTPAddr 返回 REST 实际监听地址。
func (a *App) HTTPAddr() string { return a.httpLis.Addr().String() }

// Shutdown 优雅关闭:先把健康状态置为 NOT_SERVING(让 LB 摘流),再排空 REST,
// 最后排空 gRPC。ctx 到期时强制停止 gRPC,不会无限等待。
func (a *App) Shutdown(ctx context.Context) error {
	a.health.Shutdown()
	httpErr := a.httpServer.Shutdown(ctx)

	done := make(chan struct{})
	go func() {
		a.grpcServer.GracefulStop()
		close(done)
	}()
	select {
	case <-done:
	case <-ctx.Done():
		a.grpcServer.Stop()
		<-done
	}
	a.stopGateway()

	// 显式关监听器:Shutdown 若抢在 Serve 协程启动之前执行,Serve 感知不到停止,
	// 端口会一直开到协程被调度。重复关闭的错误无需处理。
	_ = a.grpcLis.Close()
	_ = a.httpLis.Close()
	return httpErr
}
