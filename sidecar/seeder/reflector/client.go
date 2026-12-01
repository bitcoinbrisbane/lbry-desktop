// TEMPORARY: replaced by the daemon's reflector client (bitcoinbrisbane/lbry-desktop#809, lbry-daemon).
// Delete with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package reflector

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"time"

	"lbry/seeder/blobstore"
)

const (
	// The protocol version lbry-sdk speaks ("v2" in its source).
	protocolVersion = 1
	// A reply is a few hundred bytes, or a few kilobytes for a list of needed blobs.
	maxReplyBytes = 1 << 20
	// A stream of 2 MiB blobs: about 40 GB.
	maxBlobsPerStream = 20000
	// How long each step (one write, or waiting for one reply) may take.
	DefaultStepTimeout = 60 * time.Second
)

// Source is where the blobs to send come from.
type Source interface {
	Get(hash string) ([]byte, bool)
}

// Result says what a reflection did.
type Result struct {
	SentDescriptor bool  `json:"sent_descriptor"`
	Sent           int   `json:"sent"`    // blobs sent
	Skipped        int   `json:"skipped"` // blobs the server already had
	Bytes          int64 `json:"bytes"`
}

// Client pushes a stream to a reflector server: the descriptor first, then the blobs the server asks for.
type Client struct {
	// StepTimeout bounds each write and each wait for a reply. Zero means DefaultStepTimeout.
	StepTimeout time.Duration
}

type descriptor struct {
	Blobs []struct {
		BlobHash string `json:"blob_hash"`
		Length   int64  `json:"length"`
	} `json:"blobs"`
}

// Reflect sends the stream described by sdHash to the server at address. The descriptor and every blob it lists
// must be in the source, except that a blob the server does not ask for need not be. It only ever sends blobs that
// belong to the stream, whatever the server asks for.
func (client *Client) Reflect(ctx context.Context, address string, source Source, sdHash string) (Result, error) {
	var result Result
	sd, ok := source.Get(sdHash)
	if !ok {
		return result, errors.New("the stream descriptor is not held")
	}
	var parsed descriptor
	if err := json.Unmarshal(sd, &parsed); err != nil {
		return result, errors.New("the stream descriptor is not valid")
	}
	lengths := map[string]int{}
	var order []string
	for _, entry := range parsed.Blobs {
		if entry.BlobHash == "" {
			continue // the empty blob that ends every stream
		}
		if !blobstore.ValidHash(entry.BlobHash) || entry.Length <= 0 || entry.Length > blobstore.MaxBlobSize {
			return result, errors.New("the stream descriptor lists a blob that cannot be valid")
		}
		if _, seen := lengths[entry.BlobHash]; !seen {
			lengths[entry.BlobHash] = int(entry.Length)
			order = append(order, entry.BlobHash)
		}
		if len(order) > maxBlobsPerStream {
			return result, errors.New("the stream has too many blobs")
		}
	}

	step := client.StepTimeout
	if step <= 0 {
		step = DefaultStepTimeout
	}
	var dialer net.Dialer
	dialCtx, cancel := context.WithTimeout(ctx, step)
	conn, err := dialer.DialContext(dialCtx, "tcp", address)
	cancel()
	if err != nil {
		return result, err
	}
	defer conn.Close()
	// Cancelling stops a step that is waiting on the network.
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()

	session := &session{conn: conn, step: step, reader: &objectReader{r: conn}}
	fail := func(err error) (Result, error) {
		if ctx.Err() != nil {
			return result, ctx.Err()
		}
		return result, err
	}

	// Handshake.
	if err := session.write(mustJSON(map[string]any{"version": protocolVersion})); err != nil {
		return fail(err)
	}
	reply, err := session.read()
	if err != nil {
		return fail(err)
	}
	if version, ok := reply["version"].(float64); !ok || int(version) != protocolVersion {
		return fail(errors.New("the reflector does not speak a protocol version this client knows"))
	}

	// The descriptor.
	if err := session.write(mustJSON(map[string]any{"sd_blob_hash": sdHash, "sd_blob_size": len(sd)})); err != nil {
		return fail(err)
	}
	reply, err = session.read()
	if err != nil {
		return fail(err)
	}
	send, ok := reply["send_sd_blob"].(bool)
	if !ok {
		return fail(errors.New("the reflector's reply to the descriptor is not understood"))
	}
	needed := stringList(reply["needed_blobs"])
	if send {
		if err := session.write(sd); err != nil {
			return fail(err)
		}
		result.SentDescriptor = true
		result.Bytes += int64(len(sd))
		reply, err = session.read()
		if err != nil {
			return fail(err)
		}
		if received, _ := reply["received_sd_blob"].(bool); !received {
			return fail(errors.New("the reflector did not accept the descriptor"))
		}
		if len(needed) == 0 {
			needed = order // it has none of it: offer every blob
		}
	}

	// The blobs it asks for, and only those that belong to the stream.
	wanted := map[string]bool{}
	for _, hash := range needed {
		if _, inStream := lengths[hash]; inStream {
			wanted[hash] = true
		}
	}
	for _, hash := range order {
		if !wanted[hash] {
			continue
		}
		data, held := source.Get(hash)
		if !held || len(data) != lengths[hash] {
			return fail(fmt.Errorf("blob %s is not held, or is not the length the descriptor gives", hash[:12]))
		}
		if err := session.write(mustJSON(map[string]any{"blob_hash": hash, "blob_size": len(data)})); err != nil {
			return fail(err)
		}
		reply, err = session.read()
		if err != nil {
			return fail(err)
		}
		wantsBlob, ok := reply["send_blob"].(bool)
		if !ok {
			return fail(errors.New("the reflector's reply to a blob is not understood"))
		}
		if !wantsBlob {
			result.Skipped++
			continue
		}
		if err := session.write(data); err != nil {
			return fail(err)
		}
		reply, err = session.read()
		if err != nil {
			return fail(err)
		}
		if received, _ := reply["received_blob"].(bool); !received {
			return fail(errors.New("the reflector did not accept a blob"))
		}
		result.Sent++
		result.Bytes += int64(len(data))
	}
	return result, nil
}

