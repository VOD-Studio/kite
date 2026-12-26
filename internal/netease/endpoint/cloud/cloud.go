// Package cloud 声明音乐云盘域接口(issue #30 第一阶段:列表 / 详情 / 删除 / 匹配)。
//
// 第一阶段只有 endpoint 声明 + CLI 直连验证,请求 / 响应均为纯 Go 类型
// (请求在本包,响应在 model),proto 建模留第二阶段。全部接口均为用户私有云盘数据,
// 需登录态(AuthLoggedIn)且不缓存(Cache=nil)。
//
// 云盘上传(/cloud)涉及音频元数据提取、NOS 对象存储令牌获取与分片上传,
// 超出当前 engine 的 weapi/eapi 文本传输抽象,按 issue #30 约定单独评估,不在本阶段实现。
package cloud

import (
	"encoding/json"
	"fmt"

	"github.com/VOD-Studio/kite/internal/netease/engine"
	"github.com/VOD-Studio/kite/internal/netease/model"
	"github.com/VOD-Studio/kite/internal/netease/session"
)

// ListRequest 云盘歌曲列表请求(分页)。
type ListRequest struct {
	Limit  int32 // 每页数量,<=0 时默认 30
	Offset int32 // 偏移量,>=0
}

// DetailRequest 云盘歌曲详情请求(批量)。
type DetailRequest struct {
	SongIDs []int64 // 云盘歌曲 ID 列表(必填,每项 >0)
}

// DeleteRequest 删除云盘歌曲请求(写操作,不可恢复)。
type DeleteRequest struct {
	SongIDs []int64 // 待删除的云盘歌曲 ID 列表(必填,每项 >0)
}

// MatchRequest 云盘歌曲信息匹配/纠偏请求(写操作)。
type MatchRequest struct {
	UserID       int64 // 当前用户 ID(必填,>0)
	SongID       int64 // 云盘歌曲 ID(sid,必填,>0)
	AdjustSongID int64 // 目标曲库歌曲 ID(asid,>=0;0 表示取消匹配)
}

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
var List = &engine.Endpoint[*ListRequest, *model.CloudSongPage]{
	Meta: weapiMeta("/weapi/v1/cloud/get"),
	MapRequest: func(req *ListRequest) (map[string]any, error) {
		var limit, offset int32
		if req != nil {
			limit = req.Limit
			offset = req.Offset
		}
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
	MapResponse: func(_ *ListRequest, raw json.RawMessage) (*model.CloudSongPage, error) {
		return model.DecodeCloudSongs(raw)
	},
}

// Detail 按 ID 批量获取云盘歌曲详情(/weapi/v1/cloud/get/byids,需登录态)。
var Detail = &engine.Endpoint[*DetailRequest, *model.CloudSongDetailResult]{
	Meta: weapiMeta("/weapi/v1/cloud/get/byids"),
	MapRequest: func(req *DetailRequest) (map[string]any, error) {
		if req == nil {
			return nil, fmt.Errorf("请求不能为空")
		}
		ids, err := validateSongIDs(req.SongIDs)
		if err != nil {
			return nil, err
		}
		return map[string]any{"songIds": ids}, nil
	},
	MapResponse: func(_ *DetailRequest, raw json.RawMessage) (*model.CloudSongDetailResult, error) {
		return model.DecodeCloudSongDetail(raw)
	},
}

// Delete 删除云盘歌曲(/weapi/cloud/del,写操作,需登录态)。
var Delete = &engine.Endpoint[*DeleteRequest, *model.CloudDeleteResult]{
	Meta: writeMeta("/weapi/cloud/del"),
	MapRequest: func(req *DeleteRequest) (map[string]any, error) {
		if req == nil {
			return nil, fmt.Errorf("请求不能为空")
		}
		ids, err := validateSongIDs(req.SongIDs)
		if err != nil {
			return nil, err
		}
		return map[string]any{"songIds": ids}, nil
	},
	MapResponse: func(_ *DeleteRequest, raw json.RawMessage) (*model.CloudDeleteResult, error) {
		return model.DecodeCloudDelete(raw)
	},
}

// Match 云盘歌曲信息匹配/纠偏(/weapi/cloud/user/song/match,写操作,需登录态)。
// AdjustSongID 为 0 时表示取消匹配。
var Match = &engine.Endpoint[*MatchRequest, *model.CloudMatchResult]{
	Meta: writeMeta("/weapi/cloud/user/song/match"),
	MapRequest: func(req *MatchRequest) (map[string]any, error) {
		if req == nil {
			return nil, fmt.Errorf("请求不能为空")
		}
		if req.UserID <= 0 {
			return nil, fmt.Errorf("无效的用户 ID: %d", req.UserID)
		}
		if req.SongID <= 0 {
			return nil, fmt.Errorf("无效的云盘歌曲 ID: %d", req.SongID)
		}
		if req.AdjustSongID < 0 {
			return nil, fmt.Errorf("无效的目标歌曲 ID: %d", req.AdjustSongID)
		}
		return map[string]any{
			"userId":       req.UserID,
			"songId":       req.SongID,
			"adjustSongId": req.AdjustSongID,
		}, nil
	},
	MapResponse: func(_ *MatchRequest, raw json.RawMessage) (*model.CloudMatchResult, error) {
		return model.DecodeCloudMatch(raw)
	},
}
