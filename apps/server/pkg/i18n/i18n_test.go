package i18n

import (
	"context"
	"testing"
	"unicode"
)

func TestNegotiate(t *testing.T) {
	cases := []struct {
		name   string
		header string
		want   Locale
	}{
		{name: "empty", header: "", want: LocaleEN},
		{name: "blank", header: "   ", want: LocaleEN},
		{name: "english", header: "en-US,en;q=0.9", want: LocaleEN},
		{name: "chinese", header: "zh-CN,zh;q=0.9,en;q=0.8", want: LocaleZHCN},
		{name: "chinese base", header: "zh", want: LocaleZHCN},
		{name: "chinese preferred", header: "en;q=0.5, zh-CN;q=0.9", want: LocaleZHCN},
		{name: "wildcard", header: "*", want: LocaleEN},
		{name: "unsupported", header: "fr-FR", want: LocaleEN},
		{name: "malformed", header: "not a language", want: LocaleEN},
		{name: "zero weight", header: "zh-CN;q=0, en", want: LocaleEN},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			if got := Negotiate(testCase.header); got != testCase.want {
				t.Fatalf("Negotiate(%q) = %q, want %q", testCase.header, got, testCase.want)
			}
		})
	}
}

func TestContextLocale(t *testing.T) {
	ctx := context.Background()
	if got := FromContext(ctx); got != Default {
		t.Fatalf("FromContext(empty) = %q, want %q", got, Default)
	}
	ctx = WithLocale(ctx, LocaleZHCN)
	if got := FromContext(ctx); got != LocaleZHCN {
		t.Fatalf("FromContext = %q, want zh-CN", got)
	}
	ctx = WithLocale(ctx, Locale("de"))
	if got := FromContext(ctx); got != Default {
		t.Fatalf("unsupported locale must fall back to %q, got %q", Default, got)
	}
}

func TestErrorKey(t *testing.T) {
	if got := ErrorKey(11001); got != Key("error.11001") {
		t.Fatalf("ErrorKey(11001) = %q", got)
	}
	if got := ErrorKey(15001); got != Key("error.15001") {
		t.Fatalf("ErrorKey(15001) = %q", got)
	}
}

func TestTranslate(t *testing.T) {
	key := ErrorKey(11001)
	if got := Translate(LocaleZHCN, key, nil); got != "未认证或会话已失效" {
		t.Fatalf("zh translation = %q", got)
	}
	if got := Translate(LocaleEN, key, nil); got != "unauthenticated" {
		t.Fatalf("en translation = %q", got)
	}
	if got := Translate(Locale("de"), key, nil); got != "unauthenticated" {
		t.Fatalf("unsupported locale must fall back to default, got %q", got)
	}
	if got := Translate(LocaleEN, Key("error.99999"), nil); got != "error.99999" {
		t.Fatalf("missing key = %q, want key itself", got)
	}
}

func TestInterpolate(t *testing.T) {
	if got := interpolate("hello {name}, {count}", map[string]any{"name": "alice", "count": 1}); got != "hello alice, 1" {
		t.Fatalf("interpolation = %q", got)
	}
	if got := interpolate("hello {name}, {count}", map[string]any{"name": "alice"}); got != "hello alice, " {
		t.Fatalf("missing param must render empty: %q", got)
	}
	if got := interpolate("no placeholders", map[string]any{"name": "alice"}); got != "no placeholders" {
		t.Fatalf("plain template = %q", got)
	}
}

func TestHas(t *testing.T) {
	key := ErrorKey(11001)
	if !Has(LocaleEN, key) || !Has(LocaleZHCN, key) {
		t.Fatal("error.11001 must exist in both locales")
	}
	if Has(LocaleEN, Key("error.99999")) {
		t.Fatal("missing key must not be reported as present")
	}
	if Has(Locale("de"), key) {
		t.Fatal("unsupported locale must not be reported as present")
	}
}

func TestMessagesComplete(t *testing.T) {
	if len(messages) == 0 {
		t.Fatal("messages must not be empty")
	}
	for key, entry := range messages {
		if entry.en == "" {
			t.Fatalf("en message for %q is empty", key)
		}
		if entry.zhCN == "" {
			t.Fatalf("zh-CN message for %q is empty", key)
		}
		if hasHan(entry.en) {
			t.Fatalf("en message for %q contains CJK: %q", key, entry.en)
		}
	}
}

func hasHan(value string) bool {
	for _, r := range value {
		if unicode.Is(unicode.Han, r) {
			return true
		}
	}
	return false
}
