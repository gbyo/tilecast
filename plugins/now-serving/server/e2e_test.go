package server_test

import (
	"encoding/json"
	"net/http"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/pluginharness"
	nowserving "github.com/tilecast/tilecast/plugins/now-serving"
	"github.com/tilecast/tilecast/plugins/now-serving/server"
)

const queueBody = `{"name":"Front office","enabled":true,"prefix":"A","digits":2,"firstNumber":1,"lastNumber":3,
"counters":["Window 1","Window 2"],"resetDaily":true,"timezone":"America/New_York"}`

const queues = "/plugins/now-serving/queues"

var clerk = []string{"plugins.use", "plugin.now_serving.call"}

// tickets returns the published numbers with their counters, newest first.
func tickets(t *testing.T, h *pluginharness.Harness) []string {
	t.Helper()
	datasets := h.FeedDatasets()
	if len(datasets) != 1 {
		t.Fatalf("datasets = %+v", datasets)
	}
	var payload struct {
		Datasets []struct {
			Records []struct {
				Values map[string]any `json:"values"`
			} `json:"records"`
		} `json:"datasets"`
	}
	if err := json.Unmarshal(h.DataSourcePayload(datasets[0].ID), &payload); err != nil {
		t.Fatal(err)
	}
	out := []string{}
	for _, record := range payload.Datasets[0].Records {
		counter, _ := record.Values["counter"].(string)
		out = append(out, record.Values["ticket"].(string)+"@"+counter)
	}
	return out
}

func same(t *testing.T, got []string, want ...string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("got %v, want %v", got, want)
		}
	}
}

func harness(t *testing.T, at time.Time) (*pluginharness.Harness, *pluginharness.SteppedClock, string) {
	t.Helper()
	clock := pluginharness.NewClock(at)
	plugin := nowserving.New().(*server.Plugin)
	plugin.Now = clock.Now
	h := pluginharness.New(t, plugin, pluginharness.Clock(clock))
	h.Install()
	created := h.Serve("owner", http.MethodPost, queues, queueBody)
	if created.Status != http.StatusCreated {
		t.Fatalf("create = %d %v", created.Status, created.Body)
	}
	clock.Advance(3 * time.Second)
	h.RunTimers()
	return h, clock, created.Data()["id"].(string)
}

func TestCallRepeatAndUndo(t *testing.T) {
	h, clock, id := harness(t, time.Date(2026, 12, 16, 15, 0, 0, 0, time.UTC))
	same(t, tickets(t, h))
	do := func(method, path, body string) map[string]any {
		t.Helper()
		clock.Advance(time.Second)
		response := h.ServeWithCapabilities(h.OwnerID, clerk, method, queues+"/"+id+path, body)
		if response.Status != http.StatusOK {
			t.Fatalf("%s %s = %d %v", method, path, response.Status, response.Body)
		}
		return response.Data()
	}
	callID := func(state map[string]any, index int) string {
		return state["calls"].([]any)[index].(map[string]any)["id"].(string)
	}

	do(http.MethodPost, "/calls", `{"counter":"Window 1"}`)
	state := do(http.MethodPost, "/calls", `{"counter":"Window 2"}`)
	same(t, tickets(t, h), "A02@Window 2", "A01@Window 1")
	if state["next"] != "A03" {
		t.Fatalf("next = %v", state["next"])
	}

	// A repeated number comes first again, at its own counter.
	state = do(http.MethodPost, "/calls/"+callID(state, 1)+"/repeat", "")
	same(t, tickets(t, h), "A01@Window 1", "A02@Window 2")

	// A typed number does not move the queue.
	state = do(http.MethodPost, "/calls", `{"counter":"Window 1","ticket":" Order  12 "}`)
	same(t, tickets(t, h), "Order 12@Window 1", "A01@Window 1", "A02@Window 2")
	if state["next"] != "A03" {
		t.Fatalf("next after a typed number = %v", state["next"])
	}

	// Undoing the last number gives it back. The queue wraps at its end.
	state = do(http.MethodPost, "/calls", `{"counter":"Window 1"}`)
	if state["next"] != "A01" {
		t.Fatalf("next after the last number = %v", state["next"])
	}
	state = do(http.MethodDelete, "/calls/"+callID(state, 0), "")
	if state["next"] != "A03" {
		t.Fatalf("next after an undo = %v", state["next"])
	}
	// An older one leaves the queue where it is.
	if state = do(http.MethodDelete, "/calls/"+callID(state, 1), ""); state["next"] != "A03" {
		t.Fatalf("next after undoing an older call = %v", state["next"])
	}
	same(t, tickets(t, h), "Order 12@Window 1", "A02@Window 2")
}

