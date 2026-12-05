# Repository Status

A sample Package API v5 package that uses an authenticated provider API.
It shows the build, latest release, and open issues of up to six GitHub
repositories in a table that plays on every Player.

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
4. It writes one row per repository into its managed presentation
   (`managed-presentations.manage@1`): a Data Source of the package's own
   `repositories` definition, a Table widget, and a playlist. Assign the
   playlist like any other playlist.

A provider error marks one row ("unavailable", "rate limited", or "check
access token") and the other rows still refresh.

## Configure it

1. Install the package. The install review shows the connection
   (`api.github.com`, GET only, 256 KiB responses, 10 seconds) and says
   that Tilecast adds the credentials from the package's settings.
2. On the package page, open **Settings**. Add a GitHub connection, paste
   a fine-grained personal access token with read-only Metadata, Actions,
   and Contents permissions, and list repositories as `owner/name`.
   Public repositories work without a token, at GitHub's lower
   unauthenticated rate limit.

## Layout

- `tilecast.package.json`: the version 5 manifest. Organization settings,
  one connection, four service grants, and one background job.
- `data-sources/repositories/`: the `manual_records` Data Source
  definition of the managed presentation.
- `guest/`: the Rust guest, built on the reference guest SDK in
  `packages/package-guest-sdk`.
- `runtime/repository_status.wasm`: the built guest, committed so the
  Server suite runs without a Rust toolchain.

## Test and rebuild

`TestRepositoryStatusPackageEndToEnd` in
`apps/server/internal/extensions/wasm` installs the package through the
real verifier and installer, configures it, runs the job against a fake
GitHub, and then updates, rolls back, and removes the package. It needs
`TEST_DATABASE_URL`.

After you change the guest, rebuild every sample module from the
repository root on Linux x86-64 (the CI build host). Use a Linux x86-64 VM
or container on other hosts. CI rebuilds the modules with the pinned
toolchain and lockfile and fails when a committed module differs from its source.

```sh
scripts/package-samples/build.sh
```
