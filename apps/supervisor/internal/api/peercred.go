package api

import (
	"errors"
	"fmt"
	"net"
	"os/user"
	"slices"
	"strconv"
)

// Peer is the kernel-reported identity of the process at the other end of
// a Unix socket. It does not depend on anything the caller sends.
type Peer struct {
	UID int
	GID int
	PID int
}

var errNoPeerCredentials = errors.New("peer credentials are not available on this connection")

// peerOf reads the credentials of a Unix socket connection.
func peerOf(conn net.Conn) (Peer, error) {
	unixConn, ok := conn.(*net.UnixConn)
	if !ok {
		return Peer{}, errNoPeerCredentials
	}
	raw, err := unixConn.SyscallConn()
	if err != nil {
		return Peer{}, err
	}
	var peer Peer
	var credErr error
	if err := raw.Control(func(fd uintptr) { peer, credErr = readPeer(int(fd)) }); err != nil {
		return Peer{}, err
	}
	return peer, credErr
}

// Authorizer decides whether a peer may use the management API.
type Authorizer struct {
	// Group is the host group whose members may administer Tilecast.
	Group string
	// AllowUIDs are additional accounts. Root is always allowed.
	AllowUIDs    []int
	lookupGroups func(uid int) ([]int, error)
	lookupGroup  func(name string) (int, error)
}

// Allows reports whether the peer is root, a listed account, or a member of
// the administration group.
func (a Authorizer) Allows(peer Peer) (bool, error) {
	if peer.UID == 0 || slices.Contains(a.AllowUIDs, peer.UID) {
		return true, nil
	}
	if a.Group == "" {
		return false, nil
	}
	lookupGroup := a.lookupGroup
	if lookupGroup == nil {
		lookupGroup = groupID
	}
	gid, err := lookupGroup(a.Group)
	if err != nil {
		return false, err
	}
	// The peer's effective GID is captured by the kernel at connect time.
	// Only live account membership can authorize a non-root group member.
	lookupGroups := a.lookupGroups
	if lookupGroups == nil {
		lookupGroups = userGroups
	}
	groups, err := lookupGroups(peer.UID)
	if err != nil {
		return false, err
	}
	return slices.Contains(groups, gid), nil
}

func groupID(name string) (int, error) {
	group, err := user.LookupGroup(name)
	if err != nil {
		return 0, fmt.Errorf("look up group %s: %w", name, err)
	}
	return strconv.Atoi(group.Gid)
}

func userGroups(uid int) ([]int, error) {
	account, err := user.LookupId(strconv.Itoa(uid))
	if err != nil {
		return nil, fmt.Errorf("look up uid %d: %w", uid, err)
	}
	ids, err := account.GroupIds()
	if err != nil {
		return nil, fmt.Errorf("look up groups of uid %d: %w", uid, err)
	}
	groups := make([]int, 0, len(ids))
	for _, id := range ids {
		if gid, err := strconv.Atoi(id); err == nil {
			groups = append(groups, gid)
		}
	}
	return groups, nil
}
