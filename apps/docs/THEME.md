# Tilecast website theme

The public site uses Starlight for documentation behavior and Astro for
components. The website's theme lives in `src/styles/tilecast.css` and
consumes `@tilecast/design-tokens`. It is inspired by the restraint of
shadcn-style documentation themes, without importing another theme or UI
framework.

## Visual direction

- Light mode uses white surfaces, cool ink and pale blue selected states.
- Dark mode uses deep navy surfaces, light blue links and the same solid
  blue primary actions.
- Product pages may use larger type and a soft, static blue glow.
  Documentation remains neutral and task-focused.
- Use the existing shared status colors for warnings and errors. Do not
  repurpose the blue accent to communicate a status.
- Keep Geist typography, the existing wordmark, and real product captures.
- Use Starlight's native heading sizes, tracking, line heights, and spacing
  rather than compressing the type for Studio-like density.
- Keep documentation callouts in Starlight's native square-cornered style,
  including its leading border.
- News uses the same theme, with a larger headline, centered reading column,
  generous vertical article spacing, plain list dividers, and square-edged
  artwork. No documentation navigation appears on news pages. Do not add
  decorative artwork or rounded article cards.

The `--tc-site-*` variables are website-only. Do not modify shared Studio
tokens to change a public-page color. Keep new custom components compatible
with both Starlight themes, and avoid globally overriding controls whose
appearance already communicates a meaningful state.

## Verify changes

Run `npm run docs:check` and `npm run docs:build` from the repository root.
Preview the production build with `npm run docs:preview`.

Check the home page, a guide, an API reference, and the Setup Advisor in
light and dark modes, at desktop and phone widths. Verify keyboard focus,
sidebar selection, search, tables, asides, and mobile navigation. Make sure
the wordmark does not shift on hover and reduced-motion users do not receive
the animation. Check text contrast against its actual surface, and check
that the page has no horizontal overflow.

Do not introduce animation, additional font downloads, or decorative images
just to make the theme feel more expressive.
