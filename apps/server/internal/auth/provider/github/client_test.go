package github_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"server/internal/auth/provider"
	githubprovider "server/internal/auth/provider/github"
)

func TestStartDeviceFlow(t *testing.T) {
	var form url.Values
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/login/device/code" || r.Method != http.MethodPost {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		if got := r.Header.Get("Accept"); got != "application/json" {
			t.Errorf("accept = %q", got)
		}
		if got := r.Header.Get("User-Agent"); got != "agentgo-server" {
			t.Errorf("user agent = %q", got)
		}
		if err := r.ParseForm(); err != nil {
			t.Fatal(err)
		}
		form = r.PostForm
		fmt.Fprint(w, `{"device_code":"dev-code","user_code":"ABCD-EFGH","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}`)
	}))
	defer server.Close()

	client := githubprovider.New("client-id", server.URL, server.URL)
	flow, err := client.StartDeviceFlow(context.Background(), []string{"read:user", "user:email"})
	if err != nil {
		t.Fatal(err)
	}
	if form.Get("client_id") != "client-id" || form.Get("scope") != "read:user user:email" {
		t.Fatalf("unexpected form: %v", form)
	}
	if flow.DeviceCode != "dev-code" || flow.UserCode != "ABCD-EFGH" ||
		flow.VerificationURI != "https://github.com/login/device" ||
		flow.ExpiresIn != 15*time.Minute || flow.Interval != 5*time.Second {
		t.Fatalf("unexpected flow: %+v", flow)
	}
}

func TestPollDeviceTokenStates(t *testing.T) {
	cases := []struct {
		name     string
		response string
		kind     provider.PollKind
		interval time.Duration
	}{
		{"authorized", `{"access_token":"gh-token"}`, provider.PollAuthorized, 0},
		{"pending", `{"error":"authorization_pending"}`, provider.PollPending, 0},
		{"slow down", `{"error":"slow_down","interval":12}`, provider.PollSlowDown, 12 * time.Second},
		{"expired", `{"error":"expired_token"}`, provider.PollExpired, 0},
		{"denied", `{"error":"access_denied"}`, provider.PollDenied, 0},
		{"incorrect", `{"error":"incorrect_device_code"}`, provider.PollFailed, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/login/oauth/access_token" {
					t.Errorf("unexpected path %s", r.URL.Path)
				}
				fmt.Fprint(w, tc.response)
			}))
			defer server.Close()
			client := githubprovider.New("client-id", server.URL, server.URL)
			poll, err := client.PollDeviceToken(context.Background(), "dev-code")
			if err != nil {
				t.Fatal(err)
			}
			if poll.Kind != tc.kind {
				t.Fatalf("kind = %v, want %v", poll.Kind, tc.kind)
			}
			if tc.kind == provider.PollSlowDown && poll.Interval != tc.interval {
				t.Fatalf("interval = %v, want %v", poll.Interval, tc.interval)
			}
			if tc.kind == provider.PollAuthorized && poll.AccessToken != "gh-token" {
				t.Fatalf("access token = %q", poll.AccessToken)
			}
		})
	}
}

func TestFetchIdentityAndEmail(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "Bearer gh-token" {
			t.Errorf("authorization = %q", got)
		}
		switch r.URL.Path {
		case "/user":
			fmt.Fprint(w, `{"id":42,"login":"octocat","name":"Octo Cat"}`)
		case "/user/emails":
			fmt.Fprint(w, `[
				{"email":"secondary@example.com","primary":false,"verified":true},
				{"email":"primary@example.com","primary":true,"verified":true},
				{"email":"unverified@example.com","primary":false,"verified":false}
			]`)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	}))
	defer server.Close()

	client := githubprovider.New("client-id", server.URL, server.URL)
	identity, err := client.FetchIdentity(context.Background(), "gh-token")
	if err != nil {
		t.Fatal(err)
	}
	if identity.ProviderUserID != "42" || identity.Login != "octocat" || identity.Name != "Octo Cat" {
		t.Fatalf("unexpected identity: %+v", identity)
	}
	email, err := client.FetchVerifiedEmail(context.Background(), "gh-token")
	if err != nil {
		t.Fatal(err)
	}
	if email != "primary@example.com" {
		t.Fatalf("email = %q", email)
	}
}

