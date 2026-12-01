package provider

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/yetone/magpie/internal/plugin"
	"github.com/yetone/magpie/internal/settings"
)

// A conversation file written to in the last minute is a turn under way; a
// .db-wal of size 0 is SQLite truncating its WAL on close, no pending
// write, so it counts for nothing (plugins#1762). A .db and a non-empty
// WAL still do.
func TestAgyTurnUnderWayIgnoresEmptyWAL(t *testing.T) {
	for _, c := range []struct {
		name string
		file string
		data []byte
		want bool
	}{
		{"empty WAL", "c1.db-wal", nil, false},
		{"non-empty WAL", "c1.db-wal", []byte("x"), true},
		{"db", "c1.db", []byte("x"), true},
	} {
		t.Run(c.name, func(t *testing.T) {
			home := t.TempDir()
			t.Setenv("HOME", home)
			t.Setenv("USERPROFILE", home)
			dir := filepath.Join(home, ".gemini", "antigravity", "conversations")
			if err := os.MkdirAll(dir, 0o700); err != nil {
				t.Fatal(err)
			}
			f := filepath.Join(dir, c.file)
			if err := os.WriteFile(f, c.data, 0o600); err != nil {
				t.Fatal(err)
			}
			got := agyTurnUnderWay()
			if c.want {
				if got != f {
					t.Fatalf("agyTurnUnderWay = %q, want %q", got, f)
				}
			} else if got != "" {
				t.Fatalf("agyTurnUnderWay = %q, want none", got)
			}
		})
	}
}

// A switch due while agy or the Antigravity app is in the middle of a turn
// waits, writing nothing, and is made once the turn's conversation file has
// gone cold (plugins#1762): the turn-under-way refusal holds the switch
// back as a running agy does, looked at again every agyWaitEvery.
func TestAgyAutoSwitchWaitsForATurn(t *testing.T) {
	w := agyWorld(t, true)
	if err := SetAutoSwitch(agyCLIID, true); err != nil {
		t.Fatal(err)
	}
	soon := time.Now().Add(time.Hour)
	agyUsage(t, map[string]SubscriptionQuota{
		"a@x.com": {Windows: []QuotaWindow{agyPoolWindow("Gemini", 100, soon)}},
		"b@x.com": {Windows: []QuotaWindow{agyPoolWindow("Gemini", 0, soon)}},
	})
	home, _ := os.UserHomeDir()
	f := filepath.Join(home, ".gemini", "antigravity", "conversations", "c1.db-wal")
	if err := os.MkdirAll(filepath.Dir(f), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(f, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	to, waiting, err := SwitchAgyWhenSpent(context.Background())
	if err != nil || !waiting || to != "" || len(w.kr.writes) != 0 {
		t.Fatalf("SwitchAgyWhenSpent with a turn under way = %q, %v, %v; %d writes", to, waiting, err, len(w.kr.writes))
	}
	if got := AgyWaiting(); got == nil || got.From != "a@x.com" || got.To != "b@x.com" || got.App || len(got.PIDs) != 0 {
		t.Fatalf("AgyWaiting with a turn under way = %+v", got)
	}
	old := time.Now().Add(-2 * agyBusyWindow)
	if err := os.Chtimes(f, old, old); err != nil {
		t.Fatal(err)
	}
	to, waiting, err = SwitchAgyWhenSpent(context.Background())
	if err != nil || waiting || to != "b@x.com" || agyFirst(t) != "b@x.com" {
		t.Fatalf("SwitchAgyWhenSpent once the turn is over = %q, %v, %v; first %q", to, waiting, err, agyFirst(t))
	}
	if got := AgyWaiting(); got != nil {
		t.Fatalf("AgyWaiting after the switch = %+v", got)
	}
}

// An agy-cli account's plan comes from its sign-in's metadata.plan (the
// plugin writes agy's own answer there), which a withheld usage read
// (usageWithheld) can't fill, so `magpie accounts` shows it on the row
// (plugins#1762).
func TestAgyPlanFromAuthMetadata(t *testing.T) {
	signIn(t)
	t.Setenv("MAGPIE_BUN", "")
	if err := os.MkdirAll(settings.Dir(), 0o700); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(map[string]any{"plugins": []map[string]any{{"spec": agyCLIPackage}}})
	if err := os.WriteFile(filepath.Join(settings.Dir(), "plugins.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
	plugin.UseCached([]plugin.Provider{{ID: agyCLIID, Name: "Antigravity CLI", Spec: agyCLIPackage}})
	t.Cleanup(func() { plugin.UseCached(nil) })
	writePluginAuth(t, map[string]any{
		"agy-cli#abc123": map[string]any{"type": "api", "key": "agy", "metadata": map[string]any{"email": "b@x.com", "plan": "Google AI Pro"}},
	})
	saveLogins(t, savedLogin{Agent: "plugin:" + agyCLIID, User: "b@x.com", Home: "agy-cli#abc123", On: true})
	if u := LoginUsage(context.Background(), agyCLIID); len(u) != 0 {
		t.Fatalf("agy-cli's usage was read: %+v", u)
	}
	for _, l := range Logins(agyCLIID) {
		if l.User == "b@x.com" {
			if l.Plan != "Google AI Pro" {
				t.Fatalf("b@x.com's plan = %q, want Google AI Pro", l.Plan)
			}
			return
		}
	}
	t.Fatal("no b@x.com account listed")
}