func TestCountersNeverShareANumber(t *testing.T) {
	h, _, id := harness(t, time.Date(2026, 12, 16, 15, 0, 0, 0, time.UTC))
	wide := h.Serve("owner", http.MethodPut, queues+"/"+id,
		`{"name":"Front office","enabled":true,"prefix":"","digits":1,"firstNumber":1,"lastNumber":50,"counters":[],"resetDaily":true,"timezone":"America/New_York","expectedRevision":1}`)
	if wide.Status != http.StatusOK {
		t.Fatalf("save = %d %v", wide.Status, wide.Body)
	}
	var wait sync.WaitGroup
	for range 8 {
		wait.Go(func() {
			if called := h.ServeWithCapabilities(h.OwnerID, clerk, http.MethodPost, queues+"/"+id+"/calls", `{}`); called.Status != http.StatusOK {
				t.Errorf("call = %d %v", called.Status, called.Body)
			}
		})
	}
	wait.Wait()
	h.RunTimers()
	seen := map[string]bool{}
	for _, ticket := range tickets(t, h) {
		seen[ticket] = true
	}
	for number := 1; number <= 8; number++ {
		if !seen[strconv.Itoa(number)+"@"] {
			t.Fatalf("published = %v", seen)
		}
	}
}

func TestTheQueueStartsOverAtMidnight(t *testing.T) {
	// 23:30 in New York.
	h, clock, id := harness(t, time.Date(2026, 12, 17, 4, 30, 0, 0, time.UTC))
	h.ServeWithCapabilities(h.OwnerID, clerk, http.MethodPost, queues+"/"+id+"/calls", `{"counter":"Window 1"}`)
	same(t, tickets(t, h), "A01@Window 1")
	clock.Advance(31 * time.Minute)
	h.RunTimers()
	same(t, tickets(t, h))
	overview := h.Serve("viewer", http.MethodGet, "/plugins/now-serving/overview", "")
	if item := overview.Data()["items"].([]any)[0].(map[string]any); item["next"] != "A01" || len(item["calls"].([]any)) != 0 {
		t.Fatalf("overview = %v", item)
	}

	if deleted := h.Serve("owner", http.MethodDelete, queues+"/"+id, ""); deleted.Status >= 300 {
		t.Fatalf("delete = %d %v", deleted.Status, deleted.Body)
	}
	clock.Advance(time.Hour)
	h.RunTimers()
	if stored := h.KV("state:" + id); stored != nil {
		t.Errorf("a deleted queue kept %s", stored)
	}
}

