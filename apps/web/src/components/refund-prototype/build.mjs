import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stdout } from "node:process";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const result = await build({
  configFile: false,
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  plugins: [tailwindcss(), react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    write: false,
    lib: {
      entry: fileURLToPath(new URL("standalone.tsx", import.meta.url)),
      name: "CoziRefundPrototype",
      formats: ["iife"],
    },
  },
});

const outputs = Array.isArray(result) ? result.flatMap(({ output }) => output) : result.output;
const script = outputs.find((output) => output.type === "chunk")?.code;

const css = outputs.find(
  (output) => output.type === "asset" && output.fileName.endsWith(".css"),
)?.source;

if (!script || typeof css !== "string") {
  throw new Error("Missing prototype bundle or stylesheet");
}

const destination = join(tmpdir(), "cozi-refund-prototype.html");

const standaloneCss = css
  .replaceAll(/@import url\([^)]*\);/g, "")
  .replaceAll(/\b(\d+(?:\.\d+)?)[sld]?vh\b/g, (_match, size) => `${Number(size) * 8}px`);

await writeFile(
  destination,
  `<!doctype html>
<html lang="es-MX">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cozi · Prototipo de reembolsos</title>
<style>${standaloneCss}</style>
<div id="prototype"></div>
<script>${script.replaceAll("</script", String.raw`<\/script`)}</script>
</html>`,
);

stdout.write(`${destination}\n`);
