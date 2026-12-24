package server

import "strings"

// maxDerivedTitle bounds a title taken from an answer, in characters.
const maxDerivedTitle = 120

// deriveTitle names a submission after its answers: the first short text, else the first long
// text, else the label of the first single choice, each in form order. A submission without any of
// them has no title. Migration 00175 applies the same rule to older records.
func deriveTitle(schema FormSchema, values map[string]any) string {
	for _, control := range []string{ControlShortText, ControlLongText, ControlSelect} {
		for _, field := range schema.Fields {
			if field.Control != control {
				continue
			}
			text, _ := values[field.Key].(string)
			if control == ControlSelect {
				text = optionLabel(field, text)
			}
			if title := shortenTitle(text); title != "" {
				return title
			}
		}
	}
	return ""
}

func optionLabel(field FormField, value string) string {
	for _, option := range field.Options {
		if option.Value == value {
			return option.Label
		}
	}
	return ""
}

func shortenTitle(text string) string {
	characters := []rune(strings.Join(strings.Fields(text), " "))
	if len(characters) > maxDerivedTitle {
		characters = characters[:maxDerivedTitle]
	}
	return strings.TrimSpace(string(characters))
}

// recordTitle resolves the title to store, and whether a person wrote it. A title the client
// supplies wins, and stays until a person changes or clears it. Any other title follows the
// answers. A client that sends the stored title back unchanged supplies no title: Studio does so
// when a reviewer edits an answer.
func recordTitle(requested Optional[string], stored string, byPerson bool, derived string) (string, bool) {
	if requested.Set && (requested.Value == nil || *requested.Value != stored) {
		if requested.Value != nil {
			if title := strings.TrimSpace(*requested.Value); title != "" {
				return title, true
			}
		}
		return derived, false
	}
	if byPerson {
		return stored, true
	}
	return derived, false
}
