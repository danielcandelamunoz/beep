// One pinned, offline engine and its licenses ship with every client.
import { copyFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const base = existsSync(new URL("node_modules/mermaid", import.meta.url))
  ? import.meta.url
  : new URL("../desktop/package.json", import.meta.url);
const { build } = createRequire(base)("esbuild");
const nodeModules = new URL("node_modules/", base);

const result = await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ["engine.js"],
  outfile: "assets/mermaid.min.js",
  nodePaths: [fileURLToPath(nodeModules)],
  bundle: true,
  minify: true,
  format: "iife",
  target: ["safari16", "chrome100"],
  legalComments: "none",
  metafile: true,
});
copyFileSync(new URL("mermaid/LICENSE", nodeModules), new URL("assets/MERMAID-LICENSE", import.meta.url));
const packages = new Set(
  Object.keys(result.metafile.inputs).flatMap(
    path => path.match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/)?.slice(1) ?? [],
  ),
);
const licenses = [...packages].sort().map(pkg => {
  const folder = new URL(`${pkg}/`, nodeModules);
  const info = JSON.parse(readFileSync(new URL("package.json", folder), "utf8"));
  const files = readdirSync(folder).filter(name => /^(licen[sc]e|copying|notice)(\.|$|-)/i.test(name));
  return `${info.name}@${info.version} (${info.license ?? ""})\n\n${files.map(name => readFileSync(new URL(name, folder), "utf8")).join("\n")}`;
});
writeFileSync(new URL("assets/THIRD-PARTY-LICENSES.txt", import.meta.url), licenses.join("\n\n----------------\n\n"));
