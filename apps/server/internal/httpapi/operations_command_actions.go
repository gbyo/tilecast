package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/tilecast/tilecast/apps/server/internal/devices"
	"github.com/tilecast/tilecast/apps/server/internal/displaycontrol"
	"github.com/tilecast/tilecast/apps/server/internal/opstatus"
	"github.com/tilecast/tilecast/apps/server/internal/playercommands"
	"github.com/tilecast/tilecast/apps/server/internal/studionav"
)

// opsCommandAction describes one Player command that a native client may
// offer for a screen. It comes from the command catalog, localized for the
// caller, with this screen's availability. A client renders its menus and
// parameter forms from it and sends the command to the command endpoint,
// which validates it again. A client shows no action of a kind it does not
// know.
type opsCommandAction struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	CommandType string `json:"commandType"`
	Group       string `json:"group"`
	GroupTitle  string `json:"groupTitle"`
	Title       string `json:"title"`
	Description string `json:"description,omitempty"`
	Icon        string `json:"icon"`
	Role        string `json:"role"`
	Selection   string `json:"selection"`
	Available   bool   `json:"available"`
	Reason      string `json:"reason,omitempty"`
	// Confirmation is present when the command asks for one first.
	Confirmation *opsActionConfirmation `json:"confirmation,omitempty"`
	Parameters   []opsActionParameter   `json:"parameters"`
	// StudioPath opens the Studio page that offers the same command, for a
	// client that cannot show this action.
	StudioPath string `json:"studioPath,omitempty"`
}

type opsActionConfirmation struct {
	Title   string `json:"title"`
	Message string `json:"message"`
}

type opsActionParameter struct {
	Name      string               `json:"name"`
	Type      string               `json:"type"`
	Label     string               `json:"label"`
	Min       *int64               `json:"min,omitempty"`
	Max       *int64               `json:"max,omitempty"`
	Step      int64                `json:"step,omitempty"`
	Default   any                  `json:"default,omitempty"`
	Unit      string               `json:"unit,omitempty"`
	Pattern   string               `json:"pattern,omitempty"`
	MaxLength int                  `json:"maxLength,omitempty"`
	Options   []opsParameterOption `json:"options,omitempty"`
	Control   string               `json:"control,omitempty"`
	Optional  bool                 `json:"optional,omitempty"`
}

type opsParameterOption struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

// commandScreenState holds the facts that decide whether a catalog command
// applies to one screen.
type commandScreenState struct {
	platform         string
	synchronized     bool
	playbackDisabled bool
	safeMode         bool
	autostart        bool
	display          map[string]string
}

func (s *server) commandScreenState(ctx context.Context, screen devices.Screen) (commandScreenState, error) {
	state := commandScreenState{platform: screen.Platform, synchronized: screen.SyncGroupID != nil, display: map[string]string{}}
	var raw []byte
	err := s.db.QueryRow(ctx, `SELECT COALESCE(playback_disabled,false),COALESCE(safe_mode,false),
		COALESCE(autostart_state,'')<>'',COALESCE(display_control_capabilities,'{}'::jsonb)
		FROM screen_player_status WHERE screen_id=$1`, screen.ID).
		Scan(&state.playbackDisabled, &state.safeMode, &state.autostart, &raw)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return state, err
	}
	_ = json.Unmarshal(raw, &state.display)
	return state, nil
}

// applies reports whether a condition holds. A failed condition either
// hides the command (it does not concern this Player) or makes it
// unavailable with a reason.
func (state commandScreenState) applies(condition string) (applies bool, reason string) {
	switch condition {
	case "playback.enabled":
		return !state.playbackDisabled, ""
	case "playback.disabled":
		return state.playbackDisabled, ""
	case "reliability.autostart":
		return state.autostart, ""
	case "reliability.safe_mode":
		if !state.safeMode {
			return true, "not_in_safe_mode"
		}
	case "screen.not_synchronized":
		if state.synchronized {
			return true, "synchronized_playback"
		}
	case "platform.android":
		return androidPlatform(state.platform), ""
	case "platform.linux":
		return strings.EqualFold(state.platform, "linux"), ""
	case "display.power", "display.input", "display.volume", "display.mute", "display.brightness", "display.probe":
		capability := condition[len("display."):]
		provider, ok := state.display[capability]
		if !ok || provider == displaycontrol.ProviderUnsupported || !displaycontrol.IsProvider(provider) {
			return true, "unsupported_by_display"
		}
	}
	return true, ""
}

// androidPlatform is Studio's test for an Android, Google TV, or Fire TV
// Player.
func androidPlatform(platform string) bool {
	lower := strings.ToLower(platform)
	return strings.Contains(lower, "android") || strings.Contains(lower, "fire") || strings.Contains(lower, "google")
}

