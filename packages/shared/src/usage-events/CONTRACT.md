# Usage Events

逐条 `model_usage` 完成事件的协议形状，供 Host 用量上报器从 CLI 增量拉取。
聚合展示仍由 `usage-stats` 负责；本模块只描述单条事件与分页结果。

不变量：

- 事件只包含计数与模型标识，不含 prompt、回复、文件或工具参数。
- 游标为 `(sinceMs, sinceId)` 复合键：按 `coalesce(completed_at, started_at)` 升序，同毫秒按 `id` 升序。
- 只返回 `status <> 'running'` 的行；`nextSinceMs/nextSinceId` 在空页时保持入参水位。
