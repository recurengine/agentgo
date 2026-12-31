package realtime

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

type testServer struct {
	server *httptest.Server
	conns  chan *Conn
	errs   chan error
}

func startServer(t *testing.T, cfg Config, handle func(*Conn, int, []byte)) *testServer {
	t.Helper()
	ts := &testServer{
		conns: make(chan *Conn, 1),
		errs:  make(chan error, 1),
	}
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	ts.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		conn := New(ws, cfg)
		ts.conns <- conn
		ts.errs <- conn.ReadLoop(func(messageType int, payload []byte) {
			if handle != nil {
				handle(conn, messageType, payload)
			}
		})
	}))
	t.Cleanup(ts.server.Close)
	return ts
}

func (ts *testServer) dial(t *testing.T) *websocket.Conn {
	t.Helper()
	url := "ws" + strings.TrimPrefix(ts.server.URL, "http")
	client, _, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { _ = client.Close() })
	return client
}

func waitConn(t *testing.T, ts *testServer) *Conn {
	t.Helper()
	select {
	case conn := <-ts.conns:
		return conn
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for server connection")
		return nil
	}
}

func TestPingKeepsConnectionAlive(t *testing.T) {
	cfg := Config{
		PingInterval:   20 * time.Millisecond,
		PongWait:       120 * time.Millisecond,
		WriteWait:      time.Second,
		SendQueue:      16,
		MaxQueuedBytes: 1 << 20,
	}
	ts := startServer(t, cfg, func(conn *Conn, messageType int, payload []byte) {
		conn.Send(messageType, payload)
	})
	client := ts.dial(t)
	_ = waitConn(t, ts)

	received := make(chan string, 4)
	go func() {
		for {
			_, payload, err := client.ReadMessage()
			if err != nil {
				return
			}
			received <- string(payload)
		}
	}()

	time.Sleep(400 * time.Millisecond)
	if err := client.WriteMessage(websocket.TextMessage, []byte("alive")); err != nil {
		t.Fatalf("write after heartbeat window: %v", err)
	}
	select {
	case got := <-received:
		if got != "alive" {
			t.Fatalf("unexpected payload: %q", got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("connection did not stay alive across heartbeat window")
	}
}

func TestNoPongClosesConnection(t *testing.T) {
	cfg := Config{
		PingInterval:   10 * time.Millisecond,
		PongWait:       80 * time.Millisecond,
		WriteWait:      time.Second,
		SendQueue:      4,
		MaxQueuedBytes: 1 << 20,
	}
	ts := startServer(t, cfg, nil)
	_ = ts.dial(t)
	_ = waitConn(t, ts)

	select {
	case err := <-ts.errs:
		if err == nil {
			t.Fatal("expected read loop to fail without pong")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("idle connection was not closed within the pong window")
	}
}

func TestSlowConsumerClosed(t *testing.T) {
	cfg := Config{
		PingInterval:   time.Hour,
		PongWait:       time.Minute,
		WriteWait:      500 * time.Millisecond,
		SendQueue:      1,
		MaxQueuedBytes: 8192,
	}
	ts := startServer(t, cfg, nil)
	client := ts.dial(t)
	conn := waitConn(t, ts)

	payload := make([]byte, 4096)
	closed := false
	for i := 0; i < 2000; i++ {
		if !conn.Send(websocket.BinaryMessage, payload) {
			closed = true
			break
		}
	}
	if !closed {
		t.Fatal("slow consumer was not closed after queue exhaustion")
	}
	_ = client.SetReadDeadline(time.Now().Add(time.Second))
	if _, _, err := client.ReadMessage(); err == nil {
		t.Fatal("expected slow consumer connection to be closed")
	}
}

func TestReadLimitClosesConnection(t *testing.T) {
	cfg := Config{
		PingInterval:   time.Hour,
		PongWait:       time.Minute,
		WriteWait:      time.Second,
		ReadLimit:      16,
		SendQueue:      4,
		MaxQueuedBytes: 1 << 20,
	}
	ts := startServer(t, cfg, nil)
	client := ts.dial(t)
	_ = waitConn(t, ts)

	if err := client.WriteMessage(websocket.BinaryMessage, make([]byte, 64)); err != nil {
		t.Fatalf("write oversized frame: %v", err)
	}
	select {
	case err := <-ts.errs:
		if err == nil {
			t.Fatal("expected read loop to fail on oversized frame")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("oversized frame did not close the connection")
	}
}

func TestConcurrentSendSerializesWrites(t *testing.T) {
	cfg := Config{
		PingInterval:   time.Hour,
		PongWait:       10 * time.Second,
		WriteWait:      time.Second,
		SendQueue:      512,
		MaxQueuedBytes: 8 << 20,
	}
	ts := startServer(t, cfg, nil)
	client := ts.dial(t)
	conn := waitConn(t, ts)

	const writers = 8
	const perWriter = 40
	total := writers * perWriter
	received := make(chan map[string]struct{}, 1)
	go func() {
		seen := make(map[string]struct{}, total)
		for len(seen) < total {
			_, payload, err := client.ReadMessage()
			if err != nil {
				received <- seen
				return
			}
			seen[string(payload)] = struct{}{}
		}
		received <- seen
	}()

	var wg sync.WaitGroup
	for writer := 0; writer < writers; writer++ {
		wg.Add(1)
		go func(writer int) {
			defer wg.Done()
			for index := 0; index < perWriter; index++ {
				payload := []byte(fmt.Sprintf("%d-%d", writer, index))
				if !conn.Send(websocket.TextMessage, payload) {
					t.Errorf("send failed for %s", payload)
					return
				}
			}
		}(writer)
	}
	wg.Wait()

	select {
	case seen := <-received:
		if len(seen) != total {
			t.Fatalf("received %d unique frames, want %d", len(seen), total)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for concurrent sends")
	}
}
