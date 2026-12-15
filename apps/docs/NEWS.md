# Publishing Tilecast News

Follow the [repository writing rules](../../AGENTS.md#writing-rules). Lead with
what changed and show what a reader can do with it. Never open an article with
an invented problem, a hypothetical struggle, or a forced before-and-after
story to justify a feature. Use examples to explain the change, not to make an
ordinary improvement sound dramatic.

Articles live in `src/content/news/` as Markdown or MDX. Use the existing title,
description, publication date and category fields. To attach artwork, put a
WebP, PNG or JPEG in `src/assets/news/` and add frontmatter like:

```yaml
cover:
  image: "../../assets/news/release-v1-6-0.webp"
  alt: "Abstract artwork: four slanted tiles step upward, mixing where they overlap."
```

Covers are 1200 × 630, the social preview ratio. Export them at 2400 × 1260
WebP. The index, archive, article and social previews show the whole cover and
never crop it. Describe the composition in the alt text.

Covers are abstract artwork, not screenshots, product UI or photographs. Each
cover is one composition of the slanted tile from the Tilecast logo:

- Set the composition on the paper colour `#F4EEE3`.
- Draw every shape as the logo tile: vertical sides, with the top and bottom
  edges rising at the logo's angle (a rise of 0.34).
- Use at most three of cobalt `#2F5FE8`, sky `#9DBBFF`, coral `#FF6A45`,
  sun `#FFC633` and mint `#3CC6A0`.
- Where tiles overlap, multiply their colours, and let no more than two layers
  overlap at any point.
- Tell the story through arrangement only: overlap, scale, nesting, repetition
  or line texture. Do not add text, icons or devices.

A post without artwork shows a plain paper plate with one tile in its category
colour and gets an article-specific generated social preview.

Optional editorial metadata:

```yaml
category: release
edition: "Tilecast 1.6"
topics: ["players", "updates"]
featured: false
author: "Name"
milestoneAt: 2026-12-05
```

Set `featured: true` on the one article that should lead the News page; remove
that flag when the feature ends. Otherwise the newest article leads, with
release announcements breaking timestamp ties. Articles sharing the lead's
edition appear together. Topic and edition associations also inform related
stories. The landing page contains up to ten articles; the complete archive and
RSS remain chronological. Use `milestoneAt` only when the actual milestone date
differs from a known publication date. Existing retrospective articles retain
their historical dates without inventing publication dates.

Set `historical: true` on a retrospective article. Its date then shows a small
note, "Retrospective article, dated to the original release" (or milestone),
so the article body does not repeat it. Override the wording with
`dateNote: "..."` when neither fits.

Run `npm run build --workspace @tilecast/docs` from the repository root to
validate the static site, links, archive and SEO.
