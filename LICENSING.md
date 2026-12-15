# Licensing

Tilecast is open-source software. The default license for this repository is
[AGPL-3.0-only](LICENSE). The public development libraries and contracts listed
below use the [Apache License, Version 2.0](packages/plugin-sdk/LICENSE) instead.
Existing third-party license and attribution notices continue to apply.

## Apache-2.0

The following paths use Apache-2.0:

| Path                                                                        | Scope                                                                                    |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `packages/plugin-sdk/`                                                      | Plugin contracts, tooling and Go SDK                                                     |
| `packages/widget-sdk/`                                                      | Widget contracts, authoring, test and reusable host helpers                              |
| `packages/config-schema/`                                                   | Shared Widget and Plugin configuration contracts and Go validator                        |
| `packages/widget-kit/`                                                      | Widget authoring library                                                                 |
| `packages/data-source-sdk/`                                                 | Data Source contracts and tooling                                                        |
| `packages/package-sdk/`                                                     | Extension package contracts, validation and tooling                                      |
| `packages/package-guest-sdk/`                                               | Rust WebAssembly guest SDK                                                               |
| `packages/package-samples/hello-services/`                                  | Hello Services sample                                                                    |
| `packages/package-samples/shared-storage/`                                  | Shared Storage conformance package                                                       |
| `packages/api-client/`                                                      | Go HTTP API client                                                                       |
| `packages/api-schema/`                                                      | Public API schema, generated types and contract fixtures                                 |
| `packages/layout-schema/`                                                   | Layout schema                                                                            |
| `packages/manifest-schema/`                                                 | Player manifest schema and shared contract fixtures                                      |
| `packages/settings-schema/`                                                 | Player configuration schema and fixtures                                                 |
| `docs/openapi/core.yaml`, `docs/openapi.yaml`, `plugins/*/api/openapi.yaml` | HTTP API descriptions, not server implementations ([license text](docs/openapi/LICENSE)) |

The Apache license permits use of these components in independent open-source
or proprietary integrations, subject to its terms. Using an Apache-licensed
SDK does not by itself impose AGPL on an integration.

## AGPL-3.0-only

All other Tilecast-owned files remain AGPL-3.0-only unless an explicit
license notice states otherwise. This includes Tilecast Server, Studio, all
first-party Players and Player Runtime, bundled plugins, Widgets and Data
Sources, and deployment code. The AGPL continues to govern the combined
Tilecast application that uses the Apache-licensed libraries.

This policy does not grant an exception to AGPL for combined or derivative
works of the core, change the license of bundled third-party dependencies,
or change the installation, provenance, or Marketplace requirements for
extension packages. Independent integrations must still comply with the
licenses of any other code they use.

## Contributions

New contributions use the applicable license of the files listed above,
or AGPL-3.0-only for other Tilecast-owned files. Keep license metadata and
license notices in sync. Do not copy AGPL-only implementation code into the
Apache-licensed paths without permission from its copyright holders.

Previously distributed versions retain their original license terms.
