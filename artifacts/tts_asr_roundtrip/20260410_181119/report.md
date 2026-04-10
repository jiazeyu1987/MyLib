# TTS→ASR 十句回环测试报告

- 运行时间: `20260410_181119`
- 产物目录: `D:\ProjectPackage\MyLib\artifacts\tts_asr_roundtrip\20260410_181119`
- 主仓库: `D:\ProjectPackage\RagInt`
- 链路: `TTS=current(modelscope)` -> `ASR=sauc_ws`
- 本次后端地址: `http://127.0.0.1:63147`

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
- tts.bailian.api_key 已配置: `False`
- tts.bailian.voice: ``
- tts.bailian.model: ``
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
- 观测到的实际 TTS provider 分布: `{"sapi": 10}`
- 观测到的 fallback provider 分布: `{"sapi": 10}`
- TTS 异常/退化事件分布: `{"edge_fallback_failed": 10, "modelscope_unavailable": 10}`
- 结论: `PASS`

## 10 句逐条对比表

| # | 原句 | normalize_question 后文本 | TTS 原始音频规格 | 标准化后音频规格 | ASR 原文 | ASR 归一化文本 | 原文精确匹配 | 归一化精确匹配 | Levenshtein 字符准确率 | 差异标签 | TTS 耗时(s) | ASR 最终返回耗时(s) | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 你好。 | 你好 | 22050Hz/1ch/16bit/1.6291s | 16000Hz/1ch/16bit/1.6291s | 换柴末。 | 换柴末 | False | False | 0.0 | insertion,substitution | 0.4405 | 2.4176 | ok |
| 2 | 请开始讲解下一站。 | 请开始讲解下一站 | 22050Hz/1ch/16bit/4.3978s | 16000Hz/1ch/16bit/4.3978s | 玄风拂浦乃老地，教捐欧元，库旧欧元。 | 玄风拂浦乃老地,教捐欧元,库旧欧元 | False | False | 0.0 | digit_mismatch,insertion,substitution | 0.342 | 5.0384 | ok |
| 3 | 今天的温度是二十三点五摄氏度。 | 今天的温度是二十三点五摄氏度 | 22050Hz/1ch/16bit/5.4475s | 16000Hz/1ch/16bit/5.4475s | 吸棉费娟，抚纤一帮汉眼娟零烟帮淡拼汉害墨。 | 吸棉费娟,抚纤一帮汉眼娟零烟帮淡拼汉害墨 | False | False | 0.0 | digit_mismatch,insertion,substitution | 0.3851 | 6.2469 | ok |
| 4 | 请把CPU、GPU和AI模型的区别简单说明一下。 | 请把cpu、gpu和ai模型的区别简单说明一下 | 22050Hz/1ch/16bit/7.8513s | 16000Hz/1ch/16bit/7.8513s | 旋风耳 CPU 莫丢 PU 瑕全哀轴易费翻溃、柔姆提团同村捐词欧元。 | 旋风耳 cpu 莫丢 pu 瑕全哀轴易费翻溃、柔姆提团同村捐词欧元 | False | False | 0.0 | digit_mismatch,english_token_mismatch,insertion,substitution | 0.3654 | 8.6498 | ok |
| 5 | 我想了解北京中轴线和上海外滩在城市文化展示上的不同。 | 我想了解北京中轴线和上海外滩在城市文化展示上的不同 | 22050Hz/1ch/16bit/9.3754s | 16000Hz/1ch/16bit/9.3754s | 席夹簪帮屋针含娟将玩垮拧娟从捣蟾刺华施种拧涌进针意线干烘沸敲洋任欧元。 | 席夹簪帮屋针含娟将玩垮拧娟从捣蟾刺华施种拧涌进针意线干烘沸敲洋任欧元 | False | False | 0.0 | proper_noun_mismatch,insertion,substitution | 0.3639 | 10.0743 | ok |
| 6 | 如果观众临时打断讲解并提出新的问题，系统应该先暂停当前播报，再继续处理新的语音输入。 | 如果观众临时打断讲解并提出新的问题,系统应该先暂停当前播报,再继续处理新的语音输入 | 22050Hz/1ch/16bit/13.7885s | 16000Hz/1ch/16bit/13.7884s | 如永拥脑被抽捐存录嘉敦和聪察迁堕赋，轰中废丹来垂饶任非昏，拜迁披违赚郭稳红及曹缩割宗驱户兹 no 机中废句扩宠位为欧元。 | 如永拥脑被抽捐存录嘉敦和聪察迁堕赋,轰中废丹来垂饶任非昏,拜迁披违赚郭稳红及曹缩割宗驱户兹 no 机中废句扩宠位为欧元 | False | False | 0.0 | english_token_mismatch,insertion,substitution | 0.4119 | 14.561 | ok |
| 7 | 这套设备支持连续工作八小时，推荐电压为二百二十伏，异常情况下请在三分钟内完成断电检查。 | 这套设备支持连续工作八小时,推荐电压为二百二十伏,异常情况下请在三分钟内完成断电检查 | 22050Hz/1ch/16bit/14.4782s | 16000Hz/1ch/16bit/14.4782s | 曼罗聪，巨鲁什、曼通化、陈户维和足额认祖轮甸捐老茧巨劳题，横访奔汉书，宁告灿宗点教玄风湓鹤昏增呛月深遥欧树归欧元墨欧元。 | 曼罗聪,巨鲁什、曼通化、陈户维和足额认祖轮甸捐老茧巨劳题,横访奔汉书,宁告灿宗点教玄风湓鹤昏增呛月深遥欧树归欧元墨欧元 | False | False | 0.0 | digit_mismatch,insertion,substitution | 0.4314 | 15.3016 | ok |
| 8 | 展台左侧的白色样机是二零二四年发布的工程版，右侧黑色样机是面向量产验证的第二代原型机。 | 展台左侧的白色样机是二零二四年发布的工程版,右侧黑色样机是面向量产验证的第二代原型机 | 22050Hz/1ch/16bit/13.6336s | 16000Hz/1ch/16bit/13.6336s | 霸力卓臣经费同株蹿叉链轰一帮乐一帮汉色千村发宁密情沉检于任互冲经针葵罗峰满团溃疡帮必旋全情航劳西一师，葵荣满没。 | 霸力卓臣经费同株蹿叉链轰一帮乐一帮汉色千村发宁密情沉检于任互冲经针葵罗峰满团溃疡帮必旋全情航劳西一师,葵荣满没 | False | False | 0.0 | digit_mismatch,insertion,substitution | 0.3968 | 14.4893 | ok |
| 9 | 请记录一下，订单编号ABC12345，预计到货时间是四月二十五日下午三点半。 | 请记录一下,订单编号abc12345,预计到货时间是四月二十五日下午三点半 | 22050Hz/1ch/16bit/11.4896s | 16000Hz/1ch/16bit/11.4896s | 旋风千萌村娟任聪，银克一福 a b c 12345奔月聪浪录像存一切类鬼邦汗眼邦渊娟来娟灵烟提欧元。 | 旋风千萌村娟任聪,银克一福 a b c 12345奔月聪浪录像存一切类鬼邦汗眼邦渊娟来娟灵烟提欧元 | False | False | 0.0 | digit_mismatch,english_token_mismatch,insertion,substitution | 0.3801 | 12.2836 | ok |
| 10 | 如果我们把语音合成的结果重新送回语音识别，理想情况下应该尽量保持原句含义、数字和专有名词不发生明显漂移。 | 如果我们把语音合成的结果重新送回语音识别,理想情况下应该尽量保持原句含义、数字和专有名词不发生明显漂移 | 22050Hz/1ch/16bit/17.7318s | 16000Hz/1ch/16bit/17.7318s | 如永拥席碟，华歌居扩充教席要情资，敦拥乐巢中捆活无悬事，悬蛙奔出哲，裸虫灿棕点教签号借其色，食札增仪，杨俊墨，鬼凯盈，语敏娟敦赤洋腔娟袄间梅，团聚书昼会欧元。 | 如永拥席碟,华歌居扩充教席要情资,敦拥乐巢中捆活无悬事,悬蛙奔出哲,裸虫灿棕点教签号借其色,食札增仪,杨俊墨,鬼凯盈,语敏娟敦赤洋腔娟袄间梅,团聚书昼会欧元 | False | False | 0.0 | digit_mismatch,insertion,substitution | 0.4297 | 18.5037 | ok |

## 总体统计

- 总样本数: `10`
- 成功样本数: `10`
- 失败样本数: `0`
- 原文精确匹配数: `0`
- 归一化精确匹配数: `0`
- 平均字符准确率: `0.0`

## 问题类型分布

- `digit_mismatch`: `7`
- `english_token_mismatch`: `3`
- `insertion`: `10`
- `proper_noun_mismatch`: `1`
- `substitution`: `10`

## 最差 3 条样本分析

- Case 1: 准确率 `0.0`，标签 `insertion,substitution`， 原句 `你好。`，ASR `换柴末。`。
- Case 2: 准确率 `0.0`，标签 `digit_mismatch,insertion,substitution`， 原句 `请开始讲解下一站。`，ASR `玄风拂浦乃老地，教捐欧元，库旧欧元。`。
- Case 3: 准确率 `0.0`，标签 `digit_mismatch,insertion,substitution`， 原句 `今天的温度是二十三点五摄氏度。`，ASR `吸棉费娟，抚纤一帮汉眼娟零烟帮淡拼汉害墨。`。
