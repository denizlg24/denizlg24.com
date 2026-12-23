package tests

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

const platformPrefix = "/platform/v1"

type recorded struct {
	Method string
	Path   string
	Query  url.Values
	Header http.Header
	Body   []byte
	At     time.Time
}

func (r recorded) json(t *testing.T) map[string]any {
	t.Helper()
	var out map[string]any
	if len(r.Body) == 0 {
		return map[string]any{}
	}
	if err := json.Unmarshal(r.Body, &out); err != nil {
		t.Fatalf("%s %s body is not a JSON object: %v (%s)", r.Method, r.Path, err, r.Body)
	}
	return out
}

type canned struct {
	Status int
	Header map[string]string
	Body   any
}

type fakeOp struct {
	id       string
	target   string
	group    string
	action   string
	polls    int
	fail     *errBody
	apply    func()
	canceled bool
}

type errBody struct {
	Code    string
	Message string
}

// fakeAPI is an in-memory stand-in for /platform/v1 and the token endpoint,
// written from the wire contract in packages/schemas/src/platform.
type fakeAPI struct {
	t      *testing.T
	srv    *httptest.Server
	prefix string

	mu        sync.Mutex
	requests  []recorded
	groups    map[string]map[string]any
	resources map[string]map[string]any
	revisions map[string]int
	locks     map[string]map[string]any
	ops       map[string]*fakeOp
	secrets   map[string][]string
	seq       int

	staticToken  string
	clientID     string
	clientSecret string
	tokenTTL     int
	issued       map[string]bool

	// asyncFor makes a write answer 202 with an Operation-Location.
	asyncFor func(method, typ string) bool
	// asyncFail makes every asynchronous operation end Failed with this error.
	asyncFail *errBody
	// intercept answers a request before the fake's own routing when it
	// returns non-nil.
	intercept func(r recorded, attempt int) *canned
	// deleteNotFound answers every resource DELETE with 404.
	deleteNotFound bool
	// normalizeTimes stores secret timestamps the way a JavaScript API
	// serialises a Date: UTC with milliseconds.
	normalizeTimes bool
}

const testToken = "static-test-token"

func newFake(t *testing.T) *fakeAPI {
	return newFakeWithPrefix(t, "")
}

func newFakeWithPrefix(t *testing.T, prefix string) *fakeAPI {
	t.Helper()
	f := &fakeAPI{
		t:            t,
		prefix:       prefix,
		groups:       map[string]map[string]any{},
		resources:    map[string]map[string]any{},
		revisions:    map[string]int{},
		locks:        map[string]map[string]any{},
		ops:          map[string]*fakeOp{},
		secrets:      map[string][]string{},
		staticToken:  testToken,
		clientID:     "svc-client",
		clientSecret: "svc-secret",
		tokenTTL:     3600,
		issued:       map[string]bool{},
	}
	f.srv = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeAPI) URL() string { return f.srv.URL + f.prefix }

func (f *fakeAPI) nextID() string {
	f.seq++
	return fmt.Sprintf("%08x-0000-4000-8000-%012x", f.seq, f.seq)
}

func etagOf(rev int) string { return fmt.Sprintf(`W/"%d"`, rev) }

func systemData() map[string]any {
	return map[string]any{
		"createdAt":      "2026-11-01T00:00:00.000Z",
		"createdBy":      "terraform",
		"lastModifiedAt": "2026-11-01T00:00:00.000Z",
		"lastModifiedBy": "terraform",
	}
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if body != nil {
		_ = json.NewEncoder(w).Encode(body)
	}
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"error": map[string]any{"code": code, "message": message}})
}

// Requests returns a copy of every request seen so far.
func (f *fakeAPI) Requests() []recorded {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]recorded, len(f.requests))
	copy(out, f.requests)
	return out
}

func (f *fakeAPI) reset() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.requests = nil
}

// Matching returns the requests with this method whose path, relative to
// <api_url>/platform/v1, equals path.
func (f *fakeAPI) Matching(method, path string) []recorded {
	var out []recorded
	for _, r := range f.Requests() {
		if r.Method == method && r.Path == f.prefix+platformPrefix+path {
			out = append(out, r)
		}
	}
	return out
}

func (f *fakeAPI) Writes() []recorded {
	var out []recorded
	for _, r := range f.Requests() {
		if r.Method == http.MethodGet || !strings.HasPrefix(r.Path, f.prefix+platformPrefix) {
			continue
		}
		out = append(out, r)
	}
	return out
}

