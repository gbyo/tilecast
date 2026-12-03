package backup

import "testing"

func TestMaintenanceFenceOutlivesJobModes(t *testing.T) {
	guard := NewGuard()
	if !guard.DashboardWritesAllowed() || !guard.BackgroundJobsAllowed() {
		t.Fatal("a new guard must allow writes")
	}
	guard.SetMaintenance("update")
	guard.Begin(GuardBackup, "job")
	guard.End()
	if guard.Maintenance() != "update" {
		t.Fatalf("maintenance = %q, want update", guard.Maintenance())
	}
	if guard.DashboardWritesAllowed() || guard.BackgroundJobsAllowed() {
		t.Fatal("the fence must block writes and background work after a job ends")
	}
	if !guard.PlayerRequestsAllowed() {
		t.Fatal("Players keep reading during an uncommitted update")
	}
	guard.SetMaintenance("")
	if guard.Maintenance() != "update" {
		t.Fatal("an empty reason must not lift the fence")
	}
}

func TestPreUpdateKindNamesTheArchive(t *testing.T) {
	if kind, ok := ParseKind("pre_update"); !ok || kind != KindPreUpdate {
		t.Fatalf("ParseKind(pre_update) = %q, %v", kind, ok)
	}
	if _, ok := ParseKind("scheduled"); ok {
		t.Fatal("the command line must not create scheduled archives")
	}
}
