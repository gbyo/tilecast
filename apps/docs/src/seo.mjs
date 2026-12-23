// Public site identity and structured data shared by docs and news routes.
export const site = "https://tilecast.org";
const projectId = `${site}/#project`;
const websiteId = `${site}/#website`;
export const publisher = { "@id": projectId };

export function structuredDataHead(...nodes) {
  return {
    tag: "script",
    attrs: { type: "application/ld+json" },
    content: JSON.stringify({
      "@context": "https://schema.org",
      "@graph": nodes,
    }).replaceAll("<", "\\u003c"),
  };
}

export function productSchema(description, stableTag) {
  return [
    {
      "@type": "Organization",
      "@id": projectId,
      name: "Tilecast",
      url: `${site}/`,
      logo: `${site}/tilecast-mark-512.png`,
      sameAs: ["https://github.com/gbyo/tilecast"],
    },
    {
      "@type": "WebSite",
      "@id": websiteId,
      name: "Tilecast",
      url: `${site}/`,
      publisher,
      inLanguage: "en",
    },
    {
      "@type": "SoftwareApplication",
      "@id": `${site}/#software`,
      name: "Tilecast",
      url: `${site}/`,
      description,
      applicationCategory: "BusinessApplication",
      operatingSystem: "Linux, Android TV, Windows",
      isAccessibleForFree: true,
      offers: {
        "@type": "Offer",
        price: 0,
        priceCurrency: "USD",
        url: `${site}/download/`,
      },
      license: "https://www.gnu.org/licenses/agpl-3.0.html",
      downloadUrl: `${site}/download/`,
      ...(stableTag ? { softwareVersion: stableTag.replace(/^v/, "") } : {}),
      publisher,
      sameAs: "https://github.com/gbyo/tilecast",
    },
  ];
}

// Only use ancestors with real titles and routes. A directory need not have
// an index page (for example, a generated API endpoint's tag directory).
export function breadcrumbSchema(path, title, labels) {
  if (path === "/") return undefined;
  const parts = path.split("/").filter(Boolean);
  const items = [{ name: "Tilecast", item: `${site}/` }];
  for (let i = 1; i < parts.length; i++) {
    const route = `/${parts.slice(0, i).join("/")}/`;
    const name = labels.get(route);
    if (name) items.push({ name, item: site + route });
  }
  items.push({ name: title, item: site + path });
  return {
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      ...item,
    })),
  };
}

export function articleSchema({
  title,
  description,
  path,
  imageUrl,
  publishedAt,
  historical,
  category,
  author,
}) {
  return {
    "@type": "BlogPosting",
    headline: title,
    description,
    ...(historical ? {} : { datePublished: publishedAt.toISOString() }),
    ...(category ? { articleSection: category } : {}),
    ...(author ? { author: { "@type": "Person", name: author } } : {}),
    image: imageUrl,
    url: site + path,
    mainEntityOfPage: site + path,
    publisher: {
      ...publisher,
      "@type": "Organization",
      name: "Tilecast",
      url: `${site}/`,
    },
    inLanguage: "en",
    isPartOf: { "@id": websiteId },
  };
}

// A directory of plugins or Widgets.
export function directorySchema({ name, description, path, items }) {
  return {
    "@type": "CollectionPage",
    name,
    description,
    url: site + path,
    isPartOf: { "@id": websiteId },
    mainEntity: {
      "@type": "ItemList",
      numberOfItems: items.length,
      itemListElement: items.map((item, index) => ({
        "@type": "ListItem",
        position: index + 1,
        name: item.name,
        url: site + item.path,
      })),
    },
  };
}

/**
 * A plugin that a person adds to Tilecast. States only what its listing does.
 * @param {{ name: string, description: string, path: string, image: string,
 *   publisher?: string, version?: string, license?: string,
 *   tilecastRange?: string, since: string | null, documentation?: string }} plugin
 */
export function pluginSchema({
  name,
  description,
  path,
  image,
  publisher: publisherName,
  version,
  license,
  tilecastRange,
  since,
  documentation,
}) {
  return {
    "@type": "SoftwareApplication",
    name,
    description,
    url: site + path,
    image: site + image,
    applicationCategory: "BusinessApplication",
    softwareRequirements: `Tilecast ${tilecastRange ?? `${since} or later`}`,
    ...(version ? { softwareVersion: version } : {}),
    ...(license
      ? { license: `https://spdx.org/licenses/${license}.html` }
      : {}),
    ...(publisherName
      ? { publisher: { "@type": "Organization", name: publisherName } }
      : {}),
    ...(documentation
      ? { softwareHelp: new URL(documentation, site).href }
      : {}),
  };
}

// Generated OpenAPI pages have no frontmatter descriptions of their own. Use
// the canonical specification's method and path, not a generic docs summary.
export function endpointDescriptions(spec) {
  const descriptions = new Map();
  for (const [path, methods] of Object.entries(spec.paths ?? {})) {
    for (const [method, operation] of Object.entries(methods)) {
      if (
        ![
          "get",
          "put",
          "post",
          "delete",
          "options",
          "head",
          "patch",
          "trace",
        ].includes(method) ||
        !operation?.operationId
      )
        continue;
      const slug = operation.operationId.toLowerCase();
      descriptions.set(
        `/reference/api/endpoints/operations/${slug}/`,
        `Tilecast HTTP API: ${operation.summary ?? operation.operationId} (${method.toUpperCase()} ${path}).`,
      );
    }
  }
  return descriptions;
}

export function setMeta(head, key, content, property = "name") {
  const existing = head.find(
    (item) => item.tag === "meta" && item.attrs?.[property] === key,
  );
  if (existing) existing.attrs.content = content;
  else head.push({ tag: "meta", attrs: { [property]: key, content } });
}
