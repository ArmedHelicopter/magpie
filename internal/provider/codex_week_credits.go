package provider

// A fresh reading can see a used-up Codex week even when its requests
// never pass magpie's gateway: Codex signed in directly, a cloud task or
// another computer. Like the gateway, it leaves the decision to
// AutoUseCodexReset. Falling credits still tell why a spend was prompted.

import (
	"context"
	"log"
	"strings"
	"sync"
	"time"
)

// weekCreditsTimeout bounds the check and spend a reading prompts.
var weekCreditsTimeout = 30 * time.Second

type weekReadResetKey struct{}

var weekCredits = struct {
	sync.Mutex
	m map[string]weekCreditsSeen // by account, lowercased
}{m: map[string]weekCreditsSeen{}}

type weekCreditsSeen struct {
	week     time.Time // when the used-up week ends
	left     float64   // the credits the last reading in it said
	spending bool      // a spend it started still runs
}

// noteWeekCredits is called where fresh reads land, before a cached or
// kept reading can be substituted. A used-up week with a reset held
// prompts a check even if credits are absent or have not fallen. The
// check's own usage read is below these call sites.
func noteWeekCredits(user string, windows []QuotaWindow, resets *ResetCredits, left *float64, now time.Time) {
	key := strings.ToLower(strings.TrimSpace(user))
	if key == "" {
		return
	}
	week := weekUsedUp(windows, now)
	onCredits := false
	for _, w := range windows {
		onCredits = onCredits || w.Credits
	}
	weekCredits.Lock()
	defer weekCredits.Unlock()
	was, seen := weekCredits.m[key]
	if week == nil || resets == nil || resets.Count <= 0 || !AutoResetsWeek("codex", user) || leftAlone("codex") {
		if seen && !was.spending {
			delete(weekCredits.m, key)
		}
		return
	}
	next := weekCreditsSeen{spending: true}
	reason := "its week is used up"
	if onCredits && left != nil {
		next.week, next.left = *week, *left
		if seen && sameWeek(was.week, *week) && *left < was.left {
			reason = "its credits going while its week is used up"
		}
	}
	weekCredits.m[key] = next
	if was.spending {
		return
	}
	goRead(func() {
		ctx, cancel := context.WithTimeout(context.Background(), weekCreditsTimeout)
		defer cancel()
		out, err := AutoUseCodexReset(context.WithValue(ctx, weekReadResetKey{}, true), user)
		switch {
		case err != nil:
			log.Printf("codex reset for %s not used, %s: %v", user, reason, err)
		case out.Code == "reset":
			log.Printf("codex reset used for %s, %s: %s", user, reason, out.Text())
		case out.Code != "":
			log.Printf("codex reset for %s not used, %s: %s", user, reason, out.Text())
		}
		weekCredits.Lock()
		if s, ok := weekCredits.m[key]; ok {
			s.spending = false
			weekCredits.m[key] = s
		}
		weekCredits.Unlock()
	})
}

// sameWeek says whether two readings' ends of the used-up week are of one
// week: a few seconds apart as the backend rounds them, not days.
func sameWeek(a, b time.Time) bool {
	d := a.Sub(b)
	return d > -time.Hour && d < time.Hour
}
