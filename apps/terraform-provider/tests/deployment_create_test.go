package tests

import (
	"context"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/hashicorp/terraform-plugin-go/tfprotov6"
	"github.com/hashicorp/terraform-plugin-go/tftypes"
)

var (
	stillRunning = regexp.MustCompile(`(?i)still\s+(be\s+)?running`)
	saysTimeout  = regexp.MustCompile(`(?i)tim(ed|e)[ -]?out`)
	saysCancel   = regexp.MustCompile(`(?i)cancel`)
	timedOut     = regexp.MustCompile(`(?i)timed[ -]?out`)
)

func deploySetup(t *testing.T) (*deployFake, *driver) {
	t.Helper()
	t.Parallel()
	f := newDeployFake(t)
	return f, newDriver(t, f.URL())
}

func TestDeploymentPostsTheCommitAndWaitsUntilItIsReady(t *testing.T) {
	f, d := deploySetup(t)
	state := d.mustSucceed(d.create(deployOf(commitA)))
	if n := len(f.Posts()); n != 1 {
		t.Fatalf("want one deploy POST, got:\n%s", describe(f.Requests()))
	}
	if body := f.Posts()[0].json(t); !jsonEqual(body, map[string]any{"sha": commitA}) {
		t.Errorf("body = %v, want only the sha", body)
	}
	if n := len(f.Polls(1)); n != 2 {
		t.Errorf("want 2 polls (building, ready), got %d", n)
	}
	d.checkStrings(state, map[string]string{
		"id": deploymentID(1), "status": "ready", "hostname": deployHost,
		"group": "stream", "site": "stream-web", "commit_sha": commitA,
	})
	d.checkBool(state, "reused", false)
	d.checkNull(state, "force", "reuse_live", "triggers")
}

func TestDeploymentSendsTheCommitInLowercaseAndKeepsTheConfiguredSpelling(t *testing.T) {
	f, d := deploySetup(t)
	state := d.mustSucceed(d.create(deployOf(commitAUpper)))
	if body := f.Posts()[0].json(t); !jsonEqual(body, map[string]any{"sha": commitA}) {
		t.Errorf("body = %v, want the lowercase sha", body)
	}
	d.checkStrings(state, map[string]string{"commit_sha": commitAUpper})
	d.checkStrings(d.mustSucceed(d.read(state)), map[string]string{"commit_sha": commitAUpper})
}

func TestDeploymentSendsFlagsOnlyWhenSet(t *testing.T) {
	cases := []struct {
		name             string
		force, reuseLive *bool
		want             map[string]any
	}{
		{"force true", ptr(true), nil, map[string]any{"sha": commitA, "force": true}},
		{"force false", ptr(false), nil, map[string]any{"sha": commitA, "force": false}},
		{"reuse_live true", nil, ptr(true), map[string]any{"sha": commitA, "reuseLive": true}},
		{"reuse_live false", nil, ptr(false), map[string]any{"sha": commitA, "reuseLive": false}},
		{"both", ptr(false), ptr(true), map[string]any{"sha": commitA, "force": false, "reuseLive": true}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f, d := deploySetup(t)
			args := deployOf(commitA)
			args.Force, args.ReuseLive = tc.force, tc.reuseLive
			d.mustSucceed(d.create(args))
			if body := f.Posts()[0].json(t); !jsonEqual(body, tc.want) {
				t.Errorf("body = %v, want %v", body, tc.want)
			}
		})
	}
}

func TestDeploymentRecordsThatItWasReused(t *testing.T) {
	f, d := deploySetup(t)
	f.reused = true
	f.onGet = func(_ int, item *feedItem) *canned { item.settle("ready", nil); return nil }
	d.checkBool(d.mustSucceed(d.create(deployOf(commitA))), "reused", true)
	if n := len(f.Polls(1)); n != 1 {
		t.Errorf("want one poll of an already terminal deployment, got %d", n)
	}
}

