"""Offline listening triage, never an automatic decision to replace a performance.

.build/song-audit-env/Scripts/python.exe scripts/afterhours/diction.py 03 04
.build/song-audit-env/Scripts/python.exe scripts/afterhours/diction.py --watch

Only writes .build/afterhours-diction/NN.json. Times are in the original dry take.
"""
import argparse
import hashlib
import json
import os
import re
import sys
import time
from itertools import groupby
from pathlib import Path
from tempfile import TemporaryDirectory


ROOT = Path(__file__).resolve().parents[2]
ALBUM = ROOT / "outputs/afterhours"
REPORT = ROOT / ".build/afterhours-diction"
ASR = ROOT / ".build/album-asr"
RATE = 16000


def file_hash(p):
    with p.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def fingerprint(folder):
    return {key: file_hash(file) for key, file in
            [("audio", folder / "raw.wav"), ("segments", folder / "segments.json"), ("audit", Path(__file__))]}


def align(target, heard):
    """Minimum phonetic edits with traceback. Homophones do not count as replacements."""
    phones = lazy_pinyin(heard)
    n, m = len(target), len(heard)
    d = [list(range(m + 1))]
    for i, syllable in enumerate(target, 1):
        row = [i]
        for j, phone in enumerate(phones, 1):
            cost = syllable["text"] != heard[j - 1] and syllable["pinyin"] != phone
            row.append(min(d[i - 1][j - 1] + cost, d[i - 1][j] + 1, row[-1] + 1))
        d.append(row)
    edits = []
    i, j = n, m
    while i or j:
        expected = target[i - 1] if i else target[0]
        if i and j and d[i][j] == d[i - 1][j - 1] + (
                expected["text"] != heard[j - 1] and expected["pinyin"] != phones[j - 1]):
            i, j = i - 1, j - 1
            if d[i + 1][j + 1] == d[i][j]:
                continue
            op = "substitution"
        elif i and d[i][j] == d[i - 1][j] + 1:
            i -= 1
            op = "deletion"
        else:
            j -= 1
            op = "insertion"
        edits.append(dict(at_ms=expected["at_ms"], op=op,
                          expected="" if op == "insertion" else expected["text"],
                          heard="" if op == "deletion" else heard[j],
                          target_pinyin="" if op == "insertion" else expected["pinyin"],
                          heard_pinyin="" if op == "deletion" else phones[j]))
    return list(reversed(edits))


def events(segment):
    fields = ["text", "phoneme", "note_type", "note_pitch", "duration"]
    t = segment["time"][0]
    for text, phone, kind, pitch, seconds in zip(*(segment[k].split() for k in fields), strict=True):
        end = t + round(float(seconds) * 1000)
        if kind in ("2", "3"):
            yield text, re.sub(r"\d$", "", phone.removeprefix("zh_")).replace("u:", "v"), kind, int(pitch), t, end
        t = end
    if t != segment["time"][1]:
        raise ValueError(f"Segment duration differs at {t} ms")


