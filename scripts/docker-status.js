const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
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

function isServiceRunning(psText) {
  return psText
    .split(/\r?\n/)
    .some((line) => line.includes(SERVICE_NAME) && /\bUp\b/.test(line));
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

function fetchJson(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        try {
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, statusCode: res.statusCode, body: JSON.parse(text) });
        } catch {
          resolve({ ok: false, statusCode: res.statusCode, body: null });
        }
      });
    });
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, reason: "timeout" });
    });
    req.on("error", (error) => {
      resolve({ ok: false, reason: error.code || "error" });
    });
  });
}

function readLastLogLines(filePath, limit = 5) {
  if (!fs.existsSync(filePath)) {
    return "";
  }

  return fs.readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean).slice(-limit).join("\n");
}

async function main() {
  const ps = runDockerCompose(["ps", "-a"]);
  printCommandOutput(ps);
  if (ps.status !== 0) {
    process.exitCode = ps.status || 1;
    return;
  }

  const running = isServiceRunning(ps.stdout || "");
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

  if (!running) {
    console.log("Docker 服务状态: 未运行");
    console.log("提示: 如果端口被 native 服务占用，先执行 npm run codex:stop，再执行 npm run docker:start。");
  } else {
    console.log("Docker 服务状态: Up");
    const health = await fetchJson(`${baseUrl}/api/healthz`);
    if (health.body) {
      console.log(`服务健康: ${health.body.status || (health.ok ? "ok" : "degraded")}`);
      console.log(`事件文件大小: ${health.body.storage?.eventsFileSizeBytes ?? "unknown"} bytes`);
      console.log(`Sessions: ${health.body.sessions?.ok ? "正常" : "异常"}`);
      console.log(`Ignored skills: ${(health.body.monitor?.runtime?.ignoredSkills || []).join(", ") || "none"}`);
    } else {
      console.log(`服务健康: 无法读取 (${health.reason || health.statusCode || "unknown"})`);
    }
  }

  const stderrTail = readLastLogLines(path.join(ROOT_DIR, "logs", "dashboard.stderr.log"));
  if (stderrTail) {
    console.log("stderr 最近日志:");
    console.log(stderrTail);
  }

  if (!published) {
    console.log("端口提示: 未从 docker compose port 读取到有效发布端口，已显示 compose 配置中的默认本机地址。");
    console.log("如果容器未运行或端口被占用，请执行: npm run codex:stop && npm run docker:recreate");
  }
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
