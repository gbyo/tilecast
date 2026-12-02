package demo

import (
	"bytes"
	"context"
	"encoding/binary"
	"fmt"
	"image"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strconv"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/devices"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
)

// A rendering simulated player (the showcase fleet) behaves like a Player
// whose renderer works: it reports what is on screen in its status, records
// proof of play through the Activity endpoint, uploads preview captures, and
// streams Watch Live frames. Everything goes through the public Player API
// with the player's own credential. Kitchen-sink players do not render, so
// their deliberate "capture unsupported" behavior is unchanged.

const (
	// presentTick is how often a rendering player re-evaluates its screen.
	presentTick = 250 * time.Millisecond
	// previewPollInterval bounds how long a new preview lease waits without
	// a notification; the server also sends preview.session_changed.
	previewPollInterval = 5 * time.Second
	// liveProfile is the only Watch Live profile the simulator produces:
	// Edge without a working H.264 encoder offers exactly this one.
	liveProfile = "mjpeg-540p10"
	// livePollInterval re-reads the Watch Live session while it is active.
	livePollInterval = 2 * time.Second
	// historyWindow is how much proof of play a freshly seeded screen
	// reports: the day before the seed, so the Overview's last-24-hours
	// figures describe an established screen rather than a new one.
	historyWindow = 24 * time.Hour
	// historyBatch is the Activity endpoint's largest accepted batch.
	historyBatch = 200
	// crossfadeDuration matches the playlist items' fade transition.
	crossfadeDuration = 600 * time.Millisecond
	// previewImageLimit and liveFrameLimit are the server's upload bounds.
	previewImageLimit = 500 << 10
	liveFrameLimit    = 100 << 10
)

// screenState is one rendering player's view of its screen.
type screenState struct {
	mu       sync.Mutex
	manifest *playlists.Manifest
	playing  nowPlaying
	sequence int64

	presentationSession uuid.UUID
	presentationKey     string
	presentationStart   time.Time
	contentSession      uuid.UUID
	contentStart        time.Time

	choice    selection
	choiceFor *playlists.Manifest

	frameKey  string
	frame     *image.RGBA
	previous  *image.RGBA
	changedAt time.Time

	historyStarted bool
	// historyDone holds live playback back until the replayed day is
	// uploaded. A Player flushes its buffered events in order, so its live
	// sessions always follow its history; the reverse order would let a
	// replayed start replace the live session.
	historyDone bool
}

func (s *Simulator) state(player Player) *screenState {
	s.mu.Lock()
	defer s.mu.Unlock()
	state, ok := s.screens[player.ScreenID]
	if !ok {
		state = &screenState{sequence: time.Now().UnixMilli()}
		s.screens[player.ScreenID] = state
	}
	return state
}

// setManifest records the manifest a rendering player activated.
func (s *Simulator) setManifest(player Player, manifest *playlists.Manifest) {
	state := s.state(player)
	state.mu.Lock()
	state.manifest = manifest
	state.mu.Unlock()
}

// fillStatus adds what is on screen to a status report, as Edge does.
func (s *Simulator) fillStatus(player Player, heartbeat *devices.Heartbeat) {
	if !player.Renders {
		return
	}
	state := s.state(player)
	state.mu.Lock()
	playing := state.playing
	state.mu.Unlock()
	if playing.empty() {
		return
	}
	if playing.Source != "" {
		heartbeat.SelectionSource = playing.Source
	}
	heartbeat.CurrentScheduleID = playing.ScheduleID
	heartbeat.CurrentPlaylistID = playing.PlaylistID
	if playing.PlaylistID != nil {
		heartbeat.AssignedPlaylistID = playing.PlaylistID
	}
	if playing.Item != nil {
		item := playing.Item.ID
		heartbeat.CurrentItemID = &item
		if playing.Item.LayoutID == nil {
			asset := playing.Item.AssetID
			heartbeat.CurrentAssetID = &asset
		}
		next := playing.ItemEnd.UTC()
		if playing.NextPlan != nil && playing.NextPlan.Before(next) {
			next = playing.NextPlan.UTC()
		}
		heartbeat.NextTransitionAt = &next
	} else if playing.LayoutID != nil {
		// A directly shown Layout reports its own ID as the item.
		layout := *playing.LayoutID
		heartbeat.CurrentItemID = &layout
		heartbeat.NextTransitionAt = playing.NextPlan
	}
}

