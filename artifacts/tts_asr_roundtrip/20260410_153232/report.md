# TTS→ASR 十句回环测试报告

- 运行时间: `20260410_153232`
- 产物目录: `D:\ProjectPackage\MyLib\artifacts\tts_asr_roundtrip\20260410_153232`
- 主仓库: `D:\ProjectPackage\RagInt`
- 链路: `TTS=sapi` -> `ASR=sauc_ws`
- 本次后端地址: `http://127.0.0.1:64812`

## 环境与预检结果

- Python: `3.12.10`
- 依赖补齐动作: `installed:Flask-Sock>=0.7.0`
- app_settings.asrProviderType: `sauc_ws`
- saucWsUrl: `wss://openspeech.bytedance.com/api/v3/sauc/bigmodel`
- saucResourceId: `volc.bigasr.sauc.duration`
- saucAppKey 已配置: `True`
- saucAccessKey 已配置: `True`
- saucModelName: `bigmodel`
- saucSegmentDurationMs: `200`
- saucEnableNonstream: `False`
- SAUC WS registered: `True`
- flask_sock_available: `True`
- aiohttp_available: `True`
- simple_websocket_available: `True`
- receive_timeout_supported: `True`
- simple_websocket_version: ``
- flask_sock_version: ``
- 结论: `PASS`

## 10 句逐条对比表

