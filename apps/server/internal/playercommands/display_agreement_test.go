package playercommands

import (
	"strings"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/displaycontrol"
)

// The catalog describes the display command payloads to clients, and
// displaycontrol validates them when they arrive. The two must agree at the
// boundaries, or a client form offers a value the Server refuses.
func TestDisplayCommandParametersAgreeWithDisplayControl(t *testing.T) {
	catalog, _ := MustLoad()
	seen := 0
	for _, command := range catalog.Commands {
		if !strings.HasPrefix(command.Type, "display_") {
			continue
		}
		seen++
		if !displaycontrol.IsCommand(command.Type) {
			t.Fatalf("%s is not a displaycontrol command", command.Type)
		}
		payloads := []map[string]any{{}}
		for _, parameter := range command.Parameters {
			switch parameter.Type {
			case "integer":
				for _, value := range []int64{*parameter.Min - 1, *parameter.Min, *parameter.Max, *parameter.Max + 1} {
					payloads = append(payloads, map[string]any{parameter.Name: float64(value)})
				}
			case "string":
				for _, value := range []string{"", "HDMI1", "hdmi-2:a", strings.Repeat("a", parameter.MaxLength), strings.Repeat("a", parameter.MaxLength+1), "HDMI 1", "../x"} {
					payloads = append(payloads, map[string]any{parameter.Name: value})
				}
			}
		}
		payloads = append(payloads, map[string]any{"unexpected": true})
		for _, payload := range payloads {
			catalogErr := command.ValidatePayload(payload, nil)
			displayErr := displaycontrol.ValidateCommandPayload(command.Type, payload)
			if (catalogErr == nil) != (displayErr == nil) {
				t.Errorf("%s %v: catalog %v, displaycontrol %v", command.Type, payload, catalogErr, displayErr)
			}
		}
	}
	if seen == 0 {
		t.Fatal("the catalog has no display commands")
	}
}