func (f *fakeAPI) TokenRequests() []recorded {
	var out []recorded
	for _, r := range f.Requests() {
		if r.Path == f.prefix+"/api/auth/oauth2/token" {
			out = append(out, r)
		}
	}
	return out
}

func (f *fakeAPI) PlatformRequests() []recorded {
	var out []recorded
	for _, r := range f.Requests() {
		if strings.HasPrefix(r.Path, f.prefix+platformPrefix) {
			out = append(out, r)
		}
	}
	return out
}

func (f *fakeAPI) Resource(id string) map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.resources[id]
}

func (f *fakeAPI) Etag(id string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return etagOf(f.revisions[id])
}

func (f *fakeAPI) SecretVersions(id string) []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.secrets[id]...)
}

func (f *fakeAPI) Remove(id string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.resources, id)
	delete(f.groups, strings.TrimPrefix(id, "/resourceGroups/"))
}

func (f *fakeAPI) set(fn func()) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fn()
}

// SeedGroup stores a group as if it already existed.
func (f *fakeAPI) SeedGroup(name string, tags map[string]any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	id := "/resourceGroups/" + name
	f.revisions[id] = 3
	f.groups[name] = map[string]any{
		"id":                id,
		"name":              name,
		"location":          "forge",
		"tags":              tags,
		"provisioningState": "Succeeded",
		"etag":              etagOf(3),
		"managedBy":         nil,
		"systemData":        systemData(),
	}
}

// Seed stores a resource envelope as if it already existed.
func (f *fakeAPI) Seed(id string, tags map[string]any, properties map[string]any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	group, typ, names := parseID(id)
	if typ == "" {
		f.t.Fatalf("bad seed id %s", id)
	}
	f.revisions[id] = 7
	if tags == nil {
		tags = map[string]any{}
	}
	f.resources[id] = map[string]any{
		"id":                id,
		"type":              typ,
		"name":              names[len(names)-1],
		"group":             group,
		"tags":              tags,
		"physicalName":      "phys-" + names[len(names)-1],
		"properties":        properties,
		"provisioningState": "Succeeded",
		"provisioningError": nil,
		"etag":              etagOf(7),
		"managedBy":         nil,
		"systemData":        systemData(),
	}
	if typ == "Deniz.KeyVault/vaults/secrets" {
		f.secrets[id] = []string{"seeded"}
	}
}

func (f *fakeAPI) SeedLock(scope, level, notes string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var n any
	if notes != "" {
		n = notes
	}
	f.locks[scope+"/locks/"+level] = map[string]any{
		"id":         f.nextID(),
		"scope":      scope,
		"level":      level,
		"notes":      n,
		"systemData": systemData(),
	}
}

// parseID splits a resource id into group, type and names.
func parseID(id string) (string, string, []string) {
	parts := strings.Split(id, "/")
	if len(parts) < 7 || parts[1] != "resourceGroups" || parts[3] != "providers" {
		return "", "", nil
	}
	rest := parts[5:]
	if len(rest)%2 != 0 {
		return "", "", nil
	}
	typ := parts[4]
	var names []string
	for i := 0; i < len(rest); i += 2 {
		typ += "/" + rest[i]
		names = append(names, rest[i+1])
	}
	return parts[2], typ, names
}

func (f *fakeAPI) serve(w http.ResponseWriter, req *http.Request) {
	body, _ := io.ReadAll(req.Body)
	rec := recorded{
		Method: req.Method,
		Path:   req.URL.Path,
		Query:  req.URL.Query(),
		Header: req.Header.Clone(),
		Body:   body,
		At:     time.Now(),
	}
	f.mu.Lock()
	f.requests = append(f.requests, rec)
	attempt := 0
	for _, r := range f.requests {
		if r.Method == rec.Method && r.Path == rec.Path {
			attempt++
		}
	}
	intercept := f.intercept
	f.mu.Unlock()

	if intercept != nil {
		if c := intercept(rec, attempt); c != nil {
			for k, v := range c.Header {
				w.Header().Set(k, v)
			}
			writeJSON(w, c.Status, c.Body)
			return
		}
	}

	if req.URL.Path == f.prefix+"/api/auth/oauth2/token" {
		f.serveToken(w, req, body)
		return
	}
	if !strings.HasPrefix(req.URL.Path, f.prefix+platformPrefix+"/") {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "no such route "+req.URL.Path)
		return
	}
	if !f.authorized(req.Header.Get("Authorization")) {
		writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "bad bearer")
		return
	}
	path := strings.TrimPrefix(req.URL.Path, f.prefix+platformPrefix)

	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case strings.HasPrefix(path, "/operations/"):
		f.serveOperation(w, strings.TrimPrefix(path, "/operations/"))
	case strings.HasSuffix(path, "/locks") && req.Method == http.MethodGet:
		f.serveLockList(w, strings.TrimSuffix(path, "/locks"))
	case strings.Contains(path, "/locks/"):
		idx := strings.LastIndex(path, "/locks/")
		f.serveLock(w, req.Method, path[:idx], path[idx+len("/locks/"):], body)
	case len(strings.Split(path, "/")) == 3 && strings.HasPrefix(path, "/resourceGroups/"):
		f.serveGroup(w, req, strings.TrimPrefix(path, "/resourceGroups/"), body)
	default:
		f.serveResource(w, req, path, body)
	}
}

