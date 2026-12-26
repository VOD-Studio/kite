// Package model 的音乐云盘(cloud)域解码。
//
// 第一阶段(issue #30)只做 endpoint 声明 + CLI 直连验证,响应为纯 Go 模型、
// 尚未 proto 建模(第二阶段按需补充)。上游字段存在字符串/数字混用(如 size、
// maxSize、succIds、coverId),解码层统一做宽容转换并校验非 200 业务码。
package model

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	merrors "github.com/VOD-Studio/kite/errors"
)

// CloudArtist 云盘歌曲关联曲库的歌手摘要(simpleSong.ar)。
type CloudArtist struct {
	ID   int64  `json:"id"`   // 歌手 ID(未匹配曲库时常为 0)
	Name string `json:"name"` // 歌手名
}

// CloudAlbum 云盘歌曲关联曲库的专辑摘要(simpleSong.al)。
type CloudAlbum struct {
	ID     int64  `json:"id"`     // 专辑 ID
	Name   string `json:"name"`   // 专辑名
	PicURL string `json:"picUrl"` // 封面 URL
}

// CloudSimpleSong 云盘歌曲内嵌的精简歌曲对象(simpleSong)。
type CloudSimpleSong struct {
	ID         int64          `json:"id"`           // 歌曲 ID
	Name       string         `json:"name"`         // 歌曲名
	DurationMs int64          `json:"dt"`           // 时长(毫秒)
	Artists    []*CloudArtist `json:"ar,omitempty"` // 歌手列表
	Album      *CloudAlbum    `json:"al,omitempty"` // 专辑信息
	Fee        int            `json:"fee"`          // 付费类型
}

// CloudSong 云盘单首歌曲信息(/weapi/v1/cloud/get 与 /weapi/v1/cloud/get/byids 共用)。
type CloudSong struct {
	SongID     int64            `json:"songId"`               // 云盘歌曲 ID
	SongName   string           `json:"songName"`             // 歌曲名
	Artist     string           `json:"artist"`               // 歌手名(云盘原始标签)
	Album      string           `json:"album"`                // 专辑名(云盘原始标签)
	FileName   string           `json:"fileName"`             // 上传文件名
	FileSize   int64            `json:"fileSize"`             // 文件大小(字节)
	Bitrate    int64            `json:"bitrate"`              // 码率(kbps)
	AddTimeMs  int64            `json:"addTime"`              // 上传时间(毫秒时间戳)
	Cover      int              `json:"cover"`                // 封面标记
	CoverID    string           `json:"coverId,omitempty"`    // 封面 ID
	LyricID    string           `json:"lyricId,omitempty"`    // 歌词 ID
	Version    int              `json:"version"`              // 版本
	SimpleSong *CloudSimpleSong `json:"simpleSong,omitempty"` // 关联的曲库歌曲信息
}

// CloudSongPage 云盘歌曲列表的一页(/weapi/v1/cloud/get)。
type CloudSongPage struct {
	Songs       []*CloudSong `json:"songs"`       // 本页云盘歌曲
	Count       int64        `json:"count"`       // 云盘歌曲总数
	Size        int64        `json:"size"`        // 已用空间(字节)
	MaxSize     int64        `json:"maxSize"`     // 总配额(字节)
	HasMore     bool         `json:"hasMore"`     // 是否还有下一页
	UpgradeSign int          `json:"upgradeSign"` // 扩容标识
}

// CloudSongDetailResult 云盘歌曲详情结果(/weapi/v1/cloud/get/byids)。
type CloudSongDetailResult struct {
	Songs       []*CloudSong `json:"songs"`                 // 查到的云盘歌曲
	FailSongIDs []int64      `json:"failSongIds,omitempty"` // 未查到的歌曲 ID
}

// CloudDeleteResult 删除云盘歌曲的结果(/weapi/cloud/del)。
type CloudDeleteResult struct {
	SuccIDs []int64 `json:"succIds,omitempty"` // 删除成功的歌曲 ID
	FailIDs []int64 `json:"failIds,omitempty"` // 删除失败的歌曲 ID
}

