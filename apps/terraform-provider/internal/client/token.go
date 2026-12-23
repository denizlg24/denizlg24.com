package client

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

type tokenSource interface {
	token(ctx context.Context) (string, error)
}

type staticToken string

func (s staticToken) token(context.Context) (string, error) { return string(s), nil }

type tokenError struct {
	status int
	detail string
}

func (e *tokenError) Error() string {
	return fmt.Sprintf("token request failed (HTTP %d): %s", e.status, e.detail)
}

// clientCredentials caches the access token until shortly before it expires.
type clientCredentials struct {
	endpoint     string
	clientID     string
	clientSecret string
	audience     string
	http         *http.Client

	mu      sync.Mutex
	cached  string
	expires time.Time
}

const tokenSkew = 30 * time.Second

func (c *clientCredentials) token(ctx context.Context) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.cached != "" && time.Now().Before(c.expires.Add(-tokenSkew)) {
		return c.cached, nil
	}
	form := url.Values{
		"grant_type": {"client_credentials"},
		"resource":   {c.audience},
		"scope":      {Scope},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.SetBasicAuth(url.QueryEscape(c.clientID), url.QueryEscape(c.clientSecret))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return "", fmt.Errorf("token request: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", fmt.Errorf("token request: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		detail := strings.TrimSpace(string(body))
		if len(detail) > 200 {
			detail = detail[:200]
		}
		return "", &tokenError{status: resp.StatusCode, detail: detail}
	}
	var parsed struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil || parsed.AccessToken == "" {
		return "", fmt.Errorf("token response carries no access_token")
	}
	c.cached = parsed.AccessToken
	lifetime := time.Duration(parsed.ExpiresIn) * time.Second
	if lifetime <= 0 {
		lifetime = 5 * time.Minute
	}
	c.expires = time.Now().Add(lifetime)
	return c.cached, nil
}
