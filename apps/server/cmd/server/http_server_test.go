package main

import (
	"fmt"
	"net"
	"net/http"
	"testing"
	"time"
)

func TestHTTPServerDefaults(t *testing.T) {
	server := newHTTPServer(nil, nil, defaultHTTPServerTimeouts)
	if server.ReadHeaderTimeout != 10*time.Second {
		t.Fatalf("ReadHeaderTimeout = %v", server.ReadHeaderTimeout)
	}
	if server.ReadTimeout != 30*time.Second {
		t.Fatalf("ReadTimeout = %v", server.ReadTimeout)
	}
	if server.IdleTimeout != 60*time.Second {
		t.Fatalf("IdleTimeout = %v", server.IdleTimeout)
	}
	if server.MaxHeaderBytes != 1<<20 {
		t.Fatalf("MaxHeaderBytes = %d", server.MaxHeaderBytes)
	}
}

func TestServerClosesIncompleteHeaders(t *testing.T) {
	conn, stop := startTestHTTPServer(t, httpServerTimeouts{
		ReadHeaderTimeout: 100 * time.Millisecond,
		ReadTimeout:       time.Second,
		IdleTimeout:       time.Second,
		MaxHeaderBytes:    1 << 20,
	})
	defer stop()

	if _, err := fmt.Fprint(conn, "GET /healthz HTTP/1.1\r\nHost: example\r\nX-Partial: "); err != nil {
		t.Fatal(err)
	}
	expectConnectionClosed(t, conn)
}

func TestServerTimesOutSlowBody(t *testing.T) {
	conn, stop := startTestHTTPServer(t, httpServerTimeouts{
		ReadHeaderTimeout: time.Second,
		ReadTimeout:       100 * time.Millisecond,
		IdleTimeout:       time.Second,
		MaxHeaderBytes:    1 << 20,
	})
	defer stop()

	if _, err := fmt.Fprint(conn, "POST /healthz HTTP/1.1\r\nHost: example\r\nContent-Length: 10\r\n\r\nx"); err != nil {
		t.Fatal(err)
	}
	expectConnectionClosed(t, conn)
}

func startTestHTTPServer(t *testing.T, timeouts httpServerTimeouts) (net.Conn, func()) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	protocols := &http.Protocols{}
	protocols.SetHTTP1(true)
	server := newHTTPServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("ok"))
	}), protocols, timeouts)
	go func() { _ = server.Serve(listener) }()

	conn, err := net.Dial("tcp", listener.Addr().String())
	if err != nil {
		_ = server.Close()
		t.Fatal(err)
	}
	stop := func() {
		_ = conn.Close()
		_ = server.Close()
	}
	return conn, stop
}

func expectConnectionClosed(t *testing.T, conn net.Conn) {
	t.Helper()
	if err := conn.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 256)
	for {
		if _, err := conn.Read(buf); err != nil {
			if netErr, ok := err.(net.Error); ok && netErr.Timeout() {
				t.Fatal("server did not close the slow connection")
			}
			return
		}
	}
}
