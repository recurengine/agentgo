package httpx

import (
	"context"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
)

type requestOriginKey struct{}

// WithRequestOrigin 在每个请求的 context 中记录服务端对外地址（scheme://host[:port]）。
// 仅当 TCP 对端属于 trustedProxies 时才采信 X-Forwarded-Proto 与 X-Forwarded-Host。
func WithRequestOrigin(next http.Handler, trustedProxies []netip.Prefix) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if origin := resolveRequestOrigin(request, trustedProxies); origin != "" {
			request = request.WithContext(context.WithValue(request.Context(), requestOriginKey{}, origin))
		}
		next.ServeHTTP(response, request)
	})
}

// RequestOrigin 返回 WithRequestOrigin 记录的服务端对外地址；未经中间件或地址非法时返回空字符串。
func RequestOrigin(ctx context.Context) string {
	value, _ := ctx.Value(requestOriginKey{}).(string)
	return value
}

func resolveRequestOrigin(request *http.Request, trustedProxies []netip.Prefix) string {
	peer, ok := parseRequestIP(request.RemoteAddr)
	if !ok {
		return ""
	}
	trusted := isTrustedProxy(peer, trustedProxies)
	host := request.Host
	if trusted {
		if forwarded := firstHeaderValue(request.Header.Values("X-Forwarded-Host")); forwarded != "" {
			host = forwarded
		}
	}
	scheme := "http"
	if request.TLS != nil {
		scheme = "https"
	} else if trusted {
		switch strings.ToLower(firstHeaderValue(request.Header.Values("X-Forwarded-Proto"))) {
		case "https":
			scheme = "https"
		case "http":
			scheme = "http"
		}
	}
	return normalizeOrigin(scheme, host)
}

func firstHeaderValue(values []string) string {
	for _, value := range values {
		for _, part := range strings.Split(value, ",") {
			if trimmed := strings.TrimSpace(part); trimmed != "" {
				return trimmed
			}
		}
	}
	return ""
}

func normalizeOrigin(scheme, host string) string {
	scheme = strings.ToLower(strings.TrimSpace(scheme))
	if scheme != "http" && scheme != "https" {
		return ""
	}
	host = strings.TrimSpace(host)
	if host == "" || strings.ContainsAny(host, "/\\?#@ \t\r\n") {
		return ""
	}
	parsed, err := url.Parse(scheme + "://" + host)
	if err != nil || parsed.Host == "" || parsed.Hostname() == "" || parsed.User != nil ||
		parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
		return ""
	}
	hostname := strings.ToLower(parsed.Hostname())
	port := parsed.Port()
	if (scheme == "http" && port == "80") || (scheme == "https" && port == "443") {
		port = ""
	}
	hostPort := hostname
	if strings.Contains(hostname, ":") {
		hostPort = "[" + hostname + "]"
	}
	if port != "" {
		hostPort += ":" + port
	}
	return scheme + "://" + hostPort
}
