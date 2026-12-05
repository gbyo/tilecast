package httpapi

import (
	"bytes"
	"errors"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/activityreport"
)

type failingProofExportCursor struct {
	read int
	err  error
	scan bool
}

func (c *failingProofExportCursor) Next() bool {
	c.read++
	return c.read <= 2 && (c.scan || c.read == 1)
}

func (c *failingProofExportCursor) Session() (activityreport.ProofSession, error) {
	if c.scan && c.read == 2 {
		return activityreport.ProofSession{}, c.err
	}
	return activityreport.ProofSession{}, nil
}

func (c *failingProofExportCursor) Err() error {
	if c.scan {
		return nil
	}
	return c.err
}

func TestWriteProofCSVReportsReadErrors(t *testing.T) {
	failure := errors.New("proof read failed")
	for _, scan := range []bool{false, true} {
		var dst bytes.Buffer
		cursor := &failingProofExportCursor{err: failure, scan: scan}
		if err := writeProofCSV(&dst, cursor); !errors.Is(err, failure) {
			t.Fatalf("scan=%v: got %v, want %v", scan, err, failure)
		}
	}
}
