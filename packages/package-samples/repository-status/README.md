# Repository Status

A sample Package API v6 package that uses an authenticated provider API.
It publishes the build, latest release, and open issues of up to six GitHub
repositories as a feed. Operators show the feed in a Table widget, or in any
other Widget that reads records.

The sample is the validation package for installed-package settings and
connections. The Server suite runs it end to end through the real host.

## What it does

The `refresh` background job runs every five minutes:

1. It reads the organization settings (`settings.read@1`): the GitHub
   connection, whether an access token is set, and the repositories.
   Until an operator configures them, the job does nothing.
2. For each repository it sends three GET requests through the `github`
   connection (`http.fetch@1`): the repository, its latest workflow run on
   the default branch, and its latest release. Each request names the
   `token` secret field; the host adds `Authorization: Bearer <token>`.
   The guest never holds the token.
3. It keeps each answer with its ETag in `storage.kv@1` and sends
   `If-None-Match` next time, so an unchanged repository costs GitHub no
   rate limit.
4. It publishes one record per repository to its `repositories` feed
   (`feeds.publish@1`). Each publication is valid for 30 minutes, so
   Players stop showing the table when the job stops running.

A provider error marks one row ("unavailable", "rate limited", or "check
access token") and the other rows still refresh.

## Update from version 1

Version 1.0.0 wrote the same rows through
`managed-presentations.manage@1`: a Data Source, a Table widget, and a
playlist. Version 2.0.0 declares a `migrations` entry, so an update hands
that Data Source to the feed with its ID and last rows. The update review
names the playlist, Widget, and Data Source and asks the operator to
confirm. The playlist and Widget keep their screens, schedules, and
approvals and stay read-only; make an editable copy of the Widget to change
it. See
[legacy managed presentations](../../../docs/packages.md#legacy-managed-presentations).

## Configure it

1. Install the package. The install review shows the connection
   (`api.github.com`, GET only, 256 KiB responses, 10 seconds) and says
   that Tilecast adds the credentials from the package's settings.
2. On the package page, open **Settings**. Add a GitHub connection, paste
   a fine-grained personal access token with read-only Metadata, Actions,
   and Contents permissions, and list repositories as `owner/name`.
   Public repositories work without a token, at GitHub's lower
   unauthenticated rate limit.
3. Create a Table widget from the **Repository status** Data Source and
   add it to a playlist, or present it directly.

## Layout

- `tilecast.package.json`: the version 6 manifest. Organization settings,
  one connection, one feed, four service grants, one background job, and
  the migration from version 1. It has no contributions.
- `guest/`: the Rust guest, built on the reference guest SDK in
  `packages/package-guest-sdk`.
- `runtime/repository_status.wasm`: the built guest, committed so the
  Server suite runs without a Rust toolchain.

## Test and rebuild

`TestRepositoryStatusUpdateAdoptsTheManagedTable` in
`apps/server/internal/extensions/wasm` installs the released 1.0.0 module
(kept in `testdata/repository-status-1.0.0`) through the real verifier and
installer, runs its job against a fake GitHub, updates to this version with
the operator's confirmation, and runs the feed job.
`TestRepositoryStatusPackageEndToEnd` covers 1.0.0 alone. Both need
`TEST_DATABASE_URL`.

After you change the guest, rebuild every sample module from the
repository root on Linux x86-64 (the CI build host). Use a Linux x86-64 VM
or container on other hosts. CI rebuilds the modules with the pinned
toolchain and lockfile and fails when a committed module differs from its source.

```sh
scripts/package-samples/build.sh
```
