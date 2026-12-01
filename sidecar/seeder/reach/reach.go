// TEMPORARY: replaced by the daemon's reachability report (bitcoinbrisbane/lbry-desktop#808, lbry-daemon).
// Delete with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.

// Package reach says whether a port can be reached from the internet, from what has actually reached it.
//
// Nothing here can prove a port is closed: no one may have tried yet. So there are only three answers, and "unknown"
// is not "closed".
package reach

import "time"

const (
	Off       = "off"       // the port is not open at all
	Reachable = "reachable" // something from outside has reached it recently
	Unknown   = "unknown"   // open, but nothing from outside has reached it (yet)
)

// Window is how recent the last contact from outside must be for the port to count as reachable. A seeder that
// has been reached once but not for a day has probably been unplugged or had its router changed.
const Window = 24 * time.Hour

// State is the answer for a port that is open (listening) or not.
func State(listening bool, count int64, last, now time.Time) string {
	switch {
	case !listening:
		return Off
	case count > 0 && !last.IsZero() && now.Sub(last) <= Window:
		return Reachable
	default:
		return Unknown
	}
}
