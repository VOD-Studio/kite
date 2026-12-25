// Package service 的 MvService impl 结构体;一行转发方法由 mv_gen.go 生成。
package service

import (
	mmpb "github.com/VOD-Studio/kite/gen/go/netease/music/v1"
	"github.com/VOD-Studio/kite/internal/netease/engine"
)

// MvServer 实现 MvServiceServer，持有 *engine.Engine。
type MvServer struct {
	mmpb.UnimplementedMvServiceServer
	eng *engine.Engine
}

// NewMvServer 创建 MvServer。
func NewMvServer(eng *engine.Engine) *MvServer {
	return &MvServer{eng: eng}
}