def acoustic(segment, audio, silence_db):
    """Evaluate pitched intervals only. Kind 3 extends the preceding sung syllable."""
    start = segment["time"][0]
    pitch = pm.Sound(audio, RATE).to_pitch_ac(time_step=.01, pitch_floor=100, pitch_ceiling=900)
    times = start + pitch.xs() * 1000
    freq = pitch.selected_array["frequency"]
    syllables, deviations, concerns = [], [], []
    for text, phone, kind, target, begin, end in events(segment):
        if kind == "2":
            syllables.append(dict(text=text, pinyin=phone, at_ms=begin, notes=[]))
        syllable = syllables[-1]
        dur = end - begin
        # Skip attacks and released tails when assessing intonation. Pitch glides
        # across split vowels are measured separately against each notated pitch.
        center = (times >= begin + .34 * dur) & (times < begin + .83 * dur)
        voiced = freq[center & (freq > 0)]
        cents = None
        if len(voiced) >= 3:
            cents = round(float(1200 * np.log2(np.median(voiced) / 440) + 100 * (69 - target)))
            deviations.append(abs(cents))
        syllable["notes"].append(dict(onset_ms=begin, pitch=target, cents=cents))
        syllable["end_ms"] = end
    for s in syllables:
        a, b = s["at_ms"], s["end_ms"]
        # Exclude the initial consonant and final release. Do not count score rests.
        margin = min(90, (b - a) // 5)
        core = audio[(a + margin - start) * 16:(b - margin - start) * 16]
        frames = core[:len(core) // 160 * 160].reshape(-1, 160)
        level = 10 * np.log10(np.mean(frames * frames, axis=1) + 1e-12)
        gap = max((sum(1 for _ in run) * 10 for quiet, run in groupby(level < silence_db) if quiet), default=0)
        s["max_quiet_ms"] = gap
        flags = []
        if gap >= 180 or np.max(level) < silence_db:
            flags.append("quiet_gap")
        if all(note["cents"] is None for note in s["notes"]):
            flags.append("weak_voicing")
        if any(abs(note["cents"] or 0) >= 150 for note in s["notes"]):
            flags.append("pitch")
        if flags:
            concerns.append(dict(at_ms=a, text=s["text"], flags=flags))
    return syllables, deviations, concerns


def listen(folder, recognizer):
    t0, cpu0 = time.perf_counter(), time.process_time()
    source = fingerprint(folder)
    segments = json.loads((folder / "segments.json").read_bytes())
    raw, rate = sf.read(folder / "raw.wav", dtype="float32")
    if raw.ndim != 1 or rate != 44100 or not np.isfinite(raw).all():
        raise ValueError("Expected finite mono 44.1 kHz dry take")
    samples = resample_poly(raw, 160, 441)
    del raw
    rms = np.mean(samples[:len(samples) // 320 * 320].reshape(-1, 320) ** 2, axis=1)
    threshold = max(-60, 10 * np.log10(np.percentile(rms, 90) + 1e-12) - 36)
    cache, phrases, deviations = {}, [], []
    for s in segments:
        start, end = s["time"]
        audio = samples[start * 16:end * 16]
        if len(audio) != (end - start) * 16:
            raise ValueError(f"Truncated segment {s['index']}")
        syllables, cents, flags = acoustic(s, audio, threshold)
        deviations.extend(cents)
        key = hashlib.sha256(audio).digest()
        if key not in cache:
            stream = recognizer.create_stream()
            stream.accept_waveform(RATE, audio)
            recognizer.decode_stream(stream)
            cache[key] = "".join(re.findall(r"[\u3400-\u9fff]", stream.result.text))
        heard = cache[key]
        edits = align(syllables, heard)
        for issue in flags:
            issue["asr_disagrees"] = any(edit["at_ms"] == issue["at_ms"] for edit in edits)
        phrases.append(dict(index=s["index"], time=s["time"], section=s.get("section"),
                            text="".join(u["text"] for u in syllables), heard=heard,
                            asr_edits=edits, acoustic_flags=flags, syllables=syllables))
    count = sum(len(p["syllables"]) for p in phrases)
    errors = sum(len(p["asr_edits"]) for p in phrases)
    flags = [flag for p in phrases for flag in p["acoustic_flags"]]
    if fingerprint(folder) != source:
        raise RuntimeError("Take changed during analysis, run again")
    return dict(source=source, syllables=count, asr_edits=errors, phonetic_error_rate=round(errors / count, 3),
                acoustic_flags=len(flags), joint_flags=sum(issue["asr_disagrees"] for issue in flags),
                max_quiet_ms=max(u["max_quiet_ms"] for p in phrases for u in p["syllables"]),
                median_abs_cents=float(np.median(deviations)) if deviations else None,
                p95_abs_cents=round(float(np.percentile(deviations, 95)), 1) if deviations else None,
                silence_db=round(float(threshold), 1), decoded_phrases=len(cache),
                cpu_s=round(time.process_time() - cpu0, 2), elapsed_s=round(time.perf_counter() - t0, 2),
                phrases=phrases)


def run(args):
    REPORT.mkdir(parents=True, exist_ok=True)
    pending = set(args.ids or range(1, 31))
    recognizer = None
    while pending:
        for n in sorted(pending):
            folder = ALBUM / f"{n:02}"
            out = REPORT / f"{n:02}.json"
            if not (folder / "raw.wav").is_file():
                continue
            if not args.force and out.exists() and json.loads(out.read_bytes())["source"] == fingerprint(folder):
                print(f"{n:02} unchanged", flush=True)
            else:
                if recognizer is None:
                    print("Loading local SenseVoice (one CPU thread)", flush=True)
                    recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
                        model=str(ASR / "model.int8.onnx"), tokens=str(ASR / "tokens.txt"),
                        language="zh", num_threads=1, use_itn=False)
                report = listen(folder, recognizer)
                with TemporaryDirectory(dir=REPORT) as tmp:
                    p = Path(tmp) / out.name
                    p.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
                    p.replace(out)
                print(f"{n:02}", {k: v for k, v in report.items() if k not in ("source", "phrases")}, flush=True)
            pending.remove(n)
        if pending and not args.watch:
            print("Missing raw.wav:", sorted(pending))
            return 1
        if pending:
            time.sleep(8)
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("ids", type=int, nargs="*", help="track numbers 1-30 (default all)")
    parser.add_argument("--watch", action="store_true", help="wait for missing renders, exit when done")
    parser.add_argument("--force", action="store_true", help="ignore previous reports")
    args = parser.parse_args()
    if any(not 1 <= i <= 30 for i in args.ids):
        parser.error("track number out of range")
    for variable in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
        os.environ[variable] = "1"
    import numpy as np
    import parselmouth as pm
    import sherpa_onnx
    import soundfile as sf
    from pypinyin import lazy_pinyin
    from scipy.signal import resample_poly

    sys.exit(run(args))
