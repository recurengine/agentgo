package api_test

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"google.golang.org/protobuf/proto"

	authapp "server/internal/auth/app"
	mobileapi "server/internal/mobile/api"
	mobileapp "server/internal/mobile/app"
	relaypb "server/pkg/gen/relay"
	serverpb "server/pkg/gen/server"
	"server/pkg/md"
	"server/pkg/testutil"
)

func TestMobileRelayAuthorizationAndRouting(t *testing.T) {
	testutil.Setup(t)
	owner := user(t, "relay-owner")
	other := user(t, "relay-other")
	deviceID := fmt.Sprintf("relay-computer-%d", time.Now().UnixNano())
	ownerDaemon := testutil.SeedDaemonSession(t, owner.id)
	registered, err := mobileapp.MobileApp.RegisterComputer(owner.id, deviceID, "Desktop")
	if err != nil {
		t.Fatal(err)
	}
	computerID := strconv.FormatUint(registered.ID, 10)
	otherDaemon := testutil.SeedDaemonSession(t, other.id)
	mobileTokens := testutil.SeedMobileSession(t, owner.id)
	pairDevice(t, owner.id, registered.ID, "phone-1", "Pixel")
	pairDevice(t, owner.id, registered.ID, "phone-2", "Pixel 2")

	server := httptest.NewServer(mobileapi.Relay)
	defer server.Close()
	wsBase := strings.Replace(server.URL, "http", "ws", 1)
	dial := func(query string) (*websocket.Conn, int) {
		connection, response, err := websocket.DefaultDialer.Dial(wsBase+"/relay?"+query, nil)
		if err != nil {
			if response == nil {
				return nil, 0
			}
			return nil, response.StatusCode
		}
		return connection, 0
	}

	if _, status := dial("computer_id=" + computerID + "&token=" + otherDaemon.AccessToken + "&role=computer"); status != 401 {
		t.Fatalf("non-owner daemon token as computer status = %d, want 401", status)
	}
	if _, status := dial("computer_id=" + computerID + "&token=" + mobileTokens.AccessToken + "&role=computer"); status != 401 {
		t.Fatalf("mobile token as computer status = %d, want 401", status)
	}
	if _, status := dial("computer_id=" + computerID + "-wrong&token=" + ownerDaemon.AccessToken + "&role=computer"); status != 401 {
		t.Fatalf("daemon token with wrong computer status = %d, want 401", status)
	}
	if _, status := dial("computer_id=" + computerID + "&token=" + mobileTokens.AccessToken + "&role=mobile&device_id=other"); status != 401 {
		t.Fatalf("unpaired device status = %d, want 401", status)
	}

	computer, status := dial("computer_id=" + computerID + "&token=" + ownerDaemon.AccessToken + "&role=computer")
	if computer == nil {
		t.Fatalf("computer dial status = %d", status)
	}
	defer computer.Close()
	phone1, status := dial("computer_id=" + computerID + "&token=" + mobileTokens.AccessToken + "&role=mobile&device_id=phone-1")
	if phone1 == nil {
		t.Fatalf("phone-1 dial status = %d", status)
	}
	defer phone1.Close()
	phone2, status := dial("computer_id=" + computerID + "&token=" + mobileTokens.AccessToken + "&role=mobile&device_id=phone-2")
	if phone2 == nil {
		t.Fatalf("phone-2 dial status = %d", status)
	}
	defer phone2.Close()

	// 手机请求只到电脑；另一台手机收不到。
	writeFrame(t, phone1, relaypb.FrameKind_FRAME_KIND_REQUEST, "", relaypb.TargetRole_TARGET_ROLE_UNSPECIFIED, "request-1")
	request := readFrame(t, computer)
	if request.Route.GetKind() != relaypb.FrameKind_FRAME_KIND_REQUEST {
		t.Fatalf("computer request kind = %v", request.Route.GetKind())
	}
	if request.Route.GetSourceConnId() == "" {
		t.Fatal("server must stamp source_conn_id")
	}
	if request.GetEncoding() != relaypb.PayloadEncoding_PAYLOAD_ENCODING_ZSTD {
		t.Fatalf("computer request encoding = %v", request.GetEncoding())
	}
	phone1ConnID := request.Route.GetSourceConnId()

	// 响应只回请求发起的连接。
	writeFrame(t, computer, relaypb.FrameKind_FRAME_KIND_RESPONSE, phone1ConnID, relaypb.TargetRole_TARGET_ROLE_UNSPECIFIED, "response-1")
	response := readDataFrame(t, phone1)
	if string(response.Ciphertext) != "response-1" {
		t.Fatalf("phone-1 response = %q", response.Ciphertext)
	}

	// 定向 push 只到目标连接；phone2 若收到 response-1 或 push 泄漏，下面的
	// 首个数据帧断言会失败。
	writeFrame(t, phone2, relaypb.FrameKind_FRAME_KIND_REQUEST, "", relaypb.TargetRole_TARGET_ROLE_UNSPECIFIED, "request-2")
	request2 := readFrame(t, computer)
	phone2ConnID := request2.Route.GetSourceConnId()
	writeFrame(t, computer, relaypb.FrameKind_FRAME_KIND_PUSH, phone2ConnID, relaypb.TargetRole_TARGET_ROLE_UNSPECIFIED, "push-2")
	push := readDataFrame(t, phone2)
	if string(push.Ciphertext) != "push-2" {
		t.Fatalf("phone-2 push = %q", push.Ciphertext)
	}

	// MOBILE 角色广播到所有手机。
	writeFrame(t, computer, relaypb.FrameKind_FRAME_KIND_PUSH, "", relaypb.TargetRole_TARGET_ROLE_MOBILE, "broadcast")
	for _, phone := range []*websocket.Conn{phone1, phone2} {
		if frame := readDataFrame(t, phone); string(frame.Ciphertext) != "broadcast" {
			t.Fatalf("broadcast payload = %q", frame.Ciphertext)
		}
	}

	// 文本帧被忽略。
	if err := phone1.WriteMessage(websocket.TextMessage, []byte("text")); err != nil {
		t.Fatal(err)
	}
	expectNoFrame(t, computer)

	computers, err := mobileapp.MobileApp.ListComputers(owner.id)
	if err != nil || len(computers) != 1 || !computers[0].Online {
		t.Fatalf("computer should be online: %#v %v", computers, err)
	}

	// Daemon 会话登出撤销共享会话并关闭中继连接。
	if err := authapp.AuthApp.Logout(ownerDaemon.RefreshToken, ""); err != nil {
		t.Fatal(err)
	}
	_ = computer.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, _, err := computer.ReadMessage(); err == nil {
		t.Fatal("revoked daemon relay connection must be closed")
	}
	if _, status := dial("computer_id=" + computerID + "&token=" + ownerDaemon.AccessToken + "&role=computer"); status != 401 {
		t.Fatalf("revoked daemon reconnect status = %d, want 401", status)
	}

	// 手机登出撤销 mobile 根会话并关闭手机中继连接。
	if err := authapp.AuthApp.Logout(mobileTokens.RefreshToken, ""); err != nil {
		t.Fatal(err)
	}
	for _, phone := range []*websocket.Conn{phone1, phone2} {
		expectClosed(t, phone)
	}
	if _, status := dial("computer_id=" + computerID + "&token=" + mobileTokens.AccessToken + "&role=mobile&device_id=phone-1"); status != 401 {
		t.Fatalf("revoked mobile reconnect status = %d, want 401", status)
	}
}

