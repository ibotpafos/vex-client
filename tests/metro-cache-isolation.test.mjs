import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const metroConfig = fs.readFileSync(path.join(root, "metro.config.js"), "utf8");
const gitignore = fs.readFileSync(path.join(root, ".gitignore"), "utf8");

test("a fresh checkout can persist Metro's file map on first and subsequent starts", () => {
  const checkout = fs.mkdtempSync(path.join(os.tmpdir(), "metro-cache-"));
  const load = createRequire(import.meta.url);
  const config = new Function("require", "__dirname", "module", metroConfig);
  try {
    for (let i = 0; i < 2; i++) {
      const target = {};
      config(id => id === "expo/metro-config"
        ? { getDefaultConfig: () => ({ transformer: {}, resolver: {} }) }
        : load(id), checkout, target);
      const directory = target.exports.fileMapCacheDirectory;
      assert.equal(directory, path.join(checkout, ".metro-file-map-cache"));
      fs.writeFileSync(path.join(directory, "fixture"), "ok");
    }
  } finally {
    fs.rmSync(checkout, { recursive: true });
  }
});

test("Metro uses a checkout-local cache without Watchman", () => {
  assert.match(metroConfig, /config\.resolver\.useWatchman\s*=\s*false/);
  assert.match(metroConfig, /config\.fileMapCacheDirectory\s*=\s*__dirname\s*\+\s*["']\/.metro-file-map-cache["']/);
  assert.match(gitignore, /^\.metro-file-map-cache\/$/m);
});
