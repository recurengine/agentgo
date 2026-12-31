package apperr

import (
	"testing"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func TestTooManyRequestsUsesResourceExhausted(t *testing.T) {
	if got := status.Code(ErrTooManyRequests); got != codes.ResourceExhausted {
		t.Fatalf("status code = %v, want %v", got, codes.ResourceExhausted)
	}
}
