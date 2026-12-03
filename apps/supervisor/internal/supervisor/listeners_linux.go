//go:build linux

package supervisor

import (
	"bufio"
	"encoding/hex"
	"net/netip"
	"os"
	"strconv"
	"strings"
)

// hostListeners reads the TCP sockets in LISTEN state of the host network
// namespace.
func hostListeners() ([]netip.AddrPort, error) {
	var listeners []netip.AddrPort
	for _, path := range []string{"/proc/net/tcp", "/proc/net/tcp6"} {
		file, err := os.Open(path)
		if err != nil {
			if path == "/proc/net/tcp6" {
				continue
			}
			return nil, err
		}
		scanner := bufio.NewScanner(file)
		scanner.Scan() // header
		for scanner.Scan() {
			fields := strings.Fields(scanner.Text())
			if len(fields) < 4 || fields[3] != "0A" {
				continue
			}
			if listener, ok := parseProcAddress(fields[1]); ok {
				listeners = append(listeners, listener)
			}
		}
		file.Close()
	}
	return listeners, nil
}

// parseProcAddress decodes "0100007F:1F90", which the kernel writes as
// 32-bit words in host byte order.
func parseProcAddress(value string) (netip.AddrPort, bool) {
	host, portHex, ok := strings.Cut(value, ":")
	if !ok {
		return netip.AddrPort{}, false
	}
	port, err := strconv.ParseUint(portHex, 16, 16)
	if err != nil {
		return netip.AddrPort{}, false
	}
	raw, err := hex.DecodeString(host)
	if err != nil || (len(raw) != 4 && len(raw) != 16) {
		return netip.AddrPort{}, false
	}
	for word := 0; word < len(raw); word += 4 {
		raw[word], raw[word+1], raw[word+2], raw[word+3] = raw[word+3], raw[word+2], raw[word+1], raw[word]
	}
	address, _ := netip.AddrFromSlice(raw)
	return netip.AddrPortFrom(address.Unmap(), uint16(port)), true
}
