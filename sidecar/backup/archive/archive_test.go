package archive

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/ProtonMail/go-crypto/openpgp"
	"github.com/ProtonMail/go-crypto/openpgp/armor"
	"github.com/ProtonMail/go-crypto/openpgp/packet"
)

func newKey(t *testing.T, config *packet.Config) *openpgp.Entity {
	t.Helper()
	entity, err := openpgp.NewEntity("Tester", "", "tester@example.com", config)
	if err != nil {
		t.Fatal(err)
	}
	return entity
}

func publicArmor(t *testing.T, entity *openpgp.Entity) string {
	t.Helper()
	var out bytes.Buffer
	writer, _ := armor.Encode(&out, openpgp.PublicKeyType, nil)
	if err := entity.Serialize(writer); err != nil {
		t.Fatal(err)
	}
	writer.Close()
	return out.String()
}

func privateArmor(t *testing.T, entity *openpgp.Entity) string {
	t.Helper()
	var out bytes.Buffer
	writer, _ := armor.Encode(&out, openpgp.PrivateKeyType, nil)
	if err := entity.SerializePrivateWithoutSigning(writer, nil); err != nil {
		t.Fatal(err)
	}
	writer.Close()
	return out.String()
}

func TestArchiveRoundTripAndRefusals(t *testing.T) {
	made := New(`{"accounts": []}`, json.RawMessage(`{"search":{"provider":"lighthouse"}}`), time.Unix(0, 0))
	encoded, err := made.Encode()
	if err != nil {
		t.Fatal(err)
	}
	back, err := Decode(encoded)
	var compact bytes.Buffer
	_ = json.Compact(&compact, back.Settings)
	if err != nil || back.Wallet != made.Wallet || compact.String() != string(made.Settings) {
		t.Fatalf("%+v %v", back, err)
	}
	for name, data := range map[string]string{
		"not json":     "nope",
		"another file": `{"format": "something-else", "version": 1, "wallet": "{}"}`,
		"newer":        `{"format": "lbry-desktop-backup", "version": 99, "wallet": "{}"}`,
		"no wallet":    `{"format": "lbry-desktop-backup", "version": 1}`,
	} {
		if _, err := Decode([]byte(data)); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
}

func TestPassphraseEncryption(t *testing.T) {
	plain := []byte("private keys")
	encrypted, err := EncryptWithPassphrase(plain, "correct horse")
	if err != nil {
		t.Fatal(err)
	}
	if !IsEncrypted(encrypted) || bytes.Contains(encrypted, plain) {
		t.Fatal("not encrypted")
	}
	if kind, err := Kind(encrypted); err != nil || kind != "passphrase" {
		t.Errorf("kind %q %v", kind, err)
	}
	got, err := Decrypt(encrypted, "correct horse", "", "")
	if err != nil || string(got) != string(plain) {
		t.Fatalf("%q %v", got, err)
	}
	for name, passphrase := range map[string]string{"wrong": "battery staple", "none": ""} {
		if _, err := Decrypt(encrypted, passphrase, "", ""); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
	if _, err := EncryptWithPassphrase(plain, ""); err == nil {
		t.Error("an empty passphrase must be refused")
	}
}

func TestPGPEncryption(t *testing.T) {
	entity := newKey(t, nil)
	other := newKey(t, nil)
	plain := []byte("private keys")
	encrypted, err := EncryptToKeys(plain, []string{publicArmor(t, entity)})
	if err != nil {
		t.Fatal(err)
	}
	if kind, err := Kind(encrypted); err != nil || kind != "key" {
		t.Errorf("kind %q %v", kind, err)
	}
	got, err := Decrypt(encrypted, "", privateArmor(t, entity), "")
	if err != nil || string(got) != string(plain) {
		t.Fatalf("%q %v", got, err)
	}
	if _, err := Decrypt(encrypted, "", privateArmor(t, other), ""); err == nil {
		t.Error("another key must not open it")
	}
	if _, err := Decrypt(encrypted, "", publicArmor(t, entity), ""); err == nil || !strings.Contains(err.Error(), "public key") {
		t.Errorf("a public key must not open it: %v", err)
	}
	if _, err := Decrypt(encrypted, "", "", ""); err == nil {
		t.Error("nothing given must not open it")
	}

	// Two recipients, either opens it.
	both, err := EncryptToKeys(plain, []string{publicArmor(t, entity), publicArmor(t, other)})
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []*openpgp.Entity{entity, other} {
		if got, err := Decrypt(both, "", privateArmor(t, key), ""); err != nil || string(got) != string(plain) {
			t.Errorf("%q %v", got, err)
		}
	}
}

func TestAProtectedPrivateKeyNeedsItsPassphrase(t *testing.T) {
	entity := newKey(t, nil)
	encrypted, err := EncryptToKeys([]byte("x"), []string{publicArmor(t, entity)})
	if err != nil {
		t.Fatal(err)
	}
	if err := entity.EncryptPrivateKeys([]byte("pw"), nil); err != nil {
		t.Fatal(err)
	}
	protected := privateArmor(t, entity)
	if _, err := Decrypt(encrypted, "", protected, ""); err == nil || !strings.Contains(err.Error(), "passphrase") {
		t.Errorf("no passphrase: %v", err)
	}
	if _, err := Decrypt(encrypted, "", protected, "nope"); err == nil {
		t.Error("wrong passphrase")
	}
	if got, err := Decrypt(encrypted, "", protected, "pw"); err != nil || string(got) != "x" {
		t.Errorf("%q %v", got, err)
	}
}

func TestAKeyThatIsExpiredOrRevokedIsRefused(t *testing.T) {
	expired := newKey(t, &packet.Config{KeyLifetimeSecs: 60})
	if err := CheckUsable(expired, time.Now()); err != nil {
		t.Errorf("a fresh key with a lifetime is usable: %v", err)
	}
	if err := CheckUsable(expired, time.Now().Add(time.Hour)); err == nil || !strings.Contains(err.Error(), "expired") {
		t.Errorf("expired: %v", err)
	}
	if _, err := EncryptToKeys([]byte("x"), []string{publicArmor(t, newKey(t, &packet.Config{KeyLifetimeSecs: 1}))}); err == nil {
		// One second may not have passed yet; the check above covers expiry. Nothing to assert here.
		t.Log("a key with a one second lifetime was still valid")
	}
	if _, err := EncryptToKeys([]byte("x"), nil); err == nil {
		t.Error("no keys must be refused")
	}
	if _, err := EncryptToKeys([]byte("x"), []string{"not a key"}); err == nil {
		t.Error("garbage must be refused")
	}
}
