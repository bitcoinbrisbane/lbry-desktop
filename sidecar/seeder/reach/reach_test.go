// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package reach

import (
	"testing"
	"time"
)

func TestState(t *testing.T) {
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	for name, test := range map[string]struct {
		listening bool
		count     int64
		last      time.Time
		want      string
	}{
		"not listening":        {false, 5, now, Off},
		"nobody yet":           {true, 0, time.Time{}, Unknown},
		"someone just now":     {true, 1, now.Add(-time.Minute), Reachable},
		"someone 23 hours ago": {true, 3, now.Add(-23 * time.Hour), Reachable},
		"someone two days ago": {true, 3, now.Add(-48 * time.Hour), Unknown},
		"a count but no time":  {true, 3, time.Time{}, Unknown},
		"a time but no count":  {true, 0, now, Unknown},
		"last contact in the future (clock moved back)": {true, 1, now.Add(time.Hour), Reachable},
	} {
		if got := State(test.listening, test.count, test.last, now); got != test.want {
			t.Errorf("%s: got %s, want %s", name, got, test.want)
		}
	}
}
