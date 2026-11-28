/**
 * A recording `sonner` for the tests/data loaders that transpile
 * `remote-provider.ts` (which toasts the reader's read-only refusal).
 *
 * It is written as `<buildDir>/node_modules/sonner/index.js`, so the plain
 * `require("sonner")` in the transpiled module resolves to it with no rewrite
 * table to maintain — and the real package (React, a DOM) never loads in Node.
 * Every loader that transpiles `remote-provider.ts` calls this on its build
 * dir; a loader that forgot would load the real sonner and still pass, so the
 * list lives here: load-project-queries, load-routing-provider,
 * load-provider-registry.
 */

const fs = require("fs");
const path = require("path");

const SONNER_STUB_SOURCE = `
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const calls = [];
exports.toast = Object.assign((message) => { calls.push(message); }, {
  error: (message) => { calls.push(message); },
});
exports.__calls = calls;
`;

/** Writes the stub under `buildDir` and returns its module path (for `require`). */
function writeSonnerStub(buildDir) {
  const dir = path.join(buildDir, "node_modules", "sonner");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.js"), SONNER_STUB_SOURCE);
  return dir;
}

module.exports = { writeSonnerStub };
