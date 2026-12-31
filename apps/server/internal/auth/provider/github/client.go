package github

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	authdomain "server/internal/auth/domain"
	"server/internal/auth/provider"
)

const (
	deviceCodePath  = "/login/device/code"
	accessTokenPath = "/login/oauth/access_token"

	defaultInterval  = 5 * time.Second
	defaultExpiresIn = 15 * time.Minute

	// maxRetries 是瞬时失败时的最大重试次数（不含首次请求）。
	maxRetries = 2
	// defaultRetryDelay 是首次重试前的等待时间，后续每次翻倍。
	defaultRetryDelay = 300 * time.Millisecond
)

// Client 是 GitHub OAuth App Device Flow 客户端。
type Client struct {
	ClientID     string
	OAuthBaseURL string
	APIBaseURL   string
	HTTPClient   *http.Client
	// RetryDelay 是瞬时失败首次重试前的等待时间，后续按指数退避递增；0 表示不等待。
	RetryDelay time.Duration
}

// New 构造 GitHub 客户端；base URL 不需要尾部斜杠。
func New(clientID, oauthBaseURL, apiBaseURL string) *Client {
	return &Client{
		ClientID:     clientID,
		OAuthBaseURL: strings.TrimRight(oauthBaseURL, "/"),
		APIBaseURL:   strings.TrimRight(apiBaseURL, "/"),
		HTTPClient:   &http.Client{Timeout: 15 * time.Second},
		RetryDelay:   defaultRetryDelay,
	}
}

func (c *Client) ID() authdomain.ProviderID { return authdomain.ProviderGitHub }

func (c *Client) Scopes(orgRestricted bool) []string {
	scopes := []string{"read:user", "user:email"}
	if orgRestricted {
		scopes = append(scopes, "read:org")
	}
	return scopes
}

// StartDeviceFlow 请求 GitHub 设备码。
func (c *Client) StartDeviceFlow(ctx context.Context, scopes []string) (provider.DeviceFlow, error) {
	if c.ClientID == "" {
		return provider.DeviceFlow{}, errors.New("github client id is not configured")
	}
	form := url.Values{
		"client_id": {c.ClientID},
		"scope":     {strings.Join(scopes, " ")},
	}
	var reply struct {
		DeviceCode      string `json:"device_code"`
		UserCode        string `json:"user_code"`
		VerificationURI string `json:"verification_uri"`
		ExpiresIn       int    `json:"expires_in"`
		Interval        int    `json:"interval"`
	}
	if err := c.request(ctx, http.MethodPost, c.OAuthBaseURL+deviceCodePath, form, "", &reply, true); err != nil {
		return provider.DeviceFlow{}, err
	}
	if reply.DeviceCode == "" || reply.UserCode == "" || reply.VerificationURI == "" {
		return provider.DeviceFlow{}, errors.New("github device code response is incomplete")
	}
	expiresIn := time.Duration(reply.ExpiresIn) * time.Second
	if expiresIn <= 0 {
		expiresIn = defaultExpiresIn
	}
	interval := time.Duration(reply.Interval) * time.Second
	if interval <= 0 {
		interval = defaultInterval
	}
	return provider.DeviceFlow{
		DeviceCode:      reply.DeviceCode,
		UserCode:        reply.UserCode,
		VerificationURI: reply.VerificationURI,
		ExpiresIn:       expiresIn,
		Interval:        interval,
	}, nil
}

// PollDeviceToken 轮询 GitHub 访问令牌。
func (c *Client) PollDeviceToken(ctx context.Context, deviceCode string) (provider.TokenPoll, error) {
	if c.ClientID == "" {
		return provider.TokenPoll{}, errors.New("github client id is not configured")
	}
	form := url.Values{
		"client_id":   {c.ClientID},
		"device_code": {deviceCode},
		"grant_type":  {"urn:ietf:params:oauth:grant-type:device_code"},
	}
	var reply struct {
		AccessToken string `json:"access_token"`
		Error       string `json:"error"`
		Interval    int    `json:"interval"`
	}
	if err := c.request(ctx, http.MethodPost, c.OAuthBaseURL+accessTokenPath, form, "", &reply, false); err != nil {
		return provider.TokenPoll{}, err
	}
	if reply.AccessToken != "" {
		return provider.TokenPoll{Kind: provider.PollAuthorized, AccessToken: reply.AccessToken}, nil
	}
	switch reply.Error {
	case "authorization_pending":
		return provider.TokenPoll{Kind: provider.PollPending}, nil
	case "slow_down":
		interval := time.Duration(reply.Interval) * time.Second
		if interval <= 0 {
			interval = defaultInterval + 5*time.Second
		}
		return provider.TokenPoll{Kind: provider.PollSlowDown, Interval: interval}, nil
	case "expired_token":
		return provider.TokenPoll{Kind: provider.PollExpired}, nil
	case "access_denied":
		return provider.TokenPoll{Kind: provider.PollDenied}, nil
	case "incorrect_device_code":
		return provider.TokenPoll{Kind: provider.PollFailed}, nil
	default:
		return provider.TokenPoll{Kind: provider.PollFailed}, nil
	}
}

