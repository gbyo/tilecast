package server

import (
	"errors"
	"fmt"
	"testing"
)

func textFieldsSchema(count int) FormSchema {
	schema := FormSchema{Fields: []FormField{}}
	for i := 0; i < count; i++ {
		schema.Fields = append(schema.Fields, FormField{Key: fmt.Sprintf("field%d", i), Label: "Field", Control: ControlShortText})
	}
	return schema
}

func TestAutomaticViewFieldsStayWithinPlayerLimit(t *testing.T) {
	// 11 ordinary fields plus six synthetic fields is 17 output fields.
	if got := len(outputFieldSpecs(textFieldsSchema(11))); got != 17 {
		t.Fatalf("expected 17 output fields, got %d", got)
	}
	keys := viewOutputKeys(View{}, outputFieldSpecs(textFieldsSchema(11)))
	if len(keys) != maxViewOutputFields {
		t.Fatalf("default view exposes %d fields, want %d", len(keys), maxViewOutputFields)
	}
	if keys[0] != "field0" || keys[10] != "field10" {
		t.Fatalf("form fields must come first, got %v", keys)
	}
	if small := viewOutputKeys(View{}, outputFieldSpecs(textFieldsSchema(2))); len(small) != 8 {
		t.Fatalf("a small form keeps every field, got %d", len(small))
	}
}

func TestCheckViewFieldCount(t *testing.T) {
	cases := []struct {
		name     string
		selected int
		wantErr  bool
	}{
		{"selection at the limit", 16, false},
		{"selection over the limit", 17, true},
		{"automatic selection", 0, false},
	}
	for _, tc := range cases {
		err := checkViewFieldCount(tc.selected)
		if tc.wantErr != (err != nil) {
			t.Fatalf("%s: got %v, wantErr=%v", tc.name, err, tc.wantErr)
		}
		if err != nil && !errors.Is(err, ErrValidation) {
			t.Fatalf("%s: error must wrap ErrValidation, got %v", tc.name, err)
		}
	}
}
