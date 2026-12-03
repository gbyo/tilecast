# Tilecast Supervisor

The Tilecast Supervisor is the host service of Tilecast Managed. It owns one
Tilecast deployment on a Linux host through the Docker Compose SDK, keeps its
state in bbolt, runs under systemd, and serves a local management API.
`tilecast-admin` is its command line.

- Contract: [`docs/tilecast-managed.md`](../../docs/tilecast-managed.md)
- Decision record: [`docs/adr/tilecast-managed.md`](../../docs/adr/tilecast-managed.md)
- Threat model: [`docs/tilecast-managed-threat-model.md`](../../docs/tilecast-managed-threat-model.md)
- Release trust: [`docs/tilecast-managed-release-trust.md`](../../docs/tilecast-managed-release-trust.md)

```sh
go test -race ./...
go build ./cmd/...
packaging/build-deb.sh 0.28.0 amd64 /tmp/deb   # Debian package and SBOM
```

The bootstrap installer is [`deploy/managed/install.sh`](../../deploy/managed/install.sh).
The Docker and package integration tests are described in the contract.

The Supervisor is part of the AGPL-3.0-only core.
