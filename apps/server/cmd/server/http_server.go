package main

import (
	"net/http"
	"time"
)

// defaultHTTPServerTimeouts 防止慢连接长期占用 goroutine 与文件描述符。
// /relay 在 WebSocket Upgrade 时会清空连接 deadline，不受这些超时影响。
var defaultHTTPServerTimeouts = httpServerTimeouts{
	ReadHeaderTimeout: 10 * time.Second,
	ReadTimeout:       30 * time.Second,
	IdleTimeout:       60 * time.Second,
	MaxHeaderBytes:    1 << 20,
}

type httpServerTimeouts struct {
	ReadHeaderTimeout time.Duration
	ReadTimeout       time.Duration
	IdleTimeout       time.Duration
	MaxHeaderBytes    int
}

func newHTTPServer(handler http.Handler, protocols *http.Protocols, timeouts httpServerTimeouts) *http.Server {
	return &http.Server{
		Handler:           handler,
		Protocols:         protocols,
		ReadHeaderTimeout: timeouts.ReadHeaderTimeout,
		ReadTimeout:       timeouts.ReadTimeout,
		IdleTimeout:       timeouts.IdleTimeout,
		MaxHeaderBytes:    timeouts.MaxHeaderBytes,
	}
}
