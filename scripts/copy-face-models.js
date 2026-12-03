import { copyFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(root, "node_modules", "@vladmandic", "human", "models");
const target = resolve(root, "public", "models");
const modelFiles = [
  "blazeface.json",
  "blazeface.bin",
  "facemesh.json",
  "facemesh.bin",
  "faceres.json",
  "faceres.bin",
  "centernet.json",
  "centernet.bin",
];

mkdirSync(target, { recursive: true });

for (const file of modelFiles) {
  const sourceFile = resolve(source, file);
  if (!existsSync(sourceFile)) {
    throw new Error(`Required local face model is missing: ${sourceFile}`);
  }
  copyFileSync(sourceFile, resolve(target, file));
}