func TestAccessAndRefusals(t *testing.T) {
	h, _, id := harness(t, time.Date(2026, 12, 16, 15, 0, 0, 0, time.UTC))
	call, next := queues+"/"+id+"/calls", queues+"/"+id+"/next"
	if denied := h.ServeWithCapabilities(uuid.New(), []string{"plugins.use"}, http.MethodPost, call, `{"counter":"Window 1"}`); denied.Status != http.StatusForbidden {
		t.Errorf("a call without the capability = %d", denied.Status)
	}
	if denied := h.ServeWithCapabilities(h.OwnerID, clerk, http.MethodPut, next, `{"number":2}`); denied.Status != http.StatusForbidden {
		t.Errorf("a clerk changed the next number: %d", denied.Status)
	}
	manager := append([]string{"plugin.now_serving.reset"}, clerk...)
	h.ServeWithCapabilities(h.OwnerID, clerk, http.MethodPost, call, `{"counter":"Window 1"}`)
	changed := h.ServeWithCapabilities(h.OwnerID, manager, http.MethodPut, next, `{"number":3,"clear":true}`)
	if changed.Status != http.StatusOK || changed.Data()["next"] != "A03" {
		t.Fatalf("change = %d %v", changed.Status, changed.Body)
	}
	same(t, tickets(t, h))
	if h.AuditCount("now_serving.next_changed", id) != 1 {
		t.Error("the change is not in the audit log")
	}
	for _, test := range []struct {
		method, path, body string
		status             int
	}{
		{http.MethodPost, call, `{}`, 400},
		{http.MethodPost, call, `{"counter":"Window 9"}`, 400},
		{http.MethodPost, call, `{"counter":"Window 1","ticket":"1234567890123"}`, 400},
		{http.MethodPut, next, `{"number":4}`, 400},
		{http.MethodPost, call + "/" + uuid.NewString() + "/repeat", ``, 404},
		{http.MethodPost, queues + "/" + uuid.NewString() + "/calls", `{"counter":"Window 1"}`, 404},
	} {
		if got := h.ServeWithCapabilities(h.OwnerID, manager, test.method, test.path, test.body); got.Status != test.status {
			t.Errorf("%s %s = %d %v", test.path, test.body, got.Status, got.Body)
		}
	}
	for _, broken := range []string{`"lastNumber":1`, `"counters":["A","a"]`, `"timezone":"Mars/Base"`} {
		body := map[string]any{}
		_ = json.Unmarshal([]byte(queueBody), &body)
		_ = json.Unmarshal([]byte("{"+broken+"}"), &body)
		encoded, _ := json.Marshal(body)
		if got := h.Serve("owner", http.MethodPost, queues, string(encoded)); got.Status < 400 || got.Status >= 500 {
			t.Errorf("%s = %d", broken, got.Status)
		}
	}
	off := h.Serve("owner", http.MethodPut, queues+"/"+id, `{"name":"Front office","enabled":false,"prefix":"A","digits":2,"firstNumber":1,"lastNumber":3,"counters":["Window 1"],"resetDaily":true,"timezone":"America/New_York","expectedRevision":1}`)
	if off.Status != http.StatusOK {
		t.Fatalf("turn off = %d %v", off.Status, off.Body)
	}
	if got := h.ServeWithCapabilities(h.OwnerID, clerk, http.MethodPost, call, `{"counter":"Window 1"}`); got.Status != http.StatusConflict {
		t.Errorf("a call on a queue that is off = %d", got.Status)
	}
}

func publishedAt(t *testing.T, h *pluginharness.Harness) time.Time {
	t.Helper()
	var at time.Time
	if err := h.Pool.QueryRow(h.Ctx, `SELECT published_at FROM plugin_feed_datasets`).Scan(&at); err != nil {
		t.Fatal(err)
	}
	return at
}

func TestAQuietQueueStaysFreshAndKeepsEachCounter(t *testing.T) {
	h, clock, id := harness(t, time.Date(2026, 12, 16, 15, 0, 0, 0, time.UTC))
	call := func(counter string) {
		t.Helper()
		clock.Advance(time.Second)
		response := h.ServeWithCapabilities(h.OwnerID, clerk, http.MethodPost, queues+"/"+id+"/calls", `{"counter":"`+counter+`"}`)
		if response.Status != http.StatusOK {
			t.Fatalf("call = %d %v", response.Status, response.Body)
		}
	}
	call("Window 2")
	for range 35 {
		call("Window 1")
	}
	// The latest 30, and the number Window 2 still serves.
	got := tickets(t, h)
	if len(got) != 31 || got[30] != "A01@Window 2" {
		t.Fatalf("published %d: %v", len(got), got)
	}

	before := publishedAt(t, h)
	clock.Advance(13 * time.Hour)
	h.RunTimers()
	if after := publishedAt(t, h); !after.After(before) {
		t.Fatalf("an unchanged queue was last published at %s", after)
	}
}

func TestAnUndoReachesScreensAfterASlowerPublication(t *testing.T) {
	h, clock, id := harness(t, time.Date(2026, 12, 16, 15, 0, 0, 0, time.UTC))
	path := queues + "/" + id + "/calls"
	call := func() map[string]any {
		t.Helper()
		clock.Advance(time.Second)
		return h.ServeWithCapabilities(h.OwnerID, clerk, http.MethodPost, path, `{"counter":"Window 1"}`).Data()
	}
	call()
	slow := h.KV("published:" + id)
	second := call()["calls"].([]any)[0].(map[string]any)["id"].(string)
	// The publication of the first call stored its note after the second one.
	if _, err := h.Pool.Exec(h.Ctx, `UPDATE plugin_kv SET value=$1 WHERE key=$2`, slow, "published:"+id); err != nil {
		t.Fatal(err)
	}
	h.ServeWithCapabilities(h.OwnerID, clerk, http.MethodDelete, path+"/"+second, "")
	same(t, tickets(t, h), "A01@Window 1")
}
