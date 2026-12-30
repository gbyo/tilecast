// Package invalid marks an error as a refused value: something the caller
// sent and can correct. Its text is written for that person, and the HTTP
// layer returns it with status 422. Every other unrecognized error is a
// Server fault, and its text stays in the log.
package invalid

import (
	"errors"
	"fmt"
)

// Error is a refused value.
type Error struct{ Err error }

func (e *Error) Error() string { return e.Err.Error() }
func (e *Error) Unwrap() error { return e.Err }

// New returns a refused value with a fixed message.
func New(message string) error { return &Error{Err: errors.New(message)} }

// Errorf formats a refused value. A %w verb keeps the wrapped error.
func Errorf(format string, args ...any) error { return &Error{Err: fmt.Errorf(format, args...)} }