// present runs a rendering player's screen until the connection ends.
func (s *Simulator) present(ctx context.Context, player Player, wake <-chan struct{}, sendStatus func() error, sendBinary func([]byte) error) {
	state := s.state(player)
	ticker := time.NewTicker(presentTick)
	defer ticker.Stop()
	startedAt := time.Now()
	var (
		nextPreviewPoll time.Time
		previewActive   bool
		lastCapture     time.Time
		captureInterval = 20 * time.Second
		nextLivePoll    time.Time
		live            *liveSession
		lastLiveFrame   time.Time
		lastStatus      time.Time
	)
	for {
		select {
		case <-ctx.Done():
			return
		case <-wake:
			nextPreviewPoll, nextLivePoll = time.Time{}, time.Time{}
		case <-ticker.C:
		}
		now := time.Now()
		if player.History {
			state.mu.Lock()
			ready := state.manifest != nil && !state.historyStarted
			if ready {
				state.historyStarted = true
			}
			state.mu.Unlock()
			if ready {
				go func() {
					s.reportHistory(ctx, player, state, startedAt)
					state.mu.Lock()
					state.historyDone = true
					state.mu.Unlock()
				}()
			}
		}
		state.mu.Lock()
		replaying := player.History && !state.historyDone
		state.mu.Unlock()
		playing := !replaying && s.advance(ctx, player, state, now)
		if playing && time.Since(lastStatus) > 5*time.Second {
			// Report the new item promptly, as a Player does when its
			// selection changes, without flooding the socket.
			lastStatus = now
			_ = sendStatus()
		}
		if !now.Before(nextPreviewPoll) {
			nextPreviewPoll = now.Add(previewPollInterval)
			session, err := s.previewSession(ctx, player)
			if err == nil {
				previewActive = session.Active
				if session.CaptureIntervalSeconds > 0 {
					captureInterval = time.Duration(session.CaptureIntervalSeconds) * time.Second
				}
				if session.Active && (session.CaptureNow || now.Sub(lastCapture) >= captureInterval) {
					lastCapture = now
					s.capturePreview(ctx, player, state, now)
				}
			}
		} else if previewActive && now.Sub(lastCapture) >= captureInterval {
			lastCapture = now
			s.capturePreview(ctx, player, state, now)
		}
		if !now.Before(nextLivePoll) {
			nextLivePoll = now.Add(livePollInterval)
			if session, err := s.liveStreamSession(ctx, player); err == nil && session.Active && session.Transport == "mjpeg" {
				live = &session
			} else if err == nil {
				live = nil
			}
		}
		if live != nil && now.Sub(lastLiveFrame) >= time.Duration(max(live.FrameIntervalMillis, 50))*time.Millisecond {
			lastLiveFrame = now
			if frame := s.liveFrame(ctx, player, state, now, *live); frame != nil {
				if err := sendBinary(frame); err != nil {
					return
				}
			}
		}
	}
}

// advance moves the screen to what plays now and records proof of play.
// It reports whether the item on screen changed.
func (s *Simulator) advance(ctx context.Context, player Player, state *screenState, now time.Time) bool {
	state.mu.Lock()
	manifest, choice, choiceFor := state.manifest, state.choice, state.choiceFor
	state.mu.Unlock()
	// The plan is asked again only when its answer may have changed.
	if choiceFor != manifest || !now.Before(choice.ValidUntil) {
		choice = selectAt(ctx, s.planner, player.ScreenID, manifest, now, maxSelectionAge)
	}
	playing := playingAt(manifest, choice, now)
	state.mu.Lock()
	defer state.mu.Unlock()
	state.choice, state.choiceFor = choice, manifest
	changed := playing.key() != state.playing.key()
	if !changed {
		return false
	}
	var manifestVersion int64
	if manifest != nil {
		manifestVersion = manifest.ManifestVersion
	}
	events := s.transitionEvents(state, playing, manifestVersion, now)
	state.playing = playing
	if len(events) > 0 {
		go func() {
			// Activity is best effort, like a Player's buffered queue: a lost
			// batch never stops playback.
			sendCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			_ = s.request(sendCtx, http.MethodPost, "/api/v1/player/activity-events", player.Credential, map[string]any{"events": events}, nil)
		}()
	}
	return true
}

