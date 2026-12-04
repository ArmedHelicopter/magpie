package provider

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

// fakeWeekBackground stands in for ChatGPT with an account whose week is
// used at weekUsed percent and renews in weekIn, holding the resets whose
// times to run out are given (0: never); it says which were spent.
func fakeWeekBackground(t *testing.T, weekUsed float64, weekIn time.Duration, cards map[string]time.Duration) func() []string {
	now := time.Now()
	var mu sync.Mutex
	var spent []string
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/backend-api/wham/usage":
			json.NewEncoder(w).Encode(map[string]any{"plan_type": "pro",
				"rate_limit": map[string]any{
					"primary_window":   map[string]any{"used_percent": 10, "limit_window_seconds": 18000},
					"secondary_window": map[string]any{"used_percent": weekUsed, "limit_window_seconds": 604800, "reset_at": now.Add(weekIn).Unix()},
				},
				"rate_limit_reset_credits": map[string]any{"available_count": len(cards)}})
		case "/backend-api/wham/rate-limit-reset-credits":
			var list []any
			for id, in := range cards {
				c := map[string]any{"id": id, "status": "available"}
				if in != 0 {
					c["expires_at"] = now.Add(in).UTC().Format(time.RFC3339)
				}
				list = append(list, c)
			}
			json.NewEncoder(w).Encode(map[string]any{"available_count": len(cards), "credits": list})
		case "/backend-api/wham/rate-limit-reset-credits/consume":
			var b struct {
				Credit string `json:"credit_id"`
			}
			json.NewDecoder(r.Body).Decode(&b)
			mu.Lock()
			spent = append(spent, b.Credit)
			mu.Unlock()
			json.NewEncoder(w).Encode(map[string]any{"code": "reset", "windows_reset": 2})
		default:
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(fake.Close)
	oldBase := CodexBase
	CodexBase = fake.URL + "/backend-api/codex"
	t.Cleanup(func() { CodexBase = oldBase })
	return func() []string { mu.Lock(); defer mu.Unlock(); return append([]string(nil), spent...) }
}

// The week's own auto-use in the background (spendWeekCodexResets), for
// the traffic that never passes the gateway: a week used up with a reset
// still to run out spends one and keeps it in codex-resets-used.json, one
// a week at most; the switch off, the week not used up, none held, only one
// that ran out, and a week waited for (ResetWait) spend none.
func TestSpendWeekCodexResets(t *testing.T) {
	day := 24 * time.Hour
	for _, c := range []struct {
		name     string
		week     bool
		wait     int
		weekUsed float64
		weekIn   time.Duration
		cards    map[string]time.Duration
		want     string // "" none
	}{
		{"week used up, a reset still to run out", true, 0, 100, 72 * time.Hour, map[string]time.Duration{"live": 5 * day}, "live"},
		{"the week's switch off", false, 0, 100, 72 * time.Hour, map[string]time.Duration{"live": 5 * day}, ""},
		{"the week not used up", true, 0, 99, 72 * time.Hour, map[string]time.Duration{"live": 5 * day}, ""},
		{"none held", true, 0, 100, 72 * time.Hour, nil, ""},
		{"only one that ran out", true, 0, 100, 72 * time.Hour, map[string]time.Duration{"gone": -time.Hour}, ""},
		{"waits for the week", true, 24, 100, 5 * time.Hour, map[string]time.Duration{"far": 20 * day}, ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			signIn(t)
			spent := fakeWeekBackground(t, c.weekUsed, c.weekIn, c.cards)
			if err := SetCodexAutoResetCase("me@example.com", ResetCaseWeek, c.week); err != nil {
				t.Fatal(err)
			}
			setResetWait(t, c.wait)
			// twice: the second look finds one spent this week already
			spendWeekCodexResets(t.Context())
			spendWeekCodexResets(t.Context())
			got := spent()
			used := ResetsUsed("me@example.com")
			if c.want == "" {
				if len(got) != 0 || len(used) != 0 {
					t.Fatalf("spent %v, kept %v, want none", got, used)
				}
				return
			}
			if len(got) != 1 || got[0] != c.want {
				t.Fatalf("spent %v, want %s", got, c.want)
			}
			if len(used) != 1 || used[0].Why != ResetUsedWeek || used[0].Windows != 2 {
				t.Fatalf("kept %v, want one for the week", used)
			}
		})
	}
}
