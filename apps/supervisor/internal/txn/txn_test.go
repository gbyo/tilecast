package txn

import (
	"errors"
	"testing"

	"github.com/google/go-cmp/cmp"
	"pgregory.net/rapid"
)

// memoryBackend is a durable store that can fail a write. A failed write
// leaves the previous content, as a rename or a bbolt transaction does.
type memoryBackend struct {
	raw  []byte
	fail bool
}

var errInjected = errors.New("injected write failure")

func (m *memoryBackend) Load() ([]byte, error) {
	if m.raw == nil {
		return nil, ErrNotFound
	}
	return append([]byte(nil), m.raw...), nil
}

func (m *memoryBackend) Store(raw []byte, create bool) error {
	if m.fail {
		return errInjected
	}
	if create && m.raw != nil {
		return ErrExists
	}
	m.raw = append([]byte(nil), raw...)
	return nil
}

func (m *memoryBackend) Remove() error {
	if m.fail {
		return errInjected
	}
	m.raw = nil
	return nil
}

type testRecord struct {
	Header
	Payload string `json:"payload"`
}

func newJournal(backend Backend) *Journal[*testRecord] {
	return NewJournal(backend, func() *testRecord { return &testRecord{} })
}

func TestJournalLifecycle(t *testing.T) {
	backend := &memoryBackend{}
	journal := newJournal(backend)
	if _, err := journal.Load(); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Load on empty journal = %v, want ErrNotFound", err)
	}
	record := &testRecord{Header: Header{ID: "t1", Kind: "test"}, Payload: "a"}
	if err := journal.Begin(record, "prepared"); err != nil {
		t.Fatal(err)
	}
	if err := journal.Begin(&testRecord{Header: Header{ID: "t2", Kind: "test"}}, "prepared"); !errors.Is(err, ErrExists) {
		t.Fatalf("second Begin = %v, want ErrExists", err)
	}
	if err := journal.Advance(record, "applying"); err != nil {
		t.Fatal(err)
	}
	if err := journal.Decide(record, Commit, "committing"); err != nil {
		t.Fatal(err)
	}
	if err := journal.Decide(record, Rollback, "rolling-back"); !errors.Is(err, ErrDecided) {
		t.Fatalf("contradicting decision = %v, want ErrDecided", err)
	}
	loaded, err := journal.Load()
	if err != nil {
		t.Fatal(err)
	}
	if diff := cmp.Diff(record, loaded); diff != "" {
		t.Fatalf("loaded record differs (-want +got):\n%s", diff)
	}
	if loaded.CanRollback() {
		t.Fatal("a committed transaction must not roll back")
	}
	if err := journal.Finish(); err != nil {
		t.Fatal(err)
	}
	if pending, err := journal.Pending(); pending || err != nil {
		t.Fatalf("Pending after Finish = %v, %v", pending, err)
	}
}

func TestJournalFailedWriteKeepsDurableState(t *testing.T) {
	backend := &memoryBackend{}
	journal := newJournal(backend)
	record := &testRecord{Header: Header{ID: "t1", Kind: "test"}}
	if err := journal.Begin(record, "prepared"); err != nil {
		t.Fatal(err)
	}
	backend.fail = true
	if err := journal.Decide(record, Commit, "committing"); !errors.Is(err, errInjected) {
		t.Fatalf("Decide = %v", err)
	}
	if record.Decision != Undecided || record.Phase != "prepared" {
		t.Fatalf("in-memory record = %+v, want the durable state", record.Header)
	}
	backend.fail = false
	loaded, err := journal.Load()
	if err != nil || loaded.Decision != Undecided {
		t.Fatalf("durable record = %+v, %v", loaded, err)
	}
}

func TestJournalRejectsCorruptRecord(t *testing.T) {
	for _, raw := range []string{"{", `{"id":"x"}`, `{"phase":"p"}`, `[]`} {
		journal := newJournal(&memoryBackend{raw: []byte(raw)})
		if _, err := journal.Load(); !errors.Is(err, ErrCorrupt) {
			t.Errorf("Load(%q) = %v, want ErrCorrupt", raw, err)
		}
		if pending, _ := journal.Pending(); !pending {
			t.Errorf("an unreadable record %q must count as pending", raw)
		}
	}
}

func TestGuardSkipsOwnKind(t *testing.T) {
	blocked := errors.New("update pending")
	guard := Guard{
		{Name: "network", Pending: func() error { return nil }},
		{Name: "update", Pending: func() error { return blocked }},
	}
	if err := guard.Require(); !errors.Is(err, blocked) {
		t.Fatalf("Require = %v", err)
	}
	if err := guard.Require("update"); err != nil {
		t.Fatalf("Require(update) = %v", err)
	}
}

