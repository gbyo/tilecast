package managed

import "testing"

func TestEmailHostRejectsIPv6Zones(t *testing.T) {
	for _, host := range []string{"fe80::1%eth0", "fe80::1%\ninvalid"} {
		if err := validateEmailHost(host); err == nil {
			t.Errorf("accepted zoned host %q", host)
		}
	}
	if err := validateEmailHost("2001:db8::1"); err != nil {
		t.Fatal(err)
	}
}
