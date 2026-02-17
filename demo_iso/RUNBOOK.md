# LAN 产品版运维手册

**启动/停止**
- 前台启动：`cd demo_iso\server` 后执行 `npm start`
- 后台启动：`powershell -ExecutionPolicy Bypass -File .\bin\run.ps1 -Port 8081`
- 停止后台：`powershell -ExecutionPolicy Bypass -File .\bin\stop.ps1`

**初始化配置**
- 生成 `config.json`：`powershell -ExecutionPolicy Bypass -File .\bin\setup.ps1`
- 设置强 `sessionSecret`（由 setup 生成或手动设置）

**账号与权限**
- 设置初始管理员密码：`$env:DEMO_ISO_BOOTSTRAP_ADMIN_PASSWORD="YOUR_PASSWORD"` 后启动服务
- 修改密码：`node .\bin\set-password.js admin "NEW_PASSWORD"`
- 新增用户：`node .\bin\add-user.js alice "YOUR_PASSWORD" ra_manager,qa_manager "*"`
- 禁用用户：`node .\bin\disable-user.js alice`

**备份与恢复**
- 手动备份：`powershell -ExecutionPolicy Bypass -File .\bin\backup.ps1`
- 自动备份：在 `config.json` 中设置 `autoBackupEnabled/autoBackupIntervalMinutes/autoBackupMaxFiles`
- 恢复备份：`powershell -ExecutionPolicy Bypass -File .\bin\restore.ps1 -ZipPath .\backups\demo_iso-server-backup_YYYYMMDD_HHMMSS.zip -Force`

**升级流程**
- 停止服务并进行一次备份
- 用新版本替换 `demo_iso` 目录
- 恢复 `demo_iso\server\config.json` 与 `demo_iso\server\users.json`
- 如需保留历史数据，恢复 `demo_iso\server\storage\*`
- 启动服务并执行 `powershell -ExecutionPolicy Bypass -File .\bin\doctor.ps1 -Port 8081`

**审计与交接**
- 服务器审计导出：页面“导出服务器审计包”或 `GET /api/export/server-audit/<tenantId>`
- 全局审计导出：`GET /api/export/server-audit/global`
- 运维交接包：页面“导出运维交接包”或 `GET /api/export/ops-handoff`
- 本地审计导出：页面“导出审计日志”

**自动化测试**
- 运行测试：`cd demo_iso\server` 后执行 `npm test`

**DocGen 输出**
- docx/pdf 渲染在服务器端完成，需先执行 `npm install` 安装依赖（`docx`/`pdfkit`）
- AI 草稿生成可通过 `config.json` 的 `llm` 配置接入本地模型（默认 mock）
- docx/pdf 参考文档解析由服务器内存完成（不落盘，需 `mammoth`/`pdf-parse`）

**安全建议**
- 必须设置强 `sessionSecret`（`DEMO_ISO_SESSION_SECRET` 或 `config.json`）
- 禁止在 `users.json` 中保留明文 `password` 字段
- 限制 `allowOrigins` 到可信域名
