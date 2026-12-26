// Package model 的主播电台(djradio)域解码。
// 响应形状取自真实上游(见 endpoint/djradio/testdata 夹具,已裁剪)。
package model

import (
	"encoding/json"
	"fmt"

	mmpb "github.com/VOD-Studio/kite/gen/go/netease/music/v1"
)

// rawDjAnchor 是主播摘要(节目与电台共用的 dj 字段)。
type rawDjAnchor struct {
	UserID    int64  `json:"userId"`    // 用户ID
	Nickname  string `json:"nickname"`  // 昵称
	AvatarURL string `json:"avatarUrl"` // 头像URL
}

// rawDjRadio 是电台摘要(订阅列表的条目、节目内嵌的 radio 同一形状)。
type rawDjRadio struct {
	ID             int64        `json:"id"`             // 电台ID
	Name           string       `json:"name"`           // 电台名
	PicURL         string       `json:"picUrl"`         // 封面URL
	Desc           string       `json:"desc"`           // 简介
	Category       string       `json:"category"`       // 一级分类名
	SecondCategory string       `json:"secondCategory"` // 二级分类名
	SubCount       int64        `json:"subCount"`       // 订阅数
	ProgramCount   int64        `json:"programCount"`   // 节目数
	PlayCount      int64        `json:"playCount"`      // 播放数
	Subed          bool         `json:"subed"`          // 当前用户是否已订阅
	Anchor         *rawDjAnchor `json:"dj"`             // 主播
}

// rawDjProgram 是一期节目。
type rawDjProgram struct {
	ID            int64        `json:"id"`            // 节目ID
	Name          string       `json:"name"`          // 节目名
	CoverURL      string       `json:"coverUrl"`      // 封面URL
	Description   string       `json:"description"`   // 节目描述
	DurationMs    int64        `json:"duration"`      // 时长(毫秒)
	SerialNum     int64        `json:"serialNum"`     // 期数
	CreateTimeMs  int64        `json:"createTime"`    // 上架时间(毫秒时间戳)
	ListenerCount int64        `json:"listenerCount"` // 播放数
	LikedCount    int64        `json:"likedCount"`    // 点赞数
	ShareCount    int64        `json:"shareCount"`    // 分享数
	CommentCount  int64        `json:"commentCount"`  // 评论数
	MainTrackID   int64        `json:"mainTrackId"`   // 关联歌曲ID(取播放链接用)
	Radio         *rawDjRadio  `json:"radio"`         // 所属电台
	Anchor        *rawDjAnchor `json:"dj"`            // 主播
}

// toProto 转 proto;上游没给主播时返回 nil。
func (a *rawDjAnchor) toProto() *mmpb.DjAnchor {
	if a == nil {
		return nil
	}
	return &mmpb.DjAnchor{UserId: a.UserID, Nickname: a.Nickname, AvatarUrl: a.AvatarURL}
}

// toProto 转 proto;上游没给电台时返回 nil。
func (r *rawDjRadio) toProto() *mmpb.DjRadio {
	if r == nil {
		return nil
	}
	return &mmpb.DjRadio{
		Id: r.ID, Name: r.Name, CoverUrl: r.PicURL, Description: r.Desc,
		Category: r.Category, SecondCategory: r.SecondCategory,
		SubCount: r.SubCount, ProgramCount: r.ProgramCount, PlayCount: r.PlayCount,
		Subscribed: r.Subed, Anchor: r.Anchor.toProto(),
	}
}

// toProto 转 proto。
func (p *rawDjProgram) toProto() *mmpb.DjProgram {
	return &mmpb.DjProgram{
		Id: p.ID, Name: p.Name, CoverUrl: p.CoverURL, Description: p.Description,
		DurationMs: p.DurationMs, SerialNum: p.SerialNum, CreateTimeMs: p.CreateTimeMs,
		ListenerCount: p.ListenerCount, LikedCount: p.LikedCount,
		ShareCount: p.ShareCount, CommentCount: p.CommentCount, MainTrackId: p.MainTrackID,
		Radio: p.Radio.toProto(), Anchor: p.Anchor.toProto(),
	}
}

// DecodeDjCategories 解析电台分类列表(/weapi/djradio/category/get)。
// categories 是数组(旧社区文档写的带 sub 的对象与真实上游不符)。
func DecodeDjCategories(raw json.RawMessage) (*mmpb.DjCategoriesResponse, error) {
	var resp struct {
		Categories []struct {
			ID   int64  `json:"id"`   // 分类ID
			Name string `json:"name"` // 分类名
		} `json:"categories"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, fmt.Errorf("解析电台分类失败: %w", err)
	}
	out := &mmpb.DjCategoriesResponse{}
	for _, c := range resp.Categories {
		out.Categories = append(out.Categories, &mmpb.DjCategory{Id: c.ID, Name: c.Name})
	}
	return out, nil
}

// DecodeDjPrograms 解析电台节目列表的一页(/weapi/dj/program/byradio)。
func DecodeDjPrograms(raw json.RawMessage) (*mmpb.DjProgramsResponse, error) {
	var resp struct {
		Programs []rawDjProgram `json:"programs"` // 本页节目
		Count    int64          `json:"count"`    // 总数
		More     bool           `json:"more"`     // 是否还有下一页
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, fmt.Errorf("解析电台节目失败: %w", err)
	}
	out := &mmpb.DjProgramsResponse{Total: resp.Count, HasMore: resp.More}
	for i := range resp.Programs {
		out.Programs = append(out.Programs, resp.Programs[i].toProto())
	}
	return out, nil
}

// DecodeDjProgramDetail 解析节目详情(/weapi/dj/program/detail,顶层 program)。
func DecodeDjProgramDetail(raw json.RawMessage) (*mmpb.DjProgramDetailResponse, error) {
	var resp struct {
		Program *rawDjProgram `json:"program"` // 节目详情
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, fmt.Errorf("解析节目详情失败: %w", err)
	}
	if resp.Program == nil {
		return nil, fmt.Errorf("节目详情响应缺少 program 字段")
	}
	return &mmpb.DjProgramDetailResponse{Program: resp.Program.toProto()}, nil
}

// DecodeDjSubscribed 解析订阅电台列表的一页(/weapi/djradio/get/subed,需登录态)。
func DecodeDjSubscribed(raw json.RawMessage) (*mmpb.SubscribedDjRadiosResponse, error) {
	var resp struct {
		DjRadios []*rawDjRadio `json:"djRadios"` // 本页电台
		Count    int64         `json:"count"`    // 总数(匿名调用时上游不给该字段)
		More     bool          `json:"more"`     // 是否还有下一页
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, fmt.Errorf("解析订阅电台失败: %w", err)
	}
	out := &mmpb.SubscribedDjRadiosResponse{Total: resp.Count, HasMore: resp.More}
	for _, r := range resp.DjRadios {
		if r != nil {
			out.Radios = append(out.Radios, r.toProto())
		}
	}
	return out, nil
}