// CloudMatchResult 云盘歌曲信息匹配/纠偏结果(/weapi/cloud/user/song/match)。
type CloudMatchResult struct {
	Song *CloudSong `json:"song,omitempty"` // 匹配后的云盘歌曲信息(取消匹配或上游未回传时为 nil)
}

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
	SongID     flexInt64        `json:"songId"`
	SongName   string           `json:"songName"`
	Artist     string           `json:"artist"`
	Album      string           `json:"album"`
	FileName   string           `json:"fileName"`
	FileSize   flexInt64        `json:"fileSize"`
	Bitrate    flexInt64        `json:"bitrate"`
	AddTime    flexInt64        `json:"addTime"`
	Cover      int              `json:"cover"`
	CoverID    flexString       `json:"coverId"`
	LyricID    flexString       `json:"lyricId"`
	Version    int              `json:"version"`
	SimpleSong *CloudSimpleSong `json:"simpleSong"`
}

func (r *rawCloudSong) toModel() *CloudSong {
	if r == nil {
		return nil
	}
	return &CloudSong{
		SongID:     int64(r.SongID),
		SongName:   r.SongName,
		Artist:     r.Artist,
		Album:      r.Album,
		FileName:   r.FileName,
		FileSize:   int64(r.FileSize),
		Bitrate:    int64(r.Bitrate),
		AddTimeMs:  int64(r.AddTime),
		Cover:      r.Cover,
		CoverID:    string(r.CoverID),
		LyricID:    string(r.LyricID),
		Version:    r.Version,
		SimpleSong: r.SimpleSong,
	}
}

func mapRawCloudSongs(in []rawCloudSong) []*CloudSong {
	out := make([]*CloudSong, 0, len(in))
	for i := range in {
		out = append(out, in[i].toModel())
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
func DecodeCloudSongs(raw json.RawMessage) (*CloudSongPage, error) {
	var resp struct {
		Code        int            `json:"code"`
		Msg         string         `json:"msg"`
		Message     string         `json:"message"`
		Data        []rawCloudSong `json:"data"`
		Count       flexInt64      `json:"count"`
		Size        flexInt64      `json:"size"`
		MaxSize     flexInt64      `json:"maxSize"`
		HasMore     bool           `json:"hasMore"`
		UpgradeSign int            `json:"upgradeSign"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, fmt.Errorf("%w: 解析云盘列表失败: %w", merrors.ErrInvalidResponse, err)
	}
	if err := checkCloudCode(resp.Code, resp.Msg, resp.Message); err != nil {
		return nil, err
	}
	return &CloudSongPage{
		Songs:       mapRawCloudSongs(resp.Data),
		Count:       int64(resp.Count),
		Size:        int64(resp.Size),
		MaxSize:     int64(resp.MaxSize),
		HasMore:     resp.HasMore,
		UpgradeSign: resp.UpgradeSign,
	}, nil
}

// DecodeCloudSongDetail 解析云盘歌曲详情(/weapi/v1/cloud/get/byids)。
func DecodeCloudSongDetail(raw json.RawMessage) (*CloudSongDetailResult, error) {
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
	return &CloudSongDetailResult{
		Songs:       mapRawCloudSongs(resp.Data),
		FailSongIDs: toInt64Slice(resp.FailSongIDs),
	}, nil
}

// DecodeCloudDelete 解析删除云盘歌曲响应(/weapi/cloud/del)。
func DecodeCloudDelete(raw json.RawMessage) (*CloudDeleteResult, error) {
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
	return &CloudDeleteResult{
		SuccIDs: toInt64Slice(resp.SuccIDs),
		FailIDs: toInt64Slice(resp.FailIDs),
	}, nil
}

// DecodeCloudMatch 解析云盘歌曲信息匹配/纠偏响应(/weapi/cloud/user/song/match)。
func DecodeCloudMatch(raw json.RawMessage) (*CloudMatchResult, error) {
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
	return &CloudMatchResult{
		Song: resp.Data.toModel(),
	}, nil
}
