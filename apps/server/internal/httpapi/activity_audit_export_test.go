package httpapi

import (
	"bytes"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"
)

// failingRows is a result that breaks on its first row, or after its last.
type failingRows struct {
	pgx.Rows
	err  error
	scan bool
	read bool
}

func (r *failingRows) Next() bool {
	if !r.scan || r.read {
		return false
	}
	r.read = true
	return true
}

func (r *failingRows) Scan(...any) error { return r.err }

func (r *failingRows) Err() error {
	if r.scan {
		return nil
	}
	return r.err
}

// An audit export that is short of rows looks complete, so a read that fails
// has to fail the export.
func TestAuditExportFailsWithItsRead(t *testing.T) {
	failure := errors.New("connection lost")
	for _, scan := range []bool{false, true} {
		var dst bytes.Buffer
		if err := writeAuditCSV(&dst, &failingRows{err: failure, scan: scan}); !errors.Is(err, failure) {
			t.Fatalf("scan=%v: got %v, want %v", scan, err, failure)
		}
	}
}