func TestMobileRelayRejectsWrongRoleKind(t *testing.T) {
	testutil.Setup(t)
	owner := user(t, "relay-kind")
	deviceID := fmt.Sprintf("relay-kind-%d", time.Now().UnixNano())
	daemon := testutil.SeedDaemonSession(t, owner.id)
	registered, err := mobileapp.MobileApp.RegisterComputer(owner.id, deviceID, "Desktop")
	if err != nil {
		t.Fatal(err)
	}
	computerID := strconv.FormatUint(registered.ID, 10)
	mobileTokens := testutil.SeedMobileSession(t, owner.id)
	pairDevice(t, owner.id, registered.ID, "phone-1", "Pixel")

	server := httptest.NewServer(mobileapi.Relay)
	defer server.Close()
	wsBase := strings.Replace(server.URL, "http", "ws", 1)
	dial := func(query string) *websocket.Conn {
		connection, _, err := websocket.DefaultDialer.Dial(wsBase+"/relay?"+query, nil)
		if err != nil {
			t.Fatalf("dial relay: %v", err)
		}
		return connection
	}
	computer := dial("computer_id=" + computerID + "&token=" + daemon.AccessToken + "&role=computer")
	defer computer.Close()
	phone := dial("computer_id=" + computerID + "&token=" + mobileTokens.AccessToken + "&role=mobile&device_id=phone-1")
	defer phone.Close()

	// 手机发送 RESPONSE 会被关闭。
	writeFrame(t, phone, relaypb.FrameKind_FRAME_KIND_RESPONSE, "x", relaypb.TargetRole_TARGET_ROLE_UNSPECIFIED, "bad")
	_ = phone.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, _, err := phone.ReadMessage(); err == nil {
		t.Fatal("mobile RESPONSE must close the connection")
	}

	// 电脑发送 REQUEST 会被关闭。
	writeFrame(t, computer, relaypb.FrameKind_FRAME_KIND_REQUEST, "", relaypb.TargetRole_TARGET_ROLE_UNSPECIFIED, "bad")
	_ = computer.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, _, err := computer.ReadMessage(); err == nil {
		t.Fatal("computer REQUEST must close the connection")
	}
}

