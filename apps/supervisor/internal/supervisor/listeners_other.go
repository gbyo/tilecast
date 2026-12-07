//go:build !linux

package supervisor

import (
	"errors"
	"net/netip"
)

func hostListeners() ([]netip.AddrPort, error) {
	return nil, errors.New("listening sockets are read only on Linux")
}
