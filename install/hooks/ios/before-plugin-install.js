var path = require("path");
var os = require("os");
var fs = require("fs");
var unzipper = require("unzipper");
var execFile = require("child_process").execFile;
var pipeline = require("stream").pipeline;
var promisify = require("util").promisify;

var execFileAsync = promisify(execFile);
var pipelineAsync = promisify(pipeline);

const nodeMobilePluginPath = path.join(
  "plugins",
  "@tobias-klein",
  "nodejs-mobile-cordova",
  "libs",
  "ios",
  "nodemobile",
);
const nodeMobileFileName = "NodeMobile.xcframework";
const zipFileName = nodeMobileFileName + ".tar.zip";

module.exports = async function (context) {
  var projectRoot = context.opts.projectRoot;
  var nodeProjectFolder = path.join(projectRoot, "www", "nodejs-project");
  var nodeMobileFolderPath = path.join(projectRoot, nodeMobilePluginPath);
  var nodeMobileFilePath = path.join(nodeMobileFolderPath, nodeMobileFileName);
  var zipFilePath = path.join(nodeMobileFolderPath, zipFileName);

  fs.mkdirSync(nodeProjectFolder, { recursive: true });

  if (!fs.existsSync(zipFilePath)) {
    if (!fs.existsSync(nodeMobileFilePath)) {
      throw new Error(nodeMobileFileName + " is missing");
    }
    return;
  }

  var archive = await unzipper.Open.file(zipFilePath);
  var tarName = nodeMobileFileName + ".tar";
  var tarFile = archive.files.find(
    (file) => file.path === tarName && file.type === "File",
  );
  if (!tarFile) {
    throw new Error(zipFileName + " does not contain " + tarName);
  }

  var tempFolder = fs.mkdtempSync(path.join(os.tmpdir(), "nodejs-mobile-"));
  var tempTarPath = path.join(tempFolder, tarName);
  try {
    await pipelineAsync(tarFile.stream(), fs.createWriteStream(tempTarPath));
    await execFileAsync("tar", [
      "-xf",
      tempTarPath,
      "-C",
      nodeMobileFolderPath,
    ]);
    fs.unlinkSync(zipFilePath);
  } finally {
    if (fs.existsSync(tempTarPath)) {
      fs.unlinkSync(tempTarPath);
    }
    fs.rmdirSync(tempFolder);
  }
};
