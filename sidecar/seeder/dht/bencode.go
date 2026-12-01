// TEMPORARY: replaced by the daemon's DHT (bitcoinbrisbane/lbry-desktop#806, #807).
// Delete with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package dht

import (
	"bytes"
	"errors"
	"fmt"
	"sort"
	"strconv"
)

// The LBRY DHT's bencoding: integers, byte strings, lists, and dictionaries whose keys are byte strings or, in the
// datagram itself, integers (written as i0e, i1e and so on). Decoded integer keys become their decimal text, so
// "0" is the message type, "1" the RPC id, "2" the node id, "3" the payload and "4" the arguments.

const maxDepth = 16

var errBencode = errors.New("bencode: malformed")

func encode(value any) ([]byte, error) {
	var buffer bytes.Buffer
	if err := encodeValue(&buffer, value); err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}

func encodeValue(buffer *bytes.Buffer, value any) error {
	switch v := value.(type) {
	case int:
		fmt.Fprintf(buffer, "i%de", v)
	case int64:
		fmt.Fprintf(buffer, "i%de", v)
	case uint64:
		fmt.Fprintf(buffer, "i%de", v)
	case []byte:
		buffer.WriteString(strconv.Itoa(len(v)))
		buffer.WriteByte(':')
		buffer.Write(v)
	case string:
		buffer.WriteString(strconv.Itoa(len(v)))
		buffer.WriteByte(':')
		buffer.WriteString(v)
	case []any:
		buffer.WriteByte('l')
		for _, item := range v {
			if err := encodeValue(buffer, item); err != nil {
				return err
			}
		}
		buffer.WriteByte('e')
	case map[string]any:
		keys := make([]string, 0, len(v))
		for key := range v {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		buffer.WriteByte('d')
		for _, key := range keys {
			encodeValue(buffer, key)
			if err := encodeValue(buffer, v[key]); err != nil {
				return err
			}
		}
		buffer.WriteByte('e')
	case map[int]any:
		keys := make([]int, 0, len(v))
		for key := range v {
			keys = append(keys, key)
		}
		sort.Ints(keys)
		buffer.WriteByte('d')
		for _, key := range keys {
			fmt.Fprintf(buffer, "i%de", key)
			if err := encodeValue(buffer, v[key]); err != nil {
				return err
			}
		}
		buffer.WriteByte('e')
	default:
		return fmt.Errorf("bencode: cannot encode %T", value)
	}
	return nil
}

// decode reads one value from the start of the data. Anything after it is ignored. The input comes from the
// internet, so depth and sizes are bounded.
func decode(data []byte) (any, error) {
	value, _, err := decodeValue(data, 0)
	return value, err
}

func decodeValue(data []byte, depth int) (any, int, error) {
	if depth > maxDepth || len(data) == 0 {
		return nil, 0, errBencode
	}
	switch c := data[0]; {
	case c == 'i':
		return decodeInteger(data)
	case c == 'l':
		list := []any{}
		position := 1
		for {
			if position >= len(data) {
				return nil, 0, errBencode
			}
			if data[position] == 'e' {
				return list, position + 1, nil
			}
			item, used, err := decodeValue(data[position:], depth+1)
			if err != nil {
				return nil, 0, err
			}
			list = append(list, item)
			position += used
		}
	case c == 'd':
		dictionary := map[string]any{}
		position := 1
		for {
			if position >= len(data) {
				return nil, 0, errBencode
			}
			if data[position] == 'e' {
				return dictionary, position + 1, nil
			}
			var key string
			if data[position] == 'i' {
				number, used, err := decodeInteger(data[position:])
				if err != nil {
					return nil, 0, err
				}
				key = strconv.FormatInt(number, 10)
				position += used
			} else {
				text, used, err := decodeBytes(data[position:])
				if err != nil {
					return nil, 0, err
				}
				key = string(text)
				position += used
			}
			item, used, err := decodeValue(data[position:], depth+1)
			if err != nil {
				return nil, 0, err
			}
			dictionary[key] = item
			position += used
		}
	case c >= '0' && c <= '9':
		text, used, err := decodeBytes(data)
		if err != nil {
			return nil, 0, err
		}
		return text, used, nil
	}
	return nil, 0, errBencode
}

func decodeInteger(data []byte) (int64, int, error) {
	end := bytes.IndexByte(data, 'e')
	if end < 2 || end > 21 {
		return 0, 0, errBencode
	}
	number, err := strconv.ParseInt(string(data[1:end]), 10, 64)
	if err != nil {
		return 0, 0, errBencode
	}
	return number, end + 1, nil
}

func decodeBytes(data []byte) ([]byte, int, error) {
	colon := bytes.IndexByte(data, ':')
	if colon < 1 || colon > 7 {
		return nil, 0, errBencode
	}
	length, err := strconv.Atoi(string(data[:colon]))
	if err != nil || length < 0 || length > len(data)-colon-1 {
		return nil, 0, errBencode
	}
	start := colon + 1
	return append([]byte(nil), data[start:start+length]...), start + length, nil
}
