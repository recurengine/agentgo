package httpx_test

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"

	"server/pkg/httpx"
)

func TestRequestOriginFromDirectAndProxiedRequests(t *testing.T) {
	trusted := []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8")}
	tests := []struct {
		name       string
		remoteAddr string
		host       string
		headers    map[string]string
		want       string
	}{
		{
			name:       "direct client ignores spoofed headers",
			remoteAddr: "203.0.113.5:1234",
			host:       "192.0.2.10:10000",
			headers: map[string]string{
				"X-Forwarded-Proto": "https",
				"X-Forwarded-Host":  "spoofed.example.com",
			},
			want: "http://192.0.2.10:10000",
		},
		{
			name:       "trusted proxy uses forwarded host and proto",
			remoteAddr: "10.0.0.2:443",
			host:       "agentgo-server:8080",
			headers: map[string]string{
				"X-Forwarded-Proto": "https",
				"X-Forwarded-Host":  "API.Example.com",
			},
			want: "https://api.example.com",
		},
		{
			name:       "trusted proxy defaults to http",
			remoteAddr: "10.0.0.2:443",
			host:       "api.example.com:10000",
			want:       "http://api.example.com:10000",
		},
		{
			name:       "default https port is dropped",
			remoteAddr: "10.0.0.2:443",
			host:       "api.example.com:443",
			headers:    map[string]string{"X-Forwarded-Proto": "https"},
			want:       "https://api.example.com",
		},
		{
			name:       "invalid host yields empty origin",
			remoteAddr: "10.0.0.2:443",
			host:       "user@api.example.com",
			want:       "",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var got string
			handler := httpx.WithRequestOrigin(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
				got = httpx.RequestOrigin(r.Context())
			}), trusted)
			request := httptest.NewRequest(http.MethodPost, "/", nil)
			request.RemoteAddr = tt.remoteAddr
			request.Host = tt.host
			for key, value := range tt.headers {
				request.Header.Set(key, value)
			}
			handler.ServeHTTP(httptest.NewRecorder(), request)
			if got != tt.want {
				t.Fatalf("request origin = %q, want %q", got, tt.want)
			}
		})
	}
}