// opsCommandActions lists the native catalog commands for one screen.
func (s *server) opsCommandActions(ctx context.Context, lang string, screen devices.Screen, permissions opsPermissions, queueFull bool) ([]opsCommandAction, error) {
	catalog, labels, err := playercommands.Load()
	if err != nil {
		return nil, err
	}
	state, err := s.commandScreenState(ctx, screen)
	if err != nil {
		return nil, err
	}
	studioPath := opstatus.StudioScreenPath(screen.ID)
	actions := []opsCommandAction{}
	for _, command := range catalog.Commands {
		// A Browser Player runs only the types of its capability matrix.
		if !command.Native || !devices.PlatformSupportsCommand(screen.Platform, command.Type) {
			continue
		}
		action := describeCommand(command, labels, lang, s.commandLimits())
		action.StudioPath = studioPath
		hidden := false
		for _, condition := range command.Requires {
			applies, reason := state.applies(condition)
			if !applies {
				hidden = true
				break
			}
			if reason != "" && action.Reason == "" {
				action.Available, action.Reason = false, reason
			}
		}
		if hidden {
			continue
		}
		switch {
		case !permissions.SendCommands:
			action.Available, action.Reason = false, "permission_denied"
		case !screen.HasActiveCredential:
			action.Available, action.Reason = false, "no_active_credential"
		case !screen.Enabled:
			action.Available, action.Reason = false, "screen_disabled"
		case action.Reason != "":
		case queueFull:
			action.Available, action.Reason = false, "command_limit_reached"
		}
		actions = append(actions, action)
	}
	return actions, nil
}

// describeCommand localizes one catalog command. Its availability starts
// as available.
func describeCommand(command playercommands.Command, labels playercommands.Labels, lang string, limits playercommands.Limits) opsCommandAction {
	action := opsCommandAction{
		ID: "command." + command.Type, Kind: "command", CommandType: command.Type,
		Group: command.Group, GroupTitle: labels.Text(lang, playercommands.GroupKey(command.Group)),
		Title:       labels.Text(lang, playercommands.TitleKey(command.Type)),
		Description: labels.Text(lang, playercommands.DescriptionKey(command.Type)),
		Icon:        command.Icon, Role: command.Role, Selection: command.Selection,
		Available: true, Parameters: []opsActionParameter{},
	}
	if command.Confirm {
		action.Confirmation = &opsActionConfirmation{
			Title:   labels.Text(lang, playercommands.ConfirmTitleKey(command.Type)),
			Message: labels.Text(lang, playercommands.ConfirmBodyKey(command.Type)),
		}
	}
	for _, parameter := range command.Bounded(limits) {
		out := opsActionParameter{
			Name: parameter.Name, Type: parameter.Type,
			Label: labels.Text(lang, playercommands.ParameterKey(command.Type, parameter.Name)),
			Min:   parameter.Min, Max: parameter.Max, Step: parameter.Step, Default: parameter.Default,
			Unit: parameter.Unit, Pattern: parameter.Pattern, MaxLength: parameter.MaxLength,
			Control: parameter.Control, Optional: parameter.Optional,
		}
		for _, option := range parameter.Options {
			label := labels.Text(lang, playercommands.OptionKey(command.Type, parameter.Name, option))
			if label == "" {
				label = option
			}
			out.Options = append(out.Options, opsParameterOption{Value: option, Label: label})
		}
		action.Parameters = append(action.Parameters, out)
	}
	return action
}

// nativeLanguage is the language of localized native projections: the
// account's Studio language, else the best match for Accept-Language.
func (s *server) nativeLanguage(r *http.Request) string {
	manifest, err := studionav.Load()
	if err != nil {
		return "en"
	}
	preference := ""
	if principal, ok := principalOf(r); ok && s.settings != nil {
		if preferences, err := s.settings.Preferences(r.Context(), principal.User.ID); err == nil {
			preference, _ = preferences.Values["preference.language"].(string)
		}
	}
	return manifest.Language(preference, r.Header.Get("Accept-Language"))
}

// operationsCommands lists every native catalog command without a screen:
// the commands a client may offer for a selection of screens. The bulk
// preview decides which selected screens can run one.
func (s *server) operationsCommands(w http.ResponseWriter, r *http.Request) {
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	catalog, labels, err := playercommands.Load()
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	lang := s.nativeLanguage(r)
	permissions := opsPermissionsFor(principal)
	items := []opsCommandAction{}
	for _, command := range catalog.Commands {
		if !command.Native {
			continue
		}
		action := describeCommand(command, labels, lang, s.commandLimits())
		if !permissions.SendCommands {
			action.Available, action.Reason = false, "permission_denied"
		}
		items = append(items, action)
	}
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Add("Vary", "Accept-Language")
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"items": items}})
}
