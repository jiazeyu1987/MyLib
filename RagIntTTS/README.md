# RagIntTTS

这是从 `D:\ProjectPackage\RagInt` 提取出的当前语音合成前后端代码快照目录。

目录说明：

- `backend/`：后端 TTS API、service、provider、配置与对应测试
- `fronted/`：前端 TTS manager、音频播放工具、UI glue 与对应测试
- `manifest/`：提取清单与哈希信息
- `tools/verify_extraction.py`：将目标目录与源仓库做逐文件哈希校验

校验命令：

```powershell
python D:\ProjectPackage\MyLib\RagIntTTS\tools\verify_extraction.py --source-root D:\ProjectPackage\RagInt --dest-root D:\ProjectPackage\MyLib\RagIntTTS --manifest D:\ProjectPackage\MyLib\RagIntTTS\manifest\extraction-manifest.json
```

说明：

- 代码文件按原样复制，保留原仓库相对路径
- `manifest/extraction-manifest.json` 为源文件到目标文件的一一映射与 SHA256 清单
- 此目录目标是“精确提取 + 可校验”，不是直接可独立启动的完整应用
