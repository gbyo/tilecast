package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/devices"
)

func TestCommandResultsSetPlaybackDisabledOnlyForSuccessfulPlaybackCommands(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		ctx := context.Background()
		if _, err := env.pool.Exec(ctx, `INSERT INTO screen_player_status(screen_id) VALUES($1) ON CONFLICT(screen_id) DO NOTHING`, env.screenID); err != nil {
			t.Fatal(err)
		}
		command := func(commandType string, age time.Duration) uuid.UUID {
			t.Helper()
			id := uuid.New()
			if _, err := env.pool.Exec(ctx, `INSERT INTO player_commands(id,organization_id,screen_id,type,idempotency_key,state,created_at,expires_at) SELECT $1,id,$2,$3,$4,'delivered',$5,now()+interval '1 hour' FROM organization_settings LIMIT 1`, id, env.screenID, commandType, uuid.New(), time.Now().Add(-age)); err != nil {
				t.Fatal(err)
			}
			return id
		}
		report := func(id uuid.UUID, body string) {
			t.Helper()
			request := httptest.NewRequest(http.MethodPost, "/api/v1/player/commands/"+id.String()+"/result", strings.NewReader(body))
			route := chi.NewRouteContext()
			route.URLParams.Add("id", id.String())
			requestContext := context.WithValue(request.Context(), chi.RouteCtxKey, route)
			requestContext = context.WithValue(requestContext, deviceContextKey, devices.DevicePrincipal{ScreenID: env.screenID})
			response := httptest.NewRecorder()
			env.server.resultPlayerCommand(response, request.WithContext(requestContext))
			if response.Code != http.StatusOK {
				t.Fatalf("result status=%d body=%s", response.Code, response.Body.String())
			}
		}
		expect := func(disabled bool, last uuid.UUID) {
			t.Helper()
			var gotDisabled bool
			var gotLast uuid.UUID
			if err := env.pool.QueryRow(ctx, `SELECT COALESCE(playback_disabled,FALSE),last_command_id FROM screen_player_status WHERE screen_id=$1`, env.screenID).Scan(&gotDisabled, &gotLast); err != nil {
				t.Fatal(err)
			}
			if gotDisabled != disabled || gotLast != last {
				t.Fatalf("disabled=%t last=%s, want %t %s", gotDisabled, gotLast, disabled, last)
			}
		}

		late := command("disable_playback", 3*time.Minute)

		unrelated := command("sync_now", 2*time.Minute)
		report(unrelated, `{"success":true,"code":"playback_disabled","message":""}`)
		expect(false, unrelated)

		failed := command("disable_playback", time.Minute)
		report(failed, `{"success":false,"code":"playback_disabled","message":""}`)
		expect(false, failed)

		disable := command("disable_playback", 30*time.Second)
		report(disable, `{"success":true,"code":"playback_disabled","message":""}`)
		expect(true, disable)

		enable := command("enable_playback", 0)
		report(enable, `{"success":true,"code":"playback_enabled","message":""}`)
		expect(false, enable)

		report(late, `{"success":true,"code":"playback_disabled","message":""}`)
		expect(false, enable)
	})
}
