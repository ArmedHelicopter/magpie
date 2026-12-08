package provider

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

var weekReadLogin = Login{Agent: "codex", User: "me@example.com", Active: true}

// The vendor still reports a full week after a spend, but the spent
// card disappears. There is another due card, so rereading the vendor
// alone would not prevent a second consume in the same tick.
type weekReadVendor struct {
	requests, reads, consumed atomic.Int32
	usageUnavailable          atomic.Bool
}

func fakeWeekRead(t *testing.T, credits bool) *weekReadVendor {
	t.Helper()
	v := new(weekReadVendor)
	now := time.Now()
	weekEnds := now.Add(72 * time.Hour).Unix()
	soon := now.Add(10 * time.Minute).UTC().Format(time.RFC3339)
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		v.requests.Add(1)
		switch r.URL.Path {
		case "/backend-api/wham/usage":
			v.reads.Add(1)
			if v.usageUnavailable.Load() {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			json.NewEncoder(w).Encode(map[string]any{
				"plan_type": "pro",
				"rate_limit": map[string]any{
					"allowed": false, "limit_reached": true,
					"secondary_window": map[string]any{"used_percent": 100, "limit_window_seconds": 604800, "reset_at": weekEnds},
				},
				"credits":                  map[string]any{"has_credits": credits, "balance": "500"},
				"rate_limit_reset_credits": map[string]any{"available_count": 2 - v.consumed.Load()},
			})
		case "/backend-api/wham/rate-limit-reset-credits":
			cards := []codexResetCreditsWireCredit{
				{ID: "A", Status: "available", ExpiresAt: &soon},
				{ID: "B", Status: "available", ExpiresAt: &soon},
			}
			cards = cards[min(len(cards), int(v.consumed.Load())):]
			json.NewEncoder(w).Encode(codexResetCreditsWire{AvailableCount: len(cards), Credits: cards})
		case "/backend-api/wham/rate-limit-reset-credits/consume":
			v.consumed.Add(1)
			json.NewEncoder(w).Encode(map[string]any{"code": "reset", "windows_reset": 2})
		default:
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(fake.Close)
	oldBase := CodexBase
	CodexBase = fake.URL + "/backend-api/codex"
	t.Cleanup(func() {
		endReadsOut(t, "before restoring the vendor")
		CodexBase = oldBase
	})
	return v
}

func enableWeekRead(t *testing.T) {
	t.Helper()
	if err := SetCodexAutoResetCase(weekReadLogin.User, ResetCaseWeek, true); err != nil {
		t.Fatal(err)
	}
}

func requireWeekReading(t *testing.T, q SubscriptionQuota, kept bool) {
	t.Helper()
	if q.Error != "" || (q.AsOf != nil) != kept || weekUsedUp(q.Windows, time.Now()) == nil {
		t.Fatalf("want a used-up week (kept: %t), got %+v", kept, q)
	}
}

func (v *weekReadVendor) requireSpend(t *testing.T, why string) {
	t.Helper()
	endReadsOut(t, "after a reading")
	uses, err := readResetsUsed()
	if n := v.consumed.Load(); n != 1 || err != nil || len(uses) != 1 || uses[0].Why != why {
		t.Fatalf("got %d consumes and uses %+v (%v), want one consume for %s", n, uses, err, why)
	}
}

func TestWeekResetFromLoginQuota(t *testing.T) {
	signIn(t)
	v := fakeWeekRead(t, false)
	enableWeekRead(t)
	requireWeekReading(t, loginQuota(t.Context(), weekReadLogin), false)
	v.requireSpend(t, ResetUsedWeek)
	if n := v.reads.Load(); n != 2 {
		t.Fatalf("got %d usage reads, want the login reading and the spend's inner read", n)
	}
}

func TestWeekResetFromSubscriptionUsage(t *testing.T) {
	home := signIn(t)
	v := fakeWeekRead(t, true) // credits hold at the same balance
	enableWeekRead(t)
	requireWeekReading(t, codexSubscriptionUsage(t.Context(), filepath.Join(home, ".codex"), weekReadLogin.User), false)
	v.requireSpend(t, ResetUsedWeek)
}

func TestWeekResetFromReadingOnlyOnceAWeek(t *testing.T) {
	signIn(t)
	v := fakeWeekRead(t, false)
	enableWeekRead(t)
	requireWeekReading(t, loginQuota(t.Context(), weekReadLogin), false)
	v.requireSpend(t, ResetUsedWeek)
	requireWeekReading(t, loginQuota(t.Context(), weekReadLogin), false)
	v.requireSpend(t, ResetUsedWeek)
}

func TestWeekResetIgnoresCachedReading(t *testing.T) {
	signIn(t)
	v := fakeWeekRead(t, false)
	ForgetKeptCardsForTest()
	t.Cleanup(ForgetKeptCardsForTest)
	read := func() SubscriptionQuota { return loginReading(t.Context(), weekReadLogin).read }
	requireWeekReading(t, read(), false) // before auto-use is on
	enableWeekRead(t)
	requireWeekReading(t, read(), false) // the minute's cache, no vendor reading
	endReadsOut(t, "after the cached reading")
	if v.reads.Load() != 1 || v.consumed.Load() != 0 {
		t.Fatalf("cached reading: %d vendor reads and %d consumes", v.reads.Load(), v.consumed.Load())
	}
	v.usageUnavailable.Store(true)
	forgetLoginReading(weekReadLogin)
	requireWeekReading(t, read(), true) // a failed read keeps what was known
	endReadsOut(t, "after the kept reading")
	if v.reads.Load() != 2 || v.consumed.Load() != 0 {
		t.Fatalf("kept reading: %d vendor reads and %d consumes", v.reads.Load(), v.consumed.Load())
	}
	v.usageUnavailable.Store(false)
	forgetLoginReading(weekReadLogin)
	requireWeekReading(t, read(), false)
	v.requireSpend(t, ResetUsedWeek)
}

func TestWeekResetIgnoresHeldReading(t *testing.T) {
	home := signIn(t)
	dials := dialsOut(t)
	v := fakeWeekRead(t, false)
	ForgetKeptCardsForTest()
	t.Cleanup(ForgetKeptCardsForTest)
	key := "codex/" + weekReadLogin.User
	wasStale := takeStaleRead(key)
	t.Cleanup(func() {
		takeStaleRead(key)
		if wasStale {
			markStaleRead("codex", weekReadLogin.User)
		}
	})
	requireWeekReading(t, loginReading(t.Context(), weekReadLogin).read, false)
	loginUsageCache.Lock()
	delete(loginUsageCache.m, key)
	loginUsageCache.Unlock()
	enableWeekRead(t)
	requests := v.requests.Load()
	setQuotaReads(t, "asked")
	requireWeekReading(t, loginReading(t.Context(), weekReadLogin).read, true)
	dir := filepath.Join(home, ".codex")
	if q := codexSubscriptionUsage(t.Context(), dir, weekReadLogin.User); q.Error != errNotAsked.Error() {
		t.Fatalf("unasked subscription reading: %+v", q)
	}
	endReadsOut(t, "after the held reading")
	if n := v.requests.Load() - requests; n != 0 || len(dials()) != 0 {
		t.Fatalf("held reading: %d vendor requests, external dials %v", n, dials())
	}
	requireWeekReading(t, codexSubscriptionUsage(Asked(t.Context()), dir, weekReadLogin.User), false)
	v.requireSpend(t, ResetUsedWeek)
}

func TestWeekResetLeavesAccountAlone(t *testing.T) {
	for _, flag := range []string{"off", "hidden"} {
		t.Run(flag, func(t *testing.T) {
			signIn(t)
			v := fakeWeekRead(t, false)
			enableWeekRead(t)
			writeFile(t, Path(), map[string]any{"providers": []map[string]any{{"id": "codex", flag: true}}})
			// The active account's held status can still be read for Codex.
			requireWeekReading(t, loginQuota(t.Context(), weekReadLogin), false)
			endReadsOut(t, "after reading the hold")
			if v.reads.Load() != 1 || v.consumed.Load() != 0 {
				t.Fatalf("left alone: %d vendor reads and %d consumes", v.reads.Load(), v.consumed.Load())
			}
		})
	}
}

func TestWeekReadAndExpiringSpendOnlyOnceInSameTick(t *testing.T) {
	for _, first := range []string{ResetUsedExpiring, ResetUsedWeek} {
		t.Run(first, func(t *testing.T) {
			signIn(t)
			v := fakeWeekRead(t, false)
			oldNext, oldUntil, oldPass := expiring.next, expiring.until, expiring.pass
			expiring.next, expiring.until, expiring.pass = map[string]time.Time{}, map[string]time.Time{}, nil
			t.Cleanup(func() { expiring.next, expiring.until, expiring.pass = oldNext, oldUntil, oldPass })
			if err := SetCodexAutoReset(weekReadLogin.User, true); err != nil {
				t.Fatal(err)
			}
			week := func(ctx context.Context) {
				requireWeekReading(t, loginQuota(ctx, weekReadLogin), false)
				endReadsOut(t, "after the week reading")
			}
			if first == ResetUsedExpiring {
				SpendExpiringCodexResets(t.Context())
				week(t.Context())
			} else {
				week(t.Context())
				SpendExpiringCodexResets(t.Context())
			}
			v.requireSpend(t, first)
		})
	}
}
