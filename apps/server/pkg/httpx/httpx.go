package httpx

import "net/http"

// CORS 为所有入站请求补齐跨域头，并直接应答预检请求。
func CORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		response.Header().Set("Access-Control-Allow-Origin", "*")
		response.Header().Set("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
		response.Header().Set("Access-Control-Allow-Headers", "content-type, connect-protocol-version, grpc-timeout, grpc-encoding, grpc-accept-encoding, authorization, accept-language, x-client, x-version, x-os, x-os-version, x-grpc-web, x-user-agent, te")
		response.Header().Set("Access-Control-Expose-Headers", "grpc-status, grpc-message, grpc-status-details-bin, connect-protocol-version")
		if request.Method == http.MethodOptions {
			response.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(response, request)
	})
}

// Healthz 返回服务健康状态。
func Healthz(response http.ResponseWriter, _ *http.Request) {
	response.Header().Set("content-type", "application/json")
	_, _ = response.Write([]byte(`{"status":"ok"}`))
}
