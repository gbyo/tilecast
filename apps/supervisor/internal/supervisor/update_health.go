package supervisor

import (
	"context"
	"math/rand/v2"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/selfupdate"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

// recentResult is how long a finished update stays in the issue list.
const recentResult = 7 * 24 * time.Hour

// updateIssues reports update, release, and Supervisor package problems.
// Each issue names the job and the narrow repair it supports.
func (s *Supervisor) updateIssues(issue func(string, Severity, string, string, ...string)) {
	if record, err := s.readUpdate(); err != nil {
		issue("update-unreadable", SeverityCritical, "The update transaction cannot be read", err.Error(), "update-recover")
	} else if record != nil {
		switch {
		case record.View.Phase == UpdateRollbackFailed:
			detail := "The update to " + record.View.To + " failed and the previous version could not be restored automatically."
			if record.View.Failure != nil {
				detail += " " + record.View.Failure.Message
			}
			issue("update-rollback-failed", SeverityCritical, "An update could not be rolled back", detail+" The recovery point, images, and secrets are kept. Run tilecast-admin update recover on the host.", "update-recover")
		case s.jobs.Running() == "":
			detail := "The update to " + record.View.To + " stopped in phase " + record.View.Phase + ". Recovery restores the previous version from its recovery point."
			if record.View.Phase == UpdateCommitting && record.View.FinalGeneration != 0 {
				detail = "The update to " + record.View.To + " needs to finish. Recovery keeps the new version and its data."
			}
			issue("update-interrupted", SeverityCritical, "An update was interrupted", detail, "update-recover")
		default:
			issue("update-in-progress", SeverityInfo, "An update is in progress", "Tilecast is updating to "+record.View.To+". Changes are paused until it finishes.")
		}
	}
	if history, err := s.UpdateHistory(); err == nil && len(history) > 0 && time.Since(history[0].FinishedAt) < recentResult {
		last := history[0]
		switch last.Result {
		case ResultRolledBack:
			key := "update-rolled-back"
			title := "An update was rolled back"
			if last.Code == "candidate_not_ready" || last.Code == "candidate_start_failed" {
				key, title = "update-migration-failed", "The new version did not start, and the update was rolled back"
			}
			issue(key, SeverityWarning, title, "The update to "+last.To+" failed: "+last.Message+" Tilecast "+last.From+" and its data were restored from the recovery point.")
		case ResultFailed, ResultInterrupted:
			key := "update-failed"
			switch last.Code {
			case "insufficient_storage":
				key = "update-insufficient-storage"
			case "backup_failed":
				key = "update-backup-failed"
			case "recovery_point_unverified", "recovery_point_unprotected":
				key = "recovery-point-unverified"
			case "interrupted":
				key = "update-interrupted-before-install"
			}
			issue(key, SeverityWarning, "The update to "+last.To+" did not start", last.Message+" Tilecast "+last.From+" kept running unchanged.")
		}
	}
	if check, err := s.LastUpdateCheck(); err == nil && check != nil {
		if failure := check.Error; failure != nil {
			switch failure.Code {
			case "metadata_expired":
				issue("release-metadata-expired", SeverityWarning, "The release metadata has expired", failure.Message)
			case "verification_failed", "provenance_failed":
				issue("release-verification-failed", SeverityCritical, "A release did not pass verification", failure.Message+" Nothing was installed.")
			case "metadata_unavailable":
				if check.LastSuccessAt == nil || time.Since(*check.LastSuccessAt) > 3*24*time.Hour {
					issue("release-metadata-unavailable", SeverityWarning, "Tilecast cannot check for updates", failure.Message)
				}
			}
		} else if available := check.Available; available != nil && available.Assessment.Newer && !available.Assessment.Installable && len(available.Assessment.Blockers) > 0 {
			blocker := available.Assessment.Blockers[0]
			issue("update-incompatible", SeverityInfo, "Tilecast "+available.Version+" cannot be installed yet", blocker.Detail)
		}
	}
	dir := s.packageDir()
	if request, err := dir.ReadRequest(); err == nil && request != nil {
		issue("supervisor-update-pending", SeverityInfo, "The Supervisor is updating", "The Supervisor package "+request.Candidate.Version+" is being installed. Tilecast Server and the Players keep running.")
	} else if err != nil {
		issue("supervisor-update-unreadable", SeverityCritical, "The Supervisor update request is not readable", err.Error())
	}
	var last selfupdate.Result
	if err := s.store.Record(state.RecordSupervisorUpdate, &last); err == nil && time.Since(last.FinishedAt) < recentResult {
		switch last.Result {
		case selfupdate.ResultRolledBack:
			key := "supervisor-update-failed"
			if last.Code == "package_invalid" {
				key = "supervisor-package-incompatible"
			}
			issue(key, SeverityWarning, "The Supervisor update was rolled back", last.Message)
		case selfupdate.ResultRollbackFailed:
			issue("supervisor-update-interrupted", SeverityCritical, "The Supervisor update could not be completed or rolled back", last.Message+" Run systemctl start tilecast-supervisor-update.service, or reinstall the package from /var/lib/tilecast/packages.")
		}
	}
}

// RunUpdateChecks looks for releases every six hours while the policy
// allows it. It only checks: an installation never updates itself.
func (s *Supervisor) RunUpdateChecks(ctx context.Context) {
	wait := 10*time.Minute + time.Duration(rand.Int64N(int64(10*time.Minute)))
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		wait = 6*time.Hour + time.Duration(rand.Int64N(int64(30*time.Minute)))
		policy, err := s.UpdatePolicy()
		if err != nil || !policy.AutomaticChecks {
			continue
		}
		if _, err := s.CheckUpdates(ctx); err != nil {
			s.logger.Warn("scheduled release check", "error", err)
		}
	}
}
