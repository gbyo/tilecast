package api

import (
	"errors"
	"net/http"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

func (s *LinkServer) getTuning(w http.ResponseWriter, _ *http.Request) {
	view, err := s.supervisor.Tuning()
	if errors.Is(err, supervisor.ErrNoDeployment) {
		writeError(w, http.StatusConflict, "no_deployment", "No managed deployment is configured.")
		return
	}
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, view)
}

type tuningRequest struct {
	Revision uint64                    `json:"revision"`
	Settings deployment.TuningSettings `json:"settings"`
	Actor    *ActorRequest             `json:"actor,omitempty"`
}

func (s *LinkServer) putTuning(w http.ResponseWriter, r *http.Request) {
	var body tuningRequest
	if !decode(w, r, &body) {
		return
	}
	actor, err := body.Actor.actor()
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if current, err := s.supervisor.Tuning(); err == nil && current.Revision != body.Revision {
		writeError(w, http.StatusConflict, "revision_conflict", "The installation configuration changed. Reload it and try again.")
		return
	}
	reservation := s.allow(w, "tuning-settings")
	if reservation == nil {
		return
	}
	job, err := s.supervisor.UpdateTuning(supervisor.Origin{Requester: supervisor.RequesterServer, Actor: actor}, body.Revision, body.Settings)
	s.writeJob(w, reservation, job, err)
}
