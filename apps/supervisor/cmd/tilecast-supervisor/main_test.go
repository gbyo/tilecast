package main

import "testing"

func TestParseBindingsRequiresAnAddress(t *testing.T) {
	if _, err := parseBindings(nil); err == nil {
		t.Fatal("empty bindings accepted")
	}
	bindings, err := parseBindings([]string{"127.0.0.1:8080", "[::1]:8080"})
	if err != nil {
		t.Fatal(err)
	}
	if len(bindings) != 2 || bindings[0].Address != "127.0.0.1" || bindings[1].Address != "::1" || bindings[1].Port != 8080 {
		t.Fatalf("bindings = %+v", bindings)
	}
}
