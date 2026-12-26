// Package service 的 DjRadioService impl 结构体;一行转发方法由 djradio_gen.go 生成。
package service

import (
	mmpb "github.com/VOD-Studio/kite/gen/go/netease/music/v1"
	"github.com/VOD-Studio/kite/internal/netease/engine"
)

// DjRadioServer 实现 DjRadioServiceServer，持有 *engine.Engine。
type DjRadioServer struct {
	mmpb.UnimplementedDjRadioServiceServer
	eng *engine.Engine
}

// NewDjRadioServer 创建 DjRadioServer。
func NewDjRadioServer(eng *engine.Engine) *DjRadioServer {
	return &DjRadioServer{eng: eng}
}
