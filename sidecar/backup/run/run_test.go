package run

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ProtonMail/go-crypto/openpgp"
	"github.com/ProtonMail/go-crypto/openpgp/armor"
)

func do(t *testing.T, command string, request any) (bool, map[string]any, string) {
	t.Helper()
	body, _ := json.Marshal(request)
	var out struct {
		OK     bool           `json:"ok"`
		Result map[string]any `json:"result"`
		Error  string         `json:"error"`
	}
	if err := json.Unmarshal(Do(command, body), &out); err != nil {
		t.Fatal(err)
	}
	return out.OK, out.Result, out.Error
}

func walletFile(t *testing.T, dir, name, accounts, preferences string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	content := `{"name": "W", "preferences": ` + preferences + `, "accounts": [` + accounts + `]}`
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

const accountOne = `{"name": "one", "public_key": "K1", "seed": "S1", "private_key": "P1", "encrypted": false}`
const accountTwo = `{"name": "two", "public_key": "K2", "seed": "SECRET-SEED-TWO-MARKER", "private_key": "P2", "encrypted": false}`

func TestBackupAndRestoreWithEveryKindOfEncryption(t *testing.T) {
	entity, _ := openpgp.NewEntity("T", "", "t@example.com", nil)
	var pub, priv bytes.Buffer
	w, _ := armor.Encode(&pub, openpgp.PublicKeyType, nil)
	entity.Serialize(w)
	w.Close()
	w, _ = armor.Encode(&priv, openpgp.PrivateKeyType, nil)
	entity.SerializePrivate(w, nil)
	w.Close()

	for name, tc := range map[string]struct {
		encryption Encryption
		restore    map[string]any
		needs      string
	}{
		"none":       {Encryption{Mode: "none"}, map[string]any{}, ""},
		"passphrase": {Encryption{Mode: "passphrase", Passphrase: "pw"}, map[string]any{"passphrase": "pw"}, "passphrase"},
		"pgp":        {Encryption{Mode: "pgp", PublicKeys: []string{pub.String()}}, map[string]any{"private_key": priv.String()}, "key"},
	} {
		dir := t.TempDir()
		oldWallet := walletFile(t, dir, "old", accountOne+","+accountTwo, `{"shared": {"ts": 9, "value": {"following": ["a"]}}}`)
		file := filepath.Join(dir, "backup")
		ok, result, errText := do(t, "export", ExportRequest{WalletPath: oldWallet, OutPath: file, Settings: json.RawMessage(`{"search":"lighthouse"}`), Encryption: tc.encryption})
		if !ok {
			t.Fatalf("%s: export: %s", name, errText)
		}
		if result["encryption"] != tc.encryption.Mode {
			t.Errorf("%s: %v", name, result)
		}
		info, _ := os.Stat(file)
		raw, _ := os.ReadFile(file)
		if info.Mode().Perm() != 0o600 || (tc.needs != "" && (bytes.Contains(raw, []byte("SECRET-SEED-TWO-MARKER")) || !strings.HasPrefix(string(raw), "-----BEGIN PGP MESSAGE-----"))) {
			t.Errorf("%s: mode %v, leaks %v", name, info.Mode(), bytes.Contains(raw, []byte("SECRET-SEED-TWO-MARKER")))
		}

		_, inspected, _ := do(t, "inspect", map[string]any{"path": file})
		if tc.needs == "" && inspected["encrypted"] != false || tc.needs != "" && inspected["needs"] != tc.needs {
			t.Errorf("%s: inspect %v", name, inspected)
		}

		// The new device has account one only. Restoring adds two and the following.
		newWallet := walletFile(t, dir, "new", accountOne, `{}`)
		request := map[string]any{"wallet_path": newWallet, "in_path": file}
		for k, v := range tc.restore {
			request[k] = v
		}
		ok, restored, errText := do(t, "import", request)
		if !ok {
			t.Fatalf("%s: import: %s", name, errText)
		}
		walletResult := restored["wallet"].(map[string]any)
		if walletResult["accounts_added"] != float64(1) || walletResult["preferences_updated"] != float64(1) {
			t.Errorf("%s: %v", name, restored)
		}
		if settings, _ := json.Marshal(restored["settings"]); !strings.Contains(string(settings), "lighthouse") {
			t.Errorf("%s: settings %s", name, settings)
		}
		saved, _ := os.ReadFile(newWallet)
		if !strings.Contains(string(saved), "SECRET-SEED-TWO-MARKER") || !strings.Contains(string(saved), "following") {
			t.Errorf("%s: wallet %s", name, saved)
		}

		if tc.needs != "" {
			// Without what opens it, nothing changes.
			before, _ := os.ReadFile(newWallet)
			if ok, _, _ := do(t, "import", map[string]any{"wallet_path": newWallet, "in_path": file}); ok {
				t.Errorf("%s: imported without the secret", name)
			}
			if after, _ := os.ReadFile(newWallet); string(before) != string(after) {
				t.Errorf("%s: the wallet changed", name)
			}
		}
	}
}

func TestRestoreOntoANewDeviceWithNoWallet(t *testing.T) {
	dir := t.TempDir()
	old := walletFile(t, dir, "old", accountOne+","+accountTwo, `{"shared": {"ts": 1, "value": 1}}`)
	file := filepath.Join(dir, "backup")
	if ok, _, e := do(t, "export", ExportRequest{WalletPath: old, OutPath: file}); !ok {
		t.Fatal(e)
	}
	target := filepath.Join(dir, "does", "not")
	os.MkdirAll(filepath.Dir(target), 0o700)
	ok, result, e := do(t, "import", map[string]any{"wallet_path": target, "in_path": file})
	if !ok || result["wallet_was_missing"] != true {
		t.Fatalf("%v %s", result, e)
	}
	if content, _ := os.ReadFile(target); !strings.Contains(string(content), "SECRET-SEED-TWO-MARKER") {
		t.Errorf("%s", content)
	}
}

func TestBadRequestsAreAnswersNotCrashes(t *testing.T) {
	for command, request := range map[string]any{
		"nothing":    nil,
		"export":     map[string]any{},
		"import":     map[string]any{"wallet_path": "x"},
		"inspect":    map[string]any{"path": "/does/not/exist"},
		"lookup-key": map[string]any{"query": ""},
	} {
		c := command
		if command == "nothing" {
			c = "unknown"
		}
		if ok, _, e := do(t, c, request); ok || e == "" {
			t.Errorf("%s: expected an error", command)
		}
	}
}
