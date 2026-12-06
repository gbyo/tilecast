# Publishing Tilecast News

Articles live in `src/content/news/` as Markdown or MDX. Use the existing title,
description, publication date and category fields. To attach artwork, put a
WebP, PNG or JPEG in `src/assets/news/` and add frontmatter like:

```yaml
cover:
  image: "../../assets/news/release-v1-6-0.webp"
  alt: "Tilecast Studio showing the screen management interface"
```

Use unique descriptive alt text. Design covers at 1600 × 900 or larger (16:9);
keep important detail away from the edges. The index, article and social previews
reuse the artwork. A post without artwork has a text-only card and an
article-specific generated social preview, so no placeholder cover is necessary.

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

Run `npm run build --workspace @tilecast/docs` from the repository root to
validate the static site, links, archive and SEO.
