package walletdata

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"lbry/backup/crypto"
)

func account(name, key, seed string) string {
	return `{"name": "` + name + `", "public_key": "` + key + `", "seed": "` + seed + `", "private_key": "P-` + name + `", "encrypted": false, "extra_account": 1}`
}

func wallet(accounts, preferences string) string {
	return `{"version": 1, "name": "W", "extra_wallet": [1], "preferences": ` + preferences + `, "accounts": [` + accounts + `]}`
}

func parse(t *testing.T, content []byte) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(content, &out); err != nil {
		t.Fatalf("not JSON: %v\n%s", err, content)
	}
	return out
}

func TestMergeMovesAWalletAndKeepsWhatItDoesNotKnow(t *testing.T) {
	current := wallet(account("one", "K1", "S1"), `{"shared": {"ts": 10, "value": {"following": []}}, "local": {"ts": 9, "value": {"mine": true}}}`)
	incoming := wallet(account("one", "K1", "S1")+","+account("two", "K2", "S2"),
		`{"shared": {"ts": 50, "value": {"following": ["a", "b"]}}, "local": {"ts": 1, "value": {}}}`)
	merged, result, err := Merge([]byte(current), []byte(incoming), "")
	if err != nil {
		t.Fatal(err)
	}
	if result != (Imported{AccountsAdded: 1, AccountsSkipped: 1, PreferencesUpdated: 1}) {
		t.Errorf("%+v", result)
	}
	out := parse(t, merged)
	accounts := out["accounts"].([]any)
	if len(accounts) != 2 || accounts[1].(map[string]any)["seed"] != "S2" || accounts[0].(map[string]any)["extra_account"] != float64(1) {
		t.Errorf("accounts %v", accounts)
	}
	if out["extra_wallet"] == nil || out["name"] != "W" {
		t.Errorf("an unknown field was lost: %v", out)
	}
	preferences := out["preferences"].(map[string]any)
	if len(preferences["shared"].(map[string]any)["value"].(map[string]any)["following"].([]any)) != 2 {
		t.Errorf("newer following not taken: %v", preferences["shared"])
	}
	if preferences["local"].(map[string]any)["value"].(map[string]any)["mine"] != true {
		t.Errorf("an older preference replaced a newer one: %v", preferences["local"])
	}
	// Again: nothing to do, and the content is returned as it was.
	again, result, err := Merge(merged, []byte(incoming), "")
	if err != nil || result != (Imported{AccountsSkipped: 2}) || string(again) != string(merged) {
		t.Errorf("%+v %v", result, err)
	}
}

func TestMergeRefusesBadDataAndReturnsNothing(t *testing.T) {
	current := wallet(account("one", "K1", "S1"), `{}`)
	for name, data := range map[string]string{
		"not json":            "nope",
		"not a wallet":        `{"x": 1}`,
		"no public key":       wallet(`{"name": "x"}`, `{}`),
		"accounts not a list": `{"accounts": 5}`,
	} {
		if merged, _, err := Merge([]byte(current), []byte(data), ""); err == nil || merged != nil {
			t.Errorf("%s: expected an error", name)
		}
	}
	if _, _, err := Merge([]byte("nope"), []byte(wallet("", `{}`)), ""); err == nil {
		t.Error("a wallet file that is not JSON must be refused")
	}
}

func TestMergeEncryptedAccounts(t *testing.T) {
	iv, _ := crypto.NewIV()
	locked := `{"name": "lock", "public_key": "K2", "seed": "` + crypto.Encrypt("hunter2", "SECRET", iv[:]) + `", "private_key": "", "encrypted": true}`
	incoming := []byte(wallet(locked, `{}`))
	current := []byte(wallet(account("one", "K1", "S1"), `{}`))

	for name, password := range map[string]string{"none": "", "wrong": "nope"} {
		if _, _, err := Merge(current, incoming, password); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
	merged, result, err := Merge(current, incoming, "hunter2")
	if err != nil || result.AccountsAdded != 1 {
		t.Fatalf("%+v %v", result, err)
	}
	added := parse(t, merged)["accounts"].([]any)[1].(map[string]any)
	if added["seed"] != "SECRET" || added["encrypted"] != false {
		t.Errorf("%v", added)
	}

	// Into a wallet that is itself encrypted: refused.
	encrypted := []byte(wallet(strings.Replace(account("one", "K1", "S1"), `"encrypted": false`, `"encrypted": true`, 1), `{}`))
	if _, _, err := Merge(encrypted, []byte(wallet(account("two", "K2", "S2"), `{}`)), ""); err == nil {
		t.Error("expected an error")
	}
	// Preferences alone can go into an encrypted wallet.
	if _, result, err := Merge(encrypted, []byte(wallet("", `{"p": {"ts": 1, "value": 1}}`)), ""); err != nil || result.PreferencesUpdated != 1 {
		t.Errorf("%+v %v", result, err)
	}
}

func TestWriteFileAtomicallyKeepsTheMode(t *testing.T) {
	path := filepath.Join(t.TempDir(), "w")
	if err := os.WriteFile(path, []byte("old"), 0o640); err != nil {
		t.Fatal(err)
	}
	if err := WriteFileAtomically(path, []byte("new")); err != nil {
		t.Fatal(err)
	}
	info, _ := os.Stat(path)
	content, _ := os.ReadFile(path)
	if string(content) != "new" || info.Mode().Perm() != 0o640 {
		t.Errorf("%q %v", content, info.Mode())
	}
	fresh := filepath.Join(t.TempDir(), "fresh")
	WriteFileAtomically(fresh, []byte("x"))
	if info, _ := os.Stat(fresh); info.Mode().Perm() != 0o600 {
		t.Errorf("a new file is %v", info.Mode())
	}
}
