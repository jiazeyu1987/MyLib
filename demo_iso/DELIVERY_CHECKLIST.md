# 交付清单（LAN 产品版）

- [ ] 生成 `config.json`（可使用 `.\bin\setup.ps1`）
- [ ] 设置 `DEMO_ISO_SESSION_SECRET` 或 `config.json` 的 `sessionSecret`
- [ ] 设置管理员初始密码（`DEMO_ISO_BOOTSTRAP_ADMIN_PASSWORD`）
- [ ] 清理 `users.json` 中的明文 `password` 字段
- [ ] 校验 `config.json` 中的 `tenantsFile` 路径
- [ ] 运行 `powershell -ExecutionPolicy Bypass -File .\bin\doctor.ps1 -Port 8081`
- [ ] 运行自动化测试：`cd demo_iso\server` 后执行 `npm test`
- [ ] 启动服务并完成登录验证
- [ ] DocGen 生成 docx/pdf 输出验证（模板 + 字段 + 产品数据模型）
- [ ] DocGen AI 草稿生成验证（mock 或已配置本地 LLM）
- [ ] 导出“交付清单”（delivery-manifest）并确认哈希可追溯
- [ ] 执行一次“立即备份”并确认备份文件可下载
- [ ] 导出“运维交接包”并交付给运维/质量
- [ ] 导出“服务器审计包”并归档
- [ ] 附上 `RUNBOOK.md` 作为运维手册
