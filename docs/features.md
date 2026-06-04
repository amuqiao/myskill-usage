# 新增功能记录

本文记录 Skill 使用看板已经完成的重要功能，便于后续维护、排查和继续演进。

## 当前版本功能

### Docker Compose 长期运行

- 新增 `Dockerfile` 和 `docker-compose.yml`。
- 默认通过 Docker Compose 运行服务，端口发布到 `127.0.0.1:3210`。
- 挂载宿主机 `~/.codex` 到容器 `/codex-home`，用于读取 Codex sessions 和写入持久化数据。
- 挂载项目 `./logs` 到容器 `/app/logs`，便于在项目目录直接查看运行日志。
- 提供 `docker:start`、`docker:stop`、`docker:restart`、`docker:status`、`docker:recreate`、`docker:logs`。

### 服务健康检查和诊断

- 新增 `/api/healthz`。
- 健康检查覆盖服务进程、事件文件、sessions 目录、文件监听、自动监控状态和日志写入状态。
- `docker:status` 输出访问地址、健康检查地址、统计接口、日志目录、健康状态和最近 stderr。
- `codex:doctor` 输出 native 运行目录、事件文件大小、sessions 状态、ignored skills 和最近错误日志。

### 自动采集准确性增强

- 自动采集默认读取 `CODEX_HOME/sessions/**/*.jsonl`。
- 默认只把高置信度的 `SKILL.md` 读取识别为真实 Skill 调用。
- 默认忽略 `skill-usage` 自身，避免维护看板时产生自引用调用记录。
- 排除常见维护行为，例如 git、docker、npm、apply_patch 和 README/Dockerfile/compose 等维护路径访问。
- 自动事件使用稳定 ID：`codex:${sessionId}:${turnId}:${skill}`。
- 自动事件 metadata 增加 `confidence`、`detectionReason`、`eventKey`、`evidencePath`。

### 数据治理工具

- `data:stats`：查看事件数量、skill 数、自动采集数、重复 ID、自引用误采集数。
- `data:clean-self`：只清理 `skill=skill-usage && source=codex-monitor` 的历史误采集。
- `data:dedupe`：按事件 `id` 去重。
- 修改事件文件前自动生成 `.bak-YYYYMMDD-HHmmss` 备份。

### Native 备用运行模式

- 保留 `codex-manager.js` 管理的 native 后台模式。
- native 模式用于不使用 Docker 的环境。
- README 已明确 Docker 和 native 不应同时占用 `127.0.0.1:3210`。

## 测试覆盖

- 采集规则测试覆盖真实 `SKILL.md` 调用、维护行为排除、非 `SKILL.md` 路径排除、稳定事件 ID。
- 数据工具测试覆盖 self-monitor 清理、按 ID 去重、备份生成和统计摘要。
- Docker Compose 配置可通过 `docker compose config` 校验。