// transitionEvents closes the open sessions that ended and opens the new
// ones, in the Activity contract's vocabulary. The caller holds state.mu.
func (s *Simulator) transitionEvents(state *screenState, playing nowPlaying, manifestVersion int64, now time.Time) []map[string]any {
	events := []map[string]any{}
	event := func(eventType string, fields map[string]any) {
		events = append(events, activityEvent(state, eventType, fields, manifestVersion, now))
	}
	presentationKey := ""
	presentationType, presentationID := "", ""
	if playing.PlaylistID != nil {
		presentationKey, presentationType, presentationID = "playlist/"+playing.PlaylistID.String(), "playlist", playing.PlaylistID.String()
	} else if playing.LayoutID != nil {
		presentationKey, presentationType, presentationID = "layout/"+playing.LayoutID.String(), "layout", playing.LayoutID.String()
	}
	presentationKey += "/" + playing.Source
	if state.contentSession != uuid.Nil {
		reason := "expected_item_boundary"
		if presentationKey != state.presentationKey {
			reason = "schedule_transition"
		}
		event("content.completed", map[string]any{
			"activitySessionId": state.contentSession.String(), "sessionType": "playlist_item", "terminalReason": reason,
			"durationMs": now.Sub(state.contentStart).Milliseconds(), "result": "completed",
			"contentType": state.playing.Item.AssetType, "contentId": state.playing.Item.ID.String(), "playlistItemId": state.playing.Item.ID.String(),
		})
		state.contentSession = uuid.Nil
	}
	if state.presentationSession != uuid.Nil && presentationKey != state.presentationKey {
		event("presentation.stopped", map[string]any{
			"activitySessionId": state.presentationSession.String(), "sessionType": "presentation", "terminalReason": "schedule_transition",
			"durationMs": now.Sub(state.presentationStart).Milliseconds(), "result": "partial",
		})
		state.presentationSession = uuid.Nil
	}
	if playing.empty() {
		state.presentationKey = ""
		return events
	}
	trigger := "direct"
	if playing.Source == "schedule" {
		trigger = "schedule"
	}
	shared := map[string]any{"presentationType": presentationType, "presentationId": presentationID, "trigger": trigger}
	if playing.Revision > 0 {
		shared["presentationRevision"] = strconv.FormatInt(playing.Revision, 10)
	}
	if playing.ScheduleID != nil {
		shared["scheduleId"] = playing.ScheduleID.String()
	}
	with := func(fields map[string]any) map[string]any {
		for key, value := range shared {
			fields[key] = value
		}
		return fields
	}
	if state.presentationSession == uuid.Nil {
		state.presentationSession, state.presentationStart, state.presentationKey = uuid.New(), now, presentationKey
		event("presentation.started", with(map[string]any{"activitySessionId": state.presentationSession.String(), "sessionType": "presentation"}))
	}
	if playing.Item != nil {
		state.contentSession, state.contentStart = uuid.New(), now
		fields := with(map[string]any{
			"activitySessionId": state.contentSession.String(), "parentActivitySessionId": state.presentationSession.String(), "sessionType": "playlist_item",
			"contentType": playing.Item.AssetType, "contentId": playing.Item.ID.String(), "playlistItemId": playing.Item.ID.String(),
		})
		if duration := itemDuration(*playing.Item); duration > 0 {
			fields["expectedDurationMs"] = duration.Milliseconds()
		}
		event("content.started", fields)
	}
	return events
}

// activityEvent numbers one Activity event in the screen's sequence.
// The caller holds state.mu or owns state.
func activityEvent(state *screenState, eventType string, fields map[string]any, manifestVersion int64, now time.Time) map[string]any {
	state.sequence++
	fields["id"] = uuid.New().String()
	fields["sequence"] = state.sequence
	fields["eventType"] = eventType
	fields["occurredAt"] = now.UTC().Format(time.RFC3339Nano)
	fields["playerTimezone"] = showcaseTimezone
	if manifestVersion > 0 {
		fields["manifestVersion"] = manifestVersion
	}
	return fields
}

