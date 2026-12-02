// TEMPORARY: goes with sidecar/backup, see bitcoinbrisbane/lbry-desktop#858. The daemon's own version is
// wallet.Import in lbry-daemon (PR 56, bitcoinbrisbane/lbry-desktop#857).
package walletdata

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"lbry/backup/crypto"
)

// Imported says what a merge did.
type Imported struct {
	AccountsAdded      int `json:"accounts_added"`
	AccountsSkipped    int `json:"accounts_skipped"` // already in the wallet
	PreferencesUpdated int `json:"preferences_updated"`
}

type object = map[string]json.RawMessage

// Merge puts exported wallet data into a wallet file's content, like lbry-sdk's wallet_import: an account the
// wallet lacks (matched by its public key) is added, one it has is left alone, and a preference is taken when
// the wallet has none under that key or the imported one is newer. Accounts that are encrypted in the data need
// the password they were encrypted with, and are added unencrypted. Everything in the wallet file that is not
// touched stays as it is, including fields this program does not know. It returns the new content; the input is
// not changed.
func Merge(current []byte, incoming []byte, password string) ([]byte, Imported, error) {
	var result Imported
	wallet := object{}
	if len(bytes.TrimSpace(current)) > 0 {
		if err := json.Unmarshal(current, &wallet); err != nil {
			return nil, result, fmt.Errorf("the wallet file is not JSON: %w", err)
		}
	}
	data := object{}
	if err := json.Unmarshal(bytes.TrimSpace(incoming), &data); err != nil {
		return nil, result, fmt.Errorf("the data is not a wallet: %w", err)
	}
	rawIncomingAccounts, has := data["accounts"]
	if !has {
		return nil, result, errors.New("the data is not a wallet: it has no accounts")
	}

	var haveAccounts []object
	if raw, has := wallet["accounts"]; has {
		if err := json.Unmarshal(raw, &haveAccounts); err != nil {
			return nil, result, fmt.Errorf("the wallet file's accounts are not a list: %w", err)
		}
	}
	var newAccounts []object
	if err := json.Unmarshal(rawIncomingAccounts, &newAccounts); err != nil {
		return nil, result, fmt.Errorf("the data's accounts are not a list: %w", err)
	}

	have := map[string]bool{}
	anyEncrypted := false
	for _, account := range haveAccounts {
		have[stringOf(account["public_key"])] = true
		if boolOf(account["encrypted"]) {
			anyEncrypted = true
		}
	}

	added := []object{}
	for _, account := range newAccounts {
		publicKey := stringOf(account["public_key"])
		name := stringOf(account["name"])
		if publicKey == "" {
			return nil, result, errors.New("the data has an account without a public key")
		}
		if have[publicKey] {
			result.AccountsSkipped++
			continue
		}
		have[publicKey] = true
		if boolOf(account["encrypted"]) {
			if password == "" {
				return nil, result, fmt.Errorf("the account %q is encrypted: give the password it was encrypted with", name)
			}
			for _, key := range []string{"seed", "private_key"} {
				secret := stringOf(account[key])
				if secret == "" {
					continue
				}
				plain, err := crypto.Decrypt(password, secret)
				if err != nil {
					return nil, result, fmt.Errorf("the password does not decrypt the account %q", name)
				}
				encoded, _ := json.Marshal(plain)
				account[key] = encoded
			}
			account["encrypted"] = json.RawMessage("false")
		}
		added = append(added, account)
	}
	if len(added) > 0 && anyEncrypted {
		return nil, result, errors.New("this wallet is encrypted: unlock or decrypt it before importing accounts into it")
	}

	if len(added) > 0 {
		all := append(append([]object{}, haveAccounts...), added...)
		encoded, err := json.Marshal(all)
		if err != nil {
			return nil, result, err
		}
		wallet["accounts"] = encoded
		result.AccountsAdded = len(added)
	}

	preferences := map[string]json.RawMessage{}
	if raw, has := wallet["preferences"]; has {
		if err := json.Unmarshal(raw, &preferences); err != nil {
			return nil, result, fmt.Errorf("the wallet file's preferences are not an object: %w", err)
		}
	}
	incomingPreferences := map[string]json.RawMessage{}
	if raw, has := data["preferences"]; has {
		if err := json.Unmarshal(raw, &incomingPreferences); err != nil {
			return nil, result, fmt.Errorf("the data's preferences are not an object: %w", err)
		}
	}
	for key, preference := range incomingPreferences {
		if string(preference) == "null" {
			continue
		}
		existing, has := preferences[key]
		if !has || string(existing) == "null" || timestampOf(preference) > timestampOf(existing) {
			preferences[key] = preference
			result.PreferencesUpdated++
		}
	}
	if result.PreferencesUpdated > 0 {
		encoded, err := json.Marshal(preferences)
		if err != nil {
			return nil, result, err
		}
		wallet["preferences"] = encoded
	}

	if result.AccountsAdded == 0 && result.PreferencesUpdated == 0 {
		return current, result, nil
	}
	// Like lbry-sdk: indented by 4, keys sorted.
	merged, err := json.MarshalIndent(wallet, "", "    ")
	if err != nil {
		return nil, Imported{}, err
	}
	return append(merged, '\n'), result, nil
}

func stringOf(raw json.RawMessage) string {
	var value string
	_ = json.Unmarshal(raw, &value)
	return value
}

func boolOf(raw json.RawMessage) bool {
	var value bool
	_ = json.Unmarshal(raw, &value)
	return value
}

func timestampOf(raw json.RawMessage) float64 {
	var preference struct {
		TS float64 `json:"ts"`
	}
	_ = json.Unmarshal(raw, &preference)
	return preference.TS
}

// WriteFileAtomically writes next to the file and renames over it, so a failure or a crash leaves the old
// content, and keeps the file's mode (0600 for a new file).
func WriteFileAtomically(path string, content []byte) error {
	mode := os.FileMode(0o600)
	if info, err := os.Stat(path); err == nil {
		mode = info.Mode().Perm()
	}
	temporary, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".tmp-")
	if err != nil {
		return err
	}
	name := temporary.Name()
	fail := func(err error) error {
		temporary.Close()
		os.Remove(name)
		return err
	}
	if _, err := temporary.Write(content); err != nil {
		return fail(err)
	}
	if err := temporary.Chmod(mode); err != nil {
		return fail(err)
	}
	if err := temporary.Sync(); err != nil {
		return fail(err)
	}
	if err := temporary.Close(); err != nil {
		os.Remove(name)
		return err
	}
	if err := os.Rename(name, path); err != nil {
		os.Remove(name)
		return err
	}
	return nil
}
