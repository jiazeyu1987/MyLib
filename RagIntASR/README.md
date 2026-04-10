# RagIntASR

ASR-related frontend and backend source extracted from `D:\ProjectPackage\RagInt`.

## Layout

- `fronted/`: frontend ASR source, tests, `package.json`, and the `voicekit-js` package archive.
- `backend/`: backend ASR source, tests, and `requirements.txt`.

## Extracted Scope

- Frontend:
  - recording workflow and WS recorder managers
  - ASR transcript assembly and post-processing
  - press-to-talk provider layer
  - ASR config and backend client helpers
  - matching unit tests
- Backend:
  - ASR filter route related source
  - SAUC WebSocket proxy source
  - VoiceKit and SAUC registration entry source
  - ASR request and response helper modules
  - matching unit tests

## Accuracy Summary

- SHA-256 comparison was run for every extracted file.
- Result: `46` files checked, `0` mismatches.
- Targeted frontend and backend tests were run in the source repo and all passed.

## Boundary Note

- `backend/api/speech.py` and `backend/bootstrap.py` are preserved as source-level integration entry files from the current system.
- This folder is an ASR code extract, not a fully standalone RagInt backend.
- If you want this backend folder to run independently, the missing prerequisites are the wider RagInt orchestration modules and the external dependency `asr-voicekit`.

See `verification.md` for the exact validation commands and results.
