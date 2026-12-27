package media

import (
	"errors"
	"fmt"
)

// ValidationError reports a value that the caller can correct: a refused
// configuration or name, or a source document that Tilecast cannot read. Its
// text is written for the person who sent the value, and the HTTP layer
// returns it with 422 validation_failed. Every other error is treated as a
// Server fault and its text stays in the log.
type ValidationError struct{ Err error }

func (e *ValidationError) Error() string { return e.Err.Error() }
func (e *ValidationError) Unwrap() error { return e.Err }

func invalid(message string) error { return &ValidationError{Err: errors.New(message)} }

func invalidf(format string, args ...any) error {
	return &ValidationError{Err: fmt.Errorf(format, args...)}
}

// asInvalid types an error from a parser or validator outside this package.
// Use it only where the caller's value is the sole input.
func asInvalid(err error) error {
	var validation *ValidationError
	if err == nil || errors.As(err, &validation) {
		return err
	}
	return &ValidationError{Err: err}
}

// ErrSourceUnreachable reports that a source's server did not answer. The
// wrapped error can name internal addresses, so only the log gets it.
var ErrSourceUnreachable = errors.New("source could not be reached")

// unreachable wraps a failed request to a source. A refusal by the URL policy
// on the way, such as a redirect to a private address, stays a validation
// error.
func unreachable(err error) error {
	var validation *ValidationError
	if errors.As(err, &validation) {
		return validation
	}
	return fmt.Errorf("%w: %w", ErrSourceUnreachable, err)
}
