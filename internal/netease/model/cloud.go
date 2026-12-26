// Package model 的音乐云盘(cloud)域解码。
//
// 上游字段存在字符串/数字混用(如 size、maxSize、succIds、coverId),
// 解码层统一做宽容转换并校验非 200 业务码,映射为 proto 类型。
package model

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	merrors "github.com/VOD-Studio/kite/errors"
	mmpb "github.com/VOD-Studio/kite/gen/go/netease/music/v1"
)

// flexInt64 兼容网易云上游把整数编码为 JSON 字符串或数字的字段(如 size / maxSize / succIds)。
type flexInt64 int64

func (f *flexInt64) UnmarshalJSON(b []byte) error {
	s := strings.TrimSpace(string(b))
	if s == "" || s == "null" {
		*f = 0
		return nil
	}
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		var str string
		if err := json.Unmarshal(b, &str); err != nil {
			return err
		}
		str = strings.TrimSpace(str)
		if str == "" {
			*f = 0
			return nil
		}
		n, err := strconv.ParseInt(str, 10, 64)
		if err != nil {
			return fmt.Errorf("无效整数 %q: %w", str, err)
		}
		*f = flexInt64(n)
		return nil
	}
	var n int64
	if err := json.Unmarshal(b, &n); err != nil {
		return err
	}
	*f = flexInt64(n)
	return nil
}

// flexString 兼容上游偶发把字符串 ID 编码为数字的字段(如 coverId / lyricId)。
type flexString string

func (f *flexString) UnmarshalJSON(b []byte) error {
	s := strings.TrimSpace(string(b))
	if s == "" || s == "null" {
		*f = ""
		return nil
	}
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		var str string
		if err := json.Unmarshal(b, &str); err != nil {
			return err
		}
		*f = flexString(str)
		return nil
	}
	*f = flexString(s)
	return nil
}

// rawCloudSong 是上游云盘歌曲条目的原始 JSON 镜像。
type rawCloudSong struct {
	SongID     flexInt64  `json:"songId"`
	SongName   string     `json:"songName"`
	Artist     string     `json:"artist"`
	Album      string     `json:"album"`
	FileName   string     `json:"fileName"`
	FileSize   flexInt64  `json:"fileSize"`
	Bitrate    flexInt64  `json:"bitrate"`
	AddTime    flexInt64  `json:"addTime"`
	Cover      int32      `json:"cover"`
	CoverID    flexString `json:"coverId"`
	LyricID    flexString `json:"lyricId"`
	Version    int32      `json:"version"`
	SimpleSong *rawSong   `json:"simpleSong"`
}

func (r *rawCloudSong) toProto() *mmpb.CloudSong {
	if r == nil {
		return nil
	}
	var simple *mmpb.Song
	if r.SimpleSong != nil {
		simple = MapSong(*r.SimpleSong)
	}
	return &mmpb.CloudSong{
		SongId:     int64(r.SongID),
		SongName:   r.SongName,
		Artist:     r.Artist,
		Album:      r.Album,
		FileName:   r.FileName,
		FileSize:   int64(r.FileSize),
		Bitrate:    int64(r.Bitrate),
		AddTimeMs:  int64(r.AddTime),
		Cover:      r.Cover,
		CoverId:    string(r.CoverID),
		LyricId:    string(r.LyricID),
		Version:    r.Version,
		SimpleSong: simple,
	}
}

func mapRawCloudSongs(in []rawCloudSong) []*mmpb.CloudSong {
	out := make([]*mmpb.CloudSong, 0, len(in))
	for i := range in {
		out = append(out, in[i].toProto())
	}
	return out
}

func toInt64Slice(in []flexInt64) []int64 {
	if len(in) == 0 {
		return nil
	}
	out := make([]int64, len(in))
	for i, v := range in {
		out[i] = int64(v)
	}
	return out
}

// checkCloudCode 校验云盘接口业务码(engine 只拦截 301/404/460/5xx,400 等参数/业务错需在此兜底)。
func checkCloudCode(code int, msg, message string) error {
	if code == 0 || code == 200 {
		return nil
	}
	detail := strings.TrimSpace(message)
	if detail == "" {
		detail = strings.TrimSpace(msg)
	}
	switch code {
	case 301, -462:
		if detail != "" {
			return fmt.Errorf("%w: code=%d %s", merrors.ErrUnauthorized, code, detail)
		}
		return fmt.Errorf("%w: code=%d", merrors.ErrUnauthorized, code)
	case 404, 512:
		if detail != "" {
			return fmt.Errorf("%w: code=%d %s", merrors.ErrNotFound, code, detail)
		}
		return fmt.Errorf("%w: code=%d", merrors.ErrNotFound, code)
	default:
		if detail != "" {
			return fmt.Errorf("云盘接口返回错误 code=%d: %s", code, detail)
		}
		return fmt.Errorf("云盘接口返回错误 code=%d", code)
	}
}