func TestRevokePairingClosesLiveDeviceSocket(t *testing.T) {
	testutil.Setup(t)
	owner := user(t, "relay-revoke")
	deviceID := fmt.Sprintf("relay-revoke-%d", time.Now().UnixNano())
	daemon := testutil.SeedDaemonSession(t, owner.id)
	registered, err := mobileapp.MobileApp.RegisterComputer(owner.id, deviceID, "Desktop")
	if err != nil {
		t.Fatal(err)
	}
	computerID := strconv.FormatUint(registered.ID, 10)
	mobileTokens := testutil.SeedMobileSession(t, owner.id)
	for _, device := range []struct {
		id   string
		name string
	}{
		{id: "phone-1", name: "Pixel"},
		{id: "phone-2", name: "Pixel 2"},
	} {
		pairDevice(t, owner.id, registered.ID, device.id, device.name)
	}

	server := httptest.NewServer(mobileapi.Relay)
	defer server.Close()
	wsBase := strings.Replace(server.URL, "http", "ws", 1)
	dial := func(query string) *websocket.Conn {
		connection, _, err := websocket.DefaultDialer.Dial(wsBase+"/relay?"+query, nil)
		if err != nil {
			t.Fatalf("dial relay: %v", err)
		}
		return connection
	}
	computer := dial("computer_id=" + computerID + "&token=" + daemon.AccessToken + "&role=computer")
	defer computer.Close()
	phone1 := dial("computer_id=" + computerID + "&token=" + mobileTokens.AccessToken + "&role=mobile&device_id=phone-1")
	defer phone1.Close()
	phone2 := dial("computer_id=" + computerID + "&token=" + mobileTokens.AccessToken + "&role=mobile&device_id=phone-2")
	defer phone2.Close()

	writeFrame(t, phone1, relaypb.FrameKind_FRAME_KIND_REQUEST, "", relaypb.TargetRole_TARGET_ROLE_UNSPECIFIED, "hello-1")
	phone1ConnID := readFrame(t, computer).Route.GetSourceConnId()
	writeFrame(t, phone2, relaypb.FrameKind_FRAME_KIND_REQUEST, "", relaypb.TargetRole_TARGET_ROLE_UNSPECIFIED, "hello-2")
	phone2ConnID := readFrame(t, computer).Route.GetSourceConnId()

	writeFrame(t, computer, relaypb.FrameKind_FRAME_KIND_PUSH, phone1ConnID, relaypb.TargetRole_TARGET_ROLE_UNSPECIFIED, "first")
	if payload := readDataFrame(t, phone1); string(payload.Ciphertext) != "first" {
		t.Fatalf("phone-1 payload = %q", payload.Ciphertext)
	}

	if _, err := mobileapi.MobileAPI.RevokePairing(
		md.WithSession(context.Background(), &md.SessionInfo{UserID: owner.id}),
		&serverpb.RevokePairingRequest{ComputerId: registered.ID, DeviceId: "phone-1"},
	); err != nil {
		t.Fatal(err)
	}
	_ = phone1.SetReadDeadline(time.Now().Add(2 * time.Second))
	expectClosed(t, phone1)

	writeFrame(t, computer, relaypb.FrameKind_FRAME_KIND_PUSH, phone2ConnID, relaypb.TargetRole_TARGET_ROLE_UNSPECIFIED, "second")
	if payload := readDataFrame(t, phone2); string(payload.Ciphertext) != "second" {
		t.Fatalf("other device must stay connected: %q", payload.Ciphertext)
	}

	if _, _, err := websocket.DefaultDialer.Dial(
		wsBase+"/relay?computer_id="+computerID+"&token="+mobileTokens.AccessToken+"&role=mobile&device_id=phone-1",
		nil,
	); err == nil {
		t.Fatal("revoked device reconnect must be rejected")
	}
}

