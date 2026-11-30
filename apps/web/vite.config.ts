import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { varlockVitePlugin } from "@varlock/vite-integration";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

export default defineConfig(({ command, mode }) => ({
  server: {
    port: 3001,
  },
  resolve: {
    tsconfigPaths: true,
  },
  plugins: [
    varlockVitePlugin({ ssrInjectMode: "resolved-env" }),
    tailwindcss(),
    tanstackStart(),
    nitro(mode === "cloudflare" ? { preset: "cloudflare_module" } : {}),
    viteReact(),
  ],
  // These deployments run the standalone build artifact.
  // Dev SSR keeps deps external: inlining React's CJS breaks under Vite's module runner.
  ssr: {
    noExternal: command === "build" ? true : undefined,
  },
}));
