# Skill 使用看板

一个本地实时看板，用于从 Codex 会话日志中采集真实 Skill 调用记录，并展示调用次数、耗时、成功率、趋势和运行状态。

本文面向日常使用和维护。默认只推荐使用 Docker Compose 长期运行；`codex:*` native 模式仅作为备用方案，不应和 Docker 同时运行。

## 日常速查表

日常只看这一组命令即可：

| 场景 | 命令 |
|----------|----------|
| 打开看板 | `http://127.0.0.1:3210` |
| 启动 / 更新后重建 | `npm run docker:recreate` |
| 查看状态和 URL | `npm run docker:status` |
| 查看实时日志 | `npm run docker:logs` |
| 重启容器 | `npm run docker:restart` |
| 停止容器 | `npm run docker:stop` |
| 清理容器和默认网络 | `npm run docker:down` |
| 查看数据统计 | `npm run data:stats` |
| 清理历史自引用误采集 | `npm run data:clean-self` |
| 按事件 ID 去重 | `npm run data:dedupe` |

常用日志位置：

```text
logs/dashboard.stdout.log
logs/dashboard.stderr.log
CODEX_HOME/data/skill-usage/skill-events.jsonl
```

不要在日常维护里混用 `docker:*` 和 `codex:*`。如果已经使用 Docker，`codex:*` 只用于停止旧 native 服务：

```bash
npm run codex:stop
```

## 运行模式

| 模式 | 适用场景 | 入口 |
|----------|----------|----------|
| Docker Compose | 默认模式；长期后台运行、自恢复、挂载项目日志目录 | `npm run docker:recreate` |
| native codex-manager | 备用模式；不使用 Docker 时才启用 | `npm run codex:start` |
| 前台开发 | 临时开发和调试 server | `npm start` |

注意：Docker Compose 和 native 模式都会默认使用 `127.0.0.1:3210`，不要同时运行。

## 维护文档

| 文档 | 说明 |
|----------|----------|
| [新增功能记录](docs/features.md) | 已完成的重要功能、行为变化和测试覆盖 |
| [待优化清单](docs/backlog.md) | 后续优化项，按采集准确性、稳定性、数据治理和 UI 分组 |

## Docker Compose 维护流程

### 启动或更新服务

更新代码或首次切换到 Docker 模式时，先停止可能残留的 native 服务，避免端口冲突：

```bash
npm run codex:stop
npm run docker:recreate
```

`docker:recreate` 等价于：

```bash
docker compose down
docker compose up -d --build --force-recreate
```

只重启已经创建好的容器，不重建镜像：

```bash
npm run docker:restart
```

### 检查服务状态

```bash
npm run docker:status
```

正常输出应包含：

```text
Docker 服务状态: Up
服务健康: ok
Sessions: 正常
Ignored skills: skill-usage
127.0.0.1:3210->3210/tcp
```

也可以直接检查健康接口：

```bash
curl -s http://127.0.0.1:3210/api/healthz
```

### 查看日志

实时容器日志：

```bash
npm run docker:logs
```

项目挂载日志：

```bash
tail -n 80 logs/dashboard.stderr.log
tail -n 80 logs/dashboard.stdout.log
```

### 端口冲突处理

如果启动时报错 `bind: address already in use`，先查看占用者：

```bash
lsof -nP -iTCP:3210 -sTCP:LISTEN
```

如果占用者是 native `node` 服务：

```bash
npm run codex:stop
npm run docker:recreate
```

如果需要保留 native 服务，则修改 Compose 端口映射后再重建容器。

### 挂载和环境变量

默认挂载：

```text
~/.codex  -> /codex-home
./logs    -> /app/logs
```

容器内关键环境变量：

```text
HOST=0.0.0.0
PORT=3210
CODEX_HOME=/codex-home
ENABLE_CODEX_MONITOR=1
CODEX_MONITOR_IGNORED_SKILLS=skill-usage
LOG_DIR=/app/logs
```

说明：

- Compose 只发布到 `127.0.0.1:3210`。
- `./logs` 下的运行日志不提交到 git。
- Linux 下如遇挂载目录权限问题，可设置 `SKILL_USAGE_UID` / `SKILL_USAGE_GID` 后重建。

## Native 模式

native 模式是备用运行方式。只有在不使用 Docker 时才需要启用它。

native 模式通过 `scripts/codex-manager.js` 托管后台 Node 进程，并把运行数据写入 `CODEX_HOME/data/skill-usage`。

```bash
npm run codex:start
npm run codex:status
npm run codex:restart
npm run codex:stop
npm run codex:doctor
```

Windows 脚本：

