package tests

import (
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"testing"
)

const (
	envAddr = "deniz_site_environment.dev"
	envID   = siteID + "/environments/dev"
)

// siteEnvironment is siteEnvironmentSchema in packages/schemas/src/platform/writes.ts.
type siteEnvironment struct {
	Name                string `json:"name"`
	Hostname            string `json:"hostname"`
	URL                 string `json:"url"`
	Isolated            bool   `json:"isolated"`
	MemoryReservationMb *int   `json:"memoryReservationMb"`
	MemoryLimitMb       *int   `json:"memoryLimitMb"`
	Paused              bool   `json:"paused"`
}

// envFake adds the environment route to a fakeAPI.
type envFake struct {
	*fakeAPI
	emu   sync.Mutex
	items map[string]*siteEnvironment
	// deleteMissing answers every DELETE with 404.
	deleteMissing bool
}

var envRoute = regexp.MustCompile(`^/resourceGroups/[^/]+/providers/Deniz\.Web/sites/[^/]+/environments/([^/]+)$`)

func newEnvFake(t *testing.T) *envFake {
	t.Helper()
	e := &envFake{fakeAPI: newFake(t), items: map[string]*siteEnvironment{}}
	e.set(func() { e.intercept = e.route })
	return e
}

func hostOf(path string) string {
	parts := strings.Split(path, "/")
	return fmt.Sprintf("%s-%s-x1y2z3.denizlg24.com", parts[6], parts[8])
}

func newSiteEnvironment(path string) *siteEnvironment {
	host := hostOf(path)
	return &siteEnvironment{Name: path[strings.LastIndex(path, "/")+1:], Hostname: host, URL: "https://" + host, Isolated: true}
}

func (e *envFake) route(r recorded, _ int) *canned {
	path, ok := strings.CutPrefix(r.Path, platformPrefix)
	if !ok || !envRoute.MatchString(path) {
		return nil
	}
	if !e.authorized(r.Header.Get("Authorization")) {
		return apiError(http.StatusUnauthorized, "UNAUTHENTICATED", "bad bearer")
	}
	e.emu.Lock()
	defer e.emu.Unlock()
	item, exists := e.items[path]
	missing := apiError(http.StatusNotFound, "ENVIRONMENT_NOT_FOUND", "no environment "+path)
	switch r.Method {
	case http.MethodGet:
		if !exists {
			return missing
		}
	case http.MethodPut:
		if !exists {
			item = newSiteEnvironment(path)
			e.items[path] = item
		}
		body := r.json(e.t)
		item.MemoryReservationMb = memoryIn(body, "memoryReservationMb")
		item.MemoryLimitMb = memoryIn(body, "memoryLimitMb")
	case http.MethodDelete:
		if !exists || e.deleteMissing {
			return missing
		}
		delete(e.items, path)
	default:
		return apiError(http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", r.Method)
	}
	return &canned{Status: http.StatusOK, Body: *item}
}

func memoryIn(body map[string]any, name string) *int {
	if value, ok := body[name].(float64); ok {
		return ptr(int(value))
	}
	return nil
}

func (e *envFake) edit(fn func()) {
	e.emu.Lock()
	defer e.emu.Unlock()
	fn()
}

func (e *envFake) seed(path string, change func(*siteEnvironment)) {
	e.edit(func() {
		item := newSiteEnvironment(path)
		change(item)
		e.items[path] = item
	})
}

func (e *envFake) has(path string) bool {
	e.emu.Lock()
	defer e.emu.Unlock()
	_, ok := e.items[path]
	return ok
}
