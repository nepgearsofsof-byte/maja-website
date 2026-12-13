import { cp, mkdir, readdir } from "node:fs/promises";
import path from "node:path";

await mkdir("dist", { recursive: true });
for (const name of await readdir(".")) {
  if (name.endsWith(".html")) await cp(name, path.join("dist", name));
}
for (const directory of ["css", "js"]) {
  await cp(directory, path.join("dist", directory), { recursive: true });
}
await mkdir(path.join("dist", "images"), { recursive: true });
for (const entry of await readdir("images", { withFileTypes: true })) {
  if (entry.isFile() && /\.(?:jpe?g|png|webp)$/i.test(entry.name)) {
    await cp(path.join("images", entry.name), path.join("dist", "images", entry.name));
  }
}
