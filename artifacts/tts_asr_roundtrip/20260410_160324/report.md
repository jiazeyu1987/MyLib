# TTS→ASR 十句回环测试报告

- 运行时间: `20260410_160324`
- 产物目录: `D:\ProjectPackage\MyLib\artifacts\tts_asr_roundtrip\20260410_160324`
- 主仓库: `D:\ProjectPackage\RagInt`
- 链路: `TTS=sapi` -> `ASR=voicekit_ws`

## 环境与预检结果

- Python: `3.12.10`
- 依赖补齐动作: `none`
- voicekit 路径: `/voicekit/ws/asr`
- dashscope_api_key 已配置: `False`
- dashscope_model: `paraformer-realtime-v2`
- dashscope_ws_url: ``
- tts_bailian_api_key 已配置: `False`
- asr_voicekit 可用: `False`
- dashscope SDK 可用: `True`
- 结论: `BLOCKED`
- 原因: `voicekit_backend_missing:install_built_asr_voicekit_wheel_first`

