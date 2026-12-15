# Shared Storage

A conformance package for installed parity. It proves that a package and
a bundled plugin get the same answers from `storage.kv@1`, and that
`storage.kv@1` and the legacy `kv_get` and `kv_set` imports use one
package namespace.

## What it does

The `conformance` background job runs `sequence.json`:

- The `shared` steps call `storage.kv@1` and compare each whole answer
  with the expected envelope. The Server suite runs the same steps for a
  bundled plugin.
- The `package` steps read through `kv_get` what `storage.kv@1` wrote,
  read through `storage.kv@1` what `kv_set` wrote, and move a 64 KiB value
  through the typed client in the guest SDK.

The job answers 0 when every step matches, or 100 plus the index of the
first step that does not.

## Layout

- `tilecast.package.json`: the v3 manifest. One `storage.kv@1` service
  grant, the legacy `storage` capability, one background job, and one
  Data Source contribution.
- `sequence.json`: the shared sequence.
- `guest/`: the Rust guest, built on the reference guest SDK in
  `packages/package-guest-sdk`.
- `runtime/shared_storage.wasm`: the built guest, committed so the test
  runs without a Rust toolchain.
- `data-sources/notes/`: a declarative Data Source contribution, because
  a package carries at least one contribution.

## Running and rebuilding

The Server suite installs the package through the real verifier and
installer and runs the job through the real host:
`TestSharedStoragePackageMatchesBundledPlugins` in
`apps/server/internal/extensions/wasm` (it needs `TEST_DATABASE_URL`).

The guest embeds `sequence.json`. After you change the sequence or the
guest, rebuild the module from the repository root on Linux x86-64 (the
CI build host):

```sh
scripts/package-samples/build.sh
```

The build is reproducible on that host with the pinned toolchain and lockfile.
Use a Linux x86-64 VM or container on other hosts. CI rebuilds every sample
module and fails when a committed module differs from its source.
