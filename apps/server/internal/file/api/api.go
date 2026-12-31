package api

import (
	"context"

	fileapp "server/internal/file/app"
	mobileapp "server/internal/mobile/app"
	"server/pkg/apperr"
	serverpb "server/pkg/gen/server"
	"server/pkg/md"
)

const maxReadChunkBytes = 4 << 20

// FileAPI 是文件对象服务的入站适配器进程级单例。
var FileAPI = new(fileAPI)

type fileAPI struct {
	serverpb.UnimplementedFileServiceServer
}

func (h *fileAPI) BeginFileUpload(
	ctx context.Context, request *serverpb.BeginFileUploadRequest,
) (*serverpb.BeginFileUploadReply, error) {
	userID := md.GetUserID(ctx)
	if err := mobileapp.MobileApp.AuthorizeComputer(userID, request.ComputerId); err != nil {
		return nil, err
	}
	grant, err := fileapp.FileApp.Begin(
		ctx,
		userID,
		request.ComputerId,
		request.KeyId,
		request.Sha256,
		request.PlaintextSize,
	)
	if err != nil {
		return nil, err
	}
	reply := &serverpb.BeginFileUploadReply{}
	if grant.Direct {
		reply.Mode = &serverpb.BeginFileUploadReply_Direct{
			Direct: &serverpb.DirectUpload{
				UploadUrl:      grant.URL,
				ExpiresAt:    grant.ExpiresAt.UnixMilli(),
				CiphertextSize: grant.CiphertextSize,
			},
		}
	} else {
		reply.Mode = &serverpb.BeginFileUploadReply_Staged{
			Staged: &serverpb.StagedUpload{UploadId: grant.UploadID},
		}
	}
	return reply, nil
}

func (h *fileAPI) AppendFileUpload(
	ctx context.Context, request *serverpb.AppendFileUploadRequest,
) (*serverpb.AppendFileUploadReply, error) {
	userID := md.GetUserID(ctx)
	accepted, err := fileapp.FileApp.Append(
		userID,
		request.UploadId,
		request.Offset,
		request.Data,
	)
	if err != nil {
		return nil, err
	}
	return &serverpb.AppendFileUploadReply{Accepted: accepted}, nil
}

func (h *fileAPI) CommitFileUpload(
	ctx context.Context, request *serverpb.CommitFileUploadRequest,
) (*serverpb.CommitFileUploadReply, error) {
	userID := md.GetUserID(ctx)
	switch source := request.Source.(type) {
	case *serverpb.CommitFileUploadRequest_UploadId:
		fileID, size, err := fileapp.FileApp.CommitStaged(ctx, userID, source.UploadId)
		if err != nil {
			return nil, err
		}
		return &serverpb.CommitFileUploadReply{FileId: fileID, CiphertextSize: size}, nil
	case *serverpb.CommitFileUploadRequest_Direct:
		if source.Direct == nil {
			return nil, apperr.ErrInvalidArgument
		}
		if err := mobileapp.MobileApp.AuthorizeComputer(
			userID, source.Direct.ComputerId,
		); err != nil {
			return nil, err
		}
		fileID, size, err := fileapp.FileApp.CommitDirect(
			ctx,
			userID,
			source.Direct.ComputerId,
			source.Direct.KeyId,
			source.Direct.Sha256,
			source.Direct.PlaintextSize,
		)
		if err != nil {
			return nil, err
		}
		return &serverpb.CommitFileUploadReply{FileId: fileID, CiphertextSize: size}, nil
	default:
		return nil, apperr.ErrInvalidArgument
	}
}

func (h *fileAPI) AbortFileUpload(
	ctx context.Context, request *serverpb.AbortFileUploadRequest,
) (*serverpb.AbortFileUploadReply, error) {
	userID := md.GetUserID(ctx)
	if err := fileapp.FileApp.Abort(userID, request.UploadId); err != nil {
		return nil, err
	}
	return &serverpb.AbortFileUploadReply{}, nil
}

func (h *fileAPI) StatFile(
	ctx context.Context, request *serverpb.StatFileRequest,
) (*serverpb.StatFileReply, error) {
	userID := md.GetUserID(ctx)
	if err := mobileapp.MobileApp.AuthorizeComputer(userID, request.ComputerId); err != nil {
		return nil, err
	}
	size, err := fileapp.FileApp.Stat(
		ctx,
		userID,
		request.ComputerId,
		request.KeyId,
		request.Sha256,
	)
	if err != nil {
		if apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_OBJECT_NOT_FOUND) {
			return &serverpb.StatFileReply{Exists: false}, nil
		}
		return nil, err
	}
	return &serverpb.StatFileReply{Exists: true, CiphertextSize: size}, nil
}

func (h *fileAPI) GetFileDownloadURL(
	ctx context.Context, request *serverpb.GetFileDownloadURLRequest,
) (*serverpb.GetFileDownloadURLReply, error) {
	userID := md.GetUserID(ctx)
	if err := mobileapp.MobileApp.AuthorizeMobile(
		userID, request.ComputerId, request.DeviceId,
	); err != nil {
		return nil, err
	}
	grant, err := fileapp.FileApp.DownloadURL(
		ctx,
		userID,
		request.ComputerId,
		request.KeyId,
		request.Sha256,
	)
	if err != nil {
		return nil, err
	}
	reply := &serverpb.GetFileDownloadURLReply{}
	if grant.Direct {
		reply.Mode = &serverpb.GetFileDownloadURLReply_Direct{
			Direct: &serverpb.DirectDownload{
				DownloadUrl:    grant.URL,
				ExpiresAt:    grant.ExpiresAt.UnixMilli(),
				CiphertextSize: grant.CiphertextSize,
			},
		}
	} else {
		reply.Mode = &serverpb.GetFileDownloadURLReply_Proxied{
			Proxied: &serverpb.ProxiedDownload{CiphertextSize: grant.CiphertextSize},
		}
	}
	return reply, nil
}

func (h *fileAPI) ReadFileChunk(
	ctx context.Context, request *serverpb.ReadFileChunkRequest,
) (*serverpb.ReadFileChunkReply, error) {
	userID := md.GetUserID(ctx)
	if err := mobileapp.MobileApp.AuthorizeMobile(
		userID, request.ComputerId, request.DeviceId,
	); err != nil {
		return nil, err
	}
	if request.Offset < 0 || request.Length <= 0 || request.Length > maxReadChunkBytes {
		return nil, apperr.ErrFileOffsetInvalid
	}
	data, total, err := fileapp.FileApp.Read(
		ctx,
		userID,
		request.ComputerId,
		request.KeyId,
		request.Sha256,
		request.Offset,
		request.Length,
	)
	if err != nil {
		return nil, err
	}
	return &serverpb.ReadFileChunkReply{
		Data:      data,
		Eof:       request.Offset+int64(len(data)) >= total,
		TotalSize: total,
	}, nil
}
