import type { webpackBundler } from "@mzinga/bundler-webpack";

type Bundler = ReturnType<typeof webpackBundler>;

/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * The bundler of the admin UI, each part loaded when it is used. The index of
 * the package loads webpack and all its plugins at once, but a running server
 * only serves files that were built before: it starts faster without them, and
 * the images don't contain them (docker/prune-modules.js).
 */
export const AdminBundler = (): Bundler => ({
  build: async (config) =>
    require("@mzinga/bundler-webpack/dist/scripts/build").buildAdmin({
      mzingaConfig: config,
    }),
  dev: async (payload) =>
    require("@mzinga/bundler-webpack/dist/scripts/dev").devAdmin({ payload }),
  serve: async (payload) =>
    require("@mzinga/bundler-webpack/dist/scripts/serve").serveAdmin({
      payload,
    }),
});
