//go:build !linux

package netinfo

func deviceFacts(string) (wireless, physical bool) { return false, false }

func hostFacts() Facts { return Facts{} }