func TestFetchVerifiedEmailWithoutVerifiedAddress(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `[{"email":"unverified@example.com","primary":true,"verified":false}]`)
	}))
	defer server.Close()
	client := githubprovider.New("client-id", server.URL, server.URL)
	email, err := client.FetchVerifiedEmail(context.Background(), "gh-token")
	if err != nil {
		t.Fatal(err)
	}
	if email != "" {
		t.Fatalf("email = %q, want empty", email)
	}
}

func TestIsOrgMember(t *testing.T) {
	cases := []struct {
		status int
		want   bool
		err    bool
	}{
		{http.StatusNoContent, true, false},
		{http.StatusNotFound, false, false},
		{http.StatusForbidden, false, true},
	}
	for _, tc := range cases {
		t.Run(fmt.Sprint(tc.status), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/orgs/acme/members/octocat" {
					t.Errorf("unexpected path %s", r.URL.Path)
				}
				w.WriteHeader(tc.status)
			}))
			defer server.Close()
			client := githubprovider.New("client-id", server.URL, server.URL)
			member, err := client.IsOrgMember(context.Background(), "gh-token", "acme", "octocat")
			if (err != nil) != tc.err {
				t.Fatalf("error = %v, want err=%v", err, tc.err)
			}
			if !tc.err && member != tc.want {
				t.Fatalf("member = %v, want %v", member, tc.want)
			}
		})
	}
}

func TestRateLimitAndErrorRedaction(t *testing.T) {
	rateLimited := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	defer rateLimited.Close()
	client := githubprovider.New("client-id", rateLimited.URL, rateLimited.URL)
	if _, err := client.StartDeviceFlow(context.Background(), nil); !errors.Is(err, provider.ErrRateLimited) {
		t.Fatalf("error = %v, want rate limited", err)
	}

	failing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		fmt.Fprint(w, "sensitive-device-code")
	}))
	defer failing.Close()
	client = githubprovider.New("client-id", failing.URL, failing.URL)
	client.RetryDelay = 0
	_, err := client.StartDeviceFlow(context.Background(), nil)
	if err == nil {
		t.Fatal("expected error")
	}
	if strings.Contains(err.Error(), "sensitive-device-code") {
		t.Fatalf("error leaked response body: %v", err)
	}
}

// Scenario: accounts-auth/github-transient-request-retry
func TestTransientFailureRetries(t *testing.T) {
	success := func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/login/device/code":
			fmt.Fprint(w, `{"device_code":"dev-code","user_code":"ABCD-EFGH","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}`)
		case "/user":
			fmt.Fprint(w, `{"id":42,"login":"octocat","name":"Octo Cat"}`)
		case "/user/emails":
			fmt.Fprint(w, `[{"email":"octo@example.com","primary":true,"verified":true}]`)
		case "/orgs/acme/members/octocat":
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}
	cases := []struct {
		name     string
		failures int
		call     func(*githubprovider.Client) error
	}{
		{
			name:     "start device flow",
			failures: 1,
			call: func(c *githubprovider.Client) error {
				_, err := c.StartDeviceFlow(context.Background(), []string{"read:user"})
				return err
			},
		},
		{
			name:     "fetch identity",
			failures: 2,
			call: func(c *githubprovider.Client) error {
				identity, err := c.FetchIdentity(context.Background(), "gh-token")
				if err == nil && identity.Login != "octocat" {
					return fmt.Errorf("unexpected identity: %+v", identity)
				}
				return err
			},
		},
		{
			name:     "fetch verified email",
			failures: 2,
			call: func(c *githubprovider.Client) error {
				email, err := c.FetchVerifiedEmail(context.Background(), "gh-token")
				if err == nil && email != "octo@example.com" {
					return fmt.Errorf("email = %q", email)
				}
				return err
			},
		},
		{
			name:     "is org member",
			failures: 1,
			call: func(c *githubprovider.Client) error {
				member, err := c.IsOrgMember(context.Background(), "gh-token", "acme", "octocat")
				if err == nil && !member {
					return errors.New("member = false, want true")
				}
				return err
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var attempts atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if int(attempts.Add(1)) <= tc.failures {
					w.WriteHeader(http.StatusBadGateway)
					return
				}
				success(w, r)
			}))
			defer server.Close()
			client := githubprovider.New("client-id", server.URL, server.URL)
			client.RetryDelay = 0
			if err := tc.call(client); err != nil {
				t.Fatalf("call failed: %v", err)
			}
			if got := int(attempts.Load()); got != tc.failures+1 {
				t.Fatalf("attempts = %d, want %d", got, tc.failures+1)
			}
		})
	}
}

