#!/usr/bin/env node
// Enforces the layer boundaries in src/.
//
// auth is a leaf; approval/state.ts is pure; human and mcp do not reach the
// entry point; index composes them.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const root = process.cwd();
const src = join(root, "src");

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

const spec = /(?:from\s+|import\()\s*["']([^"']+)["']/;
const violations = [];
const forbidden = (from, to) => {
  const layer = to.split("/")[0];
  if (from === "auth") return ["approval", "human", "mcp", "index"].includes(layer);
  if (from === "human") return ["mcp", "index"].includes(layer);
  if (from === "mcp") return ["human", "index"].includes(layer);
  return false;
};

for (const file of walk(src)) {
  if (!file.endsWith(".ts")) continue;
  const rel = relative(src, file).split(sep).join("/");
  const from = rel.split("/")[0];
  if (rel === "approval/state.ts") {
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, index) => {
      const match = spec.exec(line);
      if (match && match[1].startsWith(".") && !["../util.js", "./service.js"].includes(match[1])) {
        violations.push(`${relative(root, file)}:${index + 1}: state.ts -> ${match[1]}`);
      }
    });
    continue;
  }
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  lines.forEach((line, index) => {
    const match = spec.exec(line);
    if (!match || !match[1].startsWith(".")) return;
    const target = relative(src, resolve(dirname(file), match[1])).split(sep).join("/");
    if (target.startsWith("..")) return;
    if (forbidden(from, target)) {
      violations.push(`${relative(root, file)}:${index + 1}: ${from} -> ${target}`);
    }
  });
}

if (violations.length) {
  console.error("Boundary violations:");
  for (const violation of violations) console.error("  " + violation);
  process.exit(1);
}
console.log("boundaries ok");
