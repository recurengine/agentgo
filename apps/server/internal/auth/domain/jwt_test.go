package domain

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"server/pkg/clock"
)

const testSecret = "agentgo-domain-test-secret-0123456789abcdef"

func setupJWT(t *testing.T, now time.Time) {
	t.Helper()
	previous := clock.Now
	clock.Now = func() time.Time { return now }
	ConfigureJWT([]byte(testSecret), 15*time.Minute, 30*24*time.Hour)
	t.Cleanup(func() {
		clock.Now = previous
		ConfigureJWT([]byte(testSecret), DefaultAccessTokenTTL, DefaultRefreshTokenTTL)
	})
}

func TestAccessTokenRoundTrip(t *testing.T) {
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	setupJWT(t, now)

	raw, expiresAt, err := IssueAccessToken(1, "session-1", SessionKindDaemon, now.UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	if expiresAt != now.Add(15*time.Minute).UnixMilli() {
		t.Fatalf("expiresAt = %v", expiresAt)
	}
	claims, err := ParseAccessToken(raw)
	if err != nil {
		t.Fatal(err)
	}
	if claims.Subject != "1" || claims.SessionID != "session-1" ||
		claims.Kind != "daemon" ||
		claims.TokenType != TokenTypeAccess ||
		claims.Issuer != JWTIssuer {
		t.Fatalf("unexpected claims: %+v", claims)
	}
}

func TestAccessTokenRejectsExpired(t *testing.T) {
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	setupJWT(t, now)
	raw, _, err := IssueAccessToken(1, "session-1", SessionKindDaemon, now.UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	clock.Now = func() time.Time { return now.Add(15*time.Minute + JWTLeech + time.Second) }
	if _, err := ParseAccessToken(raw); !errors.Is(err, ErrInvalidToken) {
		t.Fatalf("expired token error = %v", err)
	}
}

func TestAccessTokenRejectsTampered(t *testing.T) {
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	setupJWT(t, now)
	raw, _, err := IssueAccessToken(1, "session-1", SessionKindDaemon, now.UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(raw, ".")
	if len(parts) != 3 || parts[2] == "" {
		t.Fatalf("unexpected jwt shape: %q", raw)
	}
	replacement := byte('A')
	if parts[2][0] == 'A' {
		replacement = 'B'
	}
	parts[2] = string(replacement) + parts[2][1:]
	tampered := strings.Join(parts, ".")
	if _, err := ParseAccessToken(tampered); !errors.Is(err, ErrInvalidToken) {
		t.Fatalf("tampered token error = %v", err)
	}
}

func TestAccessTokenRejectsWrongAlgorithmAndIssuer(t *testing.T) {
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	setupJWT(t, now)
	claims := AccessClaims{
		SessionID: "session-1",
		Kind:      string(SessionKindDaemon),
		TokenType: TokenTypeAccess,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    JWTIssuer,
			Subject:   "user-1",
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(15 * time.Minute)),
		},
	}
	wrongAlg, err := jwt.NewWithClaims(jwt.SigningMethodHS384, claims).SignedString([]byte(testSecret))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ParseAccessToken(wrongAlg); !errors.Is(err, ErrInvalidToken) {
		t.Fatalf("HS384 token error = %v", err)
	}

	wrongIssuerClaims := claims
	wrongIssuerClaims.Issuer = "another-server"
	wrongIssuer, err := jwt.NewWithClaims(jwt.SigningMethodHS256, wrongIssuerClaims).SignedString([]byte(testSecret))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ParseAccessToken(wrongIssuer); !errors.Is(err, ErrInvalidToken) {
		t.Fatalf("wrong issuer token error = %v", err)
	}
}

func TestSessionKindRejectsLegacyKinds(t *testing.T) {
	for _, kind := range []SessionKind{"desktop", "engine"} {
		if kind.Valid() {
			t.Fatalf("legacy %q session kind must be invalid", kind)
		}
	}
	for _, kind := range []SessionKind{SessionKindDaemon, SessionKindMobile} {
		if !kind.Valid() {
			t.Fatalf("%q session kind must be valid", kind)
		}
	}
}

func TestAccessTokenRejectsLegacyDesktopKind(t *testing.T) {
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	setupJWT(t, now)
	claims := AccessClaims{
		SessionID: "session-1",
		Kind:      "desktop",
		TokenType: TokenTypeAccess,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    JWTIssuer,
			Subject:   "user-1",
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(15 * time.Minute)),
		},
	}
	raw, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte(testSecret))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ParseAccessToken(raw); !errors.Is(err, ErrInvalidToken) {
		t.Fatalf("legacy desktop kind token error = %v, want invalid token", err)
	}
}
