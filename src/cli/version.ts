import pkg from "../../package.json" with { type: "json" };

/**
 * The release version of the diffeon CLI (semver), read from package.json so there is one place to
 * bump (`bun run release`). Bun inlines it at build time, so the compiled binary carries it too.
 * Not to be confused with `FORMAT_VERSION`, the version of the JSON documents.
 */
export const VERSION: string = pkg.version;
