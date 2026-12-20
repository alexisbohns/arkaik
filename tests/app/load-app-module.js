/**
 * Loads one app module (`lib/**`, `components/**`) and everything it imports by
 * `@/` alias into a plain Node process.
 *
 * Unlike the older `load-*.js` files there is no table to maintain: every
 * `@/…` require left after the transpile is resolved to its file and built in
 * turn, so a new import cannot silently break the suite. `@arkaik/schema`
 * points at the schema package's own test build; npm packages resolve normally.
 * Each caller names its own build directory, so two suites never share one.
 */

const fs = require("fs");
const path = require("path");
const ts = require("typescript");
const { loadSchema, BUILD_DIR: SCHEMA_BUILD_DIR } = require("../schema/load-schema");

const ROOT = path.join(__dirname, "..", "..");

function resolveAlias(specifier) {
  const base = path.join(ROOT, specifier.slice("@/".length));
  const found = [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")].find((file) => fs.existsSync(file));
  if (!found) throw new Error(`cannot resolve ${specifier}`);
  return path.relative(ROOT, found);
}

/** `entry` is repo-relative (`lib/utils/x.ts`); `buildName` names `.test-build-<buildName>/`. */
function loadAppModule(entry, buildName) {
  loadSchema();
  const buildDir = path.join(__dirname, `.test-build-${buildName}`);
  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.mkdirSync(buildDir, { recursive: true });
  fs.writeFileSync(path.join(buildDir, "package.json"), JSON.stringify({ type: "commonjs" }));

  const outFileOf = (srcRel) => path.join(buildDir, `${srcRel.replace(/\.tsx?$/, "").replace(/[\\/]/g, "__")}.js`);
  const built = new Set();
  const queue = [entry];
  while (queue.length > 0) {
    const srcRel = queue.pop();
    if (built.has(srcRel)) continue;
    built.add(srcRel);
    const { outputText } = ts.transpileModule(fs.readFileSync(path.join(ROOT, srcRel), "utf8"), {
      fileName: path.basename(srcRel),
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    });
    const rewritten = outputText.replace(/require\("(@\/[^"]+|@arkaik\/schema)"\)/g, (_, specifier) => {
      if (specifier === "@arkaik/schema") return `require(${JSON.stringify(path.join(SCHEMA_BUILD_DIR, "index.js"))})`;
      const target = resolveAlias(specifier);
      queue.push(target);
      return `require(${JSON.stringify(outFileOf(target))})`;
    });
    fs.writeFileSync(outFileOf(srcRel), rewritten);
  }
  return require(outFileOf(entry));
}

module.exports = { loadAppModule };
