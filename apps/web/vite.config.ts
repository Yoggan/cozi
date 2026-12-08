import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { varlockVitePlugin } from "@varlock/vite-integration";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

export default defineConfig(({ command }) => ({
  server: {
    port: Number(process.env.COZI_WEB_PORT ?? 3001),
  },
  resolve: {
    tsconfigPaths: true,
  },
  plugins: [
    varlockVitePlugin(),
    tailwindcss(),
    tanstackStart(),
    // The deployable artifact is a Cloudflare Worker. Dev keeps the default
    // Node runner: miniflare needs the built output.
    nitro(
      command === "build"
        ? { preset: "cloudflare_module", cloudflare: { wrangler: { name: "cozi-web" } } }
        : {},
    ),
    viteReact(),
  ],
  // These deployments run the standalone build artifact.
  // Dev SSR keeps deps external: inlining React's CJS breaks under Vite's module runner.
  ssr: {
    noExternal: command === "build" ? true : undefined,
  },
}));