| # | 原句 | normalize_question 后文本 | TTS 原始音频规格 | 标准化后音频规格 | ASR 原文 | ASR 归一化文本 | 原文精确匹配 | 归一化精确匹配 | Levenshtein 字符准确率 | 差异标签 | TTS 耗时(s) | ASR 最终返回耗时(s) | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 你好。 | 你好 | 22050Hz/1ch/16bit/1.6291s | 16000Hz/1ch/16bit/1.6291s | 换柴末。 | 换柴末 | False | False | 0.0 | insertion,substitution | 0.3624 | 2.6129 | ok |
| 2 | 请开始讲解下一站。 | 请开始讲解下一站 | 22050Hz/1ch/16bit/4.3978s | 16000Hz/1ch/16bit/4.3978s | 玄风拂浦乃老地，教捐欧元，库旧欧元。 | 玄风拂浦乃老地,教捐欧元,库旧欧元 | False | False | 0.0 | digit_mismatch,insertion,substitution | 0.339 | 6.9569 | ok |
| 3 | 今天的温度是二十三点五摄氏度。 | 今天的温度是二十三点五摄氏度 | 22050Hz/1ch/16bit/5.4475s | 16000Hz/1ch/16bit/5.4475s | 吸棉费娟，抚纤一帮汉眼娟零烟帮淡拼汉害墨。 | 吸棉费娟,抚纤一帮汉眼娟零烟帮淡拼汉害墨 | False | False | 0.0 | digit_mismatch,insertion,substitution | 0.3634 | 11.5071 | ok |
| 4 | 请把CPU、GPU和AI模型的区别简单说明一下。 | 请把cpu、gpu和ai模型的区别简单说明一下 | 22050Hz/1ch/16bit/7.8513s | 16000Hz/1ch/16bit/7.8513s | 旋风耳 CPU 莫丢 PU 瑕全哀轴易费翻溃、柔姆提团同村捐词欧元。 | 旋风耳 cpu 莫丢 pu 瑕全哀轴易费翻溃、柔姆提团同村捐词欧元 | False | False | 0.0 | digit_mismatch,english_token_mismatch,insertion,substitution | 0.3722 | 14.1718 | ok |
| 5 | 我想了解北京中轴线和上海外滩在城市文化展示上的不同。 | 我想了解北京中轴线和上海外滩在城市文化展示上的不同 | 22050Hz/1ch/16bit/9.3754s | 16000Hz/1ch/16bit/9.3754s | 席夹簪帮乌针，含娟将玩垮，拧娟从捣蟾刺华施种拧涌进针一线干烘沸敲阳刃欧元。 | 席夹簪帮乌针,含娟将玩垮,拧娟从捣蟾刺华施种拧涌进针一线干烘沸敲阳刃欧元 | False | False | 0.0 | digit_mismatch,proper_noun_mismatch,insertion,substitution | 2.5981 | 16.7575 | ok |
| 6 | 如果观众临时打断讲解并提出新的问题，系统应该先暂停当前播报，再继续处理新的语音输入。 | 如果观众临时打断讲解并提出新的问题,系统应该先暂停当前播报,再继续处理新的语音输入 | 22050Hz/1ch/16bit/13.7885s | 16000Hz/1ch/16bit/13.7884s | 如永拥脑被抽捐存录嘉敦和聪察迁堕赋，轰中废丹来垂饶任非昏，拜迁披违赚郭稳红及曹缩割宗驱户兹 no 机中废句扩宠位为欧元。 | 如永拥脑被抽捐存录嘉敦和聪察迁堕赋,轰中废丹来垂饶任非昏,拜迁披违赚郭稳红及曹缩割宗驱户兹 no 机中废句扩宠位为欧元 | False | False | 0.0 | english_token_mismatch,insertion,substitution | 0.4035 | 25.4603 | ok |
| 7 | 这套设备支持连续工作八小时，推荐电压为二百二十伏，异常情况下请在三分钟内完成断电检查。 | 这套设备支持连续工作八小时,推荐电压为二百二十伏,异常情况下请在三分钟内完成断电检查 | 22050Hz/1ch/16bit/14.4782s | 16000Hz/1ch/16bit/14.4782s | 骂罗聪拒鲁时，骂通化陈户为何足额认祖伦甸捐老茧拒劳题，横访奔汉书，宁告灿宗点教玄风湮，捐虽褐昏增呛月深遥。欧数归欧元没欧元。 | 骂罗聪拒鲁时,骂通化陈户为何足额认祖伦甸捐老茧拒劳题,横访奔汉书,宁告灿宗点教玄风湮,捐虽褐昏增呛月深遥。欧数归欧元没欧元 | False | False | 0.0 | digit_mismatch,insertion,substitution | 0.3924 | 23.6625 | ok |
| 8 | 展台左侧的白色样机是二零二四年发布的工程版，右侧黑色样机是面向量产验证的第二代原型机。 | 展台左侧的白色样机是二零二四年发布的工程版,右侧黑色样机是面向量产验证的第二代原型机 | 22050Hz/1ch/16bit/13.6336s | 16000Hz/1ch/16bit/13.6336s | 霸力卓臣，经费同株蹿叉链轰一帮月，一帮汉，色千村发宁密情沉检于任户冲经针魁罗峰满团溃疡帮必旋全情航劳西一师魁荣满墨。 | 霸力卓臣,经费同株蹿叉链轰一帮月,一帮汉,色千村发宁密情沉检于任户冲经针魁罗峰满团溃疡帮必旋全情航劳西一师魁荣满墨 | False | False | 0.0 | digit_mismatch,insertion,substitution | 2.6221 | 21.3902 | ok |
| 9 | 请记录一下，订单编号ABC12345，预计到货时间是四月二十五日下午三点半。 | 请记录一下,订单编号abc12345,预计到货时间是四月二十五日下午三点半 | 22050Hz/1ch/16bit/11.4896s | 16000Hz/1ch/16bit/11.4896s | 旋风千萌村娟任聪银克一幅 a b c 12345奔月聪浪露露向存一切类鬼邦汗眼邦渊娟来娟灵烟提欧元。 | 旋风千萌村娟任聪银克一幅 a b c 12345奔月聪浪露露向存一切类鬼邦汗眼邦渊娟来娟灵烟提欧元 | False | False | 0.0 | digit_mismatch,english_token_mismatch,insertion,substitution | 0.445 | 26.9281 | ok |
| 10 | 如果我们把语音合成的结果重新送回语音识别，理想情况下应该尽量保持原句含义、数字和专有名词不发生明显漂移。 | 如果我们把语音合成的结果重新送回语音识别,理想情况下应该尽量保持原句含义、数字和专有名词不发生明显漂移 | 22050Hz/1ch/16bit/17.7318s | 16000Hz/1ch/16bit/17.7318s | 如永拥席碟，华歌居扩充教席要情资，敦拥乐巢中捆活无悬事，悬蛙奔出哲，裸虫灿棕点教签号借其色，食札增仪，杨俊墨，鬼凯盈，语敏娟敦赤洋腔娟袄间梅，团聚书咒会欧元。 | 如永拥席碟,华歌居扩充教席要情资,敦拥乐巢中捆活无悬事,悬蛙奔出哲,裸虫灿棕点教签号借其色,食札增仪,杨俊墨,鬼凯盈,语敏娟敦赤洋腔娟袄间梅,团聚书咒会欧元 | False | False | 0.0 | digit_mismatch,insertion,substitution | 2.6414 | 33.2963 | ok |

## 总体统计

- 总样本数: `10`
- 成功样本数: `10`
- 失败样本数: `0`
- 原文精确匹配数: `0`
- 归一化精确匹配数: `0`
- 平均字符准确率: `0.0`

## 问题类型分布

- `digit_mismatch`: `8`
- `english_token_mismatch`: `3`
- `insertion`: `10`
- `proper_noun_mismatch`: `1`
- `substitution`: `10`

## 最差 3 条样本分析

- Case 1: 准确率 `0.0`，标签 `insertion,substitution`， 原句 `你好。`，ASR `换柴末。`。
- Case 2: 准确率 `0.0`，标签 `digit_mismatch,insertion,substitution`， 原句 `请开始讲解下一站。`，ASR `玄风拂浦乃老地，教捐欧元，库旧欧元。`。
- Case 3: 准确率 `0.0`，标签 `digit_mismatch,insertion,substitution`， 原句 `今天的温度是二十三点五摄氏度。`，ASR `吸棉费娟，抚纤一帮汉眼娟零烟帮淡拼汉害墨。`。
