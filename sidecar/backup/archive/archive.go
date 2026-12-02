// TEMPORARY: goes with sidecar/backup, see bitcoinbrisbane/lbry-desktop#858.
package archive

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

const (
	Format  = "lbry-desktop-backup"
	Version = 1
)

// Archive is what a backup file holds: the wallet file, and the settings that are on the device only (seeder
// configuration and pins, search server, hub list), as the app gave them.
type Archive struct {
	Format   string          `json:"format"`
	Version  int             `json:"version"`
	Created  string          `json:"created"`
	Wallet   string          `json:"wallet"`
	Settings json.RawMessage `json:"settings,omitempty"`
}

func New(wallet string, settings json.RawMessage, now time.Time) Archive {
	return Archive{Format: Format, Version: Version, Created: now.UTC().Format(time.RFC3339), Wallet: wallet, Settings: settings}
}

func (archive Archive) Encode() ([]byte, error) {
	return json.MarshalIndent(archive, "", "  ")
}

// Decode reads an archive, refusing anything that is not one, or is of a newer version than this knows.
func Decode(data []byte) (Archive, error) {
	var archive Archive
	if err := json.Unmarshal(bytes.TrimSpace(data), &archive); err != nil {
		return Archive{}, fmt.Errorf("this is not a backup file: %w", err)
	}
	if archive.Format != Format {
		return Archive{}, errors.New("this is not a backup file from this app")
	}
	if archive.Version > Version {
		return Archive{}, fmt.Errorf("this backup is from a newer version of the app (format %d)", archive.Version)
	}
	if archive.Wallet == "" {
		return Archive{}, errors.New("this backup has no wallet in it")
	}
	return archive, nil
}
