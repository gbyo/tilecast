package server

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// Every question with fixed choices also gives Widgets its results: one dataset with a record for
// each choice and the number of responses that picked it. The dataset holds totals only, so a form
// without views sends no individual response to a Player.

// resultsPrefix starts the ID of every results dataset. A view key has no dot, so the two kinds
// never share an ID.
const resultsPrefix = "results."

// resultsLabelPrefix tells the results of a question from a view in Studio.
const resultsLabelPrefix = "Results: "

// The fields of a results dataset. A question key has no hyphen, so no question can hold these keys.
const (
	resultChoiceKey    = "result-choice"
	resultResponsesKey = "result-responses"
	resultPercentKey   = "result-percent"
)

// maxFormDatasets is the most datasets one Data Source can deliver to a Player.
const maxFormDatasets = 16

// maxResultChoices is the most records one dataset can deliver to a Player. A dataset above that
// takes the whole Data Source off screens, so a question with more choices has no results.
const maxResultChoices = 2000

var resultFieldSpecs = []FormFieldSpec{
	{Key: resultChoiceKey, Label: "Choice", Type: "text", Role: "label"},
	{Key: resultResponsesKey, Label: "Responses", Type: "integer", Role: "value"},
	{Key: resultPercentKey, Label: "Percent", Type: "percent"},
}

func resultsDatasetID(fieldKey string) string { return resultsPrefix + fieldKey }

// resultChoices lists the answers of a question that has results, in form order.
func resultChoices(field FormField) []SelectOption {
	switch field.Control {
	case ControlSelect, ControlMultiSelect:
		if len(field.Options) > maxResultChoices {
			return nil
		}
		return field.Options
	case ControlBoolean:
		return []SelectOption{{Value: "true", Label: "Yes"}, {Value: "false", Label: "No"}}
	default:
		return nil
	}
}

// resultQuestions lists the questions that have results. The views come first, so a form with many
// choice questions has results only for as many as one Data Source can still deliver.
func resultQuestions(schema FormSchema, views int) []FormField {
	questions := []FormField{}
	for _, field := range schema.Fields {
		if len(questions)+views >= maxFormDatasets {
			break
		}
		if len(resultChoices(field)) > 0 {
			questions = append(questions, field)
		}
	}
	return questions
}

// configurationFields lists the fields Widgets can select. Without a view there are no individual
// responses to select from.
func configurationFields(schema FormSchema, views int) []FormFieldSpec {
	fields := []FormFieldSpec{}
	if views > 0 {
		fields = outputFieldSpecs(schema)
	}
	if len(resultQuestions(schema, views)) > 0 {
		fields = append(fields, resultFieldSpecs...)
	}
	return fields
}

// resultsUsageKeys names everything a Widget can reference to show the results of a schema.
func resultsUsageKeys(schema FormSchema, views int) []string {
	questions := resultQuestions(schema, views)
	if len(questions) == 0 {
		return nil
	}
	keys := specKeys(resultFieldSpecs)
	for _, question := range questions {
		keys = append(keys, resultsDatasetID(question.Key))
	}
	return keys
}

// projectResults counts the answers of every question that has results. It counts the responses
// that are ready to use at the given time, whatever the views filter or limit.
func (s *Service) projectResults(ctx context.Context, q rowQuerier, formID uuid.UUID, schema FormSchema, views int, now time.Time) ([]plugin.TypedDataset, error) {
	questions := resultQuestions(schema, views)
	if len(questions) == 0 {
		return nil, nil
	}
	keys := make([]string, 0, len(questions))
	for _, question := range questions {
		keys = append(keys, question.Key)
	}
	// One row for each different answer, so the number of responses does not matter here.
	rows, err := q.Query(ctx, `SELECT question, r.values->question, count(*)
		FROM form_records r CROSS JOIN unnest($2::text[]) question
		WHERE r.data_source_id=$1 AND r.deleted_at IS NULL AND r.eligible
			AND (r.display_at IS NULL OR r.display_at<=$3) AND (r.expires_at IS NULL OR r.expires_at>$3)
			AND r.values ? question
		GROUP BY 1,2`, formID, keys, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	tallies := map[string]*tally{}
	for _, question := range questions {
		tallies[question.Key] = newTally(question)
	}
	for rows.Next() {
		var key string
		var answer []byte
		var responses int
		if err := rows.Scan(&key, &answer, &responses); err != nil {
			return nil, err
		}
		tallies[key].add(answer, responses)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	datasets := make([]plugin.TypedDataset, 0, len(questions))
	for _, question := range questions {
		datasets = append(datasets, tallies[question.Key].dataset(question))
	}
	return datasets, nil
}

// tally counts the responses for each choice of one question. A choice that the form no longer has
// is left out, and a response with only such choices does not count as an answer.
type tally struct {
	counts   map[string]int
	answered int
}

func newTally(question FormField) *tally {
	counts := map[string]int{}
	for _, choice := range resultChoices(question) {
		counts[choice.Value] = 0
	}
	return &tally{counts: counts}
}

func (t *tally) add(answer []byte, responses int) {
	var value any
	if json.Unmarshal(answer, &value) != nil {
		return
	}
	picked, multiple := value.([]any)
	if !multiple {
		picked = []any{value}
	}
	seen := map[string]bool{}
	for _, one := range picked {
		choice := stringifyValue(one)
		if _, offered := t.counts[choice]; !offered || seen[choice] {
			continue
		}
		seen[choice] = true
		t.counts[choice] += responses
	}
	if len(seen) > 0 {
		t.answered += responses
	}
}

func (t *tally) dataset(question FormField) plugin.TypedDataset {
	dataset := plugin.TypedDataset{
		ID: resultsDatasetID(question.Key), Label: resultsLabelPrefix + question.Label, Kind: "records",
		Fields: []plugin.DataSourceField{}, Records: []plugin.TypedRecord{},
	}
	for _, spec := range resultFieldSpecs {
		dataset.Fields = append(dataset.Fields, spec.dataSourceField())
	}
	for index, choice := range resultChoices(question) {
		label := choice.Label
		if label == "" {
			label = choice.Value
		}
		count := t.counts[choice.Value]
		share := 0.0
		if t.answered > 0 {
			share = float64(count) / float64(t.answered)
		}
		dataset.Records = append(dataset.Records, plugin.TypedRecord{
			// The position is a stable ID that fits any choice text.
			ID: fmt.Sprintf("choice-%d", index+1),
			Values: map[string]string{
				resultChoiceKey:    label,
				resultResponsesKey: strconv.Itoa(count),
				resultPercentKey:   strconv.FormatFloat(share, 'f', 4, 64),
			},
		})
	}
	return dataset
}
