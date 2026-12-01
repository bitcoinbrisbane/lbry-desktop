// TEMPORARY: replaced by the daemon's stable DHT node ID (bitcoinbrisbane/lbry-desktop#805, lbry-daemon PR 48).
// Delete with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package nodeid

import "crypto/rand"
import "encoding/hex"
import "os"
import "path/filepath"
import "strings"

// Size is the length of a DHT node ID: a SHA-384 hash.
const Size = 48

// Load returns the node ID saved at path. A node that keeps its ID across restarts stays in the
// routing tables of other nodes, and the announcements stored for it stay valid. When the file is missing
// or does not hold an ID, a new one is made and saved there.
func Load(path string) ([Size]byte, error) {
	var id [Size]byte

	content, err := os.ReadFile(path)
	if err == nil {
		decoded, decodeErr := hex.DecodeString(strings.TrimSpace(string(content)))
		if decodeErr == nil && len(decoded) == Size {
			copy(id[:], decoded)
			return id, nil
		}
	} else if !os.IsNotExist(err) {
		return id, err
	}

	_, err = rand.Read(id[:])
	if err != nil {
		return id, err
	}
	return id, save(path, id)
}

// save writes through a temporary file, so a crash never leaves half an ID.
func save(path string, id [Size]byte) error {
	err := os.MkdirAll(filepath.Dir(path), 0o700)
	if err != nil {
		return err
	}
	temporary, err := os.CreateTemp(filepath.Dir(path), ".node-id-*")
	if err != nil {
		return err
	}
	temporaryName := temporary.Name()
	_, err = temporary.WriteString(hex.EncodeToString(id[:]) + "\n")
	if closeErr := temporary.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Chmod(temporaryName, 0o600)
	}
	if err == nil {
		err = os.Rename(temporaryName, path)
	}
	if err != nil {
		os.Remove(temporaryName)
	}
	return err
}