type flakyTransport struct {
	base  http.RoundTripper
	err   error
	fails int
	calls atomic.Int32
}

func (f *flakyTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	if int(f.calls.Add(1)) <= f.fails {
		return nil, f.err
	}
	return f.base.RoundTrip(request)
}

// Scenario: accounts-auth/github-transient-request-retry
func TestTransientNetworkErrorsRetried(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"id":42,"login":"octocat","name":"Octo Cat"}`)
	}))
	defer server.Close()

	t.Run("recovers after connection reset", func(t *testing.T) {
		transport := &flakyTransport{
			base:  http.DefaultTransport,
			err:   errors.New("read tcp: connection reset by peer"),
			fails: 1,
		}
		client := githubprovider.New("client-id", server.URL, server.URL)
		client.RetryDelay = 0
		client.HTTPClient = &http.Client{Transport: transport}
		identity, err := client.FetchIdentity(context.Background(), "gh-token")
		if err != nil {
			t.Fatal(err)
		}
		if identity.Login != "octocat" || transport.calls.Load() != 2 {
			t.Fatalf("identity = %+v, calls = %d", identity, transport.calls.Load())
		}
	})

	t.Run("gives up after max retries", func(t *testing.T) {
		transport := &flakyTransport{
			base:  http.DefaultTransport,
			err:   errors.New("dial tcp: i/o timeout"),
			fails: 10,
		}
		client := githubprovider.New("client-id", server.URL, server.URL)
		client.RetryDelay = 0
		client.HTTPClient = &http.Client{Transport: transport}
		if _, err := client.FetchIdentity(context.Background(), "gh-token"); err == nil {
			t.Fatal("expected error")
		}
		if got := transport.calls.Load(); got != 3 {
			t.Fatalf("calls = %d, want 3", got)
		}
	})
}

// Scenario: accounts-auth/github-transient-request-retry
func TestTransientFailureStopsAfterMaxRetries(t *testing.T) {
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer server.Close()
	client := githubprovider.New("client-id", server.URL, server.URL)
	client.RetryDelay = 0
	_, err := client.StartDeviceFlow(context.Background(), nil)
	if err == nil || !strings.Contains(err.Error(), "status 500") {
		t.Fatalf("error = %v", err)
	}
	if got := attempts.Load(); got != 3 {
		t.Fatalf("attempts = %d, want 3", got)
	}
}

// Scenario: accounts-auth/github-transient-request-retry
func TestNonTransientFailuresAreNotRetried(t *testing.T) {
	for _, status := range []int{
		http.StatusUnauthorized,
		http.StatusForbidden,
		http.StatusNotFound,
		http.StatusTooManyRequests,
	} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			var attempts atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				attempts.Add(1)
				w.WriteHeader(status)
			}))
			defer server.Close()
			client := githubprovider.New("client-id", server.URL, server.URL)
			client.RetryDelay = 0
			_, err := client.FetchIdentity(context.Background(), "gh-token")
			if err == nil {
				t.Fatal("expected error")
			}
			if status == http.StatusTooManyRequests && !errors.Is(err, provider.ErrRateLimited) {
				t.Fatalf("error = %v, want rate limited", err)
			}
			if got := attempts.Load(); got != 1 {
				t.Fatalf("attempts = %d, want 1", got)
			}
		})
	}
}

// Scenario: accounts-auth/github-transient-poll-pending
func TestPollDeviceTokenIsNotRetried(t *testing.T) {
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer server.Close()
	client := githubprovider.New("client-id", server.URL, server.URL)
	client.RetryDelay = 0
	if _, err := client.PollDeviceToken(context.Background(), "dev-code"); err == nil {
		t.Fatal("expected error")
	}
	if got := attempts.Load(); got != 1 {
		t.Fatalf("attempts = %d, want 1", got)
	}
}

// Scenario: accounts-auth/github-transient-request-retry
func TestRetryStopsWhenContextCanceled(t *testing.T) {
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer server.Close()
	client := githubprovider.New("client-id", server.URL, server.URL)
	client.RetryDelay = 0
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := client.StartDeviceFlow(ctx, nil); err == nil {
		t.Fatal("expected error")
	}
	if got := attempts.Load(); got != 0 {
		t.Fatalf("server attempts = %d, want 0", got)
	}
}