func TestDeploymentPostRetries429And503(t *testing.T) {
	for _, status := range []int{http.StatusTooManyRequests, http.StatusServiceUnavailable} {
		t.Run(strconv.Itoa(status)+" then accepted", func(t *testing.T) {
			f, d := deploySetup(t)
			f.onPost = func(n int) *canned {
				if n <= 2 {
					return apiError(status, "BUSY", "come back later")
				}
				return nil
			}
			state := d.mustSucceed(d.create(deployOf(commitA)))
			if n := len(f.Posts()); n != 3 {
				t.Errorf("want 3 POSTs (two refusals, one success), got %d", n)
			}
			d.checkStrings(state, map[string]string{"id": deploymentID(3)})
		})
		t.Run(strconv.Itoa(status)+" forever", func(t *testing.T) {
			f, d := deploySetup(t)
			f.onPost = func(int) *canned { return apiError(status, "BUSY", "come back later") }
			d.mustFail(d.create(deployOf(commitA)), "come back later")
			if n := len(f.Posts()); n < 2 || n > 10 {
				t.Errorf("want a small bounded number of retries, got %d POSTs", n)
			}
		})
	}
}

func TestDeploymentPostErrorsFailWithTheApiMessage(t *testing.T) {
	cases := []struct {
		status        int
		code, message string
	}{
		{http.StatusBadRequest, "GIT_SHA_REQUIRED", "the commit is not on the production branch"},
		{http.StatusForbidden, "FORBIDDEN", "not a superuser"},
		{http.StatusNotFound, "RESOURCE_NOT_FOUND", "no such site"},
		{http.StatusConflict, "TARGET_PAUSED", "the site is paused"},
		{http.StatusInternalServerError, "INTERNAL", "boom in the registry"},
		{http.StatusBadGateway, "GITHUB_ERROR", "GitHub refused the ref"},
		{http.StatusGatewayTimeout, "GATEWAY_TIMEOUT", "upstream slow"},
	}
	for _, tc := range cases {
		t.Run(strconv.Itoa(tc.status), func(t *testing.T) {
			f, d := deploySetup(t)
			f.onPost = func(int) *canned { return apiError(tc.status, tc.code, tc.message) }
			d.mustFail(d.create(deployOf(commitA)), tc.message)
			if n := len(f.Requests()); n != 1 {
				t.Errorf("want one POST and nothing else, got:\n%s", describe(f.Requests()))
			}
		})
	}
}

func TestDeploymentPostWithoutAnAnswerIsNotRepeated(t *testing.T) {
	f, d := deploySetup(t)
	f.onPost = func(int) *canned { dropConnection(); return nil }
	d.mustFail(d.create(deployOf(commitA)))
	if n := len(f.Posts()); n != 1 {
		t.Errorf("want one POST, got %d", n)
	}
}

func TestDeploymentWaitsForTerminalWhateverTheStatusSays(t *testing.T) {
	f, d := deploySetup(t)
	statuses := []string{"ready", "failed", "superseded", "a-future-status"}
	f.onGet = func(n int, item *feedItem) *canned {
		if n <= len(statuses) {
			item.Status = statuses[n-1]
			return nil
		}
		item.settle("ready", nil)
		return nil
	}
	d.checkStrings(d.mustSucceed(d.create(deployOf(commitA))), map[string]string{"status": "ready"})
	if n := len(f.Polls(1)); n != len(statuses)+1 {
		t.Errorf("want %d polls, got %d", len(statuses)+1, n)
	}
}

func TestDeploymentRetryAfterZeroMeansNoWait(t *testing.T) {
	f, d := deploySetup(t)
	f.onGet = func(n int, item *feedItem) *canned {
		if n > 30 {
			item.settle("ready", nil)
		}
		return nil
	}
	started := time.Now()
	d.mustSucceed(d.create(deployOf(commitA)))
	// The default wait of 3s would take 90s.
	if took := time.Since(started); took > 15*time.Second {
		t.Errorf("31 polls with Retry-After: 0 took %v", took)
	}
}

