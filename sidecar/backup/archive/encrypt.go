package archive

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/ProtonMail/go-crypto/openpgp"
	"github.com/ProtonMail/go-crypto/openpgp/armor"
	"github.com/ProtonMail/go-crypto/openpgp/packet"
)

// Both kinds of encryption produce an ASCII-armored OpenPGP message, so `gpg --decrypt` opens either.
const armorType = "PGP MESSAGE"

func config() *packet.Config {
	return &packet.Config{DefaultCipher: packet.CipherAES256, Time: time.Now}
}

// IsEncrypted tells whether the file is an OpenPGP message and not a plain archive.
func IsEncrypted(data []byte) bool {
	return bytes.HasPrefix(bytes.TrimSpace(data), []byte("-----BEGIN PGP MESSAGE-----"))
}

// Kind says what a message needs to be opened: "passphrase" or "key".
func Kind(data []byte) (string, error) {
	block, err := armor.Decode(bytes.NewReader(bytes.TrimSpace(data)))
	if err != nil {
		return "", fmt.Errorf("this is not an encrypted backup: %w", err)
	}
	kind := ""
	stop := errors.New("stop")
	_, err = openpgp.ReadMessage(block.Body, openpgp.EntityList{}, func(keys []openpgp.Key, symmetric bool) ([]byte, error) {
		if symmetric {
			kind = "passphrase"
		}
		return nil, stop
	}, config())
	if kind == "" && err != nil {
		// A message to keys we do not have is reported as an error after the prompt was not asked.
		kind = "key"
	}
	if kind == "" {
		return "", errors.New("this is not an encrypted backup")
	}
	return kind, nil
}

// EncryptWithPassphrase encrypts so that the passphrase opens it.
func EncryptWithPassphrase(plain []byte, passphrase string) ([]byte, error) {
	if passphrase == "" {
		return nil, errors.New("the passphrase is empty")
	}
	var out bytes.Buffer
	encoder, err := armor.Encode(&out, armorType, nil)
	if err != nil {
		return nil, err
	}
	writer, err := openpgp.SymmetricallyEncrypt(encoder, []byte(passphrase), &openpgp.FileHints{IsBinary: true}, config())
	if err != nil {
		return nil, err
	}
	if _, err := writer.Write(plain); err != nil {
		return nil, err
	}
	if err := writer.Close(); err != nil {
		return nil, err
	}
	if err := encoder.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// EncryptToKeys encrypts so that any of the keys' private halves opens it. The keys are ASCII-armored public
// keys; each must be valid now (not revoked, not expired) and able to encrypt.
func EncryptToKeys(plain []byte, armoredKeys []string) ([]byte, error) {
	if len(armoredKeys) == 0 {
		return nil, errors.New("no public key was given")
	}
	var recipients openpgp.EntityList
	for _, key := range armoredKeys {
		entities, err := openpgp.ReadArmoredKeyRing(strings.NewReader(key))
		if err != nil {
			return nil, fmt.Errorf("a public key could not be read: %w", err)
		}
		for _, entity := range entities {
			if err := CheckUsable(entity, time.Now()); err != nil {
				return nil, err
			}
		}
		recipients = append(recipients, entities...)
	}
	var out bytes.Buffer
	encoder, err := armor.Encode(&out, armorType, nil)
	if err != nil {
		return nil, err
	}
	writer, err := openpgp.Encrypt(encoder, recipients, nil, &openpgp.FileHints{IsBinary: true}, config())
	if err != nil {
		return nil, err
	}
	if _, err := writer.Write(plain); err != nil {
		return nil, err
	}
	if err := writer.Close(); err != nil {
		return nil, err
	}
	if err := encoder.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// CheckUsable refuses a key that is revoked or expired, or has no key to encrypt to.
func CheckUsable(entity *openpgp.Entity, now time.Time) error {
	name := Describe(entity)
	if entity.Revoked(now) {
		return fmt.Errorf("the key %s is revoked", name)
	}
	if identity := entity.PrimaryIdentity(); identity != nil && identity.SelfSignature != nil && identity.SelfSignature.KeyLifetimeSecs != nil {
		expires := entity.PrimaryKey.CreationTime.Add(time.Duration(*identity.SelfSignature.KeyLifetimeSecs) * time.Second)
		if *identity.SelfSignature.KeyLifetimeSecs != 0 && now.After(expires) {
			return fmt.Errorf("the key %s has expired", name)
		}
	}
	if _, ok := entity.EncryptionKey(now); !ok {
		return fmt.Errorf("the key %s cannot encrypt", name)
	}
	return nil
}

// Describe is a key's fingerprint and its first user ID, for showing to the person.
func Describe(entity *openpgp.Entity) string {
	fingerprint := strings.ToUpper(fmt.Sprintf("%x", entity.PrimaryKey.Fingerprint))
	if identity := entity.PrimaryIdentity(); identity != nil {
		return fmt.Sprintf("%s (%s)", fingerprint, identity.Name)
	}
	return fingerprint
}

// Decrypt opens a message with a passphrase, or with an ASCII-armored private key (and its passphrase if it has
// one). Nothing is kept.
func Decrypt(data []byte, passphrase string, privateKey string, keyPassphrase string) ([]byte, error) {
	block, err := armor.Decode(bytes.NewReader(bytes.TrimSpace(data)))
	if err != nil {
		return nil, fmt.Errorf("this is not an encrypted backup: %w", err)
	}
	var keyring openpgp.EntityList
	if privateKey != "" {
		keyring, err = openpgp.ReadArmoredKeyRing(strings.NewReader(privateKey))
		if err != nil {
			return nil, fmt.Errorf("the private key could not be read: %w", err)
		}
		for _, entity := range keyring {
			if entity.PrivateKey == nil {
				return nil, errors.New("that is a public key: a private key is needed to open this backup")
			}
			if entity.PrivateKey.Encrypted {
				if keyPassphrase == "" {
					return nil, errors.New("the private key is protected: give its passphrase")
				}
				if err := entity.DecryptPrivateKeys([]byte(keyPassphrase)); err != nil {
					return nil, errors.New("the passphrase does not open the private key")
				}
			}
		}
	}
	tries := 0
	message, err := openpgp.ReadMessage(block.Body, keyring, func(keys []openpgp.Key, symmetric bool) ([]byte, error) {
		tries++
		if !symmetric || passphrase == "" || tries > 1 {
			return nil, errors.New("wrong passphrase")
		}
		return []byte(passphrase), nil
	}, config())
	if err != nil {
		switch {
		case privateKey == "" && passphrase == "":
			return nil, errors.New("this backup is encrypted: give the passphrase or the private key")
		case privateKey != "":
			return nil, errors.New("that private key does not open this backup")
		default:
			return nil, errors.New("the passphrase does not open this backup")
		}
	}
	return io.ReadAll(message.UnverifiedBody)
}
