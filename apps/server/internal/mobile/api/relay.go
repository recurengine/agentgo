package api

import (
	"net/http"
	"strconv"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"google.golang.org/protobuf/proto"

	authapp "server/internal/auth/app"
	authdomain "server/internal/auth/domain"
	mobileapp "server/internal/mobile/app"
	realtime "server/internal/realtime"
	relaypb "server/pkg/gen/relay"
	"server/pkg/md"
)

type mobileRelay struct {
	upgrader websocket.Upgrader
	hub      *realtime.Hub
}

// Relay 是电脑与手机之间只转发密文的进程级 WSS 中继。
var Relay = newMobileRelay()

func init() {
	authapp.AuthApp.AddSessionRevocationListener(Relay.CloseSessions)
}

func newMobileRelay() *mobileRelay {
	return &mobileRelay{
		upgrader: websocket.Upgrader{
			CheckOrigin: func(_ *http.Request) bool { return true },
		},
		hub: realtime.NewHub(),
	}
}

// CloseSessions 关闭属于指定会话的连接。
func (r *mobileRelay) CloseSessions(sessionIDs []string) {
	r.hub.CloseSessions(sessionIDs)
}

// CloseDevice 关闭指定电脑房间内某台已撤销设备的在线连接。
func (r *mobileRelay) CloseDevice(computerID uint64, deviceID string) int {
	return r.hub.CloseDevice(strconv.FormatUint(computerID, 10), deviceID)
}

func (r *mobileRelay) authorize(
	token, role string, computerID uint64, deviceID string,
) (*md.SessionInfo, error) {
	if token == "" || computerID == 0 {
		return nil, http.ErrNoCookie
	}
	requirement, ok := mobileRoleRequirement(role)
	if !ok {
		return nil, http.ErrNoCookie
	}
	session, err := authapp.AuthenticateForRole(token, requirement)
	if err != nil {
		return nil, http.ErrNoCookie
	}
	switch role {
	case "computer":
		if err := mobileapp.MobileApp.AuthorizeComputer(session.UserID, computerID); err != nil {
			return nil, err
		}
	case "mobile":
		if err := mobileapp.MobileApp.AuthorizeMobile(session.UserID, computerID, deviceID); err != nil {
			return nil, err
		}
	}
	return session, nil
}

// mobileRoleRequirement 返回手机中继的角色要求。
func mobileRoleRequirement(role string) (authapp.RoleRequirement, bool) {
	switch role {
	case "computer":
		return authapp.RoleRequirement{Kinds: map[authdomain.SessionKind]bool{
			authdomain.SessionKindDaemon: true,
		}}, true
	case "mobile":
		return authapp.RoleRequirement{Kinds: map[authdomain.SessionKind]bool{
			authdomain.SessionKindMobile: true,
		}}, true
	default:
		return authapp.RoleRequirement{}, false
	}
}

func (r *mobileRelay) ServeHTTP(response http.ResponseWriter, request *http.Request) {
	query := request.URL.Query()
	role := query.Get("role")
	computerID, parseErr := strconv.ParseUint(query.Get("computer_id"), 10, 64)
	if parseErr != nil {
		response.WriteHeader(http.StatusUnauthorized)
		return
	}
	deviceID := query.Get("device_id")
	session, err := r.authorize(query.Get("token"), role, computerID, deviceID)
	if err != nil {
		response.WriteHeader(http.StatusUnauthorized)
		return
	}
	socket, err := r.upgrader.Upgrade(response, request, nil)
	if err != nil {
		return
	}
	connection := realtime.New(socket, realtime.DefaultConfig())
	connID := uuid.NewString()
	roomID := strconv.FormatUint(computerID, 10)
	r.hub.JoinDevice(roomID, connection, session.SessionID, role, deviceID, connID)
	if role == "computer" {
		_ = mobileapp.MobileApp.SetOnline(computerID, true)
		r.hub.SendToRole(
			roomID,
			"mobile",
			noticeFrame(relaypb.ServerPushKind_SERVER_PUSH_KIND_COMPUTER_ONLINE),
		)
	}
	defer func() {
		_, _, remaining := r.hub.Leave(roomID, connection)
		if role == "computer" && remaining["computer"] == 0 {
			_ = mobileapp.MobileApp.SetOnline(computerID, false)
			r.hub.SendToRole(
				roomID,
				"mobile",
				noticeFrame(relaypb.ServerPushKind_SERVER_PUSH_KIND_COMPUTER_OFFLINE),
			)
		}
		_ = connection.Close()
	}()

	_ = connection.ReadLoop(func(messageType int, payload []byte) {
		if messageType != websocket.BinaryMessage {
			return
		}
		r.handleFrame(roomID, connection, connID, role, deviceID, payload)
	})
}

