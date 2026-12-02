import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";
import { docsSchema } from "@astrojs/starlight/schema";
import { docsCollectionLoader } from "../plugin-docs.mjs";

export const collections = {
  docs: defineCollection({
    loader: docsCollectionLoader(),
    schema: docsSchema(),
  }),
  news: defineCollection({
    loader: glob({ pattern: "*.{md,mdx}", base: "./src/content/news" }),
    schema: z.object({
      title: z.string().min(1),
      description: z.string().min(1),
      publishedAt: z.coerce.date(),
      historical: z.boolean().default(false),
      draft: z.boolean().default(false),
    }),
  }),
};
