---
name: tilecast-localization
description: Translate Tilecast Studio UI strings, add or fix i18next keys, locale parity, plural and interpolation behavior, localized errors, accessibility labels, and localization scanner findings.
---

# Localize Studio

Read [Localization](../../../docs/localization.md). Use the actual supported language registry, namespace registry and locale directories under `apps/dashboard/src/i18n/` and `apps/dashboard/src/locales/`; do not rely on a hard-coded language count.

1. Locate the owning feature namespace and existing terminology, including plugin-owned keys and host-generated API 3 forms when relevant. Reuse a key only when the meaning, context and grammar match. Preserve established English copy for conversions unless the requested change includes copy edits. When revising copy, use concise, action-oriented language and remove engineering terminology that the operator does not need.
2. Add keys to English and every supported locale together. Use natural translations and existing glossary/terms; preserve interpolation variable names, plural categories for the target locale, semantic markup and stable protocol/brand tokens. Do not translate API codes, identifiers or values compared in code.
3. Use `t()` and established formatting helpers for controls, empty/error states, toasts, validation, aria labels and derived strings. Use the existing localized API error helper rather than raw Server messages. Avoid concatenating translated fragments or designing layouts around fixed English lengths. Check dates, times, durations, quantities and numbers with locale-aware formatters; verify native presentations and Player strings in their own catalogs rather than making a second translation authority.
4. Run the scanner for touched files from the dashboard workspace against the actual base: `npm run i18n:scan -- --check --base <base-ref> src/path/Changed.tsx`. For legitimate literal exceptions, include the reason documented by the scanner; never silence a genuinely untranslated string.
5. Run `npm test --workspace @tilecast/dashboard -- src/i18n/locales.test.ts` from the root, targeted consumer tests and the workspace build. Inspect narrow layouts, text direction, plural/interpolation edge cases and language switching where affected.

Report completed languages, checks, and any translation or visual behavior needing native-speaker or device review. Keep Player-native strings in their owning platform catalogs rather than importing Studio translations.
