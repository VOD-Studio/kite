// Package djradio 声明主播电台域接口(issue #33)。
package djradio

import (
	"encoding/json"
	"fmt"
	"time"

	mmpb "github.com/VOD-Studio/kite/gen/go/netease/music/v1"
	"github.com/VOD-Studio/kite/internal/netease/engine"
	"github.com/VOD-Studio/kite/internal/netease/model"
	"github.com/VOD-Studio/kite/internal/netease/session"
)

// defaultLimit 是列表接口的缺省页长。
const defaultLimit = 30

// weapiMeta 构造 weapi POST 的 Meta(auth 按接口登录态需求传入)。
func weapiMeta(path string, auth session.AuthRequirement) engine.Meta {
	return engine.Meta{Path: path, Method: "POST", Crypto: engine.CryptoWeAPI, Auth: auth}
}

// limitOrDefault 把未指定的页长补成缺省值。
func limitOrDefault(limit int32) int32 {
	if limit <= 0 {
		return defaultLimit
	}
	return limit
}

// Categories 获取电台分类列表(公开数据,匿名可用)。
var Categories = &engine.Endpoint[*mmpb.DjCategoriesRequest, *mmpb.DjCategoriesResponse]{
	Meta: weapiMeta("/weapi/djradio/category/get", session.AuthAnonymous),
	Cache: &engine.CachePolicy[*mmpb.DjCategoriesRequest]{
		Key: func(*mmpb.DjCategoriesRequest) string { return "djradio:categories" },
		TTL: 24 * time.Hour,
	},
	NewResp:    func() *mmpb.DjCategoriesResponse { return &mmpb.DjCategoriesResponse{} },
	MapRequest: func(*mmpb.DjCategoriesRequest) (map[string]any, error) { return map[string]any{}, nil },
	MapResponse: func(_ *mmpb.DjCategoriesRequest, raw json.RawMessage) (*mmpb.DjCategoriesResponse, error) {
		return model.DecodeDjCategories(raw)
	},
}

// Programs 获取电台节目列表(分页,公开数据,匿名可用)。
var Programs = &engine.Endpoint[*mmpb.DjProgramsRequest, *mmpb.DjProgramsResponse]{
	Meta: weapiMeta("/weapi/dj/program/byradio", session.AuthAnonymous),
	Cache: &engine.CachePolicy[*mmpb.DjProgramsRequest]{
		Key: func(req *mmpb.DjProgramsRequest) string {
			return fmt.Sprintf("djradio:programs:%d:%d:%d:%t",
				req.GetRadioId(), limitOrDefault(req.GetLimit()), req.GetOffset(), req.GetAsc())
		},
		TTL: time.Hour,
	},
	NewResp: func() *mmpb.DjProgramsResponse { return &mmpb.DjProgramsResponse{} },
	MapRequest: func(req *mmpb.DjProgramsRequest) (map[string]any, error) {
		return map[string]any{
			"radioId": fmt.Sprintf("%d", req.GetRadioId()),
			"limit":   limitOrDefault(req.GetLimit()), "offset": req.GetOffset(), "asc": req.GetAsc(),
		}, nil
	},
	MapResponse: func(_ *mmpb.DjProgramsRequest, raw json.RawMessage) (*mmpb.DjProgramsResponse, error) {
		return model.DecodeDjPrograms(raw)
	},
}

// ProgramDetail 获取节目详情(公开数据,匿名可用)。
var ProgramDetail = &engine.Endpoint[*mmpb.DjProgramDetailRequest, *mmpb.DjProgramDetailResponse]{
	Meta: weapiMeta("/weapi/dj/program/detail", session.AuthAnonymous),
	Cache: &engine.CachePolicy[*mmpb.DjProgramDetailRequest]{
		Key: func(req *mmpb.DjProgramDetailRequest) string {
			return fmt.Sprintf("djradio:program:%d", req.GetProgramId())
		},
		TTL: time.Hour,
	},
	NewResp: func() *mmpb.DjProgramDetailResponse { return &mmpb.DjProgramDetailResponse{} },
	MapRequest: func(req *mmpb.DjProgramDetailRequest) (map[string]any, error) {
		return map[string]any{"id": fmt.Sprintf("%d", req.GetProgramId())}, nil
	},
	MapResponse: func(_ *mmpb.DjProgramDetailRequest, raw json.RawMessage) (*mmpb.DjProgramDetailResponse, error) {
		return model.DecodeDjProgramDetail(raw)
	},
}

// Subscribed 获取当前登录账号订阅的电台列表(需登录态,账号私有数据不缓存)。
//
// 匿名调用上游不报 301 而是返回 200 + 空 djRadios(2026-10 实测),
// 「看似成功实则为空」正是它要登录态的信号;CLI 侧先 RequireLogin 再调。
var Subscribed = &engine.Endpoint[*mmpb.SubscribedDjRadiosRequest, *mmpb.SubscribedDjRadiosResponse]{
	Meta:    weapiMeta("/weapi/djradio/get/subed", session.AuthLoggedIn),
	NewResp: func() *mmpb.SubscribedDjRadiosResponse { return &mmpb.SubscribedDjRadiosResponse{} },
	MapRequest: func(req *mmpb.SubscribedDjRadiosRequest) (map[string]any, error) {
		return map[string]any{"limit": limitOrDefault(req.GetLimit()), "offset": req.GetOffset(), "total": true}, nil
	},
	MapResponse: func(_ *mmpb.SubscribedDjRadiosRequest, raw json.RawMessage) (*mmpb.SubscribedDjRadiosResponse, error) {
		return model.DecodeDjSubscribed(raw)
	},
}

// subscribeMeta 是订阅 / 退订的 Meta(写操作,需登录态)。
func subscribeMeta() engine.Meta {
	m := weapiMeta("/weapi/djradio/sub", session.AuthLoggedIn) // 实际 path 由 PathFunc 生成
	m.Write = true
	return m
}

// Subscribe 订阅 / 退订电台(上游用 path 区分,body 相同)。
//
// path 与参数按 NeteaseCloudMusicApi 的 dj_sub 声明,未用真实账号验证。
var Subscribe = &engine.Endpoint[*mmpb.SubscribeDjRadioRequest, *mmpb.SubscribeDjRadioResponse]{
	Meta: subscribeMeta(),
	PathFunc: func(req *mmpb.SubscribeDjRadioRequest) string {
		if req.GetSubscribe() {
			return "/weapi/djradio/sub"
		}
		return "/weapi/djradio/unsub"
	},
	NewResp: func() *mmpb.SubscribeDjRadioResponse { return &mmpb.SubscribeDjRadioResponse{} },
	MapRequest: func(req *mmpb.SubscribeDjRadioRequest) (map[string]any, error) {
		return map[string]any{"id": fmt.Sprintf("%d", req.GetRadioId())}, nil
	},
	MapResponse: func(req *mmpb.SubscribeDjRadioRequest, _ json.RawMessage) (*mmpb.SubscribeDjRadioResponse, error) {
		// 响应仅 code(engine 校验),回填请求值作为操作后状态。
		return &mmpb.SubscribeDjRadioResponse{Subscribed: req.GetSubscribe()}, nil
	},
}