func mustJSON(value any) []byte {
	encoded, err := json.Marshal(value)
	if err != nil {
		panic(err) // only maps of strings and numbers are passed
	}
	return encoded
}

func stringList(value any) []string {
	list, _ := value.([]any)
	var out []string
	for _, item := range list {
		if text, ok := item.(string); ok && blobstore.ValidHash(text) {
			out = append(out, text)
		}
	}
	return out
}

type session struct {
	conn   net.Conn
	step   time.Duration
	reader *objectReader
}

func (s *session) write(data []byte) error {
	s.conn.SetWriteDeadline(time.Now().Add(s.step))
	_, err := s.conn.Write(data)
	return err
}

// read waits for the next JSON object from the server. An "error" in it is the server refusing.
func (s *session) read() (map[string]any, error) {
	s.conn.SetReadDeadline(time.Now().Add(s.step))
	raw, err := s.reader.next()
	if err != nil {
		return nil, err
	}
	var reply map[string]any
	if err := json.Unmarshal(raw, &reply); err != nil {
		return nil, errors.New("the reflector's reply is not JSON")
	}
	if message, ok := reply["error"].(string); ok && message != "" {
		return nil, fmt.Errorf("the reflector refused: %s", message)
	}
	return reply, nil
}

// objectReader splits a stream into JSON objects. The protocol has no newline or length between them, so the end
// of each is found by matching its braces.
type objectReader struct {
	r       io.Reader
	pending []byte
}

func (o *objectReader) next() ([]byte, error) {
	depth, start, inString, escaped, started := 0, 0, false, false, false
	scanned := 0
	chunk := make([]byte, 4096)
	for {
		for ; scanned < len(o.pending); scanned++ {
			b := o.pending[scanned]
			if !started {
				switch b {
				case ' ', '\t', '\r', '\n':
					continue
				case '{':
					started, depth, start = true, 1, scanned
					continue
				}
				return nil, errors.New("the reflector's reply is not a JSON object")
			}
			if inString {
				switch {
				case escaped:
					escaped = false
				case b == '\\':
					escaped = true
				case b == '"':
					inString = false
				}
				continue
			}
			switch b {
			case '"':
				inString = true
			case '{', '[':
				depth++
			case '}', ']':
				depth--
				if depth == 0 {
					object := append([]byte(nil), o.pending[start:scanned+1]...)
					o.pending = append([]byte(nil), o.pending[scanned+1:]...)
					return object, nil
				}
			}
		}
		if len(o.pending) >= maxReplyBytes {
			return nil, errors.New("the reflector's reply is too long")
		}
		n, err := o.r.Read(chunk)
		o.pending = append(o.pending, chunk[:n]...)
		if err != nil && n == 0 {
			if errors.Is(err, io.EOF) {
				return nil, io.ErrUnexpectedEOF
			}
			return nil, err
		}
	}
}