func TestDeploymentPollWaits(t *testing.T) {
	cases := []struct {
		name       string
		status     int
		retryAfter string
		min, max   time.Duration
	}{
		{"Retry-After is followed", http.StatusOK, "1", 950 * time.Millisecond, 2800 * time.Millisecond},
		{"Retry-After is followed on a 429", http.StatusTooManyRequests, "1", 950 * time.Millisecond, 2800 * time.Millisecond},
		{"three seconds without Retry-After", http.StatusOK, "", 2900 * time.Millisecond, 6 * time.Second},
		{"Retry-After is capped at ten seconds", http.StatusOK, "600", 9900 * time.Millisecond, 14 * time.Second},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f, d := deploySetup(t)
			f.onGet = func(n int, item *feedItem) *canned {
				if n > 1 {
					item.settle("ready", nil)
					return nil
				}
				c := &canned{Status: tc.status, Body: *item, Header: map[string]string{}}
				if tc.status != http.StatusOK {
					c = apiError(tc.status, "BUSY", "later")
				}
				delete(c.Header, "Retry-After")
				if tc.retryAfter != "" {
					c.Header["Retry-After"] = tc.retryAfter
				}
				return c
			}
			args := deployOf(commitA)
			args.CreateTimeout = "30s"
			d.mustSucceed(d.create(args))
			polls := f.Polls(1)
			if len(polls) != 2 {
				t.Fatalf("want 2 polls, got %d", len(polls))
			}
			if gap := polls[1].At.Sub(polls[0].At); gap < tc.min || gap > tc.max {
				t.Errorf("polled again after %v, want between %v and %v", gap, tc.min, tc.max)
			}
		})
	}
}

func TestDeploymentPollRetriesRefusalsWithoutACountLimit(t *testing.T) {
	for _, status := range []int{429, 500, 501, 502, 503, 504, 599} {
		t.Run(strconv.Itoa(status), func(t *testing.T) {
			f, d := deploySetup(t)
			f.onGet = func(n int, item *feedItem) *canned {
				if n <= 25 {
					return apiError(status, "HICCUP", "not now")
				}
				item.settle("ready", nil)
				return nil
			}
			d.checkStrings(d.mustSucceed(d.create(deployOf(commitA))), map[string]string{"id": deploymentID(1), "status": "ready"})
			if n := len(f.Posts()); n != 1 {
				t.Errorf("want one POST, got %d", n)
			}
		})
	}
}

func TestDeploymentPollSurvivesDroppedConnections(t *testing.T) {
	f, d := deploySetup(t)
	f.onGet = func(n int, item *feedItem) *canned {
		if n <= 2 {
			dropConnection()
		}
		item.settle("ready", nil)
		return nil
	}
	d.checkStrings(d.mustSucceed(d.create(deployOf(commitA))), map[string]string{"id": deploymentID(1), "status": "ready"})
	if n := len(f.Posts()); n != 1 {
		t.Errorf("want one POST, got %d", n)
	}
}

func TestDeploymentPollStopsOnOtherErrors(t *testing.T) {
	for _, status := range []int{400, 401, 403, 404, 409} {
		t.Run(strconv.Itoa(status), func(t *testing.T) {
			f, d := deploySetup(t)
			f.onGet = func(int, *feedItem) *canned { return apiError(status, "REFUSED", "refused for good") }
			o := d.create(deployOf(commitA))
			d.mustFail(o, deploymentID(1))
			if !stillRunning.MatchString(o.text) {
				t.Errorf("diagnostic does not say it may still be running:\n%s", o.text)
			}
			if n := len(f.Polls(1)); n != 1 {
				t.Errorf("want one poll, got %d", n)
			}
		})
	}
}

func TestDeploymentThatDoesNotBecomeReadyFailsTheApply(t *testing.T) {
	cases := []struct {
		name, status string
		failure      *deployFailure
		readyAt      *string
	}{
		{"failed", "failed", &deployFailure{"health_check_failed", "The new container never became healthy."}, nil},
		{"cancelled", "cancelled", &deployFailure{"cancelled", "The run was stopped by hand."}, nil},
		{"superseded", "superseded", &deployFailure{"superseded", "A newer run took over."}, nil},
		{"superseded after it was ready", "superseded", nil, ptr(readyInstant)},
		{"interrupted", "interrupted", &deployFailure{"agent_lost", "The agent went away mid-run."}, nil},
		{"failed without a reason", "failed", nil, nil},
		{"terminal while building", "building", nil, nil},
		{"unknown terminal status", "a-future-status", nil, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f, d := deploySetup(t)
			f.onGet = func(_ int, item *feedItem) *canned {
				item.settle(tc.status, tc.failure)
				item.ReadyAt = tc.readyAt
				return nil
			}
			want := []string{deploymentID(1), tc.status}
			if tc.failure != nil {
				want = append(want, tc.failure.Code, tc.failure.Message)
			}
			d.mustFail(d.create(deployOf(commitA)), want...)
			if n := len(f.Posts()); n != 1 {
				t.Errorf("want one POST within one apply, got %d", n)
			}
		})
	}
}

