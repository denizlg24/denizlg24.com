package client

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"time"
)

// Resource is the platform's resource envelope; Properties stay provider-specific JSON.
type Resource struct {
	ID                string            `json:"id"`
	Type              string            `json:"type"`
	Name              string            `json:"name"`
	Group             string            `json:"group"`
	Tags              map[string]string `json:"tags"`
	PhysicalName      *string           `json:"physicalName"`
	Properties        map[string]any    `json:"properties"`
	ProvisioningState string            `json:"provisioningState"`
	ProvisioningError *ErrorDetail      `json:"provisioningError"`
	ETag              string            `json:"etag"`
	ManagedBy         *string           `json:"managedBy"`
}

type Group struct {
	ID                string            `json:"id"`
	Name              string            `json:"name"`
	Location          string            `json:"location"`
	Tags              map[string]string `json:"tags"`
	ProvisioningState string            `json:"provisioningState"`
	ETag              string            `json:"etag"`
	ManagedBy         *string           `json:"managedBy"`
}

type Lock struct {
	ID    string  `json:"id"`
	Scope string  `json:"scope"`
	Level string  `json:"level"`
	Notes *string `json:"notes"`
}

type Operation struct {
	ID     string       `json:"id"`
	Status string       `json:"status"`
	Action string       `json:"action"`
	Target string       `json:"target"`
	Error  *ErrorDetail `json:"error"`
}

// WriteOptions carries the conditional and confirmation inputs of a write.
type WriteOptions struct {
	IfMatch string
	// IfNoneMatch sends `If-None-Match: *`, making a PUT a create-only call.
	IfNoneMatch bool
	Confirm     string
}

// OperationError is an asynchronous operation that ended unsuccessfully.
type OperationError struct {
	Operation Operation
}

func (e *OperationError) Error() string {
	msg := fmt.Sprintf("operation %s (%s) ended %s", e.Operation.ID, e.Operation.Action, e.Operation.Status)
	if e.Operation.Error != nil {
		msg += ": " + e.Operation.Error.Message
		if e.Operation.Error.Code != "" {
			msg += " (" + e.Operation.Error.Code + ")"
		}
	}
	return msg
}

const (
	operationTimeout = 30 * time.Minute
	defaultPollDelay = 2 * time.Second
)