func (f *fakeAPI) authorized(header string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	token, ok := strings.CutPrefix(header, "Bearer ")
	if !ok {
		return false
	}
	return token == f.staticToken || f.issued[token]
}

func (f *fakeAPI) serveToken(w http.ResponseWriter, req *http.Request, body []byte) {
	if req.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "invalid_request"})
		return
	}
	user, pass, ok := req.BasicAuth()
	form, err := url.ParseQuery(string(body))
	if err != nil || !ok || user != f.clientID || pass != f.clientSecret ||
		form.Get("grant_type") != "client_credentials" {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "invalid_client"})
		return
	}
	f.mu.Lock()
	f.seq++
	token := fmt.Sprintf("issued-%d", f.seq)
	f.issued[token] = true
	ttl := f.tokenTTL
	f.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{
		"access_token": token,
		"token_type":   "Bearer",
		"expires_in":   ttl,
		"scope":        "superuser",
	})
}

func (f *fakeAPI) serveOperation(w http.ResponseWriter, id string) {
	op, ok := f.ops[id]
	if !ok {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "no operation "+id)
		return
	}
	op.polls++
	status := "Running"
	var opErr any
	var ended any
	if op.polls >= 2 {
		ended = "2026-11-01T00:00:05.000Z"
		switch {
		case op.fail != nil:
			status = "Failed"
			opErr = map[string]any{"code": op.fail.Code, "message": op.fail.Message}
		case op.canceled:
			status = "Canceled"
		default:
			status = "Succeeded"
		}
		if op.apply != nil && op.fail == nil {
			op.apply()
			op.apply = nil
		}
	} else {
		w.Header().Set("Retry-After", "0")
	}
	var group any
	if op.group != "" {
		group = op.group
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"id":        op.id,
		"status":    status,
		"action":    op.action,
		"target":    op.target,
		"group":     group,
		"caller":    "terraform",
		"startedAt": "2026-11-01T00:00:00.000Z",
		"endedAt":   ended,
		"error":     opErr,
	})
}

func (f *fakeAPI) accept(w http.ResponseWriter, target, group, action string, resource map[string]any, apply func()) {
	op := &fakeOp{id: f.nextID(), target: target, group: group, action: action, apply: apply, fail: f.asyncFail}
	f.ops[op.id] = op
	w.Header().Set("Operation-Location", platformPrefix+"/operations/"+op.id)
	w.Header().Set("Retry-After", "0")
	if resource != nil {
		w.Header().Set("ETag", resource["etag"].(string))
	}
	var res any
	if resource != nil {
		res = resource
	}
	writeJSON(w, http.StatusAccepted, map[string]any{
		"operation": map[string]any{
			"id": op.id, "status": "Accepted", "action": action, "target": target,
			"group": group, "caller": "terraform", "startedAt": "2026-11-01T00:00:00.000Z",
			"endedAt": nil, "error": nil,
		},
		"resource": res,
	})
}

func (f *fakeAPI) serveLockList(w http.ResponseWriter, scope string) {
	value := []any{}
	for key, lock := range f.locks {
		if strings.HasPrefix(key, scope+"/locks/") && !strings.Contains(strings.TrimPrefix(key, scope+"/locks/"), "/") {
			value = append(value, lock)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"value": value})
}

