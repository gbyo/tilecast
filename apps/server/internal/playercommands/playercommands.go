// Package playercommands is the registry of Player command types.
//
// catalog.json is the one list of the command types that the Server queues.
// Each entry names the command's group, its semantic icon, its role, whether
// it needs a confirmation, the conditions under which it applies to a
// screen, and the parameters that its payload takes. The command endpoints
// refuse a type that is not in the catalog. Native clients render their
// command menus and parameter forms from the catalog, so a new command
// needs no client release.
//
// labels.gen.json holds the translated titles. It is generated from Studio's
// translations by apps/dashboard/src/screens/commandCatalogLabels.test.ts.
// Do not edit it: run `npm run player-commands:generate`.
package playercommands

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"sort"
	"sync"
)

//go:embed catalog.json
var catalogJSON []byte

//go:embed labels.gen.json
var labelsJSON []byte

// SchemaVersion is the version of catalog.json that this package reads.
const SchemaVersion = 1

// Roles. A disruptive command interrupts what a screen shows. A
// destructive command removes state that the Player cannot restore by
// itself.
const (
	RoleNormal      = "normal"
	RoleDisruptive  = "disruptive"
	RoleDestructive = "destructive"
)

// Selections: how many screens a client may send the command to at once.
// "any" commands go through the bulk preview for more than one screen.
const (
	SelectionSingle = "single"
	SelectionAny    = "any"
)

// Parameter types. The vocabulary is closed and deliberately small.
const (
	ParameterInteger = "integer"
	ParameterString  = "string"
	ParameterEnum    = "enum"
	ParameterBoolean = "boolean"
)

// Conditions that decide whether a command applies to one screen. The Server
// evaluates them; a client never does.
var knownConditions = map[string]bool{
	"display.power": true, "display.input": true, "display.volume": true,
	"display.mute": true, "display.brightness": true, "display.probe": true,
	"playback.enabled": true, "playback.disabled": true,
	"reliability.safe_mode": true, "reliability.autostart": true,
	"screen.not_synchronized": true,
	"platform.android":        true, "platform.linux": true,
}

var knownIcons = map[string]bool{
	"identify": true, "sync": true, "reload": true, "retry": true, "skip": true,
	"pause": true, "play": true, "power_on": true, "power_off": true,
	"input": true, "volume": true, "mute": true, "unmute": true,
	"brightness": true, "probe": true, "sleep": true, "wake": true,
	"renderer": true, "session": true, "app_restart": true, "restart": true,
	"resync": true, "safe_mode": true, "self_test": true, "autostart": true,
	"autostart_remove": true, "airplay": true, "clear_cache": true,
	"clear_website": true, "network": true, "update": true,
}

// Parameter is one field of a command payload.
type Parameter struct {
	Name string `json:"name"`
	Type string `json:"type"`
	// Min and Max bound an integer, inclusive.
	Min *int64 `json:"min,omitempty"`
	Max *int64 `json:"max,omitempty"`
	// MaxFrom names a Server limit that lowers Max, for example the
	// configured maximum identify duration.
	MaxFrom   string   `json:"maxFrom,omitempty"`
	Step      int64    `json:"step,omitempty"`
	Default   any      `json:"default,omitempty"`
	Unit      string   `json:"unit,omitempty"`
	Pattern   string   `json:"pattern,omitempty"`
	MaxLength int      `json:"maxLength,omitempty"`
	Options   []string `json:"options,omitempty"`
	// Control suggests a control: stepper, slider, or field. A client
	// chooses its own control for an unknown suggestion.
	Control string `json:"control,omitempty"`
	// Optional parameters may be left out of the payload.
	Optional bool `json:"optional,omitempty"`

	pattern *regexp.Regexp
}

// Command is one Player command type.
type Command struct {
	Type      string   `json:"type"`
	Group     string   `json:"group"`
	Icon      string   `json:"icon"`
	Role      string   `json:"role"`
	Confirm   bool     `json:"confirm,omitempty"`
	Native    bool     `json:"native"`
	Selection string   `json:"selection"`
	Requires  []string `json:"requires,omitempty"`
	// Parameters is the whole payload of the command. A command without
	// parameters takes an empty object.
	Parameters []Parameter `json:"parameters,omitempty"`
}

// Catalog is the parsed catalog.json.
type Catalog struct {
	SchemaVersion int       `json:"schemaVersion"`
	Groups        []string  `json:"groups"`
	Commands      []Command `json:"commands"`

	byType map[string]int
}

// Labels is the parsed labels.gen.json: translated messages by language.
type Labels struct {
	SchemaVersion int                          `json:"schemaVersion"`
	Languages     []string                     `json:"languages"`
	Messages      map[string]map[string]string `json:"messages"`
}

var (
	loadOnce sync.Once
	loaded   Catalog
	labels   Labels
	loadErr  error
)

// Load parses and validates the embedded catalog and labels once.
func Load() (Catalog, Labels, error) {
	loadOnce.Do(func() {
		loaded, loadErr = Parse(catalogJSON)
		if loadErr != nil {
			return
		}
		labels, loadErr = ParseLabels(labelsJSON, loaded)
	})
	return loaded, labels, loadErr
}

