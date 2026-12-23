package server_test

import (
	"context"
	"slices"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/pluginharness"
	formserver "github.com/tilecast/tilecast/plugins/forms/server"
)

// finishPhoto does what the media pipeline does and returns the variant a Player downloads.
func (e formTestEnv) finishPhoto(t *testing.T, asset uuid.UUID) uuid.UUID {
	t.Helper()
	for _, state := range []string{"inspecting", "processing", "ready"} {
		if _, err := e.pool.Exec(e.ctx, `UPDATE assets SET processing_status=$2 WHERE id=$1`, asset, state); err != nil {
			t.Fatal(err)
		}
	}
	var variant uuid.UUID
	if err := e.pool.QueryRow(e.ctx, `UPDATE asset_variants SET player_compatible=TRUE WHERE asset_id=$1 AND kind='original' RETURNING id`, asset).Scan(&variant); err != nil {
		t.Fatal(err)
	}
	return variant
}

func (e formTestEnv) submitPhoto(t *testing.T, formID uuid.UUID, title string) (formserver.Record, uuid.UUID, uuid.UUID) {
	t.Helper()
	rec, err := e.service.CreateRecord(e.ctx, formID, e.owner, formserver.RecordInput{Values: map[string]any{"title": title}})
	if err != nil {
		t.Fatal(err)
	}
	detail, err := e.attach(formID, rec.ID, e.owner, formserver.AttachmentUpload{FieldKey: "photo", FileName: "p.png", ContentType: "image/png", Data: pngBytes()})
	if err != nil {
		t.Fatal(err)
	}
	asset := detail.Attachments[0].AssetID
	return e.move(t, formID, rec.ID, "submitted"), asset, e.finishPhoto(t, asset)
}

func (e formTestEnv) move(t *testing.T, formID, recordID uuid.UUID, state string) formserver.Record {
	t.Helper()
	rec, err := e.service.Transition(e.ctx, formID, recordID, e.owner, state, "", e.versionOf(recordID))
	if err != nil {
		t.Fatalf("move to %s: %v", state, err)
	}
	return rec
}

// A Player can download the photo of a response only while the response is showing.
func TestPhotoReachesPlayersOnlyWhileItsResponseShows(t *testing.T) {
	e := setupForms(t)
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Photos", DraftSchema: imageSchema()})
	if err != nil {
		t.Fatal(err)
	}
	check := func(when string, asset, variant uuid.UUID, want bool) {
		t.Helper()
		_, err := e.harness.Media.Delivery(e.ctx, asset, variant)
		if (err == nil) != want {
			t.Fatalf("%s: a Player can download the photo = %v (%v), want %v", when, err == nil, err, want)
		}
	}
	showing := func(t *testing.T, title string) (formserver.Record, uuid.UUID, uuid.UUID) {
		t.Helper()
		rec, asset, variant := e.submitPhoto(t, form.ID, title)
		check("waiting for review", asset, variant, false)
		rec = e.move(t, form.ID, rec.ID, "approved")
		check("approved", asset, variant, true)
		return rec, asset, variant
	}

	t.Run("replaced", func(t *testing.T) {
		rec, asset, variant := showing(t, "Replaced")
		detail, err := e.attach(form.ID, rec.ID, e.owner, formserver.AttachmentUpload{FieldKey: "photo", FileName: "new.png", ContentType: "image/png", Data: pngBytes()})
		if err != nil {
			t.Fatal(err)
		}
		check("replaced", asset, variant, false)
		next := detail.Attachments[0].AssetID
		check("the new photo", next, e.finishPhoto(t, next), true)
	})
	t.Run("withdrawn", func(t *testing.T) {
		rec, asset, variant := showing(t, "Withdrawn")
		e.move(t, form.ID, rec.ID, "expired")
		check("withdrawn", asset, variant, false)
	})
	t.Run("deleted", func(t *testing.T) {
		rec, asset, variant := showing(t, "Deleted")
		if err := e.service.DeleteRecord(e.ctx, form.ID, rec.ID, e.owner); err != nil {
			t.Fatal(err)
		}
		check("deleted", asset, variant, false)
	})
	t.Run("ended", func(t *testing.T) {
		rec, asset, variant := showing(t, "Ended")
		if _, err := e.pool.Exec(e.ctx, `UPDATE form_records SET expires_at=now()-interval '1 minute' WHERE id=$1`, rec.ID); err != nil {
			t.Fatal(err)
		}
		if _, err := e.pool.Exec(e.ctx, `UPDATE data_source_refresh_states SET next_refresh_at=now()-interval '1 second' WHERE data_source_id=$1`, form.ID); err != nil {
			t.Fatal(err)
		}
		if err := e.service.RunDue(e.ctx); err != nil {
			t.Fatal(err)
		}
		check("ended", asset, variant, false)
	})
	t.Run("not started", func(t *testing.T) {
		rec, asset, variant := e.submitPhoto(t, form.ID, "Next week")
		if _, err := e.pool.Exec(e.ctx, `UPDATE form_records SET display_at=now()+interval '7 days' WHERE id=$1`, rec.ID); err != nil {
			t.Fatal(err)
		}
		e.move(t, form.ID, rec.ID, "approved")
		check("before its start", asset, variant, false)
	})
	t.Run("hidden by the view", func(t *testing.T) {
		_, asset, variant := showing(t, "Hidden")
		current, err := e.service.GetForm(e.ctx, form.ID, e.owner)
		if err != nil {
			t.Fatal(err)
		}
		in := formserver.ViewInput{Key: current.Views[0].Key, Name: current.Views[0].Name, IncludedStates: current.Views[0].IncludedStates, RecordLimit: current.Views[0].RecordLimit, OutputFields: []string{"title"}}
		if _, err := e.service.UpsertView(e.ctx, form.ID, e.owner, in); err != nil {
			t.Fatal(err)
		}
		check("without the photo field", asset, variant, false)
	})
}