func (f *fakeAPI) serveLock(w http.ResponseWriter, method, scope, level string, body []byte) {
	key := scope + "/locks/" + level
	if level != "CanNotDelete" && level != "ReadOnly" {
		writeError(w, http.StatusBadRequest, "INVALID_LOCK_LEVEL", "bad level "+level)
		return
	}
	switch method {
	case http.MethodPut:
		var in map[string]any
		if len(body) > 0 {
			_ = json.Unmarshal(body, &in)
		}
		notes := in["notes"]
		if existing, ok := f.locks[key]; ok {
			existing["notes"] = notes
			writeJSON(w, http.StatusOK, existing)
			return
		}
		lock := map[string]any{"id": f.nextID(), "scope": scope, "level": level, "notes": notes, "systemData": systemData()}
		f.locks[key] = lock
		writeJSON(w, http.StatusCreated, lock)
	case http.MethodDelete:
		if _, ok := f.locks[key]; !ok {
			writeError(w, http.StatusNotFound, "NOT_FOUND", "no lock")
			return
		}
		delete(f.locks, key)
		w.WriteHeader(http.StatusNoContent)
	default:
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", method)
	}
}

func (f *fakeAPI) checkIfMatch(w http.ResponseWriter, req *http.Request, id string) bool {
	ifMatch := req.Header.Get("If-Match")
	if ifMatch != "" && ifMatch != "*" && ifMatch != etagOf(f.revisions[id]) {
		writeError(w, http.StatusPreconditionFailed, "PRECONDITION_FAILED", "etag mismatch")
		return false
	}
	return true
}

func (f *fakeAPI) serveGroup(w http.ResponseWriter, req *http.Request, name string, body []byte) {
	id := "/resourceGroups/" + name
	existing, exists := f.groups[name]
	var in map[string]any
	if len(body) > 0 {
		if err := json.Unmarshal(body, &in); err != nil {
			writeError(w, http.StatusBadRequest, "INVALID_BODY", "not json")
			return
		}
	}
	switch req.Method {
	case http.MethodGet:
		if !exists {
			writeError(w, http.StatusNotFound, "GROUP_NOT_FOUND", "no group "+name)
			return
		}
		w.Header().Set("ETag", existing["etag"].(string))
		writeJSON(w, http.StatusOK, existing)
	case http.MethodPut:
		if exists && req.Header.Get("If-None-Match") == "*" {
			writeError(w, http.StatusConflict, "RESOURCE_EXISTS", "group "+name+" exists")
			return
		}
		if exists && !f.checkIfMatch(w, req, id) {
			return
		}
		tags := map[string]any{}
		if t, ok := in["tags"].(map[string]any); ok {
			tags = t
		}
		f.revisions[id]++
		status := http.StatusOK
		if !exists {
			status = http.StatusCreated
			existing = map[string]any{
				"id": id, "name": name, "location": "forge", "provisioningState": "Succeeded",
				"managedBy": nil, "systemData": systemData(),
			}
			f.groups[name] = existing
		}
		existing["tags"] = tags
		existing["etag"] = etagOf(f.revisions[id])
		w.Header().Set("ETag", existing["etag"].(string))
		writeJSON(w, status, existing)
	case http.MethodPatch:
		if !exists {
			writeError(w, http.StatusNotFound, "GROUP_NOT_FOUND", "no group "+name)
			return
		}
		if !f.checkIfMatch(w, req, id) {
			return
		}
		if t, ok := in["tags"].(map[string]any); ok {
			existing["tags"] = t
		}
		f.revisions[id]++
		existing["etag"] = etagOf(f.revisions[id])
		w.Header().Set("ETag", existing["etag"].(string))
		writeJSON(w, http.StatusOK, existing)
	case http.MethodDelete:
		if !exists || f.deleteNotFound {
			writeError(w, http.StatusNotFound, "GROUP_NOT_FOUND", "no group "+name)
			return
		}
		if !f.checkIfMatch(w, req, id) {
			return
		}
		delete(f.groups, name)
		w.WriteHeader(http.StatusNoContent)
	}
}