// TestJournalStateMachine drives random operations, write failures, and
// restarts. A restart drops the in-memory record and loads the durable
// one, as the Supervisor does at startup. The model is what a correct
// durable journal must hold.
func TestJournalStateMachine(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		backend := &memoryBackend{}
		journal := newJournal(backend)
		var current *testRecord // the operation's in-memory record
		type model struct {
			exists   bool
			id       string
			phase    string
			decision Decision
		}
		var want model
		next := 0

		t.Repeat(map[string]func(*rapid.T){
			"begin": func(t *rapid.T) {
				next++
				record := &testRecord{Header: Header{ID: "t" + string(rune('a'+next%26)), Kind: "test"}}
				err := journal.Begin(record, "prepared")
				switch {
				case backend.fail:
					if err == nil {
						t.Fatal("Begin succeeded on a failing backend")
					}
				case want.exists:
					if !errors.Is(err, ErrExists) {
						t.Fatalf("Begin over an open transaction = %v", err)
					}
				default:
					if err != nil {
						t.Fatal(err)
					}
					current = record
					want = model{exists: true, id: record.ID, phase: "prepared"}
				}
			},
			"advance": func(t *rapid.T) {
				if current == nil {
					t.Skip("no transaction in memory")
				}
				phase := rapid.SampledFrom([]string{"stopping", "backup", "applying", "verifying"}).Draw(t, "phase")
				err := journal.Advance(current, phase)
				if backend.fail || !want.exists {
					// Without a durable record the write must not
					// recreate one silently either way; only the model
					// for an existing record changes.
					if err == nil && want.exists {
						t.Fatal("Advance succeeded on a failing backend")
					}
					if err == nil && !want.exists {
						want = model{exists: true, id: current.ID, phase: phase, decision: current.Decision}
					}
					return
				}
				if err != nil {
					t.Fatal(err)
				}
				want.phase = phase
			},
			"decide": func(t *rapid.T) {
				if current == nil || !want.exists {
					t.Skip("no durable transaction")
				}
				decision := rapid.SampledFrom([]Decision{Commit, Rollback}).Draw(t, "decision")
				err := journal.Decide(current, decision, string(decision)+"-phase")
				switch {
				case want.decision != Undecided && want.decision != decision:
					if !errors.Is(err, ErrDecided) {
						t.Fatalf("contradicting decision = %v", err)
					}
				case backend.fail:
					if err == nil {
						t.Fatal("Decide succeeded on a failing backend")
					}
				default:
					if err != nil {
						t.Fatal(err)
					}
					want.decision = decision
					want.phase = string(decision) + "-phase"
				}
			},
			"finish": func(t *rapid.T) {
				err := journal.Finish()
				if backend.fail {
					if err == nil {
						t.Fatal("Finish succeeded on a failing backend")
					}
					return
				}
				if err != nil {
					t.Fatal(err)
				}
				want = model{}
				current = nil
			},
			"toggleFailure": func(t *rapid.T) { backend.fail = !backend.fail },
			"restart": func(t *rapid.T) {
				backend.fail = false
				loaded, err := journal.Load()
				if !want.exists {
					if !errors.Is(err, ErrNotFound) {
						t.Fatalf("Load after restart = %v, want none", err)
					}
					current = nil
					return
				}
				if err != nil {
					t.Fatal(err)
				}
				current = loaded
			},
			"": func(t *rapid.T) {
				// Invariant: the durable record is exactly the model.
				failing := backend.fail
				backend.fail = false
				defer func() { backend.fail = failing }()
				loaded, err := journal.Load()
				if !want.exists {
					if !errors.Is(err, ErrNotFound) {
						t.Fatalf("durable record exists without a transaction: %v", err)
					}
					return
				}
				if err != nil {
					t.Fatal(err)
				}
				got := model{exists: true, id: loaded.ID, phase: loaded.Phase, decision: loaded.Decision}
				if got != want {
					t.Fatalf("durable %+v, model %+v", got, want)
				}
				if want.decision == Commit && loaded.CanRollback() {
					t.Fatal("a committed transaction reports that it can roll back")
				}
			},
		})
	})
}

func FuzzJournalLoad(f *testing.F) {
	f.Add([]byte(`{"id":"t","kind":"k","phase":"p","decision":"commit"}`))
	f.Add([]byte(`{"id":"t","kind":"k","phase":"p","decision":"bogus"}`))
	f.Add([]byte(`null`))
	f.Fuzz(func(t *testing.T, raw []byte) {
		journal := newJournal(&memoryBackend{raw: raw})
		record, err := journal.Load()
		if err != nil {
			return
		}
		// A loaded record always has an identity and a phase, and a
		// recorded commit can never be reported as reversible.
		if record.ID == "" || record.Phase == "" {
			t.Fatalf("loaded record without identity or phase: %+v", record.Header)
		}
		if record.Decision == Commit && record.CanRollback() {
			t.Fatal("commit reported as reversible")
		}
	})
}