// DecodeCloudSongs 解析云盘歌曲列表(/weapi/v1/cloud/get)。
func DecodeCloudSongs(raw json.RawMessage) (*mmpb.GetCloudSongsResponse, error) {
	var resp struct {
		Code        int            `json:"code"`
		Msg         string         `json:"msg"`
		Message     string         `json:"message"`
		Data        []rawCloudSong `json:"data"`
		Count       flexInt64      `json:"count"`
		Size        flexInt64      `json:"size"`
		MaxSize     flexInt64      `json:"maxSize"`
		HasMore     bool           `json:"hasMore"`
		UpgradeSign int32          `json:"upgradeSign"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, fmt.Errorf("%w: 解析云盘列表失败: %w", merrors.ErrInvalidResponse, err)
	}
	if err := checkCloudCode(resp.Code, resp.Msg, resp.Message); err != nil {
		return nil, err
	}
	return &mmpb.GetCloudSongsResponse{
		Songs:       mapRawCloudSongs(resp.Data),
		Count:       int64(resp.Count),
		Size:        int64(resp.Size),
		MaxSize:     int64(resp.MaxSize),
		HasMore:     resp.HasMore,
		UpgradeSign: resp.UpgradeSign,
	}, nil
}

// DecodeCloudSongDetail 解析云盘歌曲详情(/weapi/v1/cloud/get/byids)。
func DecodeCloudSongDetail(raw json.RawMessage) (*mmpb.GetCloudSongDetailResponse, error) {
	var resp struct {
		Code        int            `json:"code"`
		Msg         string         `json:"msg"`
		Message     string         `json:"message"`
		Data        []rawCloudSong `json:"data"`
		FailSongIDs []flexInt64    `json:"failSongIds"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, fmt.Errorf("%w: 解析云盘歌曲详情失败: %w", merrors.ErrInvalidResponse, err)
	}
	if err := checkCloudCode(resp.Code, resp.Msg, resp.Message); err != nil {
		return nil, err
	}
	return &mmpb.GetCloudSongDetailResponse{
		Songs:       mapRawCloudSongs(resp.Data),
		FailSongIds: toInt64Slice(resp.FailSongIDs),
	}, nil
}

// DecodeCloudDelete 解析删除云盘歌曲响应(/weapi/cloud/del)。
func DecodeCloudDelete(raw json.RawMessage) (*mmpb.DeleteCloudSongsResponse, error) {
	var resp struct {
		Code    int         `json:"code"`
		Msg     string      `json:"msg"`
		Message string      `json:"message"`
		SuccIDs []flexInt64 `json:"succIds"`
		FailIDs []flexInt64 `json:"failIds"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, fmt.Errorf("%w: 解析云盘删除响应失败: %w", merrors.ErrInvalidResponse, err)
	}
	if err := checkCloudCode(resp.Code, resp.Msg, resp.Message); err != nil {
		return nil, err
	}
	return &mmpb.DeleteCloudSongsResponse{
		SuccIds: toInt64Slice(resp.SuccIDs),
		FailIds: toInt64Slice(resp.FailIDs),
	}, nil
}

// DecodeCloudMatch 解析云盘歌曲信息匹配/纠偏响应(/weapi/cloud/user/song/match)。
func DecodeCloudMatch(raw json.RawMessage) (*mmpb.MatchCloudSongResponse, error) {
	var resp struct {
		Code    int           `json:"code"`
		Msg     string        `json:"msg"`
		Message string        `json:"message"`
		Data    *rawCloudSong `json:"data"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, fmt.Errorf("%w: 解析云盘匹配响应失败: %w", merrors.ErrInvalidResponse, err)
	}
	if err := checkCloudCode(resp.Code, resp.Msg, resp.Message); err != nil {
		return nil, err
	}
	return &mmpb.MatchCloudSongResponse{
		Song: resp.Data.toProto(),
	}, nil
}
