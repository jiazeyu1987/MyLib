# TTS→ASR 十句回环测试报告

- 运行时间: `20260410_193832`
- 产物目录: `D:\ProjectPackage\MyLib\artifacts\tts_asr_roundtrip\20260410_193832`
- 主仓库: `D:\ProjectPackage\RagInt`
- 链路: `TTS=current(modelscope)` -> `ASR=sauc_ws`
- 本次后端地址: `http://127.0.0.1:64172`

## 环境与预检结果

- Python: `3.12.10`
- 依赖补齐动作: `none`
- 请求的 TTS provider: `current`
- 实际发送的 TTS provider: `modelscope`
- 实际发送的 TTS voice: ``
- TTS speed(仅前端播放倍率): `1.0`
- TTS fetch concurrency(前端预取): `4`
- app_settings.ttsMode: `modelscope`
- app_settings.modelscopeVoice: ``
- app_settings.ttsSpeed: `1.0`
- app_settings.ttsFetchConcurrency: `4`
- app_settings.asrProviderType: `sauc_ws`
- asrMinRecordMs: `900`
- asrStopGraceMs: `480`
- asrFinalWaitMs: `1500`
- asrFinalTimeoutStrategy: `keep_partial`
- saucWsUrl: `wss://openspeech.bytedance.com/api/v3/sauc/bigmodel`
- saucResourceId: `volc.bigasr.sauc.duration`
- saucAppKey 已配置: `True`
- saucAccessKey 已配置: `True`
- saucModelName: `bigmodel`
- saucSegmentDurationMs: `200`
- saucChunkMs(frontend real-time): `200`
- saucEnableNonstream: `False`
- tts.bailian.api_key 已配置: `True`
- tts.bailian.voice: `longxiaochun`
- tts.bailian.model: `cosyvoice-v3-plus`
- tts.bailian.speech_rate: `1.0`
- edge_tts 可用: `False`
- dashscope SDK 可用(TTS): `True`
- SAUC WS registered: `True`
- flask_debug: `False`
- flask_sock_available: `True`
- aiohttp_available: `True`
- simple_websocket_available: `True`
- receive_timeout_supported: `True`
- simple_websocket_version: ``
- flask_sock_version: ``
- backend.log 存在: `True`
- 观测到的实际 TTS provider 分布: `{"modelscope(mapped_to=bailian)": 10}`
- 观测到的 fallback provider 分布: `{}`
- TTS 异常/退化事件分布: `{"tts_stream_exception": 10}`
- 结论: `PASS`

## 10 句逐条对比表

| # | 原句 | normalize_question 后文本 | TTS 原始音频规格 | 标准化后音频规格 | ASR 原文 | ASR 归一化文本 | 原文精确匹配 | 归一化精确匹配 | Levenshtein 字符准确率 | 差异标签 | TTS 耗时(s) | ASR 最终返回耗时(s) | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 你好。 | 你好 | - | - |  |  | False | False | 0.0 | empty_asr | None | None | failed:Remote end closed connection without response |
| 2 | 请开始讲解下一站。 | 请开始讲解下一站 | - | - |  |  | False | False | 0.0 | empty_asr | None | None | failed:Remote end closed connection without response |
| 3 | 今天的温度是二十三点五摄氏度。 | 今天的温度是二十三点五摄氏度 | - | - |  |  | False | False | 0.0 | empty_asr | None | None | failed:Remote end closed connection without response |
| 4 | 请把CPU、GPU和AI模型的区别简单说明一下。 | 请把cpu、gpu和ai模型的区别简单说明一下 | - | - |  |  | False | False | 0.0 | empty_asr | None | None | failed:Remote end closed connection without response |
| 5 | 我想了解北京中轴线和上海外滩在城市文化展示上的不同。 | 我想了解北京中轴线和上海外滩在城市文化展示上的不同 | - | - |  |  | False | False | 0.0 | empty_asr | None | None | failed:Remote end closed connection without response |
| 6 | 如果观众临时打断讲解并提出新的问题，系统应该先暂停当前播报，再继续处理新的语音输入。 | 如果观众临时打断讲解并提出新的问题,系统应该先暂停当前播报,再继续处理新的语音输入 | - | - |  |  | False | False | 0.0 | empty_asr | None | None | failed:Remote end closed connection without response |
| 7 | 这套设备支持连续工作八小时，推荐电压为二百二十伏，异常情况下请在三分钟内完成断电检查。 | 这套设备支持连续工作八小时,推荐电压为二百二十伏,异常情况下请在三分钟内完成断电检查 | - | - |  |  | False | False | 0.0 | empty_asr | None | None | failed:Remote end closed connection without response |
| 8 | 展台左侧的白色样机是二零二四年发布的工程版，右侧黑色样机是面向量产验证的第二代原型机。 | 展台左侧的白色样机是二零二四年发布的工程版,右侧黑色样机是面向量产验证的第二代原型机 | - | - |  |  | False | False | 0.0 | empty_asr | None | None | failed:Remote end closed connection without response |
| 9 | 请记录一下，订单编号ABC12345，预计到货时间是四月二十五日下午三点半。 | 请记录一下,订单编号abc12345,预计到货时间是四月二十五日下午三点半 | - | - |  |  | False | False | 0.0 | empty_asr | None | None | failed:Remote end closed connection without response |
| 10 | 如果我们把语音合成的结果重新送回语音识别，理想情况下应该尽量保持原句含义、数字和专有名词不发生明显漂移。 | 如果我们把语音合成的结果重新送回语音识别,理想情况下应该尽量保持原句含义、数字和专有名词不发生明显漂移 | - | - |  |  | False | False | 0.0 | empty_asr | None | None | failed:Remote end closed connection without response |

## 总体统计

- 总样本数: `10`
- 成功样本数: `0`
- 失败样本数: `10`
- 原文精确匹配数: `0`
- 归一化精确匹配数: `0`
- 平均字符准确率: `0.0`

## 问题类型分布

- `empty_asr`: `10`

## 最差 3 条样本分析

- Case 1: 准确率 `0.0`，标签 `empty_asr`， 原句 `你好。`，ASR `<empty>`。
- Case 2: 准确率 `0.0`，标签 `empty_asr`， 原句 `请开始讲解下一站。`，ASR `<empty>`。
- Case 3: 准确率 `0.0`，标签 `empty_asr`， 原句 `今天的温度是二十三点五摄氏度。`，ASR `<empty>`。
