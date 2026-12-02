// TEMPORARY: goes with sidecar/backup, see bitcoinbrisbane/lbry-desktop#858.
//
// The commands of the backup program. Each reads one JSON request and answers one JSON object, {"ok": true,
// "result": ...} or {"ok": false, "error": "..."}. Secrets (passphrases, private keys) are only ever in the
// request, which the app writes to the program's standard input, never in its arguments, and none of them is
// written to a file or kept.
package run

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"

	"lbry/backup/archive"
	"lbry/backup/keyserver"
	"lbry/backup/walletdata"
)

type Encryption struct {
	Mode       string   `json:"mode"` // "none", "passphrase" or "pgp"
	Passphrase string   `json:"passphrase"`
	PublicKeys []string `json:"public_keys"` // ASCII-armored
}

type ExportRequest struct {
	WalletPath string          `json:"wallet_path"`
	OutPath    string          `json:"out_path"`
	Settings   json.RawMessage `json:"settings"`
	Encryption Encryption      `json:"encryption"`
}

type ImportRequest struct {
	WalletPath     string `json:"wallet_path"`
	InPath         string `json:"in_path"`
	Passphrase     string `json:"passphrase"`
	PrivateKey     string `json:"private_key"`
	KeyPassphrase  string `json:"key_passphrase"`
	WalletPassword string `json:"wallet_password"` // for accounts that were encrypted in the backup
}

// Commands is what the program can do, by name.
var Commands = map[string]func(request []byte) (any, error){
	"lookup-key": lookupKey,
	"inspect":    inspect,
	"export":     export,
	"import":     importBackup,
}

// Do runs a command and gives the JSON to write.
func Do(command string, request []byte) []byte {
	handler, known := Commands[command]
	var result any
	var err error
	if !known {
		err = fmt.Errorf("unknown command %q", command)
	} else {
		result, err = handler(request)
	}
	if err != nil {
		out, _ := json.Marshal(map[string]any{"ok": false, "error": err.Error()})
		return out
	}
	out, _ := json.Marshal(map[string]any{"ok": true, "result": result})
	return out
}

func lookupKey(request []byte) (any, error) {
	var in struct {
		Query     string `json:"query"`
		Keyserver string `json:"keyserver"`
	}
	if err := json.Unmarshal(request, &in); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	return keyserver.Lookup(ctx, nil, in.Keyserver, in.Query)
}

func inspect(request []byte) (any, error) {
	var in struct {
		Path string `json:"path"`
	}
	if err := json.Unmarshal(request, &in); err != nil {
		return nil, err
	}
	data, err := os.ReadFile(in.Path)
	if err != nil {
		return nil, err
	}
	if !archive.IsEncrypted(data) {
		if _, err := archive.Decode(data); err != nil {
			return nil, err
		}
		return map[string]any{"encrypted": false}, nil
	}
	kind, err := archive.Kind(data)
	if err != nil {
		return nil, err
	}
	return map[string]any{"encrypted": true, "needs": kind}, nil
}

func export(request []byte) (any, error) {
	var in ExportRequest
	if err := json.Unmarshal(request, &in); err != nil {
		return nil, err
	}
	if in.WalletPath == "" || in.OutPath == "" {
		return nil, errors.New("wallet_path and out_path are needed")
	}
	wallet, err := os.ReadFile(in.WalletPath)
	if err != nil {
		return nil, fmt.Errorf("the wallet could not be read: %w", err)
	}
	if !json.Valid(wallet) {
		return nil, errors.New("the wallet file is not JSON")
	}
	encoded, err := archive.New(string(wallet), in.Settings, time.Now()).Encode()
	if err != nil {
		return nil, err
	}
	switch in.Encryption.Mode {
	case "", "none":
	case "passphrase":
		encoded, err = archive.EncryptWithPassphrase(encoded, in.Encryption.Passphrase)
	case "pgp":
		encoded, err = archive.EncryptToKeys(encoded, in.Encryption.PublicKeys)
	default:
		err = fmt.Errorf("unknown encryption %q", in.Encryption.Mode)
	}
	if err != nil {
		return nil, err
	}
	// 0600: it holds private keys. An existing file keeps its mode, which the person chose by picking it.
	if err := walletdata.WriteFileAtomically(in.OutPath, encoded); err != nil {
		return nil, err
	}
	mode := in.Encryption.Mode
	if mode == "" {
		mode = "none"
	}
	return map[string]any{"path": in.OutPath, "encryption": mode, "bytes": len(encoded)}, nil
}

func importBackup(request []byte) (any, error) {
	var in ImportRequest
	if err := json.Unmarshal(request, &in); err != nil {
		return nil, err
	}
	if in.WalletPath == "" || in.InPath == "" {
		return nil, errors.New("wallet_path and in_path are needed")
	}
	data, err := os.ReadFile(in.InPath)
	if err != nil {
		return nil, err
	}
	if archive.IsEncrypted(data) {
		data, err = archive.Decrypt(data, in.Passphrase, in.PrivateKey, in.KeyPassphrase)
		if err != nil {
			return nil, err
		}
	}
	backup, err := archive.Decode(data)
	if err != nil {
		return nil, err
	}

	current, err := os.ReadFile(in.WalletPath)
	missing := errors.Is(err, os.ErrNotExist)
	if err != nil && !missing {
		return nil, fmt.Errorf("the wallet could not be read: %w", err)
	}
	var result walletdata.Imported
	var merged []byte
	if missing {
		// A new device with no wallet yet: the backup's wallet is the wallet.
		if !json.Valid([]byte(backup.Wallet)) {
			return nil, errors.New("the wallet in the backup is not JSON")
		}
		merged = []byte(backup.Wallet)
		result, err = countAll(merged)
		if err != nil {
			return nil, err
		}
	} else {
		merged, result, err = walletdata.Merge(current, []byte(backup.Wallet), in.WalletPassword)
		if err != nil {
			return nil, err
		}
	}
	if missing || result.AccountsAdded > 0 || result.PreferencesUpdated > 0 {
		if err := walletdata.WriteFileAtomically(in.WalletPath, merged); err != nil {
			return nil, err
		}
	}
	return map[string]any{"wallet": result, "settings": backup.Settings, "created": backup.Created, "wallet_was_missing": missing}, nil
}

// countAll describes a wallet that was written whole.
func countAll(wallet []byte) (walletdata.Imported, error) {
	var parsed struct {
		Accounts    []json.RawMessage          `json:"accounts"`
		Preferences map[string]json.RawMessage `json:"preferences"`
	}
	if err := json.Unmarshal(wallet, &parsed); err != nil {
		return walletdata.Imported{}, err
	}
	return walletdata.Imported{AccountsAdded: len(parsed.Accounts), PreferencesUpdated: len(parsed.Preferences)}, nil
}
