---
title: Automatic transcription of finished recordings
description: A finished screen recording starts its transcript on its own when a speech model is already installed. The gates, the Settings switch, and what the feature never does.
---

# Automatic transcription of finished recordings

> **Status: 🟢 Ready to validate (prod review pending).** Built as layer 5 of the transcript
> prod-readiness stack; fold the lasting parts into a `desktop/` reference doc after it is
> validated in a production build. Plan: issue 06 of the transcript prod-readiness plan.

## Behaviour

When a screen recording finishes saving, the desktop app starts transcribing it with no click,
if **every** gate below holds. The first failing gate stops it quietly; nothing is queued,
shown or downloaded.

1. The item is a recording (not an imported video or a screenshot).
2. The take had audio input: the microphone or the system audio was live at some point while
   recording (not during the countdown, not while paused). A take made with both off, and never
   turned on mid-take, has nothing to transcribe.
3. The take lasted at least 500 ms.
4. Settings → Transcription → "Transcribe recordings automatically" is on (the default).
5. No transcription job is running, in this window or, per main, in another.
6. The speech engine is available on this machine.
7. A speech model is already installed. The model is chosen by the same rule as the manual
   Transcribe button (`resolveActiveModel`): the user's pick, else the default, else any
   installed one. A model that is only downloading, failed or missing does not count.

It never opens a dialog and never starts a download: a user without a model sees today's
behaviour, the Transcribe button.

## Where it runs

`useAutoTranscribeOnRecord` is mounted once in `AppRoot`, which outlives every route, so the
job starts even when the user has already opened the editor. The recorder store reports the
take's `hadAudioInput` and unfloored `durationMs` to completion listeners as a second argument.
The model status is asked of main on every recording, never remembered, so a model deleted in
Settings stops the next take at once.

## Decisions

- **On by default.** An opt-out switch beats a hidden opt-in for a feature whose point is
  removing a click. The switch is shown only where the engine is available.
- **A busy engine skips, it does not queue.** A second recording finishing during a job is not
  transcribed automatically; the manual button stays available. A queue needs UI, cancellation
  and workspace-switch rules this feature does not justify.
