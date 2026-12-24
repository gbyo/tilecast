package fonts

import (
	_ "embed"
	"encoding/json"
	"slices"
	"strings"
)

// The families of the built-in Layout templates in Studio. A Studio test
// compares this list with the designs.
//
//go:embed template_families.json
var templateFamiliesJSON []byte

var templateFamilies = func() []string {
	var ids []string
	if err := json.Unmarshal(templateFamiliesJSON, &ids); err != nil {
		panic("fonts: template_families.json: " + err.Error())
	}
	return ids
}()

// IsTemplateFamily reports whether a built-in Layout template uses the family.
// A person who edits Layouts can add these families without the authority over
// the rest of the font library.
func IsTemplateFamily(sourceID string) bool {
	return slices.Contains(templateFamilies, strings.TrimSpace(sourceID))
}