// checkStopped requires a wait that ended promptly and stored nothing.
func checkStopped(t *testing.T, d *driver, o outcome, after time.Duration) {
	t.Helper()
	d.mustFail(o, deploymentID(1))
	if !stillRunning.MatchString(o.text) {
		t.Errorf("diagnostic does not say it may still be running:\n%s", o.text)
	}
	if after > 3*time.Second {
		t.Errorf("stopped only after %v", after)
	}
}

func TestDeploymentCreateTimeoutStopsTheWait(t *testing.T) {
	polls := map[string]func(f *deployFake, release <-chan struct{}) func(int, *feedItem) *canned{
		"while polling": func(*deployFake, <-chan struct{}) func(int, *feedItem) *canned {
			return func(int, *feedItem) *canned { time.Sleep(5 * time.Millisecond); return nil }
		},
		"during a long Retry-After": func(*deployFake, <-chan struct{}) func(int, *feedItem) *canned {
			return func(_ int, item *feedItem) *canned {
				return &canned{Status: http.StatusOK, Body: *item, Header: map[string]string{"Retry-After": "10"}}
			}
		},
		"during a request without an answer": func(_ *deployFake, release <-chan struct{}) func(int, *feedItem) *canned {
			return func(int, *feedItem) *canned { <-release; return nil }
		},
		"while the API only errors": func(*deployFake, <-chan struct{}) func(int, *feedItem) *canned {
			return func(int, *feedItem) *canned {
				time.Sleep(5 * time.Millisecond)
				return apiError(http.StatusInternalServerError, "INTERNAL", "boom")
			}
		},
	}
	for name, poll := range polls {
		t.Run(name, func(t *testing.T) {
			f, d := deploySetup(t)
			release := make(chan struct{})
			t.Cleanup(func() { close(release) })
			f.onGet = poll(f, release)
			args := deployOf(commitA)
			args.CreateTimeout = "1s"
			started := time.Now()
			o := d.create(args)
			took := time.Since(started)
			if took < 900*time.Millisecond {
				t.Errorf("gave up after %v, before the 1s timeout", took)
			}
			checkStopped(t, d, o, took-time.Second)
			if !saysTimeout.MatchString(o.text) {
				t.Errorf("diagnostic does not say it timed out:\n%s", o.text)
			}
		})
	}
}

func TestDeploymentCancelStopsTheWait(t *testing.T) {
	cancels := map[string]func(d *driver, cancel context.CancelFunc){
		"cancelled request": func(_ *driver, cancel context.CancelFunc) { cancel() },
		"provider stop, as tofu sends on an interrupt": func(d *driver, _ context.CancelFunc) {
			if _, err := d.server.StopProvider(context.Background(), &tfprotov6.StopProviderRequest{}); err != nil {
				d.t.Error(err)
			}
		},
	}
	for name, stop := range cancels {
		for _, hang := range []bool{false, true} {
			where := " between polls"
			if hang {
				where = " during a poll"
			}
			t.Run(name+where, func(t *testing.T) {
				f, d := deploySetup(t)
				release := make(chan struct{})
				t.Cleanup(func() { close(release) })
				polled := make(chan struct{}, 100)
				f.onGet = func(_ int, item *feedItem) *canned {
					polled <- struct{}{}
					if hang {
						<-release
					}
					return &canned{Status: http.StatusOK, Body: *item, Header: map[string]string{"Retry-After": "10"}}
				}
				ctx, cancel := context.WithCancel(context.Background())
				defer cancel()
				stoppedAt := make(chan time.Time, 1)
				go func() {
					<-polled
					time.Sleep(200 * time.Millisecond)
					stoppedAt <- time.Now()
					stop(d, cancel)
				}()
				o := d.apply(ctx, tftypes.NewValue(d.typ, nil), deployOf(commitA))
				checkStopped(t, d, o, time.Since(<-stoppedAt))
				if !saysCancel.MatchString(o.text) || timedOut.MatchString(o.text) {
					t.Errorf("diagnostic does not say it was a cancel rather than the timeout:\n%s", o.text)
				}
			})
		}
	}
}

