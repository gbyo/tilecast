package supervisor

import "github.com/tilecast/tilecast/apps/supervisor/internal/state"

// RequesterSupervisor marks work that the Supervisor starts by itself.
const RequesterSupervisor = "supervisor"

// RequesterServer marks work that the Tilecast Server requested on the
// Server socket with the Server credential.
const RequesterServer = "tilecast-server"

// Origin is who asked for an operation. Requester is authenticated by the
// socket that received the request. Actor is the Studio user the Server
// says it acts for, recorded for attribution and never trusted.
type Origin struct {
	Requester string
	Actor     *state.Actor
}

// Local is an origin with an authenticated requester and no actor.
func Local(requester string) Origin { return Origin{Requester: requester} }
