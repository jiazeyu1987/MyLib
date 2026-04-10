# Verification

Validation date: 2026-04-07

## 1. Copy Accuracy

- Method: SHA-256 compare each file under `D:\ProjectPackage\MyLib\RagIntASR` with the source file at the same relative path under `D:\ProjectPackage\RagInt`.
- Result: `46` files checked, `0` mismatches.

Hash summary:

```json
{"copied":46,"mismatches":0}
```

## 2. Frontend Tests

Run directory: `D:\ProjectPackage\RagInt\fronted`

Command:

```powershell
$env:CI='true'; npm test -- --watchAll=false --runInBand src/api/backendClient.test.js src/config/asrFilter.test.js src/hooks/useRecorderWorkflow.test.js src/managers/SaucWsRecorderManager.test.js src/managers/VoiceKitWsRecorderManager.test.js src/voice/AsrPostProcessPipeline.test.js src/voice/AsrRecognitionSession.test.js src/voice/AsrTranscriptAssembler.test.js src/voice/PressToTalkAsrModule.test.js src/voice/providers/createPressToTalkProvider.test.js src/voice/providers/VoiceKitPressToTalkProvider.test.js
```

Result:

- `11` test suites passed
- `37` tests passed
- `0` failures

## 3. Backend Tests

Run directory: `D:\ProjectPackage\RagInt`

Command:

```powershell
$env:PYTHONPATH='D:\ProjectPackage\RagInt'; python -m pytest -q backend/tests/test_speech_api_blueprint_unit.py backend/tests/test_speech_api_routes_unit.py backend/tests/test_sauc_proxy_unit.py
```

Result:

- `14` tests passed
- `0` failures
- `1` Flask `__version__` deprecation warning, no impact on extract accuracy

## 4. Conclusion

- Extracted files match the source repo content.
- The ASR-related frontend and backend behavior covered by the targeted tests is validated.