// A Widget that names no dataset reads the first one, so a new view must never take its place.
func TestNewViewGoesAfterTheOthers(t *testing.T) {
	e := setupForms(t)
	form, err := e.createPublishedForm(e.owner, formserver.FormInput{Name: "Order", DraftSchema: announcementSchema()})
	if err != nil {
		t.Fatal(err)
	}
	order := func() []string {
		t.Helper()
		keys := []string{}
		for _, dataset := range e.readPayload(t, form.ID).Datasets {
			keys = append(keys, dataset.ID)
		}
		return keys
	}
	save := func(key string, position int) formserver.View {
		t.Helper()
		view, err := e.service.UpsertView(e.ctx, form.ID, e.owner, formserver.ViewInput{Key: key, Name: key, IncludedStates: []string{"approved"}, Position: position})
		if err != nil {
			t.Fatal(err)
		}
		return view
	}
	// Both keys sort before "approved", which a new form puts at position 0.
	if view := save("a_team", 0); view.Position != 1 {
		t.Fatalf("the saved view must report its real position, got %d", view.Position)
	}
	save("a_first", -5)
	if got, want := order(), []string{"approved", "a_team", "a_first"}; !slices.Equal(got, want) {
		t.Fatalf("a new view must go last, got %v", got)
	}
	// Saving a view again keeps the place its author gives it.
	save("a_first", 0)
	if got, want := order(), []string{"a_first", "approved", "a_team"}; !slices.Equal(got, want) {
		t.Fatalf("an existing view must keep its given position, got %v", got)
	}
}

// Photos approved on an older release have no Player access until their form is published again,
// so the upgrade makes those forms due.
func TestUpgradePublishesExistingPhotosAgain(t *testing.T) {
	withPhoto, plain := uuid.New(), uuid.New()
	h := pluginharness.New(t, newTestPlugin(t, formserver.NewService()), pluginharness.UpgradeFrom(170, func(ctx context.Context, pool *pgxpool.Pool) (uuid.UUID, uuid.UUID) {
		org, owner, asset, record := uuid.New(), uuid.New(), uuid.New(), uuid.New()
		exec := func(sql string, args ...any) {
			t.Helper()
			if _, err := pool.Exec(ctx, sql, args...); err != nil {
				t.Fatal(err)
			}
		}
		exec(`INSERT INTO organization_settings(singleton,organization_name,id) VALUES(TRUE,'Upgrade',$1)`, org)
		exec(`INSERT INTO users(id,name,username,password_hash,role,active) VALUES($1,'Owner','owner','unused','owner',TRUE)`, owner)
		for _, id := range []uuid.UUID{withPhoto, plain} {
			exec(`INSERT INTO data_sources(id,organization_id,name,provider,configuration,created_by) VALUES($1,$2,'Form','form','{}',$3)`, id, org, owner)
			exec(`INSERT INTO data_source_refresh_states(data_source_id,next_refresh_at) VALUES($1,now()+interval '100 years')`, id)
		}
		revision := uuid.New()
		exec(`INSERT INTO form_revisions(id,data_source_id,revision_number,schema) VALUES($1,$2,1,'{}')`, revision, withPhoto)
		exec(`INSERT INTO form_workflow_states(id,data_source_id,state_key,label,eligible_for_output) VALUES($1,$2,'approved','Approved',TRUE)`, uuid.New(), withPhoto)
		exec(`INSERT INTO form_records(id,data_source_id,revision_id,state_key) VALUES($1,$2,$3,'approved')`, record, withPhoto, revision)
		exec(`INSERT INTO assets(id,organization_id,name,type,original_filename,detected_mime_type,sha256,original_size,processing_status,origin,owning_plugin,created_by)
			VALUES($1,$2,'Photo','image','p.png','image/png',$3,100,'ready','form_attachment','forms',$4)`, asset, org, make([]byte, 32), owner)
		exec(`INSERT INTO form_record_attachments(id,record_id,asset_id,field_key) VALUES($1,$2,$3,'photo')`, uuid.New(), record, asset)
		return org, owner
	}))
	due := func(id uuid.UUID) (due bool) {
		if err := h.Pool.QueryRow(h.Ctx, `SELECT next_refresh_at<=now() FROM data_source_refresh_states WHERE data_source_id=$1`, id).Scan(&due); err != nil {
			t.Fatal(err)
		}
		return due
	}
	if !due(withPhoto) || due(plain) {
		t.Fatalf("due after the upgrade: form with a photo %v, form without %v", due(withPhoto), due(plain))
	}
}