// FetchIdentity 读取 GitHub 用户身份。
func (c *Client) FetchIdentity(ctx context.Context, accessToken string) (provider.Identity, error) {
	var reply struct {
		ID    int64  `json:"id"`
		Login string `json:"login"`
		Name  string `json:"name"`
	}
	if err := c.request(ctx, http.MethodGet, c.APIBaseURL+"/user", nil, accessToken, &reply, true); err != nil {
		return provider.Identity{}, err
	}
	if reply.ID == 0 || reply.Login == "" {
		return provider.Identity{}, errors.New("github user response is incomplete")
	}
	return provider.Identity{
		ProviderUserID: strconv.FormatInt(reply.ID, 10),
		Login:          reply.Login,
		Name:           strings.TrimSpace(reply.Name),
	}, nil
}

// FetchVerifiedEmail 返回已验证主邮箱；没有时返回空字符串。
func (c *Client) FetchVerifiedEmail(ctx context.Context, accessToken string) (string, error) {
	var replies []struct {
		Email    string `json:"email"`
		Primary  bool   `json:"primary"`
		Verified bool   `json:"verified"`
	}
	if err := c.request(ctx, http.MethodGet, c.APIBaseURL+"/user/emails", nil, accessToken, &replies, true); err != nil {
		return "", err
	}
	for _, reply := range replies {
		if reply.Verified && reply.Primary && reply.Email != "" {
			return reply.Email, nil
		}
	}
	for _, reply := range replies {
		if reply.Verified && reply.Email != "" {
			return reply.Email, nil
		}
	}
	return "", nil
}

// IsOrgMember 校验用户是否属于指定 GitHub 组织。
func (c *Client) IsOrgMember(ctx context.Context, accessToken, org, login string) (bool, error) {
	path := "/orgs/" + url.PathEscape(org) + "/members/" + url.PathEscape(login)
	status, err := c.status(ctx, http.MethodGet, c.APIBaseURL+path, accessToken)
	if err != nil {
		return false, err
	}
	switch status {
	case http.StatusNoContent:
		return true, nil
	case http.StatusNotFound:
		return false, nil
	case http.StatusForbidden:
		return false, errors.New("github organization membership check forbidden; approve the OAuth app for the organization and complete SSO if required")
	default:
		return false, fmt.Errorf("github organization membership check failed with status %d", status)
	}
}

// request 发起 GitHub 请求；retry 为 true 时对瞬时失败最多重试 maxRetries 次。
func (c *Client) request(
	ctx context.Context,
	method, endpoint string,
	form url.Values,
	accessToken string,
	out any,
	retry bool,
) error {
	status, body, err := c.doWithRetry(ctx, method, endpoint, form, accessToken, retry)
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("github request failed with status %d", status)
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(body, out); err != nil {
		return fmt.Errorf("decode github response: %w", err)
	}
	return nil
}

func (c *Client) status(ctx context.Context, method, endpoint, accessToken string) (int, error) {
	status, _, err := c.doWithRetry(ctx, method, endpoint, nil, accessToken, true)
	if err != nil {
		return 0, err
	}
	return status, nil
}

// doWithRetry 执行请求；retry 为 true 时对瞬时失败最多重试 maxRetries 次。
func (c *Client) doWithRetry(
	ctx context.Context,
	method, endpoint string,
	form url.Values,
	accessToken string,
	retry bool,
) (int, []byte, error) {
	attempts := 1
	if retry {
		attempts += maxRetries
	}
	for attempt := 1; ; attempt++ {
		status, body, err := c.do(ctx, method, endpoint, form, accessToken)
		if !transientFailure(ctx, status, err) || attempt >= attempts {
			return status, body, err
		}
		slog.Warn(
			"github request failed; retrying",
			"method", method,
			"endpoint", endpointPath(endpoint),
			"attempt", attempt,
			"error", err,
		)
		if !waitRetry(ctx, c.retryDelay(attempt)) {
			return 0, nil, ctx.Err()
		}
	}
}

// transientFailure 判断一次请求结果是否值得重试：传输层错误与 5xx 可重试，
// 4xx、限流、解码错误与已取消的调用不可重试。
func transientFailure(ctx context.Context, status int, err error) bool {
	if ctx.Err() != nil {
		return false
	}
	if errors.Is(err, provider.ErrRateLimited) {
		return false
	}
	if err != nil {
		return true
	}
	return status >= http.StatusInternalServerError
}

func (c *Client) retryDelay(attempt int) time.Duration {
	delay := c.RetryDelay
	if delay < 0 {
		delay = 0
	}
	return delay << (attempt - 1)
}

func waitRetry(ctx context.Context, delay time.Duration) bool {
	if delay <= 0 {
		return ctx.Err() == nil
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func endpointPath(raw string) string {
	parsed, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	return parsed.Path
}

func (c *Client) do(
	ctx context.Context,
	method, endpoint string,
	form url.Values,
	accessToken string,
) (int, []byte, error) {
	var body io.Reader
	if form != nil {
		body = strings.NewReader(form.Encode())
	}
	request, err := http.NewRequestWithContext(ctx, method, endpoint, body)
	if err != nil {
		return 0, nil, fmt.Errorf("build github request: %w", err)
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("User-Agent", "agentgo-server")
	request.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	if form != nil {
		request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	if accessToken != "" {
		request.Header.Set("Authorization", "Bearer "+accessToken)
	}
	client := c.HTTPClient
	if client == nil {
		client = http.DefaultClient
	}
	response, err := client.Do(request)
	if err != nil {
		return 0, nil, fmt.Errorf("github request failed: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusTooManyRequests {
		return response.StatusCode, nil, provider.ErrRateLimited
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return 0, nil, fmt.Errorf("read github response: %w", err)
	}
	return response.StatusCode, data, nil
}