// MustLoad returns the catalog and panics when the embedded files are
// invalid. A test runs Load, so a broken catalog never ships.
func MustLoad() (Catalog, Labels) {
	catalog, labels, err := Load()
	if err != nil {
		panic(fmt.Sprintf("player command catalog: %v", err))
	}
	return catalog, labels
}

// Parse reads and validates a catalog document.
func Parse(raw []byte) (Catalog, error) {
	var catalog Catalog
	if err := json.Unmarshal(raw, &catalog); err != nil {
		return Catalog{}, err
	}
	if catalog.SchemaVersion != SchemaVersion {
		return Catalog{}, fmt.Errorf("schema version %d is not %d", catalog.SchemaVersion, SchemaVersion)
	}
	groups := map[string]bool{}
	for _, group := range catalog.Groups {
		groups[group] = true
	}
	catalog.byType = map[string]int{}
	for index := range catalog.Commands {
		command := &catalog.Commands[index]
		if command.Type == "" || !identifier.MatchString(command.Type) {
			return Catalog{}, fmt.Errorf("command %d has an invalid type", index)
		}
		if _, dup := catalog.byType[command.Type]; dup {
			return Catalog{}, fmt.Errorf("command %s is listed twice", command.Type)
		}
		catalog.byType[command.Type] = index
		if !groups[command.Group] {
			return Catalog{}, fmt.Errorf("command %s has unknown group %q", command.Type, command.Group)
		}
		if !knownIcons[command.Icon] {
			return Catalog{}, fmt.Errorf("command %s has unknown icon %q", command.Type, command.Icon)
		}
		switch command.Role {
		case RoleNormal, RoleDisruptive, RoleDestructive:
		default:
			return Catalog{}, fmt.Errorf("command %s has unknown role %q", command.Type, command.Role)
		}
		if command.Role == RoleDestructive && !command.Confirm {
			return Catalog{}, fmt.Errorf("destructive command %s must ask for confirmation", command.Type)
		}
		switch command.Selection {
		case SelectionSingle, SelectionAny:
		default:
			return Catalog{}, fmt.Errorf("command %s has unknown selection %q", command.Type, command.Selection)
		}
		for _, condition := range command.Requires {
			if !knownConditions[condition] {
				return Catalog{}, fmt.Errorf("command %s requires unknown condition %q", command.Type, condition)
			}
		}
		names := map[string]bool{}
		for p := range command.Parameters {
			parameter := &command.Parameters[p]
			if !identifier.MatchString(parameter.Name) || names[parameter.Name] {
				return Catalog{}, fmt.Errorf("command %s has an invalid or repeated parameter %q", command.Type, parameter.Name)
			}
			names[parameter.Name] = true
			if err := parameter.compile(); err != nil {
				return Catalog{}, fmt.Errorf("command %s parameter %s: %w", command.Type, parameter.Name, err)
			}
		}
	}
	return catalog, nil
}

var identifier = regexp.MustCompile(`^[a-z][A-Za-z0-9_]{0,63}$`)

func (p *Parameter) compile() error {
	switch p.Type {
	case ParameterInteger:
		if p.Min == nil || p.Max == nil || *p.Min > *p.Max {
			return errors.New("an integer needs min <= max")
		}
		if p.Default != nil {
			value, ok := integer(p.Default)
			if !ok || value < *p.Min || value > *p.Max {
				return errors.New("the default is outside the bounds")
			}
		}
	case ParameterString:
		if p.MaxLength <= 0 || p.MaxLength > 256 {
			return errors.New("a string needs a maxLength of 1 to 256")
		}
		if p.Pattern != "" {
			compiled, err := regexp.Compile(p.Pattern)
			if err != nil {
				return err
			}
			p.pattern = compiled
		}
	case ParameterEnum:
		if len(p.Options) == 0 {
			return errors.New("an enum needs options")
		}
	case ParameterBoolean:
	default:
		return fmt.Errorf("unknown type %q", p.Type)
	}
	return nil
}

// Lookup returns the command of a type.
func (c Catalog) Lookup(commandType string) (Command, bool) {
	index, ok := c.byType[commandType]
	if !ok {
		return Command{}, false
	}
	return c.Commands[index], true
}

// Known reports whether the Server queues this command type.
func (c Catalog) Known(commandType string) bool {
	_, ok := c.byType[commandType]
	return ok
}

// Limits are Server limits that lower a parameter's bounds.
type Limits map[string]int64

// Bounded returns the parameters with the Server limits applied.
func (c Command) Bounded(limits Limits) []Parameter {
	out := make([]Parameter, len(c.Parameters))
	copy(out, c.Parameters)
	for i := range out {
		if out[i].MaxFrom == "" || out[i].Max == nil {
			continue
		}
		if limit, ok := limits[out[i].MaxFrom]; ok && limit < *out[i].Max {
			value := limit
			out[i].Max = &value
			if current, ok := integer(out[i].Default); ok && current > limit {
				out[i].Default = float64(limit)
			}
		}
	}
	return out
}

