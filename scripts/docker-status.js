const { spawnSync } = require("node:child_process");
const path = require("node:path");

const ROOT_DIR = path.resolve(__dirname, "..");
const SERVICE_NAME = "skill-usage";
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = "3210";

function runDockerCompose(args) {
  return spawnSync("docker", ["compose", ...args], {
    cwd: ROOT_DIR,
    encoding: "utf8"
  });
}

function printCommandOutput(result) {
  if (result.stdout) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr) {
    process.stderr.write(result.stderr);
  }
}

function readPublishedPort() {
  const result = runDockerCompose(["port", SERVICE_NAME, DEFAULT_PORT]);
  if (result.status !== 0 || !result.stdout.trim()) {
    return null;
  }

  const endpoint = result.stdout.trim().split(/\r?\n/).at(-1);
  const match = endpoint.match(/^(.*):(\d+)$/);
  if (!match) {
    return null;
  }

  if (!match[1] || match[1] === "invalid IP" || match[2] === "0") {
    return null;
  }

  return {
    host: match[1] || DEFAULT_HOST,
    port: match[2]
  };
}

function main() {
  const ps = runDockerCompose(["ps"]);
  printCommandOutput(ps);
  if (ps.status !== 0) {
    process.exitCode = ps.status || 1;
    return;
  }

  const published = readPublishedPort();
  const host = published?.host || DEFAULT_HOST;
  const port = published?.port || DEFAULT_PORT;
  const baseUrl = `http://${host}:${port}`;

  console.log("");
  console.log(`访问地址: ${baseUrl}`);
  console.log(`健康检查: ${baseUrl}/api/healthz`);
  console.log(`统计接口: ${baseUrl}/api/stats`);
  console.log(`日志目录: ${path.join(ROOT_DIR, "logs")}`);
  console.log("查看日志: npm run docker:logs");
  console.log("重启服务: npm run docker:restart");

  if (!published) {
    console.log("端口提示: 未从 docker compose port 读取到有效发布端口，已显示 compose 配置中的默认本机地址。");
    console.log("如果浏览器无法访问，请执行: npm run docker:start");
  }
}

main();
