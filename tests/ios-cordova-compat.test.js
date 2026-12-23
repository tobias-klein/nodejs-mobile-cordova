const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const { PluginInfo } = require("cordova-common");
const installIosPlugin = require("../install/hooks/ios/before-plugin-install");
const fixXcframeworkPath = require("../install/hooks/ios/fix-xcframework-path");
const repositoryRoot = path.join(__dirname, "..");

const frameworkName = "NodeMobile.xcframework";
const zipAvailable = spawnSync("zip", ["-v"], { stdio: "ignore" }).status === 0;

function createProject(t) {
  const projectRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "cordova-ios-compat-"),
  );
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
  return projectRoot;
}

function pluginFrameworkPath(projectRoot) {
  return path.join(
    projectRoot,
    "plugins",
    "@tobias-klein",
    "nodejs-mobile-cordova",
    "libs",
    "ios",
    "nodemobile",
  );
}

function zipFile(cwd, archivePath, fileName) {
  const result = spawnSync("zip", ["-q", archivePath, fileName], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
}

test(
  "iOS installer extracts the tar member from the ZIP framework archive",
  {
    skip: !zipAvailable,
  },
  async (t) => {
    const projectRoot = createProject(t);
    const frameworkDir = pluginFrameworkPath(projectRoot);
    const fixtureDir = path.join(projectRoot, "fixture");
    const tarPath = path.join(frameworkDir, frameworkName + ".tar");
    const zipPath = path.join(frameworkDir, frameworkName + ".tar.zip");
    const frameworkFile = path.join(fixtureDir, frameworkName, "Info.plist");
    fs.mkdirSync(frameworkDir, { recursive: true });
    fs.mkdirSync(path.dirname(frameworkFile), { recursive: true });
    fs.writeFileSync(frameworkFile, "fixture framework");

    const tarResult = spawnSync(
      "tar",
      ["-cf", tarPath, "-C", fixtureDir, frameworkName],
      { encoding: "utf8" },
    );
    assert.equal(tarResult.status, 0, tarResult.stderr);
    zipFile(frameworkDir, zipPath, path.basename(tarPath));
    fs.unlinkSync(tarPath);

    await installIosPlugin({ opts: { projectRoot } });

    assert.equal(
      fs.readFileSync(
        path.join(frameworkDir, frameworkName, "Info.plist"),
        "utf8",
      ),
      "fixture framework",
    );
    assert.equal(fs.existsSync(zipPath), false);
    assert.equal(
      fs.existsSync(path.join(projectRoot, "www", "nodejs-project")),
      true,
    );

    await installIosPlugin({ opts: { projectRoot } });
  },
);

test(
  "iOS installer rejects a ZIP without the expected tar member",
  {
    skip: !zipAvailable,
  },
  async (t) => {
    const projectRoot = createProject(t);
    const frameworkDir = pluginFrameworkPath(projectRoot);
    fs.mkdirSync(frameworkDir, { recursive: true });
    fs.writeFileSync(path.join(frameworkDir, "unexpected.txt"), "not a tar");
    const zipPath = path.join(frameworkDir, frameworkName + ".tar.zip");
    zipFile(frameworkDir, zipPath, "unexpected.txt");

    await assert.rejects(
      installIosPlugin({ opts: { projectRoot } }),
      /does not contain NodeMobile\.xcframework\.tar/,
    );
    assert.equal(fs.existsSync(zipPath), true);
  },
);

test("XCFramework path rewriting handles Cordova iOS 7 and 8 project directories", (t) => {
  const projectRoot = createProject(t);
  const platformPath = path.join(projectRoot, "platforms", "ios");
  const cordovaApiDir = path.join(platformPath, "cordova");
  fs.mkdirSync(cordovaApiDir, { recursive: true });

  for (const [cordovaProjectName, expectedRelativePath] of [
    ["Demo App", "Demo App/Plugins"],
    ["App", "App/Plugins"],
  ]) {
    const iosProjectDir = path.join(platformPath, cordovaProjectName);
    const pbxprojPath = path.join(projectRoot, cordovaProjectName + ".pbxproj");
    fs.mkdirSync(iosProjectDir, { recursive: true });
    fs.writeFileSync(
      pbxprojPath,
      'path = "libs/ios/nodemobile/NodeMobile.xcframework";',
    );
    fs.writeFileSync(
      path.join(cordovaApiDir, "Api.js"),
      `module.exports = class { constructor() { this.locations = { pbxproj: ${JSON.stringify(pbxprojPath)}, root: ${JSON.stringify(platformPath)}, xcodeCordovaProj: ${JSON.stringify(iosProjectDir)} }; } };`,
    );
    delete require.cache[require.resolve(path.join(cordovaApiDir, "Api.js"))];

    fixXcframeworkPath({ opts: { projectRoot } });

    const projectContents = fs.readFileSync(pbxprojPath, "utf8");
    assert.match(
      projectContents,
      new RegExp(
        `path = "${expectedRelativePath}/@tobias-klein/nodejs-mobile-cordova/${frameworkName}"`,
      ),
    );
  }
});

test("iOS source settings cover both layouts and keep framework lifecycle wiring", () => {
  const pluginXml = fs.readFileSync(
    path.join(repositoryRoot, "plugin.xml"),
    "utf8",
  );
  const runnerHeader = fs.readFileSync(
    path.join(repositoryRoot, "src", "ios", "NodeJSRunner.hh"),
    "utf8",
  );
  assert.match(pluginXml, /\$\(SRCROOT\)\/App\/Plugins\/@tobias-klein/);
  assert.match(
    pluginXml,
    /\$\(SRCROOT\)\/\$\(PRODUCT_NAME\)\/Plugins\/@tobias-klein/,
  );
  assert.match(
    pluginXml,
    /<framework src="libs\/ios\/nodemobile\/NodeMobile\.xcframework" custom="true" embed="true" \/>/,
  );
  assert.match(
    pluginXml,
    /<hook type="after_plugin_install" src="install\/hooks\/ios\/after-plugin-install\.js" \/>/,
  );
  assert.match(
    pluginXml,
    /<hook type="after_prepare" src="install\/hooks\/ios\/after-plugin-install\.js" \/>/,
  );
  assert.match(runnerHeader, /^#import <Foundation\/Foundation\.h>$/m);
});

test("Cordova preserves escaped quotes in C++ header search paths", () => {
  const pluginInfo = new PluginInfo(repositoryRoot);
  const bridgeSource = pluginInfo
    .getSourceFiles("ios")
    .find((source) => source.src.endsWith("cordova-bridge.cpp"));
  assert.ok(bridgeSource);
  assert.equal(
    bridgeSource.compilerFlags,
    '-I\\"$(SRCROOT)/App/Plugins/@tobias-klein/nodejs-mobile-cordova/include/node\\" -I\\"$(SRCROOT)/$(PRODUCT_NAME)/Plugins/@tobias-klein/nodejs-mobile-cordova/include/node\\" -std=c++17',
  );
});
