package tray

import (
	"fmt"
	"testing"
	"time"
)

var monthAbbrev = [...]string{"", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"}

func useLocal(t *testing.T, loc *time.Location) {
	t.Helper()
	prev := time.Local
	time.Local = loc
	t.Cleanup(func() { time.Local = prev })
}

func clockOf(t time.Time) time.Duration {
	h, m, s := t.Clock()
	return time.Duration(h)*time.Hour + time.Duration(m)*time.Minute + time.Duration(s)*time.Second
}

// zoneWhere picks a fixed zone, with an offset of the given sign, in which the
// offset is at least minAbs and whose local wall clock right now lies within
// [from, to].
func zoneWhere(t *testing.T, positive bool, minAbs, from, to time.Duration) *time.Location {
	t.Helper()
	now := time.Now()
	for step := int(minAbs / (5 * time.Minute)); step < 24*12; step++ {
		if step == 0 {
			continue
		}
		offset := time.Duration(step) * 5 * time.Minute
		if !positive {
			offset = -offset
		}
		loc := time.FixedZone(fmt.Sprintf("TEST%+d", int(offset.Seconds())), int(offset.Seconds()))
		c := clockOf(now.In(loc))
		if c >= from && c <= to {
			return loc
		}
	}
	t.Fatalf("no zone with local clock in [%v, %v]", from, to)
	return nil
}

func localMidnight(loc *time.Location, daysBack int) time.Time {
	n := time.Now().In(loc)
	return time.Date(n.Year(), n.Month(), n.Day()-daysBack, 0, 0, 0, 0, loc)
}

func hhmm(t time.Time) string {
	return fmt.Sprintf("%02d:%02d", t.Hour(), t.Minute())
}

func expectHumanize(t *testing.T, ts time.Time, want string) {
	t.Helper()
	if got := humanize(ts.UTC()); got != want {
		t.Fatalf("humanize(%v) = %q, want %q (local now %v)", ts, got, want, time.Now().In(time.Local))
	}
}

func TestHumanizeUnderTwoMinutesIsJustNow(t *testing.T) {
	useLocal(t, time.FixedZone("TEST", 3600))
	now := time.Now()
	expectHumanize(t, now, "just now")
	expectHumanize(t, now.Add(-30*time.Second), "just now")
	expectHumanize(t, now.Add(-119*time.Second), "just now")
}

func TestHumanizeUnderAnHourCountsMinutes(t *testing.T) {
	useLocal(t, time.FixedZone("TEST", 3600))
	now := time.Now()
	expectHumanize(t, now.Add(-2*time.Minute-time.Second), "2 minutes ago")
	expectHumanize(t, now.Add(-17*time.Minute-time.Second), "17 minutes ago")
	expectHumanize(t, now.Add(-59*time.Minute-time.Second), "59 minutes ago")
}

func TestHumanizeAnHourOldOnTheSameDayIsTodayAt(t *testing.T) {
	loc := zoneWhere(t, true, 0, 2*time.Hour, 23*time.Hour+30*time.Minute)
	useLocal(t, loc)
	ts := time.Now().Add(-61 * time.Minute).In(loc)
	expectHumanize(t, ts, "today at "+hhmm(ts))
}

func TestHumanizeTodayUsesTheLocalDateWhenUTCIsStillYesterday(t *testing.T) {
	loc := zoneWhere(t, true, time.Hour, 2*time.Hour, 23*time.Hour+30*time.Minute)
	useLocal(t, loc)
	ts := localMidnight(loc, 0).Add(5 * time.Minute)
	if ts.UTC().Day() == ts.Day() {
		t.Fatalf("fixture: %v has the same UTC date as local date", ts)
	}
	expectHumanize(t, ts, "today at 00:05")
}

func TestHumanizeTodayUsesTheLocalDateWhenUTCIsAlreadyTomorrow(t *testing.T) {
	loc := zoneWhere(t, false, 3*time.Hour, 23*time.Hour+15*time.Minute, 23*time.Hour+45*time.Minute)
	useLocal(t, loc)
	ts := localMidnight(loc, 0).Add(22 * time.Hour)
	if ts.UTC().Day() == ts.Day() {
		t.Fatalf("fixture: %v has the same UTC date as local date", ts)
	}
	expectHumanize(t, ts, "today at 22:00")
}

func TestHumanizePreviousLocalDateIsYesterdayEvenWhenThirtyHoursOld(t *testing.T) {
	loc := zoneWhere(t, true, 0, 7*time.Hour, 23*time.Hour)
	useLocal(t, loc)
	ts := localMidnight(loc, 1).Add(5 * time.Minute)
	if age := time.Since(ts); age < 30*time.Hour {
		t.Fatalf("fixture: %v is only %v old", ts, age)
	}
	expectHumanize(t, ts, "yesterday at 00:05")
}

func TestHumanizeLateLastNightIsYesterdayNotToday(t *testing.T) {
	loc := zoneWhere(t, true, 0, time.Hour+10*time.Minute, time.Hour+40*time.Minute)
	useLocal(t, loc)
	ts := localMidnight(loc, 0).Add(-10 * time.Minute)
	expectHumanize(t, ts, "yesterday at 23:50")
}

func TestHumanizeEarlierDatesShowDayAndMonth(t *testing.T) {
	loc := zoneWhere(t, true, 0, 2*time.Hour, 22*time.Hour)
	useLocal(t, loc)
	ts := localMidnight(loc, 1).Add(-time.Minute)
	want := fmt.Sprintf("%d %s at 23:59", ts.Day(), monthAbbrev[ts.Month()])
	expectHumanize(t, ts, want)
}

func TestHumanizeAWeekAgoShowsDayAndMonth(t *testing.T) {
	loc := zoneWhere(t, true, 0, 2*time.Hour, 22*time.Hour)
	useLocal(t, loc)
	ts := localMidnight(loc, 7).Add(9*time.Hour + 3*time.Minute)
	want := fmt.Sprintf("%d %s at 09:03", ts.Day(), monthAbbrev[ts.Month()])
	expectHumanize(t, ts, want)
}
