package tests

import (
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"testing"
	"time"

	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
	"github.com/hashicorp/terraform-plugin-testing/terraform"
)

const bucketID = "/resourceGroups/stream/providers/Deniz.Storage/buckets/media"

const bucketConfig = `
resource "deniz_bucket" "b" {
  group  = "stream"
  name   = "media"
  bucket = "stream-media"
}
`

// failPuts answers the first n PUTs of bucketID with status; n < 0 means all.
func failPuts(f *fakeAPI, n, status int, code, message, retryAfter string) {
	f.set(func() {
		f.intercept = func(r recorded, attempt int) *canned {
			if r.Method != http.MethodPut || r.Path != f.prefix+platformPrefix+bucketID {
				return nil
			}
			if n >= 0 && attempt > n {
				return nil
			}
			c := &canned{Status: status, Body: map[string]any{"error": map[string]any{
				"code": code, "message": message,
				"details": []any{map[string]any{"code": "DETAIL", "message": "detail text"}},
			}}}
			if retryAfter != "" {
				c.Header = map[string]string{"Retry-After": retryAfter}
			}
			return c
		}
	})
}

func TestRetries429ThenSucceeds(t *testing.T) {
	f := newFake(t)
	failPuts(f, 2, http.StatusTooManyRequests, "RATE_LIMITED", "slow down", "0")
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, bucketConfig),
			Check: func(*terraform.State) error {
				if n := len(f.Matching(http.MethodPut, bucketID)); n != 3 {
					return fmt.Errorf("want 3 PUT attempts (two 429s, one success), got %d", n)
				}
				return nil
			},
		}},
	})
}

func TestRetries503ThenSucceeds(t *testing.T) {
	f := newFake(t)
	failPuts(f, 1, http.StatusServiceUnavailable, "UNAVAILABLE", "try later", "0")
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, bucketConfig),
			Check: func(*terraform.State) error {
				if n := len(f.Matching(http.MethodPut, bucketID)); n != 2 {
					return fmt.Errorf("want 2 PUT attempts, got %d", n)
				}
				return nil
			},
		}},
	})
}

func TestRetriesStopAfterFiveAttempts(t *testing.T) {
	f := newFake(t)
	failPuts(f, -1, http.StatusServiceUnavailable, "UNAVAILABLE", "still down", "0")
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config:      cfg(f, bucketConfig),
			ExpectError: regexp.MustCompile(`503`),
		}},
		CheckDestroy: func(*terraform.State) error {
			if n := len(f.Matching(http.MethodPut, bucketID)); n != 5 {
				return fmt.Errorf("want exactly 5 PUT attempts, got %d", n)
			}
			return nil
		},
	})
}

func TestRetryAfterIsHonoured(t *testing.T) {
	f := newFake(t)
	failPuts(f, 1, http.StatusTooManyRequests, "RATE_LIMITED", "slow down", "2")
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, bucketConfig),
			Check: func(*terraform.State) error {
				puts := f.Matching(http.MethodPut, bucketID)
				if len(puts) != 2 {
					return fmt.Errorf("want 2 PUT attempts, got %d", len(puts))
				}
				if gap := puts[1].At.Sub(puts[0].At); gap < 1900*time.Millisecond {
					return fmt.Errorf("retried after %v despite Retry-After: 2", gap)
				}
				return nil
			},
		}},
	})
}

func TestNonRetryableStatusesFailImmediately(t *testing.T) {
	cases := []struct {
		status        int
		code, message string
	}{
		{http.StatusBadRequest, "INVALID_PROPERTIES", "bucket must be lowercase"},
		{http.StatusForbidden, "FORBIDDEN", "not a superuser"},
		{http.StatusConflict, "LOCKED", "a ReadOnly lock blocks writes"},
		{http.StatusPreconditionFailed, "PRECONDITION_FAILED", "etag moved on"},
		{http.StatusInternalServerError, "INTERNAL", "boom in the registry"},
		{http.StatusBadGateway, "BAD_GATEWAY", "upstream hiccup"},
		{http.StatusGatewayTimeout, "GATEWAY_TIMEOUT", "upstream slow"},
	}
	for _, tc := range cases {
		t.Run(strconv.Itoa(tc.status), func(t *testing.T) {
			f := newFake(t)
			failPuts(f, -1, tc.status, tc.code, tc.message, "0")
			run(t, resource.TestCase{
				Steps: []resource.TestStep{{
					Config: cfg(f, bucketConfig),
					ExpectError: regexp.MustCompile(fmt.Sprintf(`(?s)(%d.*%s|%s.*%d)`,
						tc.status, tc.code, tc.code, tc.status)),
				}},
				CheckDestroy: func(*terraform.State) error {
					if n := len(f.Matching(http.MethodPut, bucketID)); n != 1 {
						return fmt.Errorf("want exactly one PUT attempt, got %d", n)
					}
					return nil
				},
			})
		})
	}
}

func TestErrorCarriesTheApiMessage(t *testing.T) {
	f := newFake(t)
	failPuts(f, -1, http.StatusBadRequest, "INVALID_PROPERTIES", "bucket must be lowercase", "")
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config:      cfg(f, bucketConfig),
			ExpectError: regexp.MustCompile(phrase("bucket must be lowercase")),
		}},
	})
}

func TestAsyncCreatePollsTheOperation(t *testing.T) {
	f := newFake(t)
	f.asyncFor = func(method, typ string) bool { return method == http.MethodPut }
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
resource "deniz_postgres_database" "db" {
  group = "stream"
  name  = "main-db"
}
`),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr("deniz_postgres_database.db", "provisioning_state", "Succeeded"),
				resource.TestCheckResourceAttr("deniz_postgres_database.db", "database", "proj_stream_main_db"),
				func(*terraform.State) error {
					polls := 0
					for _, r := range f.Requests() {
						if r.Method == http.MethodGet && len(r.Path) > len(platformPrefix+"/operations/") &&
							r.Path[:len(platformPrefix+"/operations/")] == platformPrefix+"/operations/" {
							polls++
						}
					}
					if polls < 2 {
						return fmt.Errorf("want the operation polled to completion (2 polls), got %d", polls)
					}
					return nil
				},
			),
		}},
	})
}

func TestAsyncFailureReportsTheOperationError(t *testing.T) {
	f := newFake(t)
	f.asyncFor = func(method, typ string) bool { return method == http.MethodPut }
	f.asyncFail = &errBody{Code: "PROVISION_FAILED", Message: "disk full on pi-cloud"}
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
resource "deniz_postgres_database" "db" {
  group = "stream"
  name  = "main-db"
}
`),
			ExpectError: regexp.MustCompile(`(?s)(PROVISION_FAILED.*` + phrase("disk full on pi-cloud") + `|` + phrase("disk full on pi-cloud") + `.*PROVISION_FAILED)`),
		}},
	})
}

func TestAsyncUpdateAndDeletePollTheOperation(t *testing.T) {
	f := newFake(t)
	f.asyncFor = func(method, typ string) bool { return true }
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, siteConfig)},
			{
				Config: cfg(f, `
resource "deniz_site" "web" {
  group        = "stream"
  name         = "stream-web"
  project_slug = "stream"
  repository = {
    owner = "denizlg24"
    name  = "stream"
  }
  health_path = "/up"
  tags        = { env = "prod" }
}
`),
				Check: resource.TestCheckResourceAttr("deniz_site.web", "provisioning_state", "Succeeded"),
			},
		},
		CheckDestroy: func(*terraform.State) error {
			if f.Resource(siteID) != nil {
				return fmt.Errorf("the delete returned before its operation removed the site")
			}
			return nil
		},
	})
}