func TestDeploymentDiagnosticsNeverContainTheToken(t *testing.T) {
	leak := "refused Authorization: Bearer " + testToken
	refuse := func(status int) *canned { return apiError(status, "REFUSED", leak) }
	// driver checks every diagnostic for the token; these make the API quote it.
	t.Run("deploy refused", func(t *testing.T) {
		f, d := deploySetup(t)
		f.onPost = func(int) *canned { return refuse(http.StatusForbidden) }
		d.mustFail(d.create(deployOf(commitA)))
	})
	t.Run("poll refused", func(t *testing.T) {
		f, d := deploySetup(t)
		f.onGet = func(int, *feedItem) *canned { return refuse(http.StatusForbidden) }
		d.mustFail(d.create(deployOf(commitA)))
	})
	t.Run("last poll error before the timeout", func(t *testing.T) {
		f, d := deploySetup(t)
		f.onGet = func(int, *feedItem) *canned {
			time.Sleep(5 * time.Millisecond)
			return refuse(http.StatusInternalServerError)
		}
		args := deployOf(commitA)
		args.CreateTimeout = "1s"
		d.mustFail(d.create(args))
	})
	t.Run("failure message", func(t *testing.T) {
		f, d := deploySetup(t)
		f.onGet = func(_ int, item *feedItem) *canned {
			item.settle("failed", &deployFailure{"deployment_failed", leak})
			return nil
		}
		d.mustFail(d.create(deployOf(commitA)))
	})
	t.Run("refresh refused", func(t *testing.T) {
		f, d := deploySetup(t)
		state := d.mustSucceed(d.create(deployOf(commitA)))
		f.edit(func() { f.onGet = func(int, *feedItem) *canned { return refuse(http.StatusForbidden) } })
		if o := d.read(state); !o.failed {
			t.Error("refresh succeeded, want an error")
		}
	})
	t.Run("import refused", func(t *testing.T) {
		f, d := deploySetup(t)
		f.SeedDeployment(1, "ready", ptr(readyInstant))
		f.onGet = func(int, *feedItem) *canned { return refuse(http.StatusForbidden) }
		if o := d.importID(importIDOf(1)); !o.failed {
			t.Error("import succeeded, want an error")
		}
	})
}

func TestDeploymentRequestsStayUnderThePlatformPath(t *testing.T) {
	for name, tc := range map[string]struct{ prefix, suffix string }{
		"plain origin":        {"", ""},
		"trailing slash":      {"", "/"},
		"path prefix":         {"/base", ""},
		"path prefix, slash":  {"/base", "/"},
		"nested path prefix ": {"/some/where", ""},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := newDeployFakeWithPrefix(t, tc.prefix)
			d := newDriver(t, f.URL()+tc.suffix)
			state := d.mustSucceed(d.create(deployOf(commitA)))
			d.mustSucceed(d.read(state))
			d.mustSucceed(d.importID(importIDOf(1)))
			for _, r := range f.Requests() {
				if !strings.HasPrefix(r.Path, tc.prefix+"/platform/v1/") {
					t.Errorf("request outside /platform/v1/: %s %s", r.Method, r.Path)
				}
				if got := r.Header.Get("Authorization"); got != "Bearer "+testToken {
					t.Errorf("%s %s Authorization = %q", r.Method, r.Path, got)
				}
			}
			if len(f.Posts()) != 1 || len(f.Polls(1)) < 3 {
				t.Errorf("unexpected requests:\n%s", describe(f.Requests()))
			}
		})
	}
}
