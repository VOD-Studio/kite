// Package service 的 CommentService impl 结构体;一行转发方法由 comment_gen.go 生成。
package service

import (
	mmpb "github.com/VOD-Studio/kite/gen/go/netease/music/v1"
	"github.com/VOD-Studio/kite/internal/netease/engine"
)

// CommentServer 实现 CommentServiceServer，持有 *engine.Engine。
type CommentServer struct {
	mmpb.UnimplementedCommentServiceServer
	eng *engine.Engine
}

// NewCommentServer 创建 CommentServer。
func NewCommentServer(eng *engine.Engine) *CommentServer {
	return &CommentServer{eng: eng}
}
