package api

import (
	mobiledomain "server/internal/mobile/domain"
	serverpb "server/pkg/gen/server"
)

func toProtoComputer(computer mobiledomain.Computer) *serverpb.MobileComputer {
	return &serverpb.MobileComputer{
		ComputerId:  computer.ID,
		Name:        computer.Name,
		Online:      computer.Online,
		LastSeen:    computer.LastSeenAt,
		OwnerUserId: computer.OwnerUserID,
	}
}

func toProtoPairedDevice(pairing mobiledomain.Pairing) *serverpb.PairedDevice {
	return &serverpb.PairedDevice{
		Id:         pairing.ID,
		ComputerId: pairing.ComputerID,
		DeviceId:   pairing.DeviceID,
		DeviceName: pairing.DeviceName,
		PairedAt:   pairing.CreatedAt,
	}
}