func TestMobileRelayComputerStaysOnlineUntilLastSocket(t *testing.T) {
	testutil.Setup(t)
	owner := user(t, "relay-online")
	deviceID := fmt.Sprintf("relay-online-%d", time.Now().UnixNano())
	daemon := testutil.SeedDaemonSession(t, owner.id)
	registered, err := mobileapp.MobileApp.RegisterComputer(owner.id, deviceID, "Desktop")
	if err != nil {
		t.Fatal(err)
	}
	computerID := strconv.FormatUint(registered.ID, 10)
	// ListComputers 只返回已配对的电脑；为在线状态断言建立一条配对。
	pairDevice(t, owner.id, registered.ID, "phone-online", "Pixel")
	server := httptest.NewServer(mobileapi.Relay)
	defer server.Close()
	wsBase := strings.Replace(server.URL, "http", "ws", 1)
	dial := func() *websocket.Conn {
		connection, _, err := websocket.DefaultDialer.Dial(
			wsBase+"/relay?computer_id="+computerID+"&token="+daemon.AccessToken+"&role=computer",
			nil,
		)
		if err != nil {
			t.Fatalf("dial computer relay: %v", err)
		}
		return connection
	}
	online := func() bool {
		computers, err := mobileapp.MobileApp.ListComputers(owner.id)
		if err != nil {
			t.Fatal(err)
		}
		for _, computer := range computers {
			if computer.DeviceID == deviceID {
				return computer.Online
			}
		}
		return false
	}
	waitFor := func(want bool) {
		t.Helper()
		deadline := time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			if online() == want {
				return
			}
			time.Sleep(20 * time.Millisecond)
		}
		t.Fatalf("computer online = %v, want %v", online(), want)
	}

	first := dial()
	defer first.Close()
	second := dial()
	defer second.Close()
	waitFor(true)

	_ = first.Close()
	time.Sleep(150 * time.Millisecond)
	if !online() {
		t.Fatal("computer must stay online while another computer socket is open")
	}

	_ = second.Close()
	waitFor(false)
}

func writeFrame(
	t *testing.T,
	connection *websocket.Conn,
	kind relaypb.FrameKind,
	targetConnID string,
	targetRole relaypb.TargetRole,
	payload string,
) {
	t.Helper()
	frame := &relaypb.Frame{
		Route: &relaypb.Route{
			Kind:         kind,
			TargetConnId: targetConnID,
			TargetRole:   targetRole,
		},
		Encoding:   relaypb.PayloadEncoding_PAYLOAD_ENCODING_ZSTD,
		Nonce:      []byte{1, 2, 3},
		Ciphertext: []byte(payload),
	}
	bytes, err := proto.Marshal(frame)
	if err != nil {
		t.Fatal(err)
	}
	if err := connection.WriteMessage(websocket.BinaryMessage, bytes); err != nil {
		t.Fatal(err)
	}
}

