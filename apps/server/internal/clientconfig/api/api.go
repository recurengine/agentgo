package api

import (
	"context"

	fileapp "server/internal/file/app"
	serverpb "server/pkg/gen/server"
)

// ClientConfigAPI 是服务端配置下发的入站适配器进程级单例。
var ClientConfigAPI = new(clientConfigAPI)

type clientConfigAPI struct {
	serverpb.UnimplementedClientConfigServiceServer
}

// GetConfig 汇总各配置源，返回服务端当前生效的客户端配置。
// 后续新增配置域时在 ServerConfig 中扩展字段并在此组装。
func (h *clientConfigAPI) GetConfig(
	_ context.Context, _ *serverpb.GetConfigRequest,
) (*serverpb.GetConfigReply, error) {
	return &serverpb.GetConfigReply{
		Config: &serverpb.ServerConfig{
			FileStorage: &serverpb.FileStorageConfig{
				MaxPlaintextBytes: fileapp.FileApp.MaxPlaintextBytes(),
			},
		},
	}, nil
}
