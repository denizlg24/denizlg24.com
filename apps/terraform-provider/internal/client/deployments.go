package client

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"time"
)

const (
	deploymentPollDelay    = 3 * time.Second
	maxDeploymentPollDelay = 10 * time.Second
)

// DeployRequest is the body of a site's deploy action for one commit.
type DeployRequest struct {
	SHA       string `json:"sha"`
	Force     *bool  `json:"force,omitempty"`
	ReuseLive *bool  `json:"reuseLive,omitempty"`
	// Environment is empty for production.
	Environment string `json:"environment,omitempty"`
	// PromoteFrom names the environment whose image runs instead of a new build.
	PromoteFrom string `json:"promoteFrom,omitempty"`
}

type DeployResult struct {
	DeploymentID string `json:"deploymentId"`
	// Reused is set when no new run was queued.
	Reused bool `json:"reused"`
}

type Deployment struct {
	ID       string             `json:"id"`
	Site     string             `json:"site"`
	Group    string             `json:"group"`
	Status   string             `json:"status"`
	Terminal bool               `json:"terminal"`
	Failure  *DeploymentFailure `json:"failure"`
	GitSHA   string             `json:"gitSha"`
	Hostname string             `json:"hostname"`
	ReadyAt  *string            `json:"readyAt"`
}

// DeploymentFailure carries fixed text per code, never build output.
type DeploymentFailure struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (c *Client) DeploySite(ctx context.Context, group, site string, body DeployRequest) (*DeployResult, error) {
	resp, err := c.do(ctx, request{
		method: http.MethodPost,
		path:   "/resourceGroups/" + group + "/providers/Deniz.Web/sites/" + site + "/deploy",
		body:   body,
	})
	if err != nil {
		return nil, err
	}
	var out DeployResult
	if err := decode(resp, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func deploymentPath(id string) string { return "/deployments/" + id }

func (c *Client) GetDeployment(ctx context.Context, id string) (*Deployment, error) {
	resp, err := c.do(ctx, request{method: http.MethodGet, path: deploymentPath(id)})
	if err != nil {
		return nil, err
	}
	var out Deployment
	if err := decode(resp, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// WaitDeployment polls until the run is terminal, riding out failures that may
// pass. Only ctx bounds it.
func (c *Client) WaitDeployment(ctx context.Context, id string) (*Deployment, error) {
	target := c.endpoint(deploymentPath(id), nil)
	for {
		var header http.Header
		resp, err := c.send(ctx, http.MethodGet, target, nil, nil, 1)
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		switch {
		case err == nil:
			var out Deployment
			if err := decode(resp, &out); err != nil {
				return nil, err
			}
			if out.Terminal {
				return &out, nil
			}
			header = resp.header
		case isTransient(err):
			var api *APIError
			if errors.As(err, &api) {
				header = api.header
			}
		default:
			return nil, err
		}
		if err := c.sleep(ctx, pollDelay(header)); err != nil {
			return nil, err
		}
	}
}

func pollDelay(h http.Header) time.Duration {
	if h.Get("Retry-After") == "" {
		return deploymentPollDelay
	}
	return min(retryDelay(h, 1), maxDeploymentPollDelay)
}

func transientStatus(status int) bool {
	return status == http.StatusTooManyRequests || status >= http.StatusInternalServerError
}

func isTransient(err error) bool {
	var api *APIError
	if errors.As(err, &api) {
		return transientStatus(api.Status)
	}
	var token *tokenError
	if errors.As(err, &token) {
		return transientStatus(token.status)
	}
	var network net.Error
	return errors.As(err, &network) || errors.Is(err, io.ErrUnexpectedEOF)
}
