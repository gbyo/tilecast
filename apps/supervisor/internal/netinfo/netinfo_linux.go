//go:build linux

package netinfo

import (
	"bufio"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/unix"
)

func deviceFacts(name string) (wireless, physical bool) {
	base := filepath.Join("/sys/class/net", filepath.Base(name))
	if _, err := os.Stat(filepath.Join(base, "wireless")); err == nil {
		wireless = true
	}
	if _, err := os.Stat(filepath.Join(base, "device")); err == nil {
		physical = true
	}
	return wireless, physical
}

func hostFacts() Facts {
	return Facts{DefaultRoutes: defaultRoutes(), Dynamic: addressLifetimes()}
}

// defaultRoutes reads the IPv4 and IPv6 routing tables of the kernel.
func defaultRoutes() []string {
	var names []string
	add := func(name string) {
		for _, existing := range names {
			if existing == name {
				return
			}
		}
		names = append(names, name)
	}
	if file, err := os.Open("/proc/net/route"); err == nil {
		scanner := bufio.NewScanner(file)
		for scanner.Scan() {
			fields := strings.Fields(scanner.Text())
			// Iface Destination Gateway Flags ... Mask
			if len(fields) >= 8 && fields[1] == "00000000" && fields[7] == "00000000" {
				add(fields[0])
			}
		}
		file.Close()
	}
	if file, err := os.Open("/proc/net/ipv6_route"); err == nil {
		scanner := bufio.NewScanner(file)
		for scanner.Scan() {
			fields := strings.Fields(scanner.Text())
			// destination prefix-length ... device is the last field.
			if len(fields) == 10 && fields[0] == strings.Repeat("0", 32) && fields[1] == "00" && fields[9] != "lo" {
				add(fields[9])
			}
		}
		file.Close()
	}
	return names
}

// addressLifetimes asks the kernel for every address with RTM_GETADDR. An
// address with a finite valid lifetime came from DHCP or autoconfiguration
// and can change; a permanent one was configured statically.
func addressLifetimes() map[netip.Addr]bool {
	result := map[netip.Addr]bool{}
	for _, family := range []int{syscall.AF_INET, syscall.AF_INET6} {
		data, err := syscall.NetlinkRIB(syscall.RTM_GETADDR, family)
		if err != nil {
			continue
		}
		messages, err := syscall.ParseNetlinkMessage(data)
		if err != nil {
			continue
		}
		for _, message := range messages {
			if message.Header.Type != syscall.RTM_NEWADDR || len(message.Data) < syscall.SizeofIfAddrmsg {
				continue
			}
			attributes, err := syscall.ParseNetlinkRouteAttr(&message)
			if err != nil {
				continue
			}
			var address netip.Addr
			var local netip.Addr
			permanent := false
			lifetimeKnown := false
			finite := false
			header := (*syscall.IfAddrmsg)(unsafe.Pointer(&message.Data[0]))
			if header.Flags&unix.IFA_F_PERMANENT != 0 {
				permanent = true
			}
			for _, attribute := range attributes {
				switch attribute.Attr.Type {
				case syscall.IFA_ADDRESS:
					address, _ = netip.AddrFromSlice(attribute.Value)
				case syscall.IFA_LOCAL:
					local, _ = netip.AddrFromSlice(attribute.Value)
				case unix.IFA_CACHEINFO:
					if len(attribute.Value) >= unix.SizeofIfaCacheinfo {
						info := (*unix.IfaCacheinfo)(unsafe.Pointer(&attribute.Value[0]))
						lifetimeKnown = true
						finite = info.Valid != 0xFFFFFFFF
					}
				case unix.IFA_FLAGS:
					if len(attribute.Value) >= 4 && *(*uint32)(unsafe.Pointer(&attribute.Value[0]))&unix.IFA_F_PERMANENT != 0 {
						permanent = true
					}
				}
			}
			if local.IsValid() {
				address = local
			}
			if !address.IsValid() || (!lifetimeKnown && !permanent) {
				continue
			}
			result[address.Unmap()] = finite && !permanent
		}
	}
	return result
}
