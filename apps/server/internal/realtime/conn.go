// Package realtime provides the shared WebSocket connection wrapper used by
// the ciphertext relays. It enforces single-writer semantics, heartbeat
// deadlines, a bounded outbound queue and slow-consumer isolation without
// inspecting or persisting application payloads.
package realtime

import (
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	DefaultPingInterval   = 30 * time.Second
	DefaultPongWait       = 60 * time.Second
	DefaultWriteWait      = 10 * time.Second
	DefaultReadLimit      = 32 << 20
	DefaultSendQueue      = 64
	DefaultMaxQueuedBytes = 64 << 20
)

type Config struct {
	PingInterval   time.Duration
	PongWait       time.Duration
	WriteWait      time.Duration
	ReadLimit      int64
	SendQueue      int
	MaxQueuedBytes int64
}

func DefaultConfig() Config {
	return Config{
		PingInterval:   DefaultPingInterval,
		PongWait:       DefaultPongWait,
		WriteWait:      DefaultWriteWait,
		ReadLimit:      DefaultReadLimit,
		SendQueue:      DefaultSendQueue,
		MaxQueuedBytes: DefaultMaxQueuedBytes,
	}
}

func (c Config) withDefaults() Config {
	if c.PingInterval <= 0 {
		c.PingInterval = DefaultPingInterval
	}
	if c.PongWait <= 0 {
		c.PongWait = DefaultPongWait
	}
	if c.WriteWait <= 0 {
		c.WriteWait = DefaultWriteWait
	}
	if c.ReadLimit <= 0 {
		c.ReadLimit = DefaultReadLimit
	}
	if c.SendQueue <= 0 {
		c.SendQueue = DefaultSendQueue
	}
	if c.MaxQueuedBytes <= 0 {
		c.MaxQueuedBytes = DefaultMaxQueuedBytes
	}
	return c
}

type outbound struct {
	messageType int
	payload     []byte
}

// Conn wraps a websocket connection with one reader (ReadLoop), one writer
// goroutine and a bounded send queue. Send never blocks the caller; a full
// queue or byte budget closes the slow connection instead.
type Conn struct {
	ws   *websocket.Conn
	cfg  Config
	send chan outbound
	done chan struct{}

	closeOnce sync.Once
	mu        sync.Mutex
	queued    int64
	closed    bool
}

func New(ws *websocket.Conn, cfg Config) *Conn {
	cfg = cfg.withDefaults()
	ws.SetReadLimit(cfg.ReadLimit)
	_ = ws.SetReadDeadline(time.Now().Add(cfg.PongWait))
	ws.SetPongHandler(func(string) error {
		return ws.SetReadDeadline(time.Now().Add(cfg.PongWait))
	})
	conn := &Conn{
		ws:   ws,
		cfg:  cfg,
		send: make(chan outbound, cfg.SendQueue),
		done: make(chan struct{}),
	}
	go conn.writeLoop()
	return conn
}

// ReadLoop reads frames until the connection fails or closes. Any data frame
// also extends the read deadline so an actively sending peer stays alive even
// if its runtime does not answer pings.
func (c *Conn) ReadLoop(handle func(messageType int, payload []byte)) error {
	defer c.Close()
	for {
		messageType, payload, err := c.ws.ReadMessage()
		if err != nil {
			return err
		}
		_ = c.ws.SetReadDeadline(time.Now().Add(c.cfg.PongWait))
		if handle != nil {
			handle(messageType, payload)
		}
	}
}

// Send enqueues a frame without blocking. It returns false and closes the
// connection when the queue or byte budget is exhausted.
func (c *Conn) Send(messageType int, payload []byte) bool {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return false
	}
	if len(c.send) >= cap(c.send) || c.queued+int64(len(payload)) > c.cfg.MaxQueuedBytes {
		c.mu.Unlock()
		_ = c.Close()
		return false
	}
	select {
	case c.send <- outbound{messageType: messageType, payload: payload}:
		c.queued += int64(len(payload))
		c.mu.Unlock()
		return true
	default:
		c.mu.Unlock()
		_ = c.Close()
		return false
	}
}

func (c *Conn) Close() error {
	var err error
	c.closeOnce.Do(func() {
		c.mu.Lock()
		c.closed = true
		c.mu.Unlock()
		close(c.done)
		err = c.ws.Close()
	})
	return err
}

func (c *Conn) writeLoop() {
	ticker := time.NewTicker(c.cfg.PingInterval)
	defer ticker.Stop()
	defer c.Close()
	for {
		select {
		case <-c.done:
			return
		case message := <-c.send:
			c.mu.Lock()
			c.queued -= int64(len(message.payload))
			c.mu.Unlock()
			_ = c.ws.SetWriteDeadline(time.Now().Add(c.cfg.WriteWait))
			if err := c.ws.WriteMessage(message.messageType, message.payload); err != nil {
				return
			}
		case <-ticker.C:
			deadline := time.Now().Add(c.cfg.WriteWait)
			if err := c.ws.WriteControl(websocket.PingMessage, nil, deadline); err != nil {
				return
			}
		}
	}
}
