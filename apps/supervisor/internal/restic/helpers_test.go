package restic

import "net/netip"

type netipAddr = netip.Addr

func mustAddr(value string) netip.Addr { return netip.MustParseAddr(value) }
