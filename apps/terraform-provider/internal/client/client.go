// Package client is a typed HTTP client for the deniz /platform/v1 API.
package client

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	DefaultAPIURL = "https://api.denizlg24.com"
	// DefaultAudience is the production API's resource identifier, which the
	// API keeps whatever host serves it; a local API declares its own.
	DefaultAudience = "https://api.denizlg24.com"
	Scope           = "superuser"
	CallerHeader    = "x-platform-caller"
	Caller          = "terraform"
	apiPrefix       = "/platform/v1"
	maxAttempts     = 5
	maxRetryDelay   = 30 * time.Second
)

// Config selects the API and how to authenticate to it. A Token wins over
// ClientID/ClientSecret.
type Config struct {
	APIURL       string
	ClientID     string
	ClientSecret string
	// Audience is the token's resource; empty means DefaultAudience.
	Audience   string
	Token      string
	UserAgent  string
	HTTPClient *http.Client
}

type Client struct {
	base      *url.URL
	http      *http.Client
	tokens    tokenSource
	userAgent string
	// sleep is replaceable so retry and poll waits do not need real time.
	sleep func(context.Context, time.Duration) error
}

// APIError is the platform's `{ "error": { code, message, details } }` body.
type APIError struct {
	Status  int
	Code    string
	Message string
	Details []ErrorDetail
	header  http.Header
}

type ErrorDetail struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *APIError) Error() string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s (HTTP %d", e.Message, e.Status)
	if e.Code != "" {
		fmt.Fprintf(&b, ", %s", e.Code)
	}
	b.WriteString(")")
	for _, d := range e.Details {
		fmt.Fprintf(&b, "; %s: %s", d.Code, d.Message)
	}
	return b.String()
}

func IsNotFound(err error) bool {
	var api *APIError
	return errors.As(err, &api) && api.Status == http.StatusNotFound
}

func IsCode(err error, code string) bool {
	var api *APIError
	return errors.As(err, &api) && api.Code == code
}

func New(cfg Config) (*Client, error) {
	raw := cfg.APIURL
	if raw == "" {
		raw = DefaultAPIURL
	}
	base, err := url.Parse(strings.TrimRight(raw, "/"))
	if err != nil || base.Scheme == "" || base.Host == "" {
		return nil, fmt.Errorf("api_url %q is not an absolute URL", raw)
	}
	httpClient := cfg.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 60 * time.Second}
	}
	c := &Client{
		base:      base,
		http:      httpClient,
		userAgent: cfg.UserAgent,
		sleep:     sleepContext,
	}
	switch {
	case cfg.Token != "":
		c.tokens = staticToken(cfg.Token)
	case cfg.ClientID != "" && cfg.ClientSecret != "":
		c.tokens = &clientCredentials{
			endpoint:     base.String() + "/api/auth/oauth2/token",
			clientID:     cfg.ClientID,
			clientSecret: cfg.ClientSecret,
			audience:     cmp.Or(cfg.Audience, DefaultAudience),
			http:         httpClient,
		}
	default:
		return nil, errors.New("set token, or client_id and client_secret")
	}
	return c, nil
}

func sleepContext(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

type request struct {
	method  string
	path    string // under /platform/v1
	query   url.Values
	headers map[string]string
	body    any
}

type response struct {
	status int
	header http.Header
	body   []byte
}

func (c *Client) endpoint(path string, query url.Values) string {
	u := *c.base
	u.Path = strings.TrimRight(c.base.Path, "/") + apiPrefix + path
	u.RawQuery = query.Encode()
	return u.String()
}

// do sends a request and retries only on 429 and 503, honouring Retry-After.
func (c *Client) do(ctx context.Context, req request) (*response, error) {
	return c.doURL(ctx, req.method, c.endpoint(req.path, req.query), req.headers, req.body)
}

func (c *Client) doURL(ctx context.Context, method, target string, headers map[string]string, body any) (*response, error) {
	return c.send(ctx, method, target, headers, body, maxAttempts)
}

func (c *Client) send(ctx context.Context, method, target string, headers map[string]string, body any, attempts int) (*response, error) {
	var payload []byte
	if body != nil {
		var err error
		if payload, err = json.Marshal(body); err != nil {
			return nil, fmt.Errorf("encode request: %w", err)
		}
	}
	for attempt := 1; ; attempt++ {
		token, err := c.tokens.token(ctx)
		if err != nil {
			return nil, err
		}
		httpReq, err := http.NewRequestWithContext(ctx, method, target, bytes.NewReader(payload))
		if err != nil {
			return nil, err
		}
		httpReq.Header.Set("Authorization", "Bearer "+token)
		httpReq.Header.Set("Accept", "application/json")
		httpReq.Header.Set(CallerHeader, Caller)
		if c.userAgent != "" {
			httpReq.Header.Set("User-Agent", c.userAgent)
		}
		if payload != nil {
			httpReq.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			httpReq.Header.Set(k, v)
		}
		httpResp, err := c.http.Do(httpReq)
		if err != nil {
			return nil, fmt.Errorf("%s %s: %w", method, target, err)
		}
		data, readErr := io.ReadAll(httpResp.Body)
		httpResp.Body.Close()
		if readErr != nil {
			return nil, fmt.Errorf("read response: %w", readErr)
		}
		resp := &response{status: httpResp.StatusCode, header: httpResp.Header, body: redact(data, token)}

		retryable := resp.status == http.StatusTooManyRequests || resp.status == http.StatusServiceUnavailable
		if retryable && attempt < attempts {
			if err := c.sleep(ctx, retryDelay(resp.header, attempt)); err != nil {
				return nil, err
			}
			continue
		}
		if resp.status >= 400 {
			return nil, parseError(resp)
		}
		return resp, nil
	}
}

// redact strips the request's bearer token from a response before anything
// reads it, so API text that quotes it cannot reach a diagnostic.
func redact(body []byte, token string) []byte {
	if token == "" {
		return body
	}
	return bytes.ReplaceAll(body, []byte(token), []byte("[redacted]"))
}

func retryDelay(h http.Header, attempt int) time.Duration {
	header := strings.TrimSpace(h.Get("Retry-After"))
	if seconds, err := strconv.Atoi(header); err == nil && seconds >= 0 {
		return min(time.Duration(seconds)*time.Second, maxRetryDelay)
	}
	if at, err := http.ParseTime(header); err == nil {
		return min(max(time.Until(at), 0), maxRetryDelay)
	}
	return min(time.Duration(1<<(attempt-1))*time.Second, maxRetryDelay)
}

func parseError(resp *response) error {
	var envelope struct {
		Error struct {
			Code    string        `json:"code"`
			Message string        `json:"message"`
			Details []ErrorDetail `json:"details"`
		} `json:"error"`
	}
	apiErr := &APIError{Status: resp.status, header: resp.header}
	if json.Unmarshal(resp.body, &envelope) == nil && envelope.Error.Message != "" {
		apiErr.Code = envelope.Error.Code
		apiErr.Message = envelope.Error.Message
		apiErr.Details = envelope.Error.Details
		return apiErr
	}
	apiErr.Message = strings.TrimSpace(string(resp.body))
	if apiErr.Message == "" {
		apiErr.Message = http.StatusText(resp.status)
	}
	return apiErr
}

func decode(resp *response, out any) error {
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(resp.body, out); err != nil {
		return fmt.Errorf("decode response: %w", err)
	}
	return nil
}

func ifMatch(etag string) map[string]string {
	if etag == "" {
		return nil
	}
	return map[string]string{"If-Match": etag}
}
