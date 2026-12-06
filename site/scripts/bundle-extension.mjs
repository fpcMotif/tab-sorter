import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(here, "..");
const extDir = resolve(webDir, "..");
const extOut = resolve(extDir, "dist");
const outDir = resolve(webDir, "public/downloads");

function runZip(scriptName) {
  const res = spawnSync("bun", ["run", scriptName], {
    cwd: extDir,
    stdio: "inherit",
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

runZip("zip");
runZip("zip:firefox");

mkdirSync(outDir, { recursive: true });
const entries = existsSync(extOut) ? readdirSync(extOut) : [];
const chromeZip = entries.find((f) => f.endsWith("-chrome.zip"));
const firefoxZip = entries.find((f) => f.endsWith("-firefox.zip"));

if (!chromeZip) {
  throw new Error("Chrome extension zip was not produced in dist/");
}

copyFileSync(resolve(extOut, chromeZip), resolve(outDir, "tab-sorter-chrome.zip"));
if (firefoxZip) {
  copyFileSync(resolve(extOut, firefoxZip), resolve(outDir, "tab-sorter-firefox.zip"));
}
