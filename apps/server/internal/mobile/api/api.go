package api

import (
	"context"

	authapi "server/internal/auth/api"
	mobileapp "server/internal/mobile/app"
	serverpb "server/pkg/gen/server"
	"server/pkg/md"
)

// MobileAPI 是手机接入入站适配器的进程级单例。
var MobileAPI = new(mobileAPI)

type mobileAPI struct {
	serverpb.UnimplementedMobileServiceServer
}

func (h *mobileAPI) RegisterComputer(ctx context.Context, request *serverpb.RegisterComputerRequest) (*serverpb.RegisterComputerReply, error) {
	userID := md.GetUserID(ctx)
	computer, err := mobileapp.MobileApp.RegisterComputer(
		userID, request.DeviceId, request.Name,
	)
	if err != nil {
		return nil, err
	}
	return &serverpb.RegisterComputerReply{ComputerId: computer.ID}, nil
}

func (h *mobileAPI) CreateLoginCredential(ctx context.Context, request *serverpb.CreateLoginCredentialRequest) (*serverpb.CreateLoginCredentialReply, error) {
	userID := md.GetUserID(ctx)
	create := mobileapp.MobileApp.CreateLoginCredential
	if request.Permanent {
		create = mobileapp.MobileApp.CreatePermanentLoginCredential
	}
	credential, expiresAt, err := create(userID, request.ComputerId)
	if err != nil {
		return nil, err
	}
	return &serverpb.CreateLoginCredentialReply{
		Credential: credential,
		ExpiresAt:  expiresAt,
	}, nil
}

func (h *mobileAPI) RedeemLoginCredential(ctx context.Context, request *serverpb.RedeemLoginCredentialRequest) (*serverpb.RedeemLoginCredentialReply, error) {
	authenticatedUserID := uint64(0)
	if session := md.GetSession(ctx); session != nil {
		authenticatedUserID = session.UserID
	}
	user, tokens, computer, pairing, err := mobileapp.MobileApp.RedeemLoginCredential(
		request.Credential,
		request.DeviceId,
		request.DeviceName,
		authenticatedUserID,
	)
	if err != nil {
		return nil, err
	}
	return &serverpb.RedeemLoginCredentialReply{
		User:      authapi.ToProtoUser(user),
		Tokens:    authapi.ToProtoSessionTokens(tokens),
		Computer:  toProtoComputer(*computer),
		PairingId: pairing.ID,
	}, nil
}

func (h *mobileAPI) ListComputers(ctx context.Context, _ *serverpb.ListComputersRequest) (*serverpb.ListComputersReply, error) {
	userID := md.GetUserID(ctx)
	computers, err := mobileapp.MobileApp.ListComputers(userID)
	if err != nil {
		return nil, err
	}
	response := &serverpb.ListComputersReply{}
	for _, computer := range computers {
		response.Computers = append(response.Computers, toProtoComputer(computer))
	}
	return response, nil
}

func (h *mobileAPI) ListPairedDevices(ctx context.Context, request *serverpb.ListPairedDevicesRequest) (*serverpb.ListPairedDevicesReply, error) {
	userID := md.GetUserID(ctx)
	devices, err := mobileapp.MobileApp.ListPairedDevices(userID, request.ComputerId)
	if err != nil {
		return nil, err
	}
	hasPermanent, err := mobileapp.MobileApp.HasPermanentLoginCredential(userID, request.ComputerId)
	if err != nil {
		return nil, err
	}
	response := &serverpb.ListPairedDevicesReply{HasPermanentCredential: hasPermanent}
	for _, device := range devices {
		response.Devices = append(response.Devices, toProtoPairedDevice(device))
	}
	return response, nil
}

func (h *mobileAPI) RevokeLoginCredential(ctx context.Context, request *serverpb.RevokeLoginCredentialRequest) (*serverpb.RevokeLoginCredentialReply, error) {
	userID := md.GetUserID(ctx)
	if err := mobileapp.MobileApp.RevokeLoginCredential(userID, request.ComputerId); err != nil {
		return nil, err
	}
	return &serverpb.RevokeLoginCredentialReply{}, nil
}

func (h *mobileAPI) RevokePairing(ctx context.Context, request *serverpb.RevokePairingRequest) (*serverpb.RevokePairingReply, error) {
	userID := md.GetUserID(ctx)
	if err := mobileapp.MobileApp.RevokePairing(userID, request.ComputerId, request.DeviceId); err != nil {
		return nil, err
	}
	Relay.CloseDevice(request.ComputerId, request.DeviceId)
	return &serverpb.RevokePairingReply{}, nil
}
