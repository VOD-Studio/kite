// Package service 的 CloudService impl 结构体;一行转发方法由 cloud_gen.go 生成。
package service

import (
	mmpb "github.com/VOD-Studio/kite/gen/go/netease/music/v1"
	"github.com/VOD-Studio/kite/internal/netease/engine"
)

// CloudServer 实现 CloudServiceServer，持有 *engine.Engine。
type CloudServer struct {
	mmpb.UnimplementedCloudServiceServer
	eng *engine.Engine
}

// NewCloudServer 创建 CloudServer。
func NewCloudServer(eng *engine.Engine) *CloudServer {
	return &CloudServer{eng: eng}
}
