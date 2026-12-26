/**
 * Stage the Windows x64 `app/` hot-swap payload and lightweight desktop-shell
 * JS scripts (`shell/`) into a standalone staging directory without compiling
 * Rust binaries or replacing the Electron executable skeleton.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

import { stageDesktopShellAssets, stageSharedJs } from "./release/shared-js.mjs";
import { releaseTarget } from "./release/targets.mjs";

const repositoryRoot = path.resolve(import.meta.dirname, "..");

const { values } = parseArgs({
  options: {
    output: {
      type: "string",
      default: path.join(repositoryRoot, "build", "local-win-stage"),
    },
    "skip-prereqs": {
      type: "boolean",
      default: false,
    },
  },
});

const stageRoot = path.resolve(values.output);
const sharedJsRoot = path.join(stageRoot, ".shared-js");
const target = releaseTarget("windows-x64");
const packageJson = JSON.parse(await readFile(path.join(repositoryRoot, "package.json"), "utf8"));
const version = packageJson.version;
if (typeof version !== "string" || version.length === 0) {
  throw new Error("root package.json must define version");
}

await rm(stageRoot, { recursive: true, force: true });
await mkdir(stageRoot, { recursive: true });

const buildArgs = [
  path.join(repositoryRoot, "scripts", "release", "build-shared-js.mjs"),
  "--output",
  sharedJsRoot,
  "--targets",
  target.id,
];
if (values["skip-prereqs"]) {
  buildArgs.push("--skip-prereqs");
}

console.log(`stage-local-win-app: building shared-js for ${target.id} (v${version})`);
execFileSync(process.execPath, buildArgs, {
  cwd: repositoryRoot,
  stdio: "inherit",
});

console.log(`stage-local-win-app: staging installer app/ into ${path.join(stageRoot, "app")}`);
await stageSharedJs({
  sharedJsRoot,
  destinationRoot: stageRoot,
  target,
  distribution: "installer",
  version,
});

const sharedDesktopShell = path.join(sharedJsRoot, "desktop-shell");
if (existsSync(sharedDesktopShell)) {
  console.log(
    `stage-local-win-app: staging desktop-shell JS into ${path.join(stageRoot, "shell")}`,
  );
  await stageDesktopShellAssets({
    sourceDir: sharedDesktopShell,
    destinationDir: path.join(stageRoot, "shell"),
    includeRuntimeInstaller: false,
    appVersion: version,
  });
}

await rm(sharedJsRoot, { recursive: true, force: true });

const requiredOutputs = [
  path.join("app", "codexhost-distribution.json"),
  path.join("app", "host-runtime.mjs"),
  path.join("app", "web-server.mjs"),
  path.join("app", "web-modules", "server.mjs"),
  path.join("app", "web", "index.html"),
  path.join("app", "plugins", "enabled.json"),
  path.join("shell", "main.cjs"),
];
for (const rel of requiredOutputs) {
  const full = path.join(stageRoot, rel);
  if (!existsSync(full)) {
    throw new Error(`stage-local-win-app: expected staged artifact missing: ${full}`);
  }
}

let commit = "unknown";
try {
  commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  }).trim();
} catch {
  // Non-fatal if git metadata is unavailable.
}

const manifest = {
  schemaVersion: 1,
  version,
  target: target.id,
  commit,
  stagedAt: new Date().toISOString(),
  includesShellJs: existsSync(path.join(stageRoot, "shell", "main.cjs")),
};
await writeFile(
  path.join(stageRoot, "stage-manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
  "utf8",
);

console.log(`stage-local-win-app: ready at ${stageRoot} (${commit})`);
