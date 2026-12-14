package playlists

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

// Studio explains capability evidence by its reason codes. Every reason this
// file assigns must have an explanation in every Studio locale, so an operator
// never sees a raw translation key.
func TestStudioExplainsEveryCapabilityReason(t *testing.T) {
	fileSet := token.NewFileSet()
	file, err := parser.ParseFile(fileSet, "capability_evidence.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	// The report's reasons are capability reasons; a Widget's are Widget reasons.
	sections := map[string]string{"report": "capabilityReasons", "widget": "widgetReasons", "evidence": "widgetReasons"}
	want := map[string]map[string]bool{"capabilityReasons": {}, "widgetReasons": {}}
	ast.Inspect(file, func(node ast.Node) bool {
		assign, ok := node.(*ast.AssignStmt)
		if !ok || len(assign.Lhs) != len(assign.Rhs) {
			return true
		}
		for index, target := range assign.Lhs {
			selector, ok := target.(*ast.SelectorExpr)
			if !ok || selector.Sel.Name != "Reason" {
				continue
			}
			receiver, ok := selector.X.(*ast.Ident)
			section, known := sections[receiver.Name]
			if !ok || !known {
				t.Fatalf("reason assigned to an unknown receiver at %s", fileSet.Position(selector.Pos()))
			}
			literal, ok := assign.Rhs[index].(*ast.BasicLit)
			if !ok {
				t.Fatalf("reason is not a literal at %s", fileSet.Position(assign.Pos()))
			}
			reason, _ := strconv.Unquote(literal.Value)
			want[section][reason] = true
		}
		return true
	})
	if len(want["capabilityReasons"]) == 0 || len(want["widgetReasons"]) == 0 {
		t.Fatal("no reasons found")
	}
	locales, err := filepath.Glob("../../../dashboard/src/locales/*/screens.json")
	if err != nil || len(locales) == 0 {
		t.Fatalf("locales=%v err=%v", locales, err)
	}
	for _, path := range locales {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var messages struct {
			PlaybackPlan struct {
				CapabilityReasons map[string]string `json:"capabilityReasons"`
				WidgetReasons     map[string]string `json:"widgetReasons"`
			} `json:"playbackPlan"`
		}
		if err = json.Unmarshal(data, &messages); err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		explained := map[string]map[string]string{"capabilityReasons": messages.PlaybackPlan.CapabilityReasons, "widgetReasons": messages.PlaybackPlan.WidgetReasons}
		for section, reasons := range want {
			for reason := range reasons {
				if explained[section][reason] == "" {
					t.Errorf("%s has no playbackPlan.%s.%s", path, section, reason)
				}
			}
		}
	}
}