```bat
scripts\start-codex-monitor.cmd
scripts\status-codex-monitor.cmd
scripts\restart-codex-monitor.cmd
scripts\stop-codex-monitor.cmd
```

Ubuntu / Linux 脚本：

```bash
chmod +x scripts/start-codex-monitor.sh scripts/status-codex-monitor.sh scripts/restart-codex-monitor.sh scripts/stop-codex-monitor.sh
./scripts/start-codex-monitor.sh
```

native 运行时目录：

```text
CODEX_HOME/skills/skill-usage
CODEX_HOME/data/skill-usage
CODEX_HOME/sessions
```

`install` / `install-and-start` 不会清空历史事件与日志。

## 采集规则

自动监控读取：

```text
CODEX_HOME/sessions/**/*.jsonl
```

采集逻辑：

- 解析 Codex session 中的 function call 记录。
- 默认只把高置信度的 `SKILL.md` 读取识别为真实 Skill 调用。
- 默认忽略 `skill-usage` 自身，避免维护看板时产生自引用调用记录。
- 按 `session + turn + skill` 聚合成一次调用。
- 自动事件使用稳定 ID：`codex:${sessionId}:${turnId}:${skill}`。
- 数据写入 `CODEX_HOME/data/skill-usage/skill-events.jsonl`。

采集行为是本地文件读取、聚合和 JSONL 写入，不调用模型，不额外消耗 token。

## 数据治理

查看事件统计：

```bash
npm run data:stats
```

清理历史自引用误采集：

```bash
npm run data:clean-self
```

按事件 `id` 去重：

```bash
npm run data:dedupe
```

说明：

- `data:clean-self` 只删除 `skill=skill-usage && source=codex-monitor`。
- `data:clean-self` 和 `data:dedupe` 写入前会自动生成 `.bak-YYYYMMDD-HHmmss` 备份。
- 数据工具只处理 `CODEX_HOME/data/skill-usage/skill-events.jsonl`。

## API

| 接口 | 方法 | 说明 |
|----------|--------|-------------|
| `/api/healthz` | GET | 服务、数据文件、事件监听和监控线程健康状态 |
| `/api/stats` | GET | 聚合统计快照 |
| `/api/events` | POST | 写入一条或多条事件 |
| `/api/stream` | GET | SSE 实时更新流 |
| `/api/demo/seed` | POST | 注入演示数据 |

### 事件格式

```json
{
  "skill": "frontend-design",
  "status": "success",
  "startedAt": "2026-04-01T08:20:00.000Z",
  "endedAt": "2026-04-01T08:20:05.600Z",
  "durationMs": 5600,
  "source": "chat",
  "sessionId": "session-42",
  "model": "gpt-5.4",
  "trigger": "manual",
  "details": "completed end-to-end",
  "metadata": {}
}
```

写入示例：

```bash
curl -X POST http://127.0.0.1:3210/api/events \
  -H 'Content-Type: application/json' \
  -d '{"skill":"pdf","status":"success","durationMs":3400}'
```

## 配置项

| 变量 | 默认值 | 说明 |
|----------|---------|-------------|
| `PORT` | `3210` | 服务端口 |
| `HOST` | `127.0.0.1` | 绑定地址；Docker 内为 `0.0.0.0` |
| `ENABLE_CODEX_MONITOR` | `0` | 设为 `1` 时开启 Codex 自动监控 |
| `CODEX_HOME` | `~/.codex` | Codex 主目录 |
| `CODEX_MONITOR_IGNORED_SKILLS` | `skill-usage` | 自动监控忽略的 skill，多个用逗号分隔 |
| `CODEX_MONITOR_POLL_MS` | `1500` | sessions 轮询间隔 |
| `CODEX_MONITOR_IDLE_MS` | `12000` | 一次调用空闲多久后落盘 |
| `CODEX_MONITOR_STALE_MS` | `120000` | healthz 判定自动监控轮询过期的阈值 |
| `LOG_DIR` | 空 | 设置后将 stdout/stderr 同步写入该目录 |

## 项目结构

```text
skill-usage/
├── server.js                 # Node HTTP 服务
├── lib/snapshot.js           # 聚合统计逻辑
├── public/                   # 前端页面和静态资源
├── scripts/
│   ├── codex-log-monitor.js  # Codex sessions 自动采集
│   ├── codex-manager.js      # native 后台托管
│   ├── data-tools.js         # 数据统计、清理、去重
│   └── docker-status.js      # Docker 状态和健康检查输出
├── Dockerfile
├── docker-compose.yml
└── logs/                     # Docker 模式挂载日志目录
```

运行时持久化数据：

```text
CODEX_HOME/data/skill-usage/
├── skill-events.jsonl
├── dashboard.stdout.log
└── dashboard.stderr.log
```