// HasDescribedPayload reports whether the parameters describe the whole
// payload, so ValidatePayload is the complete check. Commands with
// Server-built payloads, such as Player updates, keep their own validator.
func (c Command) HasDescribedPayload() bool {
	return c.Native
}

// ValidatePayload checks a payload object against the command's bounded
// parameters: every key is a parameter, every required parameter is
// present, and every value has its type and bounds.
func (c Command) ValidatePayload(payload map[string]any, limits Limits) error {
	parameters := c.Bounded(limits)
	byName := map[string]Parameter{}
	for _, parameter := range parameters {
		byName[parameter.Name] = parameter
	}
	for key := range payload {
		if _, ok := byName[key]; !ok {
			if len(parameters) == 0 {
				return errors.New("this command does not accept a payload")
			}
			return fmt.Errorf("the payload contains an unsupported field %q", key)
		}
	}
	for _, parameter := range parameters {
		value, present := payload[parameter.Name]
		if !present {
			if parameter.Optional {
				continue
			}
			return fmt.Errorf("%s is required", parameter.Name)
		}
		if err := parameter.validate(value); err != nil {
			return err
		}
	}
	return nil
}

func (p Parameter) validate(value any) error {
	switch p.Type {
	case ParameterInteger:
		number, ok := integer(value)
		if !ok || number < *p.Min || number > *p.Max {
			return fmt.Errorf("%s must be a whole number from %d to %d", p.Name, *p.Min, *p.Max)
		}
	case ParameterString:
		text, ok := value.(string)
		if !ok || text == "" || len(text) > p.MaxLength || (p.pattern != nil && !p.pattern.MatchString(text)) {
			return fmt.Errorf("%s is invalid", p.Name)
		}
	case ParameterEnum:
		text, ok := value.(string)
		if !ok {
			return fmt.Errorf("%s is invalid", p.Name)
		}
		for _, option := range p.Options {
			if option == text {
				return nil
			}
		}
		return fmt.Errorf("%s is not one of the allowed values", p.Name)
	case ParameterBoolean:
		if _, ok := value.(bool); !ok {
			return fmt.Errorf("%s must be true or false", p.Name)
		}
	}
	return nil
}

func integer(value any) (int64, bool) {
	number, ok := value.(float64)
	if !ok {
		if whole, isInt := value.(int); isInt {
			return int64(whole), true
		}
		return 0, false
	}
	if math.IsNaN(number) || math.IsInf(number, 0) || number != math.Trunc(number) || math.Abs(number) > 1<<53 {
		return 0, false
	}
	return int64(number), true
}

// ParseLabels reads the generated labels and checks that English has a
// title for every native command, a confirmation for every command that
// asks for one, and a label for every parameter.
func ParseLabels(raw []byte, catalog Catalog) (Labels, error) {
	var parsed Labels
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return Labels{}, err
	}
	if len(parsed.Languages) == 0 || parsed.Languages[0] != "en" {
		return Labels{}, errors.New("labels must list English first")
	}
	english := parsed.Messages["en"]
	for _, group := range catalog.Groups {
		if english[GroupKey(group)] == "" {
			return Labels{}, fmt.Errorf("no English label for group %s", group)
		}
	}
	for _, command := range catalog.Commands {
		if !command.Native {
			continue
		}
		required := []string{TitleKey(command.Type)}
		if command.Confirm {
			required = append(required, ConfirmTitleKey(command.Type), ConfirmBodyKey(command.Type))
		}
		for _, parameter := range command.Parameters {
			required = append(required, ParameterKey(command.Type, parameter.Name))
		}
		for _, key := range required {
			if english[key] == "" {
				return Labels{}, fmt.Errorf("no English label %s", key)
			}
		}
	}
	return parsed, nil
}

// The message keys, relative to Studio's `screens:commandCatalog` object.
func GroupKey(group string) string             { return "groups." + group }
func TitleKey(command string) string           { return "commands." + command + ".title" }
func DescriptionKey(command string) string     { return "commands." + command + ".description" }
func ConfirmTitleKey(command string) string    { return "commands." + command + ".confirmTitle" }
func ConfirmBodyKey(command string) string     { return "commands." + command + ".confirmBody" }
func ParameterKey(command, name string) string { return "commands." + command + ".parameters." + name }
func OptionKey(command, name, value string) string {
	return "commands." + command + ".parameters." + name + "Options." + value
}

// Text returns a message in a language, or in English.
func (l Labels) Text(lang, key string) string {
	if value := l.Messages[lang][key]; value != "" {
		return value
	}
	return l.Messages["en"][key]
}

// Language returns the best supported language of the labels for a code.
func (l Labels) Language(code string) string {
	for _, candidate := range l.Languages {
		if candidate == code {
			return code
		}
	}
	return "en"
}

// Types lists every command type, sorted, for tests and documentation.
func (c Catalog) Types() []string {
	out := make([]string, 0, len(c.Commands))
	for _, command := range c.Commands {
		out = append(out, command.Type)
	}
	sort.Strings(out)
	return out
}
