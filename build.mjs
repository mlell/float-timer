// Build pipeline: bundles the app shell and generates a versioned service worker in dist/.
// --standalone instead inlines CSS and JS into dist/timer.html so the app runs from a
// single file (e.g. opened from disk or attached to an email) without a web server.
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";

const STANDALONE = process.argv.includes("--standalone");

// These exact strings must match index.html; the standalone step fails loudly if they drift.
const CSS_LINK = '<link rel="stylesheet" href="./styles.css">';
const JS_SCRIPT = '<script type="module" src="./main.js"></script>';

// Placeholder in index.html that is replaced by the short commit hash of the build.
const COMMIT_PLACEHOLDER = "__COMMIT__";

await mkdir("dist", { recursive: true });
const commit = shortCommit();

const result = await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  format: "esm",
  minify: true,
  sourcemap: false,
  target: "es2022",
  outfile: "dist/main.js",
  write: !STANDALONE,
  metafile: false,
});

if (STANDALONE) {
  // The bundle is kept in memory so it can be inlined; it is not written to dist/main.js.
  const js = result.outputFiles?.[0]?.text;
  if (js === undefined) {
    throw new Error("esbuild produced no output in standalone mode");
  }
  const html = stampCommit(await readFile("index.html", "utf8"));
  const css = await readFile("src/styles.css", "utf8");
  const withCss = replaceExactlyOnce(html, CSS_LINK, `<style>\n${css}</style>`);
  // Escaping "</script" prevents the inlined bundle from closing its own tag early.
  const safeJs = js.replaceAll("</script", "<\\/script");
  const standalone = replaceExactlyOnce(
    withCss,
    JS_SCRIPT,
    `<script type="module">\n${safeJs}</script>`,
  );
  await writeFile("dist/timer.html", standalone);
} else {
  await writeFile(
    "dist/index.html",
    stampCommit(await readFile("index.html", "utf8")),
  );
  await copyFile("src/styles.css", "dist/styles.css");
  await copyFile("icon.svg", "dist/icon.svg");
  await copyFile("icon-192.png", "dist/icon-192.png");
  await copyFile("icon-512.png", "dist/icon-512.png");
  await copyFile("manifest.webmanifest", "dist/manifest.webmanifest");
  // A content-derived version keeps each cached shell consistent across releases.
  const assets = [
    "index.html",
    "main.js",
    "styles.css",
    "icon.svg",
    "icon-192.png",
    "icon-512.png",
    "manifest.webmanifest",
  ];
  const version = createHash("sha256");
  for (const asset of assets) {
    version.update(await readFile(`dist/${asset}`));
  }
  await build({
    entryPoints: ["src/service-worker.js"],
    bundle: true,
    minify: true,
    target: "es2022",
    outfile: "dist/service-worker.js",
    define: {
      APP_VERSION: JSON.stringify(version.digest("hex")),
      APP_ASSETS: JSON.stringify(assets),
    },
  });
}

// Returns the 7-character commit hash, or "unknown" when git metadata is unavailable
// (e.g. building from a source tarball). CI's GITHUB_SHA wins so the stamp matches the
// deployed commit even if the checkout is shallow or detached.
function shortCommit() {
  const fromCi = process.env.GITHUB_SHA;
  if (fromCi) {
    return fromCi.slice(0, 7);
  }
  try {
    return execFileSync("git", ["rev-parse", "--short=7", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

function stampCommit(html) {
  return replaceExactlyOnce(html, COMMIT_PLACEHOLDER, commit);
}

function replaceExactlyOnce(source, needle, replacement) {
  const occurrences = source.split(needle).length - 1;
  if (occurrences !== 1) {
    throw new Error(
      `Expected exactly one occurrence of ${needle}, found ${String(occurrences)}`,
    );
  }
  return source.replace(needle, () => replacement);
}
