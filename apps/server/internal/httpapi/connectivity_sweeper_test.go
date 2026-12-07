package httpapi

import (
	"sync"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/connectivity"
)

// Concurrent incident reads share one connectivity sweeper. Run with -race.
func TestConcurrentReadsShareOneConnectivitySweeper(t *testing.T) {
	s := &server{}
	const readers = 16
	sweepers := make([]*connectivity.Sweeper, readers)
	var wg sync.WaitGroup
	for i := range readers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			sweepers[i] = s.connectivitySweeper()
		}()
	}
	wg.Wait()
	for i, sweeper := range sweepers {
		if sweeper == nil || sweeper != sweepers[0] {
			t.Fatalf("reader %d got sweeper %p, want %p", i, sweeper, sweepers[0])
		}
	}
}
