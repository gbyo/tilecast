package httpapi

import (
	"bytes"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const testStallTimeout = 300 * time.Millisecond

// newDeadlineServer mirrors production: a fixed WriteTimeout on the server,
// replaced per request by the stall timeout.
func newDeadlineServer(t *testing.T, handler http.HandlerFunc) *httptest.Server {
	t.Helper()
	server := httptest.NewUnstartedServer(transferDeadlineHandler(testStallTimeout, handler))
	server.Config.WriteTimeout = testStallTimeout
	server.Start()
	t.Cleanup(server.Close)
	return server
}

func TestTransferDeadlineAllowsSlowResponseThatKeepsMoving(t *testing.T) {
	server := newDeadlineServer(t, func(w http.ResponseWriter, _ *http.Request) {
		for range 10 {
			_, _ = w.Write([]byte("chunk."))
			http.NewResponseController(w).Flush()
			time.Sleep(testStallTimeout / 3)
		}
	})
	response, err := http.Get(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatalf("read after %d bytes: %v", len(body), err)
	}
	if string(body) != strings.Repeat("chunk.", 10) {
		t.Fatalf("body = %q", body)
	}
}

type slowReader struct {
	chunks int
}

func (r *slowReader) Read(p []byte) (int, error) {
	if r.chunks == 0 {
		return 0, io.EOF
	}
	r.chunks--
	time.Sleep(testStallTimeout / 3)
	return copy(p, "part."), nil
}

func TestTransferDeadlineAllowsSlowUploadThatKeepsMoving(t *testing.T) {
	server := newDeadlineServer(t, func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		_, _ = w.Write([]byte(strings.ToUpper(string(body))))
	})
	request, err := http.NewRequest(http.MethodPost, server.URL, &slowReader{chunks: 10})
	if err != nil {
		t.Fatal(err)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(response.Body)
	if string(body) != strings.Repeat("PART.", 10) {
		t.Fatalf("status %d body %q", response.StatusCode, body)
	}
}

func TestTransferDeadlineEndsStalledRequestBody(t *testing.T) {
	result := make(chan error, 1)
	server := newDeadlineServer(t, func(w http.ResponseWriter, r *http.Request) {
		_, err := io.ReadAll(r.Body)
		result <- err
		if err != nil {
			http.Error(w, "upload stalled", http.StatusRequestTimeout)
		}
	})
	conn, err := net.Dial("tcp", server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if _, err := conn.Write([]byte("POST / HTTP/1.1\r\nHost: test\r\nContent-Length: 100\r\n\r\npart")); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-result:
		timeout, ok := err.(net.Error)
		if !ok || !timeout.Timeout() {
			t.Fatalf("body read = %v, want timeout", err)
		}
	case <-time.After(10 * testStallTimeout):
		t.Fatal("read from a stalled client did not time out")
	}
}

func TestTransferDeadlineEndsResponseTheClientStopsReading(t *testing.T) {
	result := make(chan error, 1)
	server := newDeadlineServer(t, func(w http.ResponseWriter, _ *http.Request) {
		chunk := bytes.Repeat([]byte("x"), 1<<20)
		for range 256 {
			if _, err := w.Write(chunk); err != nil {
				result <- err
				return
			}
		}
		result <- nil
	})
	conn, err := net.Dial("tcp", server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if _, err := conn.Write([]byte("GET / HTTP/1.1\r\nHost: test\r\n\r\n")); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-result:
		if err == nil {
			t.Fatal("256 MiB written to a client that reads nothing")
		}
	case <-time.After(10 * testStallTimeout):
		t.Fatal("write to a stalled client did not time out")
	}
}

func TestTransferDeadlineLeavesHandlerDeadlineAlone(t *testing.T) {
	server := newDeadlineServer(t, func(w http.ResponseWriter, _ *http.Request) {
		_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(10 * testStallTimeout))
		time.Sleep(2 * testStallTimeout)
		_, _ = w.Write([]byte("late"))
	})
	response, err := http.Get(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil || string(body) != "late" {
		t.Fatalf("body %q err %v", body, err)
	}
}

type recordingReaderFrom struct {
	bytes.Buffer
	calls   []int64
	sources []io.Reader
}

func (w *recordingReaderFrom) Header() http.Header { return http.Header{} }
func (w *recordingReaderFrom) WriteHeader(int)     {}

func (w *recordingReaderFrom) ReadFrom(src io.Reader) (int64, error) {
	w.sources = append(w.sources, src.(*io.LimitedReader).R)
	n, err := w.Buffer.ReadFrom(src)
	w.calls = append(w.calls, n)
	return n, err
}

func TestTransferDeadlineSendsFilesInChunksAndKeepsTheFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "media")
	content := bytes.Repeat([]byte("0123456789abcdef"), (2*transferChunk+100)/16+1)
	if err := os.WriteFile(path, content, 0o600); err != nil {
		t.Fatal(err)
	}
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()

	target := &recordingReaderFrom{}
	writer := &transferWriter{ResponseWriter: target, controller: http.NewResponseController(target), timeout: time.Minute}
	limit := int64(2*transferChunk + 50)
	n, err := writer.ReadFrom(&io.LimitedReader{R: file, N: limit})
	if err != nil || n != limit {
		t.Fatalf("n=%d err=%v", n, err)
	}
	if want := []int64{transferChunk, transferChunk, 50}; len(target.calls) != 3 || target.calls[0] != want[0] || target.calls[1] != want[1] || target.calls[2] != want[2] {
		t.Fatalf("chunks %v, want %v", target.calls, want)
	}
	for _, source := range target.sources {
		if source != file {
			t.Fatalf("chunk source %T, want the *os.File for sendfile", source)
		}
	}
	if !bytes.Equal(target.Bytes(), content[:limit]) {
		t.Fatal("content changed")
	}
}

func TestTransferDeadlinePreservesDeclaredContentTypeAndPreventsSniffing(t *testing.T) {
	for _, tc := range []struct {
		name        string
		contentType string
		write       func(*transferWriter, []byte)
	}{
		{"implicit write", "", func(w *transferWriter, p []byte) { _, _ = w.Write(p) }},
		{"explicit status", "", func(w *transferWriter, p []byte) { w.WriteHeader(http.StatusOK); _, _ = w.Write(p) }},
		{"stream", "", func(w *transferWriter, p []byte) { _, _ = w.ReadFrom(bytes.NewReader(p)) }},
		{"flush", "", func(w *transferWriter, p []byte) { w.Flush(); _, _ = w.Write(p) }},
		{"declared HTML", "text/html; charset=utf-8", func(w *transferWriter, p []byte) { _, _ = w.Write(p) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := []byte("<b>example</b>")
			target := httptest.NewRecorder()
			writer := &transferWriter{ResponseWriter: target, controller: http.NewResponseController(target), timeout: time.Minute}
			if tc.contentType != "" {
				writer.Header().Set("Content-Type", tc.contentType)
			}
			tc.write(writer, body)
			response := target.Result()
			defer response.Body.Close()
			want := tc.contentType
			if want == "" {
				want = "application/octet-stream"
			}
			if got := response.Header.Get("Content-Type"); got != want {
				t.Fatalf("Content-Type = %q, want %q", got, want)
			}
			if got := response.Header.Get("X-Content-Type-Options"); got != "nosniff" {
				t.Fatalf("X-Content-Type-Options = %q, want nosniff", got)
			}
			if !bytes.Equal(target.Body.Bytes(), body) {
				t.Fatalf("response bytes changed: %q", target.Body.Bytes())
			}
		})
	}
}