// faultEvents ends the open sessions where a recorded fault began, as a
// Player reports them afterwards: an outage ends playback with a restart, and
// an impaired spell fails the item on screen with a renderer failure.
func faultEvents(state *screenState, fault historyInterval, manifestVersion int64, now time.Time) []map[string]any {
	reason, contentType, contentResult := "player_restart", "content.completed", "partial"
	if fault.State == "degraded" {
		reason, contentType, contentResult = "renderer_failure", "content.failed", "failed"
	}
	events := []map[string]any{}
	if state.contentSession != uuid.Nil && state.playing.Item != nil {
		events = append(events, activityEvent(state, contentType, map[string]any{
			"activitySessionId": state.contentSession.String(), "sessionType": "playlist_item", "terminalReason": reason,
			"durationMs": now.Sub(state.contentStart).Milliseconds(), "result": contentResult,
			"contentType": state.playing.Item.AssetType, "contentId": state.playing.Item.ID.String(), "playlistItemId": state.playing.Item.ID.String(),
		}, manifestVersion, now))
	}
	if state.presentationSession != uuid.Nil {
		events = append(events, activityEvent(state, "presentation.stopped", map[string]any{
			"activitySessionId": state.presentationSession.String(), "sessionType": "presentation", "terminalReason": reason,
			"durationMs": now.Sub(state.presentationStart).Milliseconds(), "result": "partial",
		}, manifestVersion, now))
	}
	state.contentSession, state.presentationSession = uuid.Nil, uuid.Nil
	state.presentationKey, state.playing = "", nowPlaying{}
	return events
}

// frameAt composes the screen, reusing the frame while nothing changed and
// crossfading for a moment after a change.
func (s *Simulator) frameAt(ctx context.Context, player Player, state *screenState, now time.Time) *image.RGBA {
	state.mu.Lock()
	manifest, playing := state.manifest, state.playing
	key := compositionKey(manifest, playing, now)
	if key == state.frameKey && state.frame != nil {
		frame, previous, changedAt := state.frame, state.previous, state.changedAt
		state.mu.Unlock()
		if previous != nil && now.Sub(changedAt) < crossfadeDuration {
			return crossfade(previous, frame, float64(now.Sub(changedAt))/float64(crossfadeDuration))
		}
		return frame
	}
	state.mu.Unlock()
	frame := s.composer.compose(ctx, func(ctx context.Context, path string) ([]byte, error) {
		return s.download(ctx, path, player.Credential)
	}, manifest, playing, now)
	state.mu.Lock()
	state.previous, state.frame, state.frameKey, state.changedAt = state.frame, frame, key, now
	state.mu.Unlock()
	return frame
}

type previewSession struct {
	Active                 bool `json:"active"`
	CaptureNow             bool `json:"captureNow"`
	CaptureIntervalSeconds int  `json:"captureIntervalSeconds"`
}

func (s *Simulator) previewSession(ctx context.Context, player Player) (previewSession, error) {
	var session previewSession
	err := s.request(ctx, http.MethodGet, "/api/v1/player/preview-session", player.Credential, nil, &session)
	return session, err
}

// capturePreview uploads the current screen through the real preview API.
func (s *Simulator) capturePreview(ctx context.Context, player Player, state *screenState, now time.Time) {
	frame := s.frameAt(ctx, player, state, now)
	encoded, err := encodeJPEG(frame, previewImageLimit)
	if err != nil {
		return
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for key, value := range map[string]string{
		"playerVersion": player.Device.PlayerVersion, "capturedAt": now.UTC().Format(time.RFC3339Nano),
		"width": strconv.Itoa(frameWidth), "height": strconv.Itoa(frameHeight),
	} {
		if err = writer.WriteField(key, value); err != nil {
			return
		}
	}
	header := textproto.MIMEHeader{}
	header.Set("Content-Disposition", `form-data; name="preview"; filename="preview.jpg"`)
	header.Set("Content-Type", "image/jpeg")
	part, err := writer.CreatePart(header)
	if err != nil {
		return
	}
	if _, err = part.Write(encoded); err != nil || writer.Close() != nil {
		return
	}
	_ = s.requestBody(ctx, http.MethodPost, "/api/v1/player/preview", player.Credential, &body, writer.FormDataContentType(), nil)
}

type liveSession struct {
	ID                  uuid.UUID `json:"id"`
	Active              bool      `json:"active"`
	Transport           string    `json:"transport"`
	FrameIntervalMillis int       `json:"frameIntervalMillis"`
	MaxWidth            int       `json:"maxWidth"`
	MaxHeight           int       `json:"maxHeight"`
}

func (s *Simulator) liveStreamSession(ctx context.Context, player Player) (liveSession, error) {
	var session liveSession
	err := s.request(ctx, http.MethodGet, "/api/v1/player/live-stream-session?profile="+liveProfile, player.Credential, nil, &session)
	return session, err
}

// liveFrame is one TCLS version 1 message: magic, version, session, capture
// time, size, then the JPEG.
func (s *Simulator) liveFrame(ctx context.Context, player Player, state *screenState, now time.Time, session liveSession) []byte {
	frame := s.frameAt(ctx, player, state, now)
	if session.MaxWidth > 0 && session.MaxHeight > 0 && (frameWidth > session.MaxWidth || frameHeight > session.MaxHeight) {
		return nil
	}
	encoded, err := encodeJPEG(frame, liveFrameLimit)
	if err != nil {
		return nil
	}
	header := make([]byte, 33, 33+len(encoded))
	copy(header, "TCLS")
	header[4] = 1
	copy(header[5:21], session.ID[:])
	binary.BigEndian.PutUint64(header[21:29], uint64(now.UnixMilli()))
	binary.BigEndian.PutUint16(header[29:31], frameWidth)
	binary.BigEndian.PutUint16(header[31:33], frameHeight)
	return append(header, encoded...)
}

// download fetches a manifest media path with the player's credential.
func (s *Simulator) download(ctx context.Context, path, credential string) ([]byte, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, s.baseURL+path, nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("Authorization", "Bearer "+credential)
	response, err := s.client.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("download %s returned %d", path, response.StatusCode)
	}
	return io.ReadAll(io.LimitReader(response.Body, 64<<20))
}

