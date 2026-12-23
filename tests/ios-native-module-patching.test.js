const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const Module = require("node:module");
const patchPackages = require("../install/hooks/both/after-prepare-patch-npm-packages");

test("iOS native install scripts use the mobile gyp without changing Android", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cordova-native-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  function preparePlatform(platform) {
    const platformDir = path.join(root, "platforms", platform);
    const www = path.join(platformDir, "www");
    const modules = path.join(www, "nodejs-project", "node_modules");
    fs.mkdirSync(path.join(platformDir, "cordova"), { recursive: true });
    fs.mkdirSync(modules, { recursive: true });
    fs.writeFileSync(
      path.join(platformDir, "cordova", "Api.js"),
      `module.exports = class { constructor() { this.locations = { www: ${JSON.stringify(www)} }; } };`,
    );
    return modules;
  }

  function addPackage(modules, name, pkg, gyp = false) {
    const dir = path.join(modules, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
    if (gyp) fs.writeFileSync(path.join(dir, "binding.gyp"), "{}");
  }

  function readPackage(modules, name) {
    return JSON.parse(fs.readFileSync(path.join(modules, name, "package.json")));
  }

  const ios = preparePlatform("ios");
  const android = preparePlatform("android");
  for (const modules of [ios, android]) {
    addPackage(modules, "pre-gyp", {
      scripts: { install: "node-pre-gyp install --fallback-to-build" },
      binary: { module_path: "./{node_abi}-{platform}-{arch}" },
    });

    addPackage(modules, "implicit", { scripts: { postinstall: "echo done" } }, true);
    addPackage(modules, "explicit", { scripts: { install: "node-gyp rebuild" } }, true);
    addPackage(modules, "preinstall", { scripts: { preinstall: "echo setup" } }, true);
    addPackage(modules, "disabled", { gypfile: false }, true);
  }

  const context = { opts: { projectRoot: root, platforms: ["ios", "android"] } };
  patchPackages(context);
  patchPackages(context);

  assert.equal(
    readPackage(ios, "pre-gyp").scripts.install,
    'export npm_config_node_gyp="$NODEJS_MOBILE_GYP"; node-pre-gyp install --fallback-to-build',
  );
  assert.equal(readPackage(ios, "pre-gyp").binary.module_path, "./node_abi-platform-arch");
  assert.equal(readPackage(ios, "implicit").scripts.install, 'node "$NODEJS_MOBILE_GYP" rebuild');
  assert.equal(readPackage(ios, "implicit").scripts.postinstall, "echo done");
  assert.equal(readPackage(ios, "explicit").scripts.install, 'node "$NODEJS_MOBILE_GYP" rebuild');
  assert.equal(readPackage(ios, "preinstall").scripts.install, undefined);
  assert.equal(readPackage(ios, "disabled").scripts, undefined);
  assert.equal(
    readPackage(android, "pre-gyp").scripts.install,
    "node-pre-gyp install --fallback-to-build",
  );
  assert.equal(readPackage(android, "implicit").scripts.install, undefined);
});