func defaultProperties(typ, group string, names []string) map[string]any {
	name := names[len(names)-1]
	switch typ {
	case "Deniz.Web/sites":
		return map[string]any{
			"rootDirectory": nil, "framework": nil, "builder": "auto", "runtime": nil,
			"runtimeVersion": nil, "healthPath": "/", "healthTimeoutMs": 90000, "memoryReservationMb": 256,
			"memoryLimitMb": nil, "cpuLimit": 10, "autoDeploy": true, "previewDeploys": true,
			"productionTrigger": "push", "pausedAt": nil,
		}
	case "Deniz.Web/sites/settings":
		return map[string]any{"values": map[string]any{}}
	case "Deniz.Web/sites/domains":
		return map[string]any{
			"hostname": name, "mode": "zone_record", "origin": "manual", "isPrimary": false,
			"redirectTo": nil, "status": "pending",
		}
	case "Deniz.Data/postgresDatabases", "Deniz.Data/mongoDatabases":
		return map[string]any{
			"server": "shared", "placement": "platform",
			"database": "proj_" + group + "_" + strings.ReplaceAll(name, "-", "_"),
			"username": "u_" + strings.ReplaceAll(name, "-", "_"),
		}
	case "Deniz.Data/redisCaches":
		return map[string]any{
			"server": "shared", "placement": "platform",
			"keyPrefix": group + ":" + name + ":", "username": "r_" + name,
		}
	case "Deniz.Storage/buckets":
		return map[string]any{"bucket": group + "-" + name}
	case "Deniz.Search/meiliIndexes":
		return map[string]any{"indexPrefix": group + "_", "keyUid": "key-" + name}
	case "Deniz.KeyVault/vaults":
		return map[string]any{"softDeleteRetentionDays": 14, "purgeProtection": false}
	}
	return map[string]any{}
}

func (f *fakeAPI) serveResource(w http.ResponseWriter, req *http.Request, id string, body []byte) {
	group, typ, names := parseID(id)
	if typ == "" {
		writeError(w, http.StatusBadRequest, "INVALID_RESOURCE_ID", "Not a resource path: "+id)
		return
	}
	var in map[string]any
	if len(body) > 0 {
		if err := json.Unmarshal(body, &in); err != nil {
			writeError(w, http.StatusBadRequest, "INVALID_BODY", "The body is not valid JSON")
			return
		}
	}
	existing, exists := f.resources[id]
	if typ == "Deniz.KeyVault/vaults/secrets" && (req.Method == http.MethodPut || req.Method == http.MethodPatch) {
		f.serveSecretWrite(w, req, id, group, names, existing, exists, in)
		return
	}
	async := f.asyncFor != nil && f.asyncFor(req.Method, typ)
	switch req.Method {
	case http.MethodGet:
		if !exists {
			writeError(w, http.StatusNotFound, "RESOURCE_NOT_FOUND", "no resource "+id)
			return
		}
		w.Header().Set("ETag", existing["etag"].(string))
		writeJSON(w, http.StatusOK, existing)
	case http.MethodPut:
		if exists && req.Header.Get("If-None-Match") == "*" {
			writeError(w, http.StatusConflict, "RESOURCE_EXISTS", "resource "+id+" exists")
			return
		}
		if exists && !f.checkIfMatch(w, req, id) {
			return
		}
		props, _ := in["properties"].(map[string]any)
		status := http.StatusOK
		if !exists {
			status = http.StatusCreated
			base := defaultProperties(typ, group, names)
			if typ == "Deniz.Web/sites" {
				if repo, ok := props["repository"].(map[string]any); ok {
					merged := map[string]any{"productionBranch": "main"}
					for k, v := range repo {
						merged[k] = v
					}
					props["repository"] = merged
				}
			}
			existing = map[string]any{
				"id": id, "type": typ, "name": names[len(names)-1], "group": group,
				"tags": map[string]any{}, "physicalName": "phys-" + names[len(names)-1],
				"properties": base, "provisioningState": "Succeeded", "provisioningError": nil,
				"managedBy": nil, "systemData": systemData(),
			}
			f.resources[id] = existing
		}
		f.merge(id, existing, in)
		if async {
			if !exists {
				existing["provisioningState"] = "Creating"
			} else {
				existing["provisioningState"] = "Updating"
			}
			f.accept(w, id, group, "put", existing, func() { existing["provisioningState"] = "Succeeded" })
			if f.asyncFail != nil {
				existing["provisioningState"] = "Failed"
			}
			return
		}
		w.Header().Set("ETag", existing["etag"].(string))
		writeJSON(w, status, existing)
	case http.MethodPatch:
		if !exists {
			writeError(w, http.StatusNotFound, "RESOURCE_NOT_FOUND", "no resource "+id)
			return
		}
		if !f.checkIfMatch(w, req, id) {
			return
		}
		f.merge(id, existing, in)
		if async {
			existing["provisioningState"] = "Updating"
			f.accept(w, id, group, "patch", existing, func() { existing["provisioningState"] = "Succeeded" })
			return
		}
		w.Header().Set("ETag", existing["etag"].(string))
		writeJSON(w, http.StatusOK, existing)
	case http.MethodDelete:
		if !exists || f.deleteNotFound {
			writeError(w, http.StatusNotFound, "RESOURCE_NOT_FOUND", "no resource "+id)
			return
		}
		if !f.checkIfMatch(w, req, id) {
			return
		}
		if async {
			existing["provisioningState"] = "Deleting"
			f.accept(w, id, group, "delete", nil, func() { delete(f.resources, id) })
			return
		}
		delete(f.resources, id)
		w.WriteHeader(http.StatusNoContent)
	}
}

