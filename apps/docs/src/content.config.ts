import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";
import { docsSchema } from "@astrojs/starlight/schema";
import { changelogLoader } from "../changelog.mjs";
import { docsCollectionLoader } from "../plugin-docs.mjs";

export const collections = {
  changelog: defineCollection({
    loader: changelogLoader(),
    schema: z.object({
      title: z.string(),
      date: z.string(),
      startDate: z.string().optional(),
      channel: z.enum(["stable", "beta", "history"]),
      pullRequests: z.number().int().nonnegative(),
      search: z.string(),
    }),
  }),
  docs: defineCollection({
    loader: docsCollectionLoader(),
    schema: docsSchema(),
  }),
  news: defineCollection({
    loader: glob({ pattern: "*.{md,mdx}", base: "./src/content/news" }),
    schema: ({ image }) =>
      z.object({
        title: z.string().min(1),
        description: z.string().min(1),
        publishedAt: z.coerce.date(),
        historical: z.boolean().default(false),
        dateNote: z.string().min(1).optional(),
        draft: z.boolean().default(false),
        category: z
          .enum(["release", "announcement", "project-update", "story"])
          .optional(),
        author: z.string().min(1).optional(),
        edition: z.string().min(1).optional(),
        featured: z.boolean().default(false),
        topics: z.array(z.string().min(1)).default([]),
        milestoneAt: z.coerce.date().optional(),
        version: z.string().min(1).optional(),
        cover: z.object({ image: image(), alt: z.string().min(1) }).optional(),
      }),
  }),
};
