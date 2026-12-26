// Package cloud 声明音乐云盘域接口(issue #30:列表 / 详情 / 删除 / 匹配)。
//
// 全部接口均为用户私有云盘数据,需登录态(AuthLoggedIn)且不缓存(Cache=nil)。
//
// 云盘上传(/cloud)涉及音频元数据提取、NOS 对象存储令牌获取与分片上传,
// 超出当前 engine 的 weapi/eapi 文本传输抽象,按 issue #30 约定单独评估。
package cloud

import (
	"encoding/json"
	"fmt"

	mmpb "github.com/VOD-Studio/kite/gen/go/netease/music/v1"
	"github.com/VOD-Studio/kite/internal/netease/engine"
	"github.com/VOD-Studio/kite/internal/netease/model"
	"github.com/VOD-Studio/kite/internal/netease/session"
)

// weapiMeta 构造云盘域读接口 weapi POST + 登录态的 Meta。
func weapiMeta(path string) engine.Meta {
	return engine.Meta{
		Path:   path,
		Method: "POST",
		Crypto: engine.CryptoWeAPI,
		Auth:   session.AuthLoggedIn,
	}
}

// writeMeta 构造云盘域写接口 weapi POST + 登录态 + Write 的 Meta(不自动重试,非 200 业务码返回 ErrRejected)。
func writeMeta(path string) engine.Meta {
	return engine.Meta{
		Path:   path,
		Method: "POST",
		Crypto: engine.CryptoWeAPI,
		Auth:   session.AuthLoggedIn,
		Write:  true,
	}
}

// validateSongIDs 校验歌曲 ID 列表非空且均为正数,返回拷贝避免外部修改。
func validateSongIDs(ids []int64) ([]int64, error) {
	if len(ids) == 0 {
		return nil, fmt.Errorf("songIds 不能为空")
	}
	out := make([]int64, len(ids))
	for i, id := range ids {
		if id <= 0 {
			return nil, fmt.Errorf("无效的云盘歌曲 ID: %d", id)
		}
		out[i] = id
	}
	return out, nil
}

// List 获取当前登录账号的云盘歌曲列表(/weapi/v1/cloud/get,需登录态)。
var List = &engine.Endpoint[*mmpb.GetCloudSongsRequest, *mmpb.GetCloudSongsResponse]{
	Meta:    weapiMeta("/weapi/v1/cloud/get"),
	NewResp: func() *mmpb.GetCloudSongsResponse { return &mmpb.GetCloudSongsResponse{} },
	MapRequest: func(req *mmpb.GetCloudSongsRequest) (map[string]any, error) {
		limit := req.GetLimit()
		offset := req.GetOffset()
		if offset < 0 {
			return nil, fmt.Errorf("offset 不能为负数: %d", offset)
		}
		if limit <= 0 {
			limit = 30
		}
		return map[string]any{
			"limit":  limit,
			"offset": offset,
		}, nil
	},
	MapResponse: func(_ *mmpb.GetCloudSongsRequest, raw json.RawMessage) (*mmpb.GetCloudSongsResponse, error) {
		return model.DecodeCloudSongs(raw)
	},
}

// Detail 按 ID 批量获取云盘歌曲详情(/weapi/v1/cloud/get/byids,需登录态)。
var Detail = &engine.Endpoint[*mmpb.GetCloudSongDetailRequest, *mmpb.GetCloudSongDetailResponse]{
	Meta:    weapiMeta("/weapi/v1/cloud/get/byids"),
	NewResp: func() *mmpb.GetCloudSongDetailResponse { return &mmpb.GetCloudSongDetailResponse{} },
	MapRequest: func(req *mmpb.GetCloudSongDetailRequest) (map[string]any, error) {
		if req == nil {
			return nil, fmt.Errorf("请求不能为空")
		}
		ids, err := validateSongIDs(req.GetSongIds())
		if err != nil {
			return nil, err
		}
		return map[string]any{"songIds": ids}, nil
	},
	MapResponse: func(_ *mmpb.GetCloudSongDetailRequest, raw json.RawMessage) (*mmpb.GetCloudSongDetailResponse, error) {
		return model.DecodeCloudSongDetail(raw)
	},
}

// Delete 删除云盘歌曲(/weapi/cloud/del,写操作,需登录态)。
var Delete = &engine.Endpoint[*mmpb.DeleteCloudSongsRequest, *mmpb.DeleteCloudSongsResponse]{
	Meta:    writeMeta("/weapi/cloud/del"),
	NewResp: func() *mmpb.DeleteCloudSongsResponse { return &mmpb.DeleteCloudSongsResponse{} },
	MapRequest: func(req *mmpb.DeleteCloudSongsRequest) (map[string]any, error) {
		if req == nil {
			return nil, fmt.Errorf("请求不能为空")
		}
		ids, err := validateSongIDs(req.GetSongIds())
		if err != nil {
			return nil, err
		}
		return map[string]any{"songIds": ids}, nil
	},
	MapResponse: func(_ *mmpb.DeleteCloudSongsRequest, raw json.RawMessage) (*mmpb.DeleteCloudSongsResponse, error) {
		return model.DecodeCloudDelete(raw)
	},
}

// Match 云盘歌曲信息匹配/纠偏(/weapi/cloud/user/song/match,写操作,需登录态)。
// AdjustSongId 为 0 时表示取消匹配。
var Match = &engine.Endpoint[*mmpb.MatchCloudSongRequest, *mmpb.MatchCloudSongResponse]{
	Meta:    writeMeta("/weapi/cloud/user/song/match"),
	NewResp: func() *mmpb.MatchCloudSongResponse { return &mmpb.MatchCloudSongResponse{} },
	MapRequest: func(req *mmpb.MatchCloudSongRequest) (map[string]any, error) {
		if req == nil {
			return nil, fmt.Errorf("请求不能为空")
		}
		if req.GetUserId() <= 0 {
			return nil, fmt.Errorf("无效的用户 ID: %d", req.GetUserId())
		}
		if req.GetSongId() <= 0 {
			return nil, fmt.Errorf("无效的云盘歌曲 ID: %d", req.GetSongId())
		}
		if req.GetAdjustSongId() < 0 {
			return nil, fmt.Errorf("无效的目标歌曲 ID: %d", req.GetAdjustSongId())
		}
		return map[string]any{
			"userId":       req.GetUserId(),
			"songId":       req.GetSongId(),
			"adjustSongId": req.GetAdjustSongId(),
		}, nil
	},
	MapResponse: func(_ *mmpb.MatchCloudSongRequest, raw json.RawMessage) (*mmpb.MatchCloudSongResponse, error) {
		return model.DecodeCloudMatch(raw)
	},
}