// merge applies a PUT/PATCH body: tags replace when sent, properties
// shallow-merge over the current ones.
func (f *fakeAPI) merge(id string, existing, in map[string]any) {
	if t, ok := in["tags"].(map[string]any); ok {
		existing["tags"] = t
	}
	if props, ok := in["properties"].(map[string]any); ok {
		current := existing["properties"].(map[string]any)
		for k, v := range props {
			current[k] = v
		}
	}
	f.revisions[id]++
	existing["etag"] = etagOf(f.revisions[id])
}

func (f *fakeAPI) serveSecretWrite(w http.ResponseWriter, req *http.Request, id, group string, names []string, existing map[string]any, exists bool, in map[string]any) {
	metadata := []string{"contentType", "notBefore", "expiresAt", "enabled"}
	switch req.Method {
	case http.MethodPut:
		value, ok := in["value"].(string)
		if !ok || value == "" {
			writeError(w, http.StatusBadRequest, "INVALID_BODY", "A secret value is required")
			return
		}
		status := http.StatusOK
		if !exists {
			status = http.StatusCreated
			existing = map[string]any{
				"id": id, "type": "Deniz.KeyVault/vaults/secrets", "name": names[len(names)-1], "group": group,
				"tags": map[string]any{}, "physicalName": nil,
				"properties": map[string]any{
					"contentType": nil, "enabled": true, "notBefore": nil, "expiresAt": nil, "currentVersion": nil,
				},
				"provisioningState": "Succeeded", "provisioningError": nil, "managedBy": nil, "systemData": systemData(),
			}
			f.resources[id] = existing
		}
		f.secrets[id] = append(f.secrets[id], value)
		props := existing["properties"].(map[string]any)
		props["currentVersion"] = len(f.secrets[id])
		for _, k := range metadata {
			if v, present := in[k]; present {
				props[k] = f.normalizeTime(k, v)
			}
		}
		if v, present := in["managedBy"]; present {
			existing["managedBy"] = v
		}
		if t, ok := in["tags"].(map[string]any); ok {
			existing["tags"] = t
		}
		f.revisions[id]++
		existing["etag"] = etagOf(f.revisions[id])
		w.Header().Set("ETag", existing["etag"].(string))
		writeJSON(w, status, existing)
	case http.MethodPatch:
		if !exists {
			writeError(w, http.StatusNotFound, "RESOURCE_NOT_FOUND", "no secret "+id)
			return
		}
		if _, hasValue := in["value"]; hasValue {
			writeError(w, http.StatusBadRequest, "INVALID_BODY", "value is not accepted on PATCH")
			return
		}
		if len(in) == 0 {
			writeError(w, http.StatusBadRequest, "INVALID_BODY", "Nothing to update")
			return
		}
		props := existing["properties"].(map[string]any)
		for _, k := range metadata {
			if v, present := in[k]; present {
				props[k] = f.normalizeTime(k, v)
			}
		}
		if v, present := in["managedBy"]; present {
			existing["managedBy"] = v
		}
		if t, ok := in["tags"].(map[string]any); ok {
			existing["tags"] = t
		}
		f.revisions[id]++
		existing["etag"] = etagOf(f.revisions[id])
		w.Header().Set("ETag", existing["etag"].(string))
		writeJSON(w, http.StatusOK, existing)
	}
}

func basicAuth(user, pass string) string {
	return "Basic " + base64.StdEncoding.EncodeToString([]byte(user+":"+pass))
}

func (f *fakeAPI) normalizeTime(key string, v any) any {
	text, ok := v.(string)
	if !f.normalizeTimes || !ok || (key != "notBefore" && key != "expiresAt") {
		return v
	}
	parsed, err := time.Parse(time.RFC3339Nano, text)
	if err != nil {
		return v
	}
	return parsed.UTC().Format("2006-01-02T15:04:05.000Z")
}
