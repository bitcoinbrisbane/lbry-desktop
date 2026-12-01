package nodeid

import (
	"bytes"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"
)

func TestNodeIDIsTheSameAfterARestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "data", "dht_node_id")
	first, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	second, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if first != second {
		t.Fatalf("%x then %x", first, second)
	}
	if first == [Size]byte{} {
		t.Fatal("the ID is all zeros")
	}
}

func TestNodeIDFileIsPrivateAndLeavesNoTemporaryFile(t *testing.T) {
	directory := t.TempDir()
	path := filepath.Join(directory, "dht_node_id")
	if _, err := Load(path); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("%v %v", info, err)
	}
	entries, _ := os.ReadDir(directory)
	if len(entries) != 1 {
		t.Fatalf("files: %v", entries)
	}
}

func TestACorruptNodeIDFileGetsANewID(t *testing.T) {
	for name, content := range map[string]string{
		"not hex":   "this is not an id\n",
		"too short": "abcd\n",
		"empty":     "",
		"too long":  hex.EncodeToString(make([]byte, Size+1)),
	} {
		path := filepath.Join(t.TempDir(), "dht_node_id")
		os.WriteFile(path, []byte(content), 0o600)
		id, err := Load(path)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		again, _ := Load(path)
		if id != again {
			t.Errorf("%s: the new ID was not saved", name)
		}
	}
}

func TestAnExistingIDIsKept(t *testing.T) {
	want := bytes.Repeat([]byte{0xab}, Size)
	path := filepath.Join(t.TempDir(), "dht_node_id")
	os.WriteFile(path, []byte(hex.EncodeToString(want)+"\n"), 0o600)
	id, err := Load(path)
	if err != nil || !bytes.Equal(id[:], want) {
		t.Fatalf("%x %v", id, err)
	}
}