// reportHistory replays the day before until through the playback plan and
// uploads the resulting proof of play, as a Player flushes events it buffered.
// The plan is the current configuration, which the seed created at once, so
// the replay is what this configuration would have played.
func (s *Simulator) reportHistory(ctx context.Context, player Player, live *screenState, until time.Time) {
	live.mu.Lock()
	manifest := live.manifest
	live.mu.Unlock()
	from := until.Add(-historyWindow)
	replay := &screenState{sequence: from.UnixMilli()}
	var manifestVersion int64
	if manifest != nil {
		manifestVersion = manifest.ManifestVersion
	}
	events := []map[string]any{}
	choice := selection{}
	faults := player.Faults
	for at := from; at.Before(until); {
		if len(faults) > 0 && !at.Before(faults[0].Start) {
			// Nothing played while the screen was down or impaired.
			fault := faults[0]
			faults = faults[1:]
			if fault.End.After(at) {
				events = append(events, faultEvents(replay, fault, manifestVersion, at)...)
				at, choice = *fault.End, selection{}
			}
			continue
		}
		if !at.Before(choice.ValidUntil) {
			choice = selectAt(ctx, s.planner, player.ScreenID, manifest, at, time.Hour)
		}
		playing := playingAt(manifest, choice, at)
		if playing.key() != replay.playing.key() {
			events = append(events, s.transitionEvents(replay, playing, manifestVersion, at)...)
			replay.playing = playing
		}
		next := at.Add(5 * time.Minute)
		if playing.Item != nil && playing.ItemEnd.After(at) {
			next = playing.ItemEnd
		}
		if choice.ValidUntil.After(at) && choice.ValidUntil.Before(next) {
			next = choice.ValidUntil
		}
		if len(faults) > 0 && faults[0].Start.Before(next) {
			next = faults[0].Start
		}
		at = next
	}
	// The replayed sessions end where live playback begins.
	events = append(events, s.transitionEvents(replay, nowPlaying{}, manifestVersion, until)...)
	// The server bounds a session left open for six hours, so a replayed
	// session's start and end always travel in the same batch.
	pairs := pairSessions(events, from.UnixMilli())
	for len(pairs) > 0 {
		batch := []map[string]any{}
		for len(pairs) > 0 && len(batch)+len(pairs[0]) <= historyBatch {
			batch = append(batch, pairs[0]...)
			pairs = pairs[1:]
		}
		if err := s.request(ctx, http.MethodPost, "/api/v1/player/activity-events", player.Credential, map[string]any{"events": batch}, nil); err != nil {
			return
		}
	}
	s.update(player.ScreenID, func(status *PlayerStatus) { status.HistoryReported = true })
}

// pairSessions groups each session's start and end events in start order and
// renumbers the sequence to match the new order.
func pairSessions(events []map[string]any, firstSequence int64) [][]map[string]any {
	pairs := [][]map[string]any{}
	index := map[string]int{}
	for _, event := range events {
		session, _ := event["activitySessionId"].(string)
		if position, ok := index[session]; ok && session != "" {
			pairs[position] = append(pairs[position], event)
			continue
		}
		index[session] = len(pairs)
		pairs = append(pairs, []map[string]any{event})
	}
	sequence := firstSequence
	for _, pair := range pairs {
		for _, event := range pair {
			sequence++
			event["sequence"] = sequence
		}
	}
	return pairs
}
