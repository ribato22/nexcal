import { copyFile, mkdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../", import.meta.url));
const destination = resolve(process.argv[2] || "out/public-demo");
const assets = [
  "fonts/inter-latin-variable.woff2",
  "fonts/inter-OFL.txt",
  "fonts/instrument-serif-regular.woff2",
  "fonts/instrumentserif-OFL.txt",
  "images/appointment-studio.webp",
];

await mkdir(join(destination, "assets"), { recursive: true });
await Promise.all([
  ...["index.html", "demo.css", "demo.js"].map(file =>
    copyFile(join(project, "docs/demo", file), join(destination, file))),
  ...assets.map(file =>
    copyFile(join(project, "public", file), join(destination, "assets", basename(file)))),
]);