test("npm lifecycle scripts invoke the mobile gyp", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cordova-native-npm-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const platformDir = path.join(root, "platforms", "ios");
  const www = path.join(platformDir, "www");
  const project = path.join(www, "nodejs-project");
  const modules = path.join(project, "node_modules");
  fs.mkdirSync(path.join(platformDir, "cordova"), { recursive: true });
  fs.mkdirSync(path.join(modules, ".bin"), { recursive: true });
  fs.writeFileSync(
    path.join(platformDir, "cordova", "Api.js"),
    `module.exports = class { constructor() { this.locations = { www: ${JSON.stringify(www)} }; } };`,
  );
  fs.writeFileSync(path.join(project, "package.json"), '{"name":"fixture","version":"1.0.0"}');

  const gyp = path.join(root, "mobile gyp.js");
  const output = path.join(root, "output");
  fs.writeFileSync(gyp, 'require("fs").appendFileSync(process.env.TEST_OUTPUT, "mobile-gyp\\n");');
  for (const [name, scripts] of [
    ["implicit", {}],
    ["pre-gyp", { install: "node-pre-gyp install --fallback-to-build" }],
  ]) {
    const dir = path.join(modules, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", scripts }));
    if (name === "implicit") fs.writeFileSync(path.join(dir, "binding.gyp"), "{}");
  }
  const preGyp = path.join(modules, ".bin", "node-pre-gyp");
  fs.writeFileSync(
    preGyp,
    '#!/usr/bin/env node\nrequire("fs").appendFileSync(process.env.TEST_OUTPUT, process.env.npm_config_node_gyp + "\\n");\n',
    { mode: 0o755 },
  );

  patchPackages({ opts: { projectRoot: root, platforms: ["ios"] } });
  const result = spawnSync("npm", ["rebuild", "--offline", "--foreground-scripts"], {
    cwd: project,
    encoding: "utf8",
    env: { ...process.env, NODEJS_MOBILE_GYP: gyp, TEST_OUTPUT: output },
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(fs.readFileSync(output, "utf8").trim().split("\n").sort(), [gyp, "mobile-gyp"].sort());
});

test("existing Xcode build phases are refreshed", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cordova-native-xcode-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const platformDir = path.join(root, "platforms", "ios");
  fs.mkdirSync(path.join(platformDir, "cordova"), { recursive: true });
  fs.writeFileSync(
    path.join(platformDir, "cordova", "Api.js"),
    `module.exports = class { constructor() { this.locations = { pbxproj: ${JSON.stringify(path.join(root, "project.pbxproj"))} }; } };`,
  );
  const phases = {
    "Build Node.js Mobile Native Modules": { shellScript: '"old build script"' },
    "Sign Node.js Mobile Native Modules": { shellScript: '"old sign script"' },
  };
  const project = {
    parseSync() {},
    pbxNativeTargetSection: () => ({ app: { productType: "com.apple.product-type.application" } }),
    buildPhaseObject: (_type, name) => phases[name],
    addBuildPhase: () => assert.fail("existing phase should not be added again"),
    writeSync: () => "",
  };
  const originalLoad = Module._load;
  t.mock.method(Module, "_load", function (request, ...args) {
    return request === "xcode" ? { project: () => project } : originalLoad.call(this, request, ...args);
  });
  require("../install/hooks/ios/after-plugin-install")({ opts: { projectRoot: root } });
  assert.match(phases["Build Node.js Mobile Native Modules"].shellScript, /nodejs-mobile\.XXXXXX/);
  assert.match(phases["Build Node.js Mobile Native Modules"].shellScript, /\$TEMP_BUILD_DIR\/headers/);
  assert.match(phases["Sign Node.js Mobile Native Modules"].shellScript, /\\"\$NODEJS_PROJECT_DIR\\"/);
});

test("iOS build phases use headers and helpers from the installed plugin", { skip: !fs.existsSync("/bin/zsh") }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cordova native phases "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const platformDir = path.join(root, "platforms", "ios");
  const bundle = path.join(root, "App Bundle.app");
  const plugin = path.join(root, "plugins", "@tobias-klein", "nodejs-mobile-cordova");
  const headers = path.join(plugin, "libs", "ios", "nodemobile", "include", "node");
  const helpers = path.join(plugin, "install", "helper-scripts");
  const bin = path.join(root, "bin");
  const output = path.join(root, "result");
  for (const dir of [
    path.join(platformDir, "cordova"),
    path.join(bundle, "www", "nodejs-project"),
    path.join(root, "node_modules", "nodejs-mobile-gyp", "bin"),
    headers,
    helpers,
    bin,
  ]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(headers, "node.h"), "fixture header");
  fs.writeFileSync(path.join(helpers, "ios-create-plists-and-dlopen-override.js"), "");
  fs.writeFileSync(path.join(root, ".zshrc"), `export PATH=${JSON.stringify(bin)}:"$PATH"\n`);
  fs.writeFileSync(path.join(bin, "npm"), `#!/bin/sh
if [ "$1" = "--version" ]; then echo fixture; exit 0; fi
test -f "$npm_config_nodedir/include/node/node.h" || exit 1
echo headers-ok >> "$TEST_OUTPUT"
mkdir -p "$PWD/node_modules/example/build/Release/Example.framework"
printf 'framework-binary' > "$PWD/node_modules/example/build/Release/Example.framework/Example"
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "node"), `#!/bin/sh
if [ "$1" = "--version" ]; then echo fixture; exit 0; fi
test -f "$1" || exit 1
printf 'helper:%s\\n' "$2" >> "$TEST_OUTPUT"
`, { mode: 0o755 });
  fs.writeFileSync(
    path.join(platformDir, "cordova", "Api.js"),
    `module.exports = class { constructor() { this.locations = { pbxproj: ${JSON.stringify(path.join(root, "project.pbxproj"))} }; } };`,
  );
  const phases = {};
  const project = {
    parseSync() {},
    pbxNativeTargetSection: () => ({ app: { productType: "com.apple.product-type.application" } }),
    buildPhaseObject: () => null,
    addBuildPhase: (_files, _type, name, _target, options) => { phases[name] = options.shellScript; },
    writeSync: () => "",
  };
  const originalLoad = Module._load;
  t.mock.method(Module, "_load", function (request, ...args) {
    return request === "xcode" ? { project: () => project } : originalLoad.call(this, request, ...args);
  });
  require("../install/hooks/ios/after-plugin-install")({ opts: { projectRoot: root } });
  const env = {
    ...process.env,
    PROJECT_DIR: platformDir,
    CODESIGNING_FOLDER_PATH: bundle,
    NODEJS_MOBILE_BUILD_NATIVE_MODULES: "1",
    PLATFORM_NAME: "iphonesimulator",
    HOST_ARCH: "arm64",
    ZDOTDIR: root,
    TEST_OUTPUT: output,
    TARGET_BUILD_DIR: root,
    FRAMEWORKS_FOLDER_PATH: "Frameworks",
    EXPANDED_CODE_SIGN_IDENTITY: "",
  };
  for (const name of ["Build Node.js Mobile Native Modules", "Sign Node.js Mobile Native Modules"]) {
    const result = spawnSync("/bin/zsh", ["-c", phases[name]], { env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
  assert.deepEqual(fs.readFileSync(output, "utf8").trim().split("\n"), [
    "headers-ok",
    `helper:${path.join(bundle, "www", "nodejs-project")}`,
  ]);
  assert.equal(
    fs.readFileSync(path.join(root, "Frameworks", "Example.framework", "Example"), "utf8"),
    "framework-binary",
  );
  assert.equal(
    fs.existsSync(path.join(bundle, "www", "nodejs-project", "node_modules", "example", "build", "Release", "Example.framework")),
    false,
  );

  fs.unlinkSync(path.join(headers, "node.h"));
  const result = spawnSync("/bin/zsh", ["-c", phases["Build Node.js Mobile Native Modules"]], {
    env,
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /ERROR: Node\.js Mobile headers not found/);
});