func readFrame(t *testing.T, connection *websocket.Conn) *relaypb.Frame {
	t.Helper()
	_ = connection.SetReadDeadline(time.Now().Add(2 * time.Second))
	messageType, payload, err := connection.ReadMessage()
	if err != nil {
		t.Fatalf("read frame: %v", err)
	}
	if messageType != websocket.BinaryMessage {
		t.Fatalf("message type = %d, want binary", messageType)
	}
	frame := &relaypb.Frame{}
	if err := proto.Unmarshal(payload, frame); err != nil {
		t.Fatalf("decode frame: %v", err)
	}
	return frame
}

// expectClosed drains queued frames (presence notices, pushes) and asserts the
// server closes the connection instead of the read simply timing out.
func expectClosed(t *testing.T, connection *websocket.Conn) {
	t.Helper()
	_ = connection.SetReadDeadline(time.Now().Add(2 * time.Second))
	for {
		_, _, err := connection.ReadMessage()
		if err == nil {
			continue
		}
		var timeout net.Error
		if errors.As(err, &timeout) && timeout.Timeout() {
			t.Fatal("connection stayed open")
		}
		return
	}
}

// readDataFrame returns the next sealed frame, skipping server presence notices.
func readDataFrame(t *testing.T, connection *websocket.Conn) *relaypb.Frame {
	t.Helper()
	for attempt := 0; attempt < 8; attempt++ {
		frame := readFrame(t, connection)
		if frame.Route.GetKind() != relaypb.FrameKind_FRAME_KIND_NOTICE {
			return frame
		}
	}
	t.Fatal("too many presence notices")
	return nil
}

func expectNoFrame(t *testing.T, connection *websocket.Conn) {
	t.Helper()
	_ = connection.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
	if _, payload, err := connection.ReadMessage(); err == nil {
		t.Fatalf("unexpected frame: %q", payload)
	}
}

