package restic

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

// HostKey is a public SSH host key that a server presented.
type HostKey struct {
	// AuthorizedKey is the key in authorized_keys format.
	AuthorizedKey string `json:"authorizedKey"`
	Fingerprint   string `json:"fingerprint"`
	Type          string `json:"type"`
}

// errKeyCaptured ends the handshake once the host key is known.
var errKeyCaptured = errors.New("host key captured")

// ScanHostKey connects to an SSH server and returns the host key it
// presents. It does not authenticate and trusts nothing: the Owner
// compares the fingerprint with the server before the key is stored.
func ScanHostKey(ctx context.Context, host string, port int, resolve Resolver, allowLoopback bool) (HostKey, error) {
	destination := Destination{Type: BackendSFTP, SFTP: &SFTP{Host: host, Port: port}}
	if err := validHost(host); err != nil && !(allowLoopback && host == "127.0.0.1") {
		return HostKey{}, err
	}
	if port < 1 || port > 65535 {
		return HostKey{}, fmt.Errorf("%w: port", ErrInvalid)
	}
	if err := destination.CheckNetwork(resolve, allowLoopback); err != nil {
		return HostKey{}, err
	}
	var captured ssh.PublicKey
	config := &ssh.ClientConfig{
		User: "tilecast-host-key-scan",
		HostKeyCallback: func(_ string, _ net.Addr, key ssh.PublicKey) error {
			captured = key
			return errKeyCaptured
		},
		Timeout: 15 * time.Second,
	}
	dialer := net.Dialer{Timeout: 15 * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(host, strconv.Itoa(port)))
	if err != nil {
		return HostKey{}, fmt.Errorf("%w: %v", ErrUnreachable, err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(20 * time.Second))
	_, _, _, err = ssh.NewClientConn(conn, host, config)
	if captured == nil {
		return HostKey{}, fmt.Errorf("%w: the server did not present a host key: %v", ErrUnreachable, err)
	}
	return HostKey{
		AuthorizedKey: strings.TrimSpace(string(ssh.MarshalAuthorizedKey(captured))),
		Fingerprint:   ssh.FingerprintSHA256(captured),
		Type:          captured.Type(),
	}, nil
}

// GenerateClientKey creates the Ed25519 key pair that the Supervisor uses
// to sign in to an SFTP server. The private key stays in the protected
// secret directory; the Owner adds the public key to the server.
func GenerateClientKey(comment string) (private []byte, public string, err error) {
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, "", err
	}
	block, err := ssh.MarshalPrivateKey(privateKey, comment)
	if err != nil {
		return nil, "", err
	}
	sshPublic, err := ssh.NewPublicKey(publicKey)
	if err != nil {
		return nil, "", err
	}
	return pem.EncodeToMemory(block), strings.TrimSpace(string(ssh.MarshalAuthorizedKey(sshPublic))) + " " + comment, nil
}

// PublicKeyOf returns the authorized_keys line of a stored private key.
func PublicKeyOf(private []byte, comment string) (string, error) {
	signer, err := ssh.ParsePrivateKey(private)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(ssh.MarshalAuthorizedKey(signer.PublicKey()))) + " " + comment, nil
}
