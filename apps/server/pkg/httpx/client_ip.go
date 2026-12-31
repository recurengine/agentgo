package httpx

import (
	"context"
	"net"
	"net/http"
	"net/netip"
	"strings"
)

type clientIPKey struct{}

// WithClientIP 在每个请求的 context 中记录客户端 IP。
// 仅当 TCP 对端属于 trustedProxies 时才采信 X-Forwarded-For，避免直连客户端伪造来源。
func WithClientIP(next http.Handler, trustedProxies []netip.Prefix) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		clientIP := resolveClientIP(request, trustedProxies)
		if clientIP != "" {
			request = request.WithContext(context.WithValue(request.Context(), clientIPKey{}, clientIP))
		}
		next.ServeHTTP(response, request)
	})
}

// ClientIP 返回 WithClientIP 记录的客户端 IP；未经中间件时返回空字符串。
func ClientIP(ctx context.Context) string {
	value, _ := ctx.Value(clientIPKey{}).(string)
	return value
}

func resolveClientIP(request *http.Request, trustedProxies []netip.Prefix) string {
	peer, ok := parseRequestIP(request.RemoteAddr)
	if !ok {
		return ""
	}
	if !isTrustedProxy(peer, trustedProxies) {
		return peer.String()
	}
	var hops []string
	for _, header := range request.Header.Values("X-Forwarded-For") {
		for _, part := range strings.Split(header, ",") {
			if value := strings.TrimSpace(part); value != "" {
				hops = append(hops, value)
			}
		}
	}
	// 从右向左跳过可信代理，第一个非可信地址即客户端；全链可信时取最左端。
	client := peer
	for i := len(hops) - 1; i >= 0; i-- {
		hop, ok := parseRequestIP(hops[i])
		if !ok {
			break
		}
		client = hop
		if !isTrustedProxy(hop, trustedProxies) {
			break
		}
	}
	return client.String()
}

func parseRequestIP(raw string) (netip.Addr, bool) {
	host := strings.TrimSpace(raw)
	if addr, err := netip.ParseAddr(host); err == nil {
		return addr.Unmap(), true
	}
	host, _, err := net.SplitHostPort(host)
	if err != nil {
		return netip.Addr{}, false
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return netip.Addr{}, false
	}
	return addr.Unmap(), true
}

func isTrustedProxy(addr netip.Addr, trusted []netip.Prefix) bool {
	for _, prefix := range trusted {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}
