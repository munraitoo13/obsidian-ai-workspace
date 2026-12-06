import esbuild from "esbuild";
import process from "process";
import { builtinModules } from "module";
import fs from "fs";
import path from "path";

const prod = process.argv[2] === "production";

function loadSqlWasmBase64() {
  const wasmPath = path.resolve("node_modules/sql.js/dist/sql-wasm.wasm");
  if (!fs.existsSync(wasmPath)) {
    throw new Error(`Missing sql-wasm.wasm at ${wasmPath}`);
  }
  return fs.readFileSync(wasmPath).toString("base64");
}

const sqlWasmBase64 = loadSqlWasmBase64();

const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: [
    "obsidian",
    "electron",
    "@codemirror/autocomplete",
    "@codemirror/collab",
    "@codemirror/commands",
    "@codemirror/language",
    "@codemirror/lint",
    "@codemirror/search",
    "@codemirror/state",
    "@codemirror/view",
    "@lezer/common",
    "@lezer/highlight",
    "@lezer/lr",
    ...builtinModules,
    ...builtinModules.map((mod) => `node:${mod}`)
  ],
  define: {
    __SQL_WASM_BASE64__: JSON.stringify(sqlWasmBase64)
  },
  format: "cjs",
  platform: "node",
  target: "es2022",
  logLevel: "info",
  sourcemap: prod ? false : "inline",
  treeShaking: true,
  outfile: "main.js",
  minify: prod
});

if (prod) {
  await context.rebuild();
  process.exit(0);
} else {
  await context.watch();
}
