package plugin

import (
	"fmt"
	"regexp"
	"strings"
)

// A fetch-back pattern is written once and checked by two engines: the Go
// host runs it with RE2, and pluginctl and Studio check it with JavaScript.
// The engines disagree on lookaround, backreferences, inline flags, Unicode
// classes, `.`, and `\s`, so a declaration may use only the subset both read
// the same way. testdata/fetch-back-patterns.json runs in both SDKs.
//
// The subset: `^` first and `$` last; literals (letters, digits, and
// `-_:@=/~%`); escapes of punctuation and the classes \d and \w; bracket
// classes of literals, ranges, and those escapes; groups `(...)` and
// `(?:...)`; alternation; and the quantifiers `* + ?` and `{n}`, `{n,}`,
// `{n,m}` with counts of at most fetchBackRepeatLimit.
const fetchBackRepeatLimit = 200

const patternLiteral = "-_:@=/~%"

func patternLiteralByte(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.IndexByte(patternLiteral, c) >= 0
}

// patternEscapable lists the syntax characters that a backslash may precede.
// JavaScript in Unicode mode refuses a backslash before any other
// punctuation, and before a hyphen outside a class.
const patternEscapable = `.+*?()[]{}|^$\/`

func patternEscape(c byte, inClass bool) bool {
	return c == 'd' || c == 'w' || strings.IndexByte(patternEscapable, c) >= 0 || inClass && c == '-'
}

// checkFetchBackSubset reports why a pattern leaves the shared subset.
func checkFetchBackSubset(pattern string) error {
	body := pattern[1 : len(pattern)-1]
	depth := 0
	atom := false // an atom the next quantifier may repeat
	for i := 0; i < len(body); i++ {
		c := body[i]
		switch {
		case c == '\\':
			i++
			if i >= len(body) || !patternEscape(body[i], false) {
				return fmt.Errorf("uses an escape outside the shared subset")
			}
			atom = true
		case c == '[':
			end, err := scanPatternClass(body, i)
			if err != nil {
				return err
			}
			i, atom = end, true
		case c == '(':
			if i+1 < len(body) && body[i+1] == '?' {
				if i+2 >= len(body) || body[i+2] != ':' {
					return fmt.Errorf("uses a group form outside the shared subset; only (?:...) is allowed")
				}
				i += 2
			}
			depth++
			atom = false
		case c == ')':
			if depth == 0 {
				return fmt.Errorf("has an unmatched )")
			}
			depth--
			atom = true
		case c == '|':
			atom = false
		case c == '*' || c == '+' || c == '?':
			if !atom {
				return fmt.Errorf("has a quantifier with nothing to repeat")
			}
			atom = false
		case c == '{':
			if !atom {
				return fmt.Errorf("has a quantifier with nothing to repeat")
			}
			end, err := scanPatternRepeat(body, i)
			if err != nil {
				return err
			}
			i, atom = end, false
		case patternLiteralByte(c):
			atom = true
		default:
			return fmt.Errorf("uses %q outside the shared subset; escape punctuation with a backslash", string(c))
		}
	}
	if depth != 0 {
		return fmt.Errorf("has an unmatched (")
	}
	return nil
}

// scanPatternClass checks a bracket class that starts at open and returns the
// index of its closing bracket.
func scanPatternClass(body string, open int) (int, error) {
	i := open + 1
	if i < len(body) && body[i] == '^' {
		i++
	}
	members := 0
	prevLiteral := false // the last member was a bare literal, a range start
	for ; i < len(body); i++ {
		c := body[i]
		switch {
		case c == ']':
			if members == 0 {
				return 0, fmt.Errorf("has an empty bracket class")
			}
			return i, nil
		case c == '\\':
			i++
			if i >= len(body) || !patternEscape(body[i], true) {
				return 0, fmt.Errorf("uses an escape outside the shared subset")
			}
			members++
			prevLiteral = false
		case c == '-' && (members == 0 || i+1 < len(body) && body[i+1] == ']'):
			// A leading or trailing hyphen is a literal in both engines.
			members++
			prevLiteral = false
		case c == '-':
			// A range needs a literal on both sides; a plain hyphen is \-.
			if !prevLiteral || i+1 >= len(body) || !patternLiteralByte(body[i+1]) || body[i+1] == '-' {
				return 0, fmt.Errorf("uses an unescaped - in a bracket class; write \\- for a hyphen")
			}
			if body[i-1] > body[i+1] {
				return 0, fmt.Errorf("has a reversed range in a bracket class")
			}
			i++
			prevLiteral = false
		case patternLiteralByte(c):
			members++
			prevLiteral = true
		default:
			return 0, fmt.Errorf("uses %q in a bracket class outside the shared subset", string(c))
		}
	}
	return 0, fmt.Errorf("has an unclosed bracket class")
}

var patternRepeat = regexp.MustCompile(`^\{(0|[1-9][0-9]{0,2})(?:(,)(0|[1-9][0-9]{0,2})?)?\}`)

// scanPatternRepeat checks {n}, {n,}, or {n,m} that starts at open.
func scanPatternRepeat(body string, open int) (int, error) {
	match := patternRepeat.FindStringSubmatch(body[open:])
	if match == nil {
		return 0, fmt.Errorf("has a malformed {n,m} quantifier")
	}
	low := atoiSmall(match[1])
	high := low
	if match[2] != "" && match[3] != "" {
		high = atoiSmall(match[3])
	}
	if low > fetchBackRepeatLimit || high > fetchBackRepeatLimit || low > high {
		return 0, fmt.Errorf("has a repeat count above %d or a reversed {n,m}", fetchBackRepeatLimit)
	}
	return open + len(match[0]) - 1, nil
}

func atoiSmall(text string) int {
	n := 0
	for _, c := range text {
		n = n*10 + int(c-'0')
	}
	return n
}
