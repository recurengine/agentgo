package httpx_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"server/pkg/httpx"
)

func TestCORSExposeHeaders(t *testing.T) {
	handler := httpx.CORS(http.NewServeMux())
	request := httptest.NewRequest(http.MethodOptions, "/server.AuthService/Login", nil)
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusNoContent {
		t.Fatalf("unexpected status: %d", recorder.Code)
	}
	exposed := recorder.Header().Get("Access-Control-Expose-Headers")
	for _, header := range []string{"grpc-status", "grpc-message", "grpc-status-details-bin"} {
		if !contains(exposed, header) {
			t.Fatalf("missing exposed header %s in %q", header, exposed)
		}
	}
	allowed := recorder.Header().Get("Access-Control-Allow-Headers")
	for _, header := range []string{"x-grpc-web", "x-user-agent", "grpc-timeout", "authorization", "accept-language", "x-client", "x-version", "x-os", "x-os-version"} {
		if !contains(allowed, header) {
			t.Fatalf("missing allowed header %s in %q", header, allowed)
		}
	}
}

func contains(haystack, needle string) bool {
	for i := 0; i+len(needle) <= len(haystack); i++ {
		if haystack[i:i+len(needle)] == needle {
			return true
		}
	}
	return false
}
