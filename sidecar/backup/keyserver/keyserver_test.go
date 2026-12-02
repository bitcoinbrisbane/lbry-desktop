package keyserver

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/ProtonMail/go-crypto/openpgp"
	"github.com/ProtonMail/go-crypto/openpgp/armor"
)

func armoredPublic(t *testing.T, entities ...*openpgp.Entity) string {
	t.Helper()
	var out bytes.Buffer
	writer, _ := armor.Encode(&out, openpgp.PublicKeyType, nil)
	for _, entity := range entities {
		if err := entity.Serialize(writer); err != nil {
			t.Fatal(err)
		}
	}
	writer.Close()
	return out.String()
}

func newEntity(t *testing.T, email string) *openpgp.Entity {
	t.Helper()
	entity, err := openpgp.NewEntity("Tester", "", email, nil)
	if err != nil {
		t.Fatal(err)
	}
	return entity
}

func serve(t *testing.T, status int, body string, seen *string) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if seen != nil {
			*seen = r.URL.Path + "?" + r.URL.RawQuery
		}
		w.WriteHeader(status)
		w.Write([]byte(body))
	}))
	t.Cleanup(server.Close)
	return server
}

func TestLookupByEmailAndByFingerprint(t *testing.T) {
	entity := newEntity(t, "me@example.com")
	fingerprint := strings.ToUpper(strings.ReplaceAll(formatFingerprint(entity), " ", ""))
	var seen string
	server := serve(t, 200, armoredPublic(t, entity), &seen)

	key, err := Lookup(context.Background(), nil, server.URL, "me@example.com")
	if err != nil || key.Fingerprint != fingerprint || len(key.UserIDs) != 1 || !strings.Contains(key.UserIDs[0], "me@example.com") {
		t.Fatalf("%+v %v", key, err)
	}
	if !strings.HasPrefix(seen, "/pks/lookup?") || !strings.Contains(seen, "op=get") || !strings.Contains(seen, "search=me%40example.com") {
		t.Errorf("request %q", seen)
	}

	// A fingerprint, typed with spaces and a lower case, is asked for as 0x and must match what comes back.
	spaced := strings.ToLower(fingerprint[:20] + " " + fingerprint[20:])
	if key, err := Lookup(context.Background(), nil, server.URL, spaced); err != nil || key.Fingerprint != fingerprint {
		t.Errorf("%+v %v", key, err)
	}
	if !strings.Contains(seen, "search=0x"+fingerprint) {
		t.Errorf("request %q", seen)
	}
}

func TestLookupDoesNotTrustTheServer(t *testing.T) {
	entity := newEntity(t, "a@example.com")
	other := newEntity(t, "b@example.com")
	wanted := strings.ToUpper(formatFingerprint(other))

	for name, tc := range map[string]struct {
		status int
		body   string
		query  string
	}{
		"another key than the fingerprint": {200, armoredPublic(t, entity), wanted},
		"two keys":                         {200, armoredPublic(t, entity, other), "a@example.com"},
		"not found":                        {404, "", "a@example.com"},
		"server error":                     {500, "", "a@example.com"},
		"not a key":                        {200, "<html>hello</html>", "a@example.com"},
		"empty query":                      {200, armoredPublic(t, entity), "  "},
	} {
		server := serve(t, tc.status, tc.body, nil)
		if key, err := Lookup(context.Background(), nil, server.URL, tc.query); err == nil {
			t.Errorf("%s: expected an error, got %+v", name, key)
		}
	}
}

func TestOnlyHTTPSOrThisComputer(t *testing.T) {
	for _, address := range []string{"http://keys.example.com", "ftp://keys.example.com", "keys.example.com"} {
		if _, err := Lookup(context.Background(), nil, address, "a@example.com"); err == nil {
			t.Errorf("%s: expected an error", address)
		}
	}
}

func formatFingerprint(entity *openpgp.Entity) string {
	var out strings.Builder
	for _, b := range entity.PrimaryKey.Fingerprint {
		out.WriteString(strings.ToUpper(string("0123456789abcdef"[b>>4]) + string("0123456789abcdef"[b&15])))
	}
	return out.String()
}
