---
name: tilecast-studio-ui
description: Improve Tilecast Studio UI and UX, shadcn Base UI components, mobile and iPad layouts, dialogs, drawers, tables, editor interactions, accessibility, and native iOS presentations.
---

# Improve Studio

Read [Design system](../../../docs/design-system.md), [Accessibility](../../../ACCESSIBILITY.md), and, for native integration, [iOS app](../../../docs/ios-app.md) and the [native presentation ADR](../../../docs/adr/ios-native-presentations.md).

1. Inspect the current feature, similar screens, and components in `apps/dashboard/src/components/ui`. Reuse the Base Nova primitives, semantic design tokens, and existing patterns before adding a component or changing the theme.
   Map the user's most frequent task from entry to completion. Remove unnecessary navigation, repeated selections, intermediate manual sync or fetch steps, and duplicated controls when the existing Server contract permits it. Present the primary action at the decision point, put infrequent advanced options behind progressive disclosure, and preserve deliberate confirmations for destructive or high-impact actions. Test the complete journey, not just the redesigned component.
2. Keep application data in its domain query owner in `apps/dashboard/src/data` and typed API modules. Keep drafts local, preserve invalidation/cancellation behavior, and do not add a second copy of feature state.
3. Design the complete task at desktop, narrow/mobile, and tablet widths. Check breakpoints, long translated labels, scrolling within overlays, sticky action placement, focus restoration, Escape/back dismissal, touch target size, disabled/loading/error/empty states, reduced motion, and light/dark contrast. Avoid hover-only actions and status indicated only by color. Use stable layouts and meaningful feedback; avoid redundant status labels, non-actionable helper text, gratuitous decoration and layout jumps during loading or tab changes.
4. For Studio embedded in iOS/iPadOS, trace the native bridge and existing presented routes. Reuse native sheet/presentation mechanisms when appropriate. Verify safe areas, keyboard and tab-bar overlap, dismissal, and the browser fallback with no bridge. Do not duplicate product features in SwiftUI.
5. Add user-visible copy through localization. Verify a role without the capability cannot use the feature; visible or hidden controls are not authorization.

Run focused Studio tests, the workspace build and lint, and the architecture and i18n scanners for touched files against the actual base. Use Demo Mode functional tests for real journeys and the documented Linux Chromium baselines for visual changes. Do not refresh snapshots without inspecting differences; report native/touch behaviors that still need device verification.