// handleFrame parses only the cleartext route, stamps the source connection and
// forwards the sealed payload to the intended connection or role.
func (r *mobileRelay) handleFrame(
	computerID string,
	connection *realtime.Conn,
	connID, role, deviceID string,
	payload []byte,
) {
	frame := &relaypb.Frame{}
	if err := proto.Unmarshal(payload, frame); err != nil || frame.GetRoute() == nil {
		return
	}
	route := frame.GetRoute()
	route.SourceConnId = connID
	// Presence notices are server-generated control frames. Clients must never
	// send them; treat that as a protocol violation like other wrong-role frames.
	if route.GetKind() == relaypb.FrameKind_FRAME_KIND_NOTICE {
		_ = connection.Close()
		return
	}
	switch role {
	case "mobile":
		if route.GetKind() != relaypb.FrameKind_FRAME_KIND_REQUEST {
			_ = connection.Close()
			return
		}
		if r.hub.SendToRole(computerID, "computer", marshalFrame(frame)) == 0 {
			// No computer is connected: tell the phone immediately instead of
			// letting the request time out. Nothing is queued or replayed.
			_ = connection.Send(
				websocket.BinaryMessage,
				noticeFrame(relaypb.ServerPushKind_SERVER_PUSH_KIND_COMPUTER_OFFLINE),
			)
		}
	case "computer":
		switch route.GetKind() {
		case relaypb.FrameKind_FRAME_KIND_RESPONSE:
			target := route.GetTargetConnId()
			if target == "" {
				return
			}
			member, ok := r.hub.Member(computerID, target)
			if !ok {
				return
			}
			if member.Role != "mobile" {
				_ = connection.Close()
				return
			}
			r.hub.SendTo(computerID, target, marshalFrame(frame))
		case relaypb.FrameKind_FRAME_KIND_PUSH:
			target := route.GetTargetConnId()
			if target != "" {
				member, ok := r.hub.Member(computerID, target)
				if !ok {
					return
				}
				if member.Role != "mobile" {
					_ = connection.Close()
					return
				}
				r.hub.SendTo(computerID, target, marshalFrame(frame))
				return
			}
			if route.GetTargetRole() != relaypb.TargetRole_TARGET_ROLE_MOBILE {
				return
			}
			r.hub.SendToRole(computerID, "mobile", marshalFrame(frame))
		default:
			_ = connection.Close()
		}
	default:
		_ = connection.Close()
	}
}

// noticeFrame builds a server-generated presence notice: the ServerPush payload is
// serialized into ciphertext (the same payload slot as sealed business frames),
// with no nonce and no user data.
func noticeFrame(kind relaypb.ServerPushKind) []byte {
	payload, err := proto.Marshal(&relaypb.ServerPush{Kind: kind})
	if err != nil {
		return nil
	}
	return marshalFrame(&relaypb.Frame{
		Route:      &relaypb.Route{Kind: relaypb.FrameKind_FRAME_KIND_NOTICE},
		Ciphertext: payload,
	})
}

func marshalFrame(frame *relaypb.Frame) []byte {
	data, err := proto.Marshal(frame)
	if err != nil {
		return nil
	}
	return data
}
