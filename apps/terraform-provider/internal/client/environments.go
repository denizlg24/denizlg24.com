package client

import (
	"context"
	"net/http"
)

type SiteEnvironment struct {
	Name                string `json:"name"`
	Hostname            string `json:"hostname"`
	URL                 string `json:"url"`
	Isolated            bool   `json:"isolated"`
	MemoryReservationMB *int64 `json:"memoryReservationMb"`
	MemoryLimitMB       *int64 `json:"memoryLimitMb"`
}

// EnvironmentRequest replaces an environment; null memory inherits the site's.
type EnvironmentRequest struct {
	MemoryReservationMB *int64 `json:"memoryReservationMb"`
	MemoryLimitMB       *int64 `json:"memoryLimitMb"`
}

func (c *Client) environment(ctx context.Context, method, group, site, name string, body any) (*SiteEnvironment, error) {
	resp, err := c.do(ctx, request{
		method: method,
		path:   "/resourceGroups/" + group + "/providers/Deniz.Web/sites/" + site + "/environments/" + name,
		body:   body,
	})
	if err != nil {
		return nil, err
	}
	var out SiteEnvironment
	if err := decode(resp, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) GetSiteEnvironment(ctx context.Context, group, site, name string) (*SiteEnvironment, error) {
	return c.environment(ctx, http.MethodGet, group, site, name, nil)
}

func (c *Client) PutSiteEnvironment(ctx context.Context, group, site, name string, body EnvironmentRequest) (*SiteEnvironment, error) {
	return c.environment(ctx, http.MethodPut, group, site, name, body)
}

func (c *Client) DeleteSiteEnvironment(ctx context.Context, group, site, name string) error {
	_, err := c.environment(ctx, http.MethodDelete, group, site, name, nil)
	return err
}
