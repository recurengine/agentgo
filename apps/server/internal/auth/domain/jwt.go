package domain

import (
	"errors"
	"strconv"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"server/pkg/clock"
)

const (
	// JWTIssuer 是服务端签发的 access token 的 iss claim。
	JWTIssuer = "agentgo-server"
	// TokenTypeAccess 是 access token 的 typ claim。
	TokenTypeAccess = "access"
	// JWTLeech 是 JWT 校验允许的时钟偏差。
	JWTLeech = 30 * time.Second

	// DefaultAccessTokenTTL 是 access token 默认有效期。
	DefaultAccessTokenTTL = 15 * time.Minute
	// DefaultRefreshTokenTTL 是 refresh token/会话默认有效期（滑动）。
	DefaultRefreshTokenTTL = 30 * 24 * time.Hour
)

// ErrInvalidToken 表示 JWT 缺失、格式错误、签名无效、过期或 claim 不符合约定。
var ErrInvalidToken = errors.New("invalid access token")

var (
	jwtSecret       []byte
	accessTokenTTL  = DefaultAccessTokenTTL
	refreshTokenTTL = DefaultRefreshTokenTTL
)

// AccessClaims 是服务端 access JWT 的 claims。
type AccessClaims struct {
	SessionID string `json:"sid"`
	Kind      string `json:"kind"`
	TokenType string `json:"typ"`
	jwt.RegisteredClaims
}

// ConfigureJWT 设置进程级 JWT 密钥与令牌有效期；TTL 非正数时沿用默认值。
func ConfigureJWT(secret []byte, accessTTL, refreshTTL time.Duration) {
	jwtSecret = append([]byte(nil), secret...)
	if accessTTL > 0 {
		accessTokenTTL = accessTTL
	}
	if refreshTTL > 0 {
		refreshTokenTTL = refreshTTL
	}
}

// AccessTokenTTL 返回当前 access token 有效期。
func AccessTokenTTL() time.Duration { return accessTokenTTL }

// RefreshTokenTTL 返回当前 refresh token/会话有效期。
func RefreshTokenTTL() time.Duration { return refreshTokenTTL }

// IssueAccessToken 签发 HS256 access JWT，并返回过期时间（Unix 毫秒）。
func IssueAccessToken(userID uint64, sessionID string, kind SessionKind, nowMS int64) (string, int64, error) {
	if len(jwtSecret) == 0 {
		return "", 0, errors.New("jwt secret is not configured")
	}
	if userID == 0 || sessionID == "" || !kind.Valid() || nowMS <= 0 {
		return "", 0, ErrInvalidToken
	}
	now := time.UnixMilli(nowMS)
	expiresAt := now.Add(accessTokenTTL)
	expiresAtMS := nowMS + accessTokenTTL.Milliseconds()
	claims := AccessClaims{
		SessionID: sessionID,
		Kind:      string(kind),
		TokenType: TokenTypeAccess,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    JWTIssuer,
			Subject:   strconv.FormatUint(userID, 10),
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(expiresAt),
		},
	}
	signed, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(jwtSecret)
	if err != nil {
		return "", 0, err
	}
	return signed, expiresAtMS, nil
}

// ParseAccessToken 校验 access JWT 的签名、算法、发行方、类型与有效期。
func ParseAccessToken(raw string) (*AccessClaims, error) {
	if raw == "" || len(jwtSecret) == 0 {
		return nil, ErrInvalidToken
	}
	claims := new(AccessClaims)
	token, err := jwt.ParseWithClaims(
		raw,
		claims,
		func(token *jwt.Token) (any, error) {
			if token.Method != jwt.SigningMethodHS256 {
				return nil, ErrInvalidToken
			}
			return jwtSecret, nil
		},
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
		jwt.WithIssuer(JWTIssuer),
		jwt.WithLeeway(JWTLeech),
		jwt.WithTimeFunc(clock.Now),
	)
	if err != nil || !token.Valid {
		return nil, ErrInvalidToken
	}
	if claims.TokenType != TokenTypeAccess || claims.Subject == "" || claims.SessionID == "" {
		return nil, ErrInvalidToken
	}
	if !SessionKind(claims.Kind).Valid() {
		return nil, ErrInvalidToken
	}
	return claims, nil
}
