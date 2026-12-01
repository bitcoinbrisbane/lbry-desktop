// TEMPORARY: replaced by the daemon's blob download client (bitcoinbrisbane/lbry-desktop#807, lbry-daemon).
// Delete with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package blobclient

import (
	"bytes"
	"context"
	"crypto/sha512"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"time"

	"lbry/seeder/blobstore"
)

const (
	// The reply to a request is a few hundred bytes. A peer that sends more before the blob is not following the protocol.
	maxReplyBytes = 64 * 1024
	// DefaultTimeout is how long one blob may take from the first byte sent to the last received.
	DefaultTimeout = 60 * time.Second
)

var (
	// ErrNotFound is a peer saying it does not hold the blob.
	ErrNotFound = errors.New("the peer does not have the blob")
	// ErrBadBlob is a peer sending bytes that are not the blob that was asked for.
	ErrBadBlob = errors.New("the peer sent a blob that does not match its hash")
)

// Client fetches blobs from other nodes in the blob exchange protocol.
type Client struct {
	// Timeout bounds one fetch, dialling included. Zero means DefaultTimeout.
	Timeout time.Duration
}

// Fetch asks the peer at address for one blob and returns its bytes once they match the hash. maxLength is the
// longest blob the caller will take, so a peer cannot make it read a gigabyte. Nothing the peer sends is trusted:
// the length is bounded before any of it is read, and the bytes must hash to the blob hash.
func (client *Client) Fetch(ctx context.Context, address, hash string, maxLength int) ([]byte, error) {
	if !blobstore.ValidHash(hash) {
		return nil, errors.New("invalid blob hash")
	}
	if maxLength <= 0 || maxLength > blobstore.MaxBlobSize {
		maxLength = blobstore.MaxBlobSize
	}
	timeout := client.Timeout
	if timeout <= 0 {
		timeout = DefaultTimeout
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	var dialer net.Dialer
	conn, err := dialer.DialContext(ctx, "tcp", address)
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	deadline, _ := ctx.Deadline()
	conn.SetDeadline(deadline)
	// Cancelling the context closes the connection, so a stuck read ends at once.
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()

	// The same request lbrynet makes: is it there, at no charge, and send it.
	request, err := json.Marshal(map[string]any{
		"requested_blobs":        []string{hash},
		"blob_data_payment_rate": 0.0,
		"requested_blob":         hash,
	})
	if err != nil {
		return nil, err
	}
	if _, err := conn.Write(request); err != nil {
		return nil, err
	}

	reply, rest, err := readObject(conn)
	if err != nil {
		return nil, err
	}
	var parsed struct {
		IncomingBlob *struct {
			BlobHash string `json:"blob_hash"`
			Length   int64  `json:"length"`
			Error    string `json:"error"`
		} `json:"incoming_blob"`
	}
	if err := json.Unmarshal(reply, &parsed); err != nil {
		return nil, fmt.Errorf("the peer's reply is not JSON: %w", err)
	}
	incoming := parsed.IncomingBlob
	if incoming == nil {
		return nil, ErrNotFound
	}
	if incoming.Error != "" {
		return nil, ErrNotFound
	}
	if incoming.BlobHash != "" && incoming.BlobHash != hash {
		return nil, ErrBadBlob
	}
	if incoming.Length <= 0 || incoming.Length > int64(maxLength) {
		return nil, fmt.Errorf("the peer announced a blob of %d bytes, more than the %d allowed", incoming.Length, maxLength)
	}
	length := int(incoming.Length)
	if len(rest) > length {
		return nil, ErrBadBlob
	}

	data := make([]byte, length)
	copy(data, rest)
	if _, err := io.ReadFull(conn, data[len(rest):]); err != nil {
		return nil, err
	}
	sum := sha512.Sum384(data)
	if hex.EncodeToString(sum[:]) != hash {
		return nil, ErrBadBlob
	}
	return data, nil
}

// readObject reads one JSON object from the connection and returns it, with whatever bytes came after it in the
// same reads: those are the start of the blob. There is no length or newline after the JSON, so the end is found by
// matching its braces.
func readObject(conn io.Reader) (object, rest []byte, err error) {
	var scanner objectScanner
	var buffer bytes.Buffer
	chunk := make([]byte, 4096)
	for buffer.Len() < maxReplyBytes {
		n, readErr := conn.Read(chunk)
		if n > 0 {
			offset := buffer.Len()
			buffer.Write(chunk[:n])
			if end, done, bad := scanner.feed(buffer.Bytes()[offset:]); bad {
				return nil, nil, errors.New("the peer's reply is not a JSON object")
			} else if done {
				all := buffer.Bytes()
				return append([]byte(nil), all[:offset+end]...), append([]byte(nil), all[offset+end:]...), nil
			}
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				return nil, nil, io.ErrUnexpectedEOF
			}
			return nil, nil, readErr
		}
	}
	return nil, nil, errors.New("the peer's reply is too long")
}

// objectScanner finds the end of a JSON object in a stream, a piece at a time.
type objectScanner struct {
	started  bool
	depth    int
	inString bool
	escaped  bool
}

// feed looks at the next piece. When the object ends inside it, done is true and end is the offset just after it.
// bad is true when the stream cannot be a JSON object.
func (scanner *objectScanner) feed(piece []byte) (end int, done, bad bool) {
	for i, b := range piece {
		if !scanner.started {
			switch b {
			case ' ', '\t', '\r', '\n':
				continue
			case '{':
				scanner.started = true
				scanner.depth = 1
				continue
			}
			return 0, false, true
		}
		if scanner.inString {
			switch {
			case scanner.escaped:
				scanner.escaped = false
			case b == '\\':
				scanner.escaped = true
			case b == '"':
				scanner.inString = false
			}
			continue
		}
		switch b {
		case '"':
			scanner.inString = true
		case '{', '[':
			scanner.depth++
		case '}', ']':
			scanner.depth--
			if scanner.depth == 0 {
				return i + 1, true, false
			}
		}
	}
	return 0, false, false
}
