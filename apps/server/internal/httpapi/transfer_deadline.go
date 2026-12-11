package httpapi

import (
	"bufio"
	"io"
	"net"
	"net/http"
	"sync"
	"time"
)

// transferStallTimeout ends a response when its connection accepts no bytes,
// and a request body delivers none, for this long. A transfer that keeps
// moving has no total duration limit, so a large backup, media file or upload
// chunk on a slow network still completes.
const transferStallTimeout = 30 * time.Second

// transferChunk bounds one sendfile call so the deadline can move between
// chunks. A connection slower than transferChunk per transferStallTimeout
// (about 8.5 KiB/s) is treated as stalled.
const transferChunk = 256 << 10

// transferDeadline replaces a fixed write timeout with a stall timeout. A
// handler that sets its own write deadline keeps full control of it.
func transferDeadline(next http.Handler) http.Handler {
	return transferDeadlineHandler(transferStallTimeout, next)
}

func transferDeadlineHandler(timeout time.Duration, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tw := &transferWriter{ResponseWriter: w, controller: http.NewResponseController(w), timeout: timeout}
		tw.extend()
		if r.Body != nil && r.Body != http.NoBody {
			tw.extendRead()
			r.Body = &transferBody{ReadCloser: r.Body, writer: tw}
		}
		defer tw.finish()
		next.ServeHTTP(tw, r)
	})
}

type transferWriter struct {
	http.ResponseWriter
	controller *http.ResponseController
	timeout    time.Duration

	mu         sync.Mutex
	owned      bool
	readOwned  bool
	done       bool
	extendedAt time.Time
	committed  bool
}

func (w *transferWriter) extend() {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.owned || w.done {
		return
	}
	now := time.Now()
	// Moving the deadline costs a system call, so do it at most 30 times per
	// timeout period.
	if !w.extendedAt.IsZero() && now.Sub(w.extendedAt) < w.timeout/30 {
		return
	}
	w.extendedAt = now
	_ = w.controller.SetWriteDeadline(now.Add(w.timeout))
}

// Read deadlines are independent of the response write deadline. An expired
// body read must release the handler even if the client stays connected.
func (w *transferWriter) extendRead() {
	w.mu.Lock()
	defer w.mu.Unlock()
	if !w.readOwned && !w.done {
		_ = w.controller.SetReadDeadline(time.Now().Add(w.timeout))
	}
}

func (w *transferWriter) finishRead() {
	w.mu.Lock()
	defer w.mu.Unlock()
	if !w.readOwned {
		_ = w.controller.SetReadDeadline(time.Time{})
	}
}

// SetReadDeadline hands the read deadline to a handler that sets its own.
func (w *transferWriter) SetReadDeadline(deadline time.Time) error {
	w.mu.Lock()
	w.readOwned = true
	w.mu.Unlock()
	return w.controller.SetReadDeadline(deadline)
}

func (w *transferWriter) finish() {
	w.mu.Lock()
	w.done = true
	w.mu.Unlock()
}

// bodyContentType preserves the handler's declared media type. Untyped bytes
// must not be sniffed as active HTML by a browser: the deadline wrapper is
// shared by both ordinary HTTP handlers and opaque file transfers. Handlers
// serving HTML intentionally already set their own Content-Type.
func (w *transferWriter) bodyContentType() string {
	if contentType := w.ResponseWriter.Header().Get("Content-Type"); contentType != "" {
		return contentType
	}
	return "application/octet-stream"
}

func (w *transferWriter) markCommitted() {
	w.ResponseWriter.Header().Set("X-Content-Type-Options", "nosniff")
	w.committed = true
}

func (w *transferWriter) prepareBody() {
	if !w.committed {
		w.ResponseWriter.Header().Set("Content-Type", w.bodyContentType())
		w.markCommitted()
	}
}

func (w *transferWriter) WriteHeader(status int) {
	if status >= 200 && status != http.StatusNoContent && status != http.StatusNotModified {
		w.prepareBody()
	}
	w.ResponseWriter.WriteHeader(status)
}

func (w *transferWriter) Write(p []byte) (int, error) {
	w.extend()
	writer := w.ResponseWriter
	if !w.committed {
		// Bind the media type to the same response writer that receives the
		// bytes: this is the final forwarding boundary, not an HTML encoder.
		writer.Header().Set("Content-Type", w.bodyContentType())
		w.markCommitted()
	}
	return writer.Write(p)
}

// ReadFrom keeps the sendfile path for files and sends them in chunks, so a
// long file transfer extends the deadline as it goes.
func (w *transferWriter) ReadFrom(src io.Reader) (int64, error) {
	w.prepareBody()
	rf, ok := w.ResponseWriter.(io.ReaderFrom)
	if !ok {
		return io.Copy(struct{ io.Writer }{w}, src)
	}
	var total int64
	for {
		w.extend()
		var part *io.LimitedReader
		limited, isLimited := src.(*io.LimitedReader)
		if isLimited {
			if limited.N <= 0 {
				return total, nil
			}
			part = &io.LimitedReader{R: limited.R, N: min(limited.N, transferChunk)}
		} else {
			part = &io.LimitedReader{R: src, N: transferChunk}
		}
		n, err := rf.ReadFrom(part)
		total += n
		if isLimited {
			limited.N -= n
		}
		if err != nil || part.N > 0 {
			return total, err
		}
	}
}

// SetWriteDeadline hands the deadline to a handler that sets its own.
func (w *transferWriter) SetWriteDeadline(deadline time.Time) error {
	w.mu.Lock()
	w.owned = true
	w.mu.Unlock()
	return w.controller.SetWriteDeadline(deadline)
}

func (w *transferWriter) Flush() {
	w.prepareBody()
	_ = w.controller.Flush()
}

func (w *transferWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	return w.controller.Hijack()
}

func (w *transferWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

type transferBody struct {
	io.ReadCloser
	writer *transferWriter
}

func (b *transferBody) Read(p []byte) (int, error) {
	b.writer.extendRead()
	n, err := b.ReadCloser.Read(p)
	if n > 0 || err != nil {
		// Keep a response writable after a long upload, including an error
		// response after a stalled read. Do not clear a failed read's deadline:
		// net/http may still need to drain the incomplete body.
		b.writer.extend()
	}
	if err == io.EOF {
		b.writer.finishRead()
	}
	return n, err
}
