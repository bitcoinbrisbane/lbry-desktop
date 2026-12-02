// TEMPORARY: goes with sidecar/backup, see bitcoinbrisbane/lbry-desktop#858.
//
//	backup <lookup-key|inspect|export|import>   reads one JSON request on standard input, writes one JSON answer
package main

import (
	"fmt"
	"io"
	"os"

	"lbry/backup/run"
)

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: backup <lookup-key|inspect|export|import>  (the request is JSON on standard input)")
		os.Exit(2)
	}
	request, err := io.ReadAll(io.LimitReader(os.Stdin, 64<<20))
	if err != nil {
		fmt.Println(string(run.Do("", nil)))
		os.Exit(1)
	}
	fmt.Println(string(run.Do(os.Args[1], request)))
}