func (c *Client) GetResource(ctx context.Context, id string) (*Resource, error) {
	resp, err := c.do(ctx, request{method: http.MethodGet, path: id})
	if err != nil {
		return nil, err
	}
	var out Resource
	if err := decode(resp, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// PutResource sends a PUT with the given body. A nil resource with a nil error
// means the write completed without returning one.
func (c *Client) PutResource(ctx context.Context, id string, body any, opts WriteOptions) (*Resource, error) {
	return c.writeResource(ctx, http.MethodPut, id, body, opts)
}

func (c *Client) PatchResource(ctx context.Context, id string, body any, opts WriteOptions) (*Resource, error) {
	return c.writeResource(ctx, http.MethodPatch, id, body, opts)
}

func (c *Client) DeleteResource(ctx context.Context, id string, opts WriteOptions) error {
	_, err := c.writeResource(ctx, http.MethodDelete, id, nil, opts)
	return err
}

func (c *Client) writeResource(ctx context.Context, method, id string, body any, opts WriteOptions) (*Resource, error) {
	req := request{method: method, path: id, body: body, headers: map[string]string{}}
	if opts.IfMatch != "" {
		req.headers["If-Match"] = opts.IfMatch
	}
	if opts.IfNoneMatch {
		req.headers["If-None-Match"] = "*"
	}
	if opts.Confirm != "" {
		req.query = url.Values{"confirm": {opts.Confirm}}
	}
	resp, err := c.do(ctx, req)
	if err != nil {
		return nil, err
	}
	switch resp.status {
	case http.StatusNoContent:
		return nil, nil
	case http.StatusAccepted:
		return c.finishAccepted(ctx, id, resp)
	default:
		var out Resource
		if err := decode(resp, &out); err != nil {
			return nil, err
		}
		return &out, nil
	}
}

func (c *Client) finishAccepted(ctx context.Context, id string, resp *response) (*Resource, error) {
	var accepted struct {
		Operation Operation `json:"operation"`
		Resource  *Resource `json:"resource"`
	}
	if err := decode(resp, &accepted); err != nil {
		return nil, err
	}
	location := resp.header.Get("Operation-Location")
	if location == "" {
		location = apiPrefix + "/operations/" + accepted.Operation.ID
	}
	opErr := c.waitOperation(ctx, location, resp.header.Get("Retry-After"))
	if accepted.Resource == nil {
		return nil, opErr
	}
	// A failed create still leaves a registry row worth reporting.
	final, getErr := c.GetResource(ctx, id)
	if getErr != nil {
		if opErr != nil {
			return nil, opErr
		}
		return nil, getErr
	}
	return final, opErr
}

func (c *Client) waitOperation(ctx context.Context, location, retryAfter string) error {
	target, err := c.resolve(location)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, operationTimeout)
	defer cancel()
	delay := defaultPollDelay
	if retryAfter != "" {
		delay = retryDelay(http.Header{"Retry-After": {retryAfter}}, 1)
	}
	for {
		if err := c.sleep(ctx, delay); err != nil {
			return fmt.Errorf("waiting for %s: %w", location, err)
		}
		resp, err := c.doURL(ctx, http.MethodGet, target, nil, nil)
		if err != nil {
			return err
		}
		var op Operation
		if err := decode(resp, &op); err != nil {
			return err
		}
		switch op.Status {
		case "Succeeded":
			return nil
		case "Failed", "Canceled":
			return &OperationError{Operation: op}
		}
		if resp.header.Get("Retry-After") != "" {
			delay = retryDelay(resp.header, 1)
		}
	}
}

// resolve turns an Operation-Location into an absolute URL on the API host.
func (c *Client) resolve(location string) (string, error) {
	ref, err := url.Parse(location)
	if err != nil {
		return "", fmt.Errorf("invalid Operation-Location %q: %w", location, err)
	}
	origin := *c.base
	origin.Path = ""
	return origin.ResolveReference(ref).String(), nil
}

func (c *Client) GetGroup(ctx context.Context, name string) (*Group, error) {
	resp, err := c.do(ctx, request{method: http.MethodGet, path: "/resourceGroups/" + name})
	if err != nil {
		return nil, err
	}
	var out Group
	if err := decode(resp, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) PutGroup(ctx context.Context, name string, tags map[string]string, opts WriteOptions) (*Group, error) {
	return c.writeGroup(ctx, http.MethodPut, name, tags, opts)
}

func (c *Client) PatchGroup(ctx context.Context, name string, tags map[string]string, opts WriteOptions) (*Group, error) {
	return c.writeGroup(ctx, http.MethodPatch, name, tags, opts)
}

func (c *Client) writeGroup(ctx context.Context, method, name string, tags map[string]string, opts WriteOptions) (*Group, error) {
	headers := map[string]string{}
	if opts.IfMatch != "" {
		headers["If-Match"] = opts.IfMatch
	}
	if opts.IfNoneMatch {
		headers["If-None-Match"] = "*"
	}
	resp, err := c.do(ctx, request{
		method:  method,
		path:    "/resourceGroups/" + name,
		headers: headers,
		body:    map[string]any{"tags": tags},
	})
	if err != nil {
		return nil, err
	}
	var out Group
	if err := decode(resp, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) DeleteGroup(ctx context.Context, name string, opts WriteOptions) error {
	_, err := c.do(ctx, request{
		method:  http.MethodDelete,
		path:    "/resourceGroups/" + name,
		headers: ifMatch(opts.IfMatch),
		query:   url.Values{"confirm": {name}},
	})
	return err
}

func lockPath(scope string) string { return scope + "/locks" }

func (c *Client) ListLocks(ctx context.Context, scope string) ([]Lock, error) {
	resp, err := c.do(ctx, request{method: http.MethodGet, path: lockPath(scope)})
	if err != nil {
		return nil, err
	}
	var out struct {
		Value []Lock `json:"value"`
	}
	if err := decode(resp, &out); err != nil {
		return nil, err
	}
	return out.Value, nil
}

// GetLock returns the lock at a level of a scope, or a not-found APIError.
func (c *Client) GetLock(ctx context.Context, scope, level string) (*Lock, error) {
	locks, err := c.ListLocks(ctx, scope)
	if err != nil {
		return nil, err
	}
	for i := range locks {
		if locks[i].Level == level {
			return &locks[i], nil
		}
	}
	return nil, &APIError{Status: http.StatusNotFound, Code: "LOCK_NOT_FOUND", Message: fmt.Sprintf("no %s lock on %s", level, scope)}
}

func (c *Client) PutLock(ctx context.Context, scope, level string, notes *string) (*Lock, error) {
	body := map[string]any{}
	if notes != nil {
		body["notes"] = *notes
	}
	resp, err := c.do(ctx, request{method: http.MethodPut, path: lockPath(scope) + "/" + level, body: body})
	if err != nil {
		return nil, err
	}
	var out Lock
	if err := decode(resp, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) DeleteLock(ctx context.Context, scope, level string) error {
	_, err := c.do(ctx, request{method: http.MethodDelete, path: lockPath(scope) + "/" + level})
	return err
}
