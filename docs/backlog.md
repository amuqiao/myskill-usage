# 待优化清单

本文维护 Skill 使用看板的后续优化项。优先级以采集准确性和服务稳定性为主，UI 增强靠后。

## P0：采集准确性

- 建立更多 Codex session fixture，覆盖真实调用、维护 skill、读取文档、重复扫描、异常 JSONL 等场景。
- 将采集证据从“读取 `SKILL.md`”扩展为更完整的真实调用判定，但保持高精度优先。
- 为低置信度命中增加调试日志，不默认写入事件文件。
- 增加 `data:inspect`，按 session / turn 查看某条自动采集事件的证据来源。

## P0：服务稳定性

- `docker:status` 增加端口占用者提示，直接显示 `lsof` 结果摘要。
- `codex:doctor` 检测 Docker 容器是否正在运行，避免 native / Docker 状态混淆。
- 增加日志轮转，避免 `logs/dashboard.stdout.log` 和 `logs/dashboard.stderr.log` 长期增长。
- 增加事件文件大小阈值提示，超过阈值后建议归档或 compact。

## P1：数据治理

- 增加 `data:backfill --dry-run/--write`，用于服务停机后从 Codex sessions 回补真实 Skill 调用记录；默认先 dry-run，写入时按稳定事件 ID 去重并生成备份。
- 增加按月份归档事件文件，例如 `skill-events-2026-06.jsonl`。
- 增加 `data:compact`，输出去重后的紧凑 JSONL，并保留备份。
- 增加 `data:export`，导出 CSV 或聚合 JSON 供外部分析。
- 增加数据修复 dry-run 模式，先预览影响范围再写入。

## P1：看板功能

- 首页增加 source / model / status 过滤器。
- 趋势页增加 skill 搜索和错误事件筛选。
- 监控页展示 Docker / native 当前运行模式。
- 监控页展示 ignored skills、ignored lines、sessions 文件数量和事件文件大小。

## P2：运维体验

- README 增加“故障排查索引”，按端口冲突、Docker 未启动、sessions 缺失、数据文件不可写分类。
- 增加 `npm run doctor` 作为统一诊断入口，自动判断 Docker 或 native 模式。
- 增加 `.env.example`，集中说明可配置端口、UID/GID、忽略 skill、日志目录。

## 暂不计划

- 不引入数据库，继续使用 JSONL。
- 不引入 AI 自动总结或模型调用，避免后台采集产生额外 token 成本。
- 不默认开放局域网访问，继续绑定 `127.0.0.1`。
