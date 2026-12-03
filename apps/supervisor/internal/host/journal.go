package host

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"unicode"

	"github.com/coreos/go-systemd/v22/journal"
)

// NewLogger writes structured records to the systemd journal when the
// process runs under systemd, and JSON to w otherwise. Attributes become
// journal fields, so `journalctl -u tilecast-supervisor TC_JOB=<id>` works.
func NewLogger(w io.Writer, level slog.Level) *slog.Logger {
	if journal.Enabled() {
		return slog.New(&journalHandler{level: level})
	}
	return slog.New(slog.NewJSONHandler(w, &slog.HandlerOptions{Level: level}))
}

type journalHandler struct {
	level  slog.Level
	attrs  []slog.Attr
	prefix string
}

func (h *journalHandler) Enabled(_ context.Context, level slog.Level) bool { return level >= h.level }

func (h *journalHandler) Handle(_ context.Context, record slog.Record) error {
	fields := map[string]string{"SYSLOG_IDENTIFIER": "tilecast-supervisor"}
	add := func(key string, value slog.Value) {
		if field := journalField(key); field != "" {
			fields[field] = value.Resolve().String()
		}
	}
	for _, attr := range h.attrs {
		add(attr.Key, attr.Value)
	}
	record.Attrs(func(attr slog.Attr) bool {
		add(h.prefix+attr.Key, attr.Value)
		return true
	})
	return journal.Send(record.Message, priority(record.Level), fields)
}

func (h *journalHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	clone := *h
	clone.attrs = append([]slog.Attr{}, h.attrs...)
	for _, attr := range attrs {
		attr.Key = h.prefix + attr.Key
		clone.attrs = append(clone.attrs, attr)
	}
	return &clone
}

func (h *journalHandler) WithGroup(name string) slog.Handler {
	clone := *h
	clone.prefix = h.prefix + name + "_"
	return &clone
}

func priority(level slog.Level) journal.Priority {
	switch {
	case level >= slog.LevelError:
		return journal.PriErr
	case level >= slog.LevelWarn:
		return journal.PriWarning
	case level >= slog.LevelInfo:
		return journal.PriInfo
	default:
		return journal.PriDebug
	}
}

// journalField converts an attribute key to a valid journal field name.
func journalField(key string) string {
	var builder strings.Builder
	for _, r := range strings.ToUpper(key) {
		switch {
		case r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			builder.WriteRune(r)
		case r == '_' || unicode.IsSpace(r) || r == '.' || r == '-':
			builder.WriteRune('_')
		}
	}
	field := strings.TrimLeft(builder.String(), "_0123456789")
	if field == "" || field == "MESSAGE" || field == "PRIORITY" || strings.HasPrefix(field, "SYSLOG") {
		return ""
	}
	return fmt.Sprintf("TC_%s", field)
}
