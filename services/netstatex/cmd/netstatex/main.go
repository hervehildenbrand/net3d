// Command netstatex is the vendor-neutral real-time network state engine.
package main

import (
	"os"

	"github.com/hervehildenbrand/netstatex/internal/cli"
)

func main() {
	os.Exit((&cli.CLI{Stdin: os.Stdin, Stdout: os.Stdout, Stderr: os.Stderr}).Run(os.Args[1:]))
}
