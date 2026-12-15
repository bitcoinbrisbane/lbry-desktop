// TEMPORARY: goes with sidecar/backup, see bitcoinbrisbane/lbry-desktop#858.
//
// Fetches a public key from an OpenPGP key server (HKP), so a backup can be encrypted to it. This is an outbound
// request that tells the server which key or email was asked for, so it is only made when the person chose PGP.
package keyserver

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/ProtonMail/go-crypto/openpgp"

	"lbry/backup/archive"
)

const DefaultServer = "https://keys.openpgp.org"

// Key is a key found on a server, with what the person needs to see before trusting it.
type Key struct {
	Fingerprint string   `json:"fingerprint"`
	UserIDs     []string `json:"user_ids"`
	Created     string   `json:"created"`
	Armored     string   `json:"armored"`
}

var fingerprintPattern = regexp.MustCompile(`^(0x)?[0-9a-fA-F]{40}$`)

// normalise turns what the person typed into an HKP search, and says whether it was a fingerprint (which the key
// found must then match).
func normalise(query string) (search string, fingerprint string) {
	query = strings.TrimSpace(query)
	compact := strings.ReplaceAll(query, " ", "")
	if fingerprintPattern.MatchString(compact) {
		fingerprint = strings.ToUpper(strings.TrimPrefix(strings.ToLower(compact), "0x"))
		return "0x" + fingerprint, fingerprint
	}
	return query, ""
}

func allowed(server *url.URL) error {
	if server.Scheme == "https" {
		return nil
	}
	// Plain HTTP only for a key server on this computer, so a key cannot be swapped on the way.
	if server.Scheme == "http" {
		host := server.Hostname()
		if host == "localhost" {
			return nil
		}
		if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
			return nil
		}
	}
	return errors.New("the key server must be an https address")
}

// Lookup asks the server for the key of an email address or a fingerprint. It succeeds only for exactly one key
// that can be used now; with a fingerprint the key must have that fingerprint.
func Lookup(ctx context.Context, client *http.Client, server string, query string) (Key, error) {
	if strings.TrimSpace(query) == "" {
		return Key{}, errors.New("give an email address or a fingerprint")
	}
	if server == "" {
		server = DefaultServer
	}
	base, err := url.Parse(server)
	if err != nil || base.Host == "" {
		return Key{}, errors.New("the key server address is not valid")
	}
	if err := allowed(base); err != nil {
		return Key{}, err
	}
	search, fingerprint := normalise(query)
	if client == nil {
		client = &http.Client{Timeout: 20 * time.Second}
	}
	endpoint := base.JoinPath("pks", "lookup")
	endpoint.RawQuery = url.Values{"op": {"get"}, "options": {"mr"}, "search": {search}}.Encode()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return Key{}, err
	}
	response, err := client.Do(request)
	if err != nil {
		return Key{}, fmt.Errorf("the key server did not answer: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNotFound {
		return Key{}, errors.New("the key server has no key for that")
	}
	if response.StatusCode != http.StatusOK {
		return Key{}, fmt.Errorf("the key server answered %d", response.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return Key{}, err
	}
	entities, err := openpgp.ReadArmoredKeyRing(bytes.NewReader(body))
	if err != nil {
		return Key{}, fmt.Errorf("the key server sent something that is not a key: %w", err)
	}
	if len(entities) != 1 {
		return Key{}, fmt.Errorf("%d keys match: give the key's fingerprint instead", len(entities))
	}
	entity := entities[0]
	found := strings.ToUpper(fmt.Sprintf("%x", entity.PrimaryKey.Fingerprint))
	if fingerprint != "" && found != fingerprint {
		return Key{}, fmt.Errorf("the key server sent a key with another fingerprint (%s)", found)
	}
	if err := archive.CheckUsable(entity, time.Now()); err != nil {
		return Key{}, err
	}
	ids := []string{}
	for _, identity := range entity.Identities {
		ids = append(ids, identity.Name)
	}
	return Key{Fingerprint: found, UserIDs: ids, Created: entity.PrimaryKey.CreationTime.UTC().Format(time.RFC3339), Armored: string(body)}, nil
}
