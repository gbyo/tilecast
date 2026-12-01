package managed

import (
	"strings"
	"testing"
)

func TestStudioOriginMatchesTheSupervisorRule(t *testing.T) {
	local := LocalAccess{Enabled: true, Address: "192.168.1.10", Port: 8080}
	for want, network := range map[string]Network{
		"http://192.168.1.10:8080":         {RecoveryPort: 8080, Local: local, Remote: RemoteAccess{Mode: RemoteNone}},
		"http://127.0.0.1:8080":            {RecoveryPort: 8080, Remote: RemoteAccess{Mode: RemoteNone}},
		"http://[fd00::10]":                {RecoveryPort: 8080, Local: LocalAccess{Enabled: true, Address: "fd00::10", Port: 80}, Remote: RemoteAccess{Mode: RemoteNone}},
		"http://signage.lan:8080":          {RecoveryPort: 8080, Local: LocalAccess{Enabled: true, Address: "192.168.1.10", Port: 8080, Hostname: "signage.lan"}, Remote: RemoteAccess{Mode: RemoteNone}},
		"https://signage.example.org":      {RecoveryPort: 8080, Local: local, Remote: RemoteAccess{Mode: RemoteCloudflareTunnel, Hostname: "signage.example.org"}},
		"https://signage.example.org:8443": {RecoveryPort: 8080, Remote: RemoteAccess{Mode: RemoteExternalProxy, Hostname: "signage.example.org", Port: 8443}},
	} {
		if got := StudioOrigin(network); got != want {
			t.Errorf("StudioOrigin = %s, want %s", got, want)
		}
	}
}

func TestValidateNetworkChange(t *testing.T) {
	valid := NetworkChange{Network: Network{RecoveryPort: 8080, Local: LocalAccess{Enabled: true, Address: "192.168.1.10", Port: 8080}, Remote: RemoteAccess{Mode: RemoteNone}}, Token: TokenChange{Action: "keep"}}
	if err := ValidateNetworkChange(valid); err != nil {
		t.Fatal(err)
	}
	mutations := map[string]func(*NetworkChange){
		"unknown mode":      func(c *NetworkChange) { c.Network.Remote.Mode = "upnp" },
		"every interface":   func(c *NetworkChange) { c.Network.Local.Address = "0.0.0.0" },
		"hostname":          func(c *NetworkChange) { c.Network.Local.Address = "server.lan" },
		"zone":              func(c *NetworkChange) { c.Network.Local.Address = "fe80::1%eth0" },
		"no public name":    func(c *NetworkChange) { c.Network.Remote.Mode = RemoteCloudflareTunnel },
		"name injection":    func(c *NetworkChange) { c.Network.Remote = RemoteAccess{Mode: RemoteExternalProxy, Hostname: "a.example.org\n"} },
		"asserted token":    func(c *NetworkChange) { c.Network.Remote.TokenSet = true },
		"token with keep":   func(c *NetworkChange) { c.Token.Value = "abc" },
		"multi-line token":  func(c *NetworkChange) { c.Token = TokenChange{Action: "replace", Value: "abc\ndef"} },
		"oversized token":   func(c *NetworkChange) { c.Token = TokenChange{Action: "replace", Value: strings.Repeat("a", 5000)} },
		"interface command": func(c *NetworkChange) { c.Network.Discovery = Discovery{Enabled: true, Interface: "eth0 && reboot"} },
		"too many proxies": func(c *NetworkChange) {
			c.Network.Remote = RemoteAccess{Mode: RemoteManagedHTTPS, Hostname: "a.example.org", ProxyAddresses: []string{"10.0.0.1", "10.0.0.2", "10.0.0.3", "10.0.0.4", "10.0.0.5"}}
		},
	}
	for name, mutate := range mutations {
		change := valid
		mutate(&change)
		if err := ValidateNetworkChange(change); err == nil {
			t.Errorf("%s accepted", name)
		} else if strings.Contains(err.Error(), "abc") {
			t.Errorf("%s: the error repeats the token", name)
		}
	}
}
