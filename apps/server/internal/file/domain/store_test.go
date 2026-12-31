package domain

import (
	"strings"
	"testing"

	"server/pkg/apperr"
	serverpb "server/pkg/gen/server"
)

func TestObjectKey(t *testing.T) {
	key, err := ObjectKey(1, 42, strings.Repeat("a", 32), strings.Repeat("b", 64))
	if err != nil {
		t.Fatal(err)
	}
	want := "u/1/c/42/k/" + strings.Repeat("a", 32) + "/" + strings.Repeat("b", 64)
	if key != want {
		t.Fatalf("key = %q, want %q", key, want)
	}
	if _, err := ObjectKey(1, 0, strings.Repeat("a", 32), strings.Repeat("b", 64)); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT) {
		t.Fatalf("zero computer ID: err = %v, want invalid", err)
	}
	for name, values := range map[string][2]string{
		"key id short":  {"abc", strings.Repeat("b", 64)},
		"sha not lower": {strings.Repeat("A", 32), strings.Repeat("b", 64)},
		"sha bad hex":   {strings.Repeat("a", 32), strings.Repeat("z", 64)},
	} {
		if _, err := ObjectKey(1, 42, values[0], values[1]); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT) {
			t.Fatalf("%s: err = %v, want invalid", name, err)
		}
	}
}