func TestMobileRelayPresence(t *testing.T) {
	testutil.Setup(t)
	owner := user(t, "relay-presence")
	deviceID := fmt.Sprintf("relay-presence-%d", time.Now().UnixNano())
	daemon := testutil.SeedDaemonSession(t, owner.id)
	registered, err := mobileapp.MobileApp.RegisterComputer(owner.id, deviceID, "Desktop")
	if err != nil {
		t.Fatal(err)
	}
	computerID := strconv.FormatUint(registered.ID, 10)
	mobileTokens := testutil.SeedMobileSession(t, owner.id)
	pairDevice(t, owner.id, registered.ID, "phone-1", "Pixel")
	pairDevice(t, owner.id, registered.ID, "phone-2", "Pixel 2")

	server := httptest.NewServer(mobileapi.Relay)
	defer server.Close()
	wsBase := strings.Replace(server.URL, "http", "ws", 1)
	dial := func(query string) *websocket.Conn {
		connection, _, err := websocket.DefaultDialer.Dial(wsBase+"/relay?"+query, nil)
		if err != nil {
			t.Fatalf("dial relay: %v", err)
		}
		return connection
	}
	dialComputer := func() *websocket.Conn {
		return dial("computer_id=" + computerID + "&token=" + daemon.AccessToken + "&role=computer")
	}
	dialPhone := func(device string) *websocket.Conn {
		return dial("computer_id=" + computerID + "&token=" + mobileTokens.AccessToken + "&role=mobile&device_id=" + device)
	}
	expectNotice := func(connection *websocket.Conn, want relaypb.ServerPushKind) {
		t.Helper()
		frame := readFrame(t, connection)
		if frame.Route.GetKind() != relaypb.FrameKind_FRAME_KIND_NOTICE {
			t.Fatalf("notice route kind = %v", frame.Route.GetKind())
		}
		if len(frame.GetNonce()) != 0 {
			t.Fatal("presence notice must not carry a nonce")
		}
		if len(frame.GetCiphertext()) == 0 {
			t.Fatal("presence notice must carry its payload in ciphertext")
		}
		notice := &relaypb.ServerPush{}
		if err := proto.Unmarshal(frame.GetCiphertext(), notice); err != nil {
			t.Fatalf("decode notice payload: %v", err)
		}
		if notice.GetKind() != want {
			t.Fatalf("notice kind = %v, want %v", notice.GetKind(), want)
		}
	}

	// 无电脑连接时，手机请求立即收到离线通知，连接保持打开。
	phone := dialPhone("phone-1")
	defer phone.Close()
	writeFrame(t, phone, relaypb.FrameKind_FRAME_KIND_REQUEST, "", relaypb.TargetRole_TARGET_ROLE_UNSPECIFIED, "while-offline")
	expectNotice(phone, relaypb.ServerPushKind_SERVER_PUSH_KIND_COMPUTER_OFFLINE)

	// 电脑加入后手机收到在线通知，请求正常投递。
	computer := dialComputer()
	expectNotice(phone, relaypb.ServerPushKind_SERVER_PUSH_KIND_COMPUTER_ONLINE)
	writeFrame(t, phone, relaypb.FrameKind_FRAME_KIND_REQUEST, "", relaypb.TargetRole_TARGET_ROLE_UNSPECIFIED, "online-request")
	if frame := readFrame(t, computer); string(frame.Ciphertext) != "online-request" {
		t.Fatalf("online request payload = %q", frame.Ciphertext)
	}

	// 客户端发送 NOTICE 属于协议违规，服务端关闭该连接。
	rogue := dialPhone("phone-2")
	defer rogue.Close()
	payload, err := proto.Marshal(&relaypb.ServerPush{
		Kind: relaypb.ServerPushKind_SERVER_PUSH_KIND_COMPUTER_ONLINE,
	})
	if err != nil {
		t.Fatal(err)
	}
	noticeBytes, err := proto.Marshal(&relaypb.Frame{
		Route:      &relaypb.Route{Kind: relaypb.FrameKind_FRAME_KIND_NOTICE},
		Ciphertext: payload,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := rogue.WriteMessage(websocket.BinaryMessage, noticeBytes); err != nil {
		t.Fatal(err)
	}
	_ = rogue.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, _, err := rogue.ReadMessage(); err == nil {
		t.Fatal("client-sent notice must close the connection")
	}

	// 非最后一条电脑连接断开不广播；最后一条断开才广播离线。
	// 观察者用独立手机连接，避免在 expectNoFrame 超时后复用同一读连接。
	observer := dialPhone("phone-2")
	defer observer.Close()
	secondComputer := dialComputer()
	expectNotice(phone, relaypb.ServerPushKind_SERVER_PUSH_KIND_COMPUTER_ONLINE)
	expectNotice(observer, relaypb.ServerPushKind_SERVER_PUSH_KIND_COMPUTER_ONLINE)
	_ = computer.Close()
	expectNoFrame(t, observer)
	_ = observer.Close()
	_ = secondComputer.Close()
	expectNotice(phone, relaypb.ServerPushKind_SERVER_PUSH_KIND_COMPUTER_OFFLINE)

	// 离线期间的请求不缓冲；电脑恢复后只投递新请求（首个读到的是新请求）。
	writeFrame(t, phone, relaypb.FrameKind_FRAME_KIND_REQUEST, "", relaypb.TargetRole_TARGET_ROLE_UNSPECIFIED, "not-replayed")
	expectNotice(phone, relaypb.ServerPushKind_SERVER_PUSH_KIND_COMPUTER_OFFLINE)
	recovered := dialComputer()
	defer recovered.Close()
	expectNotice(phone, relaypb.ServerPushKind_SERVER_PUSH_KIND_COMPUTER_ONLINE)
	writeFrame(t, phone, relaypb.FrameKind_FRAME_KIND_REQUEST, "", relaypb.TargetRole_TARGET_ROLE_UNSPECIFIED, "fresh-request")
	if frame := readFrame(t, recovered); string(frame.Ciphertext) != "fresh-request" {
		t.Fatalf("fresh request payload = %q", frame.Ciphertext)
	}
}
