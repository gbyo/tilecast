module.exports = {
  ci: {
    collect: {
      staticDistDir: "./dist",
      url: ["/", "/features/", "/setup/", "/guides/"].map(
        (path) => `http://localhost${path}`,
      ),
      numberOfRuns: 2,
      settings: { chromeFlags: "--no-sandbox" },
    },
    assert: {
      assertions: {
        "categories:accessibility": ["warn", { minScore: 0.9 }],
        "categories:seo": ["warn", { minScore: 0.9 }],
        "categories:performance": ["warn", { minScore: 0.8 }],
        "cumulative-layout-shift": ["warn", { maxNumericValue: 0.1 }],
      },
    },
    upload: { target: "filesystem", outputDir: "./lighthouse-reports" },
  },
};
