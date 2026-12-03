//go:build !linux && !darwin

package api

// Other platforms cannot identify the caller, so every request is refused.
func readPeer(int) (Peer, error) { return Peer{}, errNoPeerCredentials }
