package httpx_test

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"

	"server/pkg/httpx"
)

func TestClientIPTrustsForwardedOnlyFromConfiguredProxy(t *testing.T) {
	trusted := []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8")}
	tests := []struct {
		name       string
		remoteAddr string
		forwarded  string
		want       string
	}{
		{name: "direct client ignores spoofed header", remoteAddr: "203.0.113.5:1234", forwarded: "198.51.100.9", want: "203.0.113.5"},
		{name: "trusted proxy uses forwarded client", remoteAddr: "10.0.0.2:443", forwarded: "198.51.100.9", want: "198.51.100.9"},
		{name: "trusted chain skips further proxies", remoteAddr: "10.0.0.2:443", forwarded: "198.51.100.9, 10.0.0.3", want: "198.51.100.9"},
		{name: "malformed hop falls back to last trusted", remoteAddr: "10.0.0.2:443", forwarded: "198.51.100.9, not-an-ip", want: "10.0.0.2"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var got string
			handler := httpx.WithClientIP(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
				got = httpx.ClientIP(r.Context())
			}), trusted)
			request := httptest.NewRequest(http.MethodPost, "/", nil)
			request.RemoteAddr = tt.remoteAddr
			if tt.forwarded != "" {
				request.Header.Set("X-Forwarded-For", tt.forwarded)
			}
			handler.ServeHTTP(httptest.NewRecorder(), request)
			if got != tt.want {
				t.Fatalf("client ip = %q, want %q", got, tt.want)
			}
		})
	}
}
