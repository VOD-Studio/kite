// Package service 的 ToplistService impl 结构体;一行转发方法由 toplist_gen.go 生成。
package service

import (
	mmpb "github.com/VOD-Studio/kite/gen/go/netease/music/v1"
	"github.com/VOD-Studio/kite/internal/netease/engine"
)

// ToplistServer 实现 ToplistServiceServer，持有 *engine.Engine。
type ToplistServer struct {
	mmpb.UnimplementedToplistServiceServer
	eng *engine.Engine
}

// NewToplistServer 创建 ToplistServer。
func NewToplistServer(eng *engine.Engine) *ToplistServer {
	return &ToplistServer{eng: eng}
}
