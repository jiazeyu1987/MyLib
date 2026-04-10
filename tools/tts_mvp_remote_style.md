# TTS MVP (Match 172.30.30.58)

## 1) Install dependency

```powershell
python -m pip install edge-tts
```

## 2) Set environment variables

```powershell
$env:BAILIAN_API_KEY = "<your_dashscope_api_key>"
$env:TTS_PROVIDER = "modelscope"
$env:BAILIAN_TTS_VOICE = "longxiaochun"
$env:BAILIAN_TTS_MODEL = "cosyvoice-v1"
$env:BAILIAN_TTS_SPEECH_RATE = "1.0"
$env:TTS_RESPONSE_MIMETYPE = "audio/wav"
$env:TTS_ENABLE_EDGE_FALLBACK = "1"
$env:TTS_ENABLE_SAPI_FALLBACK = "1"
$env:EDGE_TTS_VOICE = "zh-CN-XiaoxiaoNeural"
$env:EDGE_TTS_OUTPUT_FORMAT = "riff-16khz-16bit-mono-pcm"
```

## 3) Start service

```powershell
python D:\ProjectPackage\MyLib\tools\tts_mvp_remote_style.py --host 0.0.0.0 --port 8012
```

## 4) HTTP call

```powershell
Invoke-WebRequest `
  -Method Post `
  -Uri "http://127.0.0.1:8012/api/text_to_speech_stream" `
  -ContentType "application/json" `
  -Body '{"text":"今天上午天气很好呀","tts_provider":"modelscope","request_id":"demo-1","client_id":"mvp-client"}' `
  -OutFile "D:\ProjectPackage\MyLib\artifacts\demo_tts_audio.bin" `
  -PassThru
```

### Response headers

- `X-TTS-Provider-Used`: `dashscope` / `edge` / `sapi`
- `X-Request-ID`: request id

## Route (same as 172)

- Primary: `modelscope` (mapped to Bailian/DashScope)
- Cloud model default: `cosyvoice-v1`
- Voice default: `longxiaochun`
- Recoverable cloud errors fallback chain: `edge -> sapi`
- If you force cloud-only, set:
  - `TTS_ENABLE_EDGE_FALLBACK=0`
  - `TTS_ENABLE_SAPI_FALLBACK=0`

## 5) Health check

```powershell
Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:8012/health" | Select-Object -ExpandProperty Content
```
