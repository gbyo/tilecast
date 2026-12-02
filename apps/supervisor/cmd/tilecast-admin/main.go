// Command tilecast-admin administers Tilecast Managed on the local host.
package main

import (
	"os"

	"github.com/tilecast/tilecast/apps/supervisor/internal/admincli"
)

func main() {
	os.Exit(admincli.Main(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}
