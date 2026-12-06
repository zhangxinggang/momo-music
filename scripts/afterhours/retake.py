"""Render alternate dry phrases for offline comparison. Never changes the album.

.build/song-audit-env/Scripts/python.exe scripts/afterhours/retake.py 02 03 04
.build/song-audit-env/Scripts/python.exe scripts/afterhours/retake.py --watch

Reports live in .build/afterhours-retakes/NN. A raw.wav and diction.json pair
appears only after the entire candidate passes an independent second listen.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import sys
from tempfile import TemporaryDirectory
import time

for name in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ[name] = "1"

import numpy as np
import parselmouth as pm
from pypinyin import lazy_pinyin
from scipy.signal import resample_poly
import sherpa_onnx
import soundfile as sf


HERE = Path(__file__).resolve().parent
AUDIT = runpy.run_path(str(HERE / "diction.py"), init_globals=dict(
    np=np, pm=pm, lazy_pinyin=lazy_pinyin, resample_poly=resample_poly, sf=sf, sherpa_onnx=sherpa_onnx))
OUT = HERE.parents[1] / ".build/afterhours-retakes"
RATE = 44_100


def read(path):
    return json.loads(path.read_bytes())


def write(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=1, allow_nan=False), encoding="utf8")


def models(threads):
    home = Path(os.environ["LOCALAPPDATA"]) / "studio.momo.music/singing/qixuan/models"
    old = sys.argv
    try:
        sys.argv = ["singer", "--bank", str(home / "Qixuan_v2.7.0_DiffSinger_OpenUtau"),
                    "--vocoder", str(home / "pc_nsf_hifigan_44.1k_hop512_128bin_2025.02.onnx"),
                    "--score", "queue", "--out", "queue", "--duration-ms", "0",
                    "--steps", "8", "--threads", str(threads)]
        engine = runpy.run_path(str(HERE.parent / "qixuan-singer.py"))
    finally:
        sys.argv = old
    rec = sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(AUDIT["ASR"] / "model.int8.onnx"), tokens=str(AUDIT["ASR"] / "tokens.txt"),
        language="zh", num_threads=1, use_itn=False)
    return engine, rec


def bounds(segment):
    return tuple(round(t * RATE / 1000) for t in segment["time"])


def groups(segments, phrases):
    """Reuse the original singer's phrase equivalence, including a single 20 ms frame of drift."""
    found = []
    for i, (s, ref) in enumerate(zip(segments, phrases, strict=True)):
        if s["time"] != ref["time"] or s["index"] != ref["index"]:
            raise ValueError("Mismatched audit and score")
        if len(ref["asr_edits"]) < 2 and not ref["acoustic_flags"]:
            continue
        key = tuple(s[k] for k in ("section", "text", "phoneme", "note_type", "note_pitch"))
        times = np.cumsum(np.fromstring(s["duration"], sep=" "))
        for old, timing, indices in found:
            if key == old and np.max(abs(times - timing)) < .026:
                indices.append(i)
                break
        else:
            found.append((key, times, [i]))
    return [indices for _, _, indices in found]


def render(engine, n, segment, attempt):
    chorus = segment["section"] == "chorus"
    seed = 11003 + 179 * n + segment["time"][0] + 4001 * attempt
    # Preserve the studio's timbre and expressive settings. Only the phoneme
    # velocity and random seed differ. The duration and pitch inputs are original.
    style = dict(gender=[-.17, .04, -.33, -.07, -.26, .09][(n - 1) % 6],
                 speed=(1.02 + n % 3 * .025) * [.92, 1.055, .965][attempt],
                 air=-.018 if chorus else .008, vib=.185 if chorus else .095, hz=5.05 + .115 * (n % 5))
    engine["ort"].set_seed(seed)
    audio = engine["render_phrase"](segment, chorus, style)
    return audio, dict(seed=seed, speed=round(style["speed"], 5))


def rms(x):
    return float(np.sqrt(np.mean(x * x, dtype=np.float64)))


def match(raw, reference):
    length = len(reference)
    if abs(length - len(raw)) > .032 * RATE or not np.isfinite(raw).all() or rms(raw) < 1e-5:
        raise ValueError("render length or samples")
    y = np.zeros_like(reference)
    size = min(len(raw), length)
    y[:size] = raw[:size]
    ramp = np.linspace(0, 1, 240)
    y[:240] *= ramp
    y[size - 240:size] *= ramp[::-1]
    gain = rms(reference) / rms(y)
    y *= gain
    gain_db = float(20 * np.log10(gain))
    if abs(gain_db) > 3 or np.max(np.abs(y)) >= .98:
        raise ValueError("unsafe level adjustment")
    # Keep the original silence at both splice boundaries and reject timing jumps.
    def edges(take):
        frames = take[:len(take) // 441 * 441].reshape(-1, 441)
        active = np.flatnonzero(np.mean(frames * frames, axis=1) > (rms(reference) * .08) ** 2)
        return active[[0, -1]]
    drift = int(np.max(abs(edges(y) - edges(reference)))) * 10
    if drift > 90 or max(abs(y[0]), abs(y[-1])) > 1e-6:
        raise ValueError("onset or release moved")
    for edge in (slice(0, 882), slice(-882, None)):
        if rms(y[edge]) > max(2 * rms(reference[edge]), rms(reference) * .12):
            raise ValueError("noisy splice")
    return y, dict(gain_db=round(gain_db, 3), edge_drift_ms=drift, peak=round(float(np.max(abs(y))), 4))


def score(phrase):
    """A lower edit count is necessary, but changed vowels must stay voiced and in tune."""
    deviations = [abs(n["cents"]) for s in phrase["syllables"] for n in s["notes"] if n["cents"] is not None]
    return dict(edits=len(phrase["asr_edits"]), deletions=sum(e["op"] == "deletion" for e in phrase["asr_edits"]),
                flags=[(f["at_ms"], reason) for f in phrase["acoustic_flags"] for reason in f["flags"]],
                p95_cents=round(float(np.percentile(deviations, 95)), 1) if deviations else 999,
                max_quiet_ms=max(u["max_quiet_ms"] for u in phrase["syllables"]))


def improves(before, after):
    return (after["edits"] < before["edits"] and after["deletions"] <= before["deletions"]
            and set(after["flags"]) <= set(before["flags"])
            and after["p95_cents"] <= max(32, before["p95_cents"] + 10)
            and after["max_quiet_ms"] <= max(90, before["max_quiet_ms"]))


def inspect(segment, audio, threshold, recognizer, cache):
    pcm = resample_poly(audio, 160, 441)
    syllables, _, flags = AUDIT["acoustic"](segment, pcm, threshold)
    key = hashlib.sha256(pcm).digest()
    if key not in cache:
        stream = recognizer.create_stream()
        stream.accept_waveform(16000, pcm)
        recognizer.decode_stream(stream)
        cache[key] = "".join(re.findall(r"[\u3400-\u9fff]", stream.result.text))
    heard = cache[key]
    edits = AUDIT["align"](syllables, heard)
    return heard, score(dict(syllables=syllables, acoustic_flags=flags, asr_edits=edits))


def choose(n, indices, segments, original, baseline, engine, recognizer, attempts):
    old = [score(baseline["phrases"][i]) for i in indices]
    log = dict(segments=[segments[i]["index"] for i in indices], baseline=old, attempts=[], selected=None)
    best, best_rank = {}, None
    for attempt in range(attempts):
        audio, record = render(engine, n, segments[indices[0]], attempt)
        log["attempts"].append(record)
        record["checks"] = []
        candidates, cache = {}, {}
        try:
            for i, ref in zip(indices, old):
                a, b = bounds(segments[i])
                variant, stats = match(audio, original[a:b])
                heard, result = inspect(segments[i], variant, baseline["silence_db"], recognizer, cache)
                record["checks"].append(dict(index=segments[i]["index"], heard=heard, **stats, **result))
                if not improves(ref, result):
                    raise ValueError("no clean improvement")
                candidates[i] = variant
        except ValueError as exc:
            record["rejected"] = str(exc)
            continue
        rank = tuple(sum(s[field] for s in record["checks"]) for field in ("edits", "deletions", "p95_cents"))
        if best_rank is None or rank < best_rank:
            best, best_rank, log["selected"] = candidates, rank, attempt + 1
        if not rank[0]:
            break
    return best, log


def run_song(n, folder, dest, baseline, args, loaded):
    started = time.monotonic()
    segments = read(folder / "segments.json")
    targets = groups(segments, baseline["phrases"])
    summary = dict(source=baseline["source"], attempts=args.attempts, script=AUDIT["file_hash"](Path(__file__)),
                   original_edits=baseline["asr_edits"], trials=[], accepted=[], status="keep_original")
    changed = {}
    if targets:
        if not loaded:
            loaded.extend(models(args.threads))
        original, rate = sf.read(folder / "raw.wav", dtype="float32")
        if rate != RATE or original.ndim != 1:
            raise ValueError("unsupported source")
        for indices in targets:
            best, trial = choose(n, indices, segments, original, baseline, *loaded, args.attempts)
            changed.update(best)
            summary["trials"].append(trial)
            print(f"{n:02}", trial["segments"], "selected", trial["selected"], flush=True)
    with TemporaryDirectory(dir=OUT) as tmp:
        temp = Path(tmp)
        if changed:
            for i, variant in changed.items():
                a, b = bounds(segments[i])
                original[a:b] = variant
            sf.write(temp / "raw.wav", original, RATE, subtype="FLOAT")
            (temp / "segments.json").write_bytes((folder / "segments.json").read_bytes())
            # Re-decode the on-disk take in full, including the exact join and resampling boundaries.
            final = AUDIT["listen"](temp, loaded[1])
            summary["final_edits"] = final["asr_edits"]
            passed = (final["source"]["segments"] == baseline["source"]["segments"]
                      and final["asr_edits"] < baseline["asr_edits"]
                      and final["acoustic_flags"] <= baseline["acoustic_flags"])
            for i, (prev, curr) in enumerate(zip(baseline["phrases"], final["phrases"], strict=True)):
                if i in changed:
                    passed &= improves(score(prev), score(curr))
                else:
                    passed &= prev["asr_edits"] == curr["asr_edits"] and prev["acoustic_flags"] == curr["acoustic_flags"]
            if passed:
                summary.update(status="candidate", accepted=[segments[i]["index"] for i in changed],
                               candidate=final["source"])
                write(temp / "diction.json", final)
            else:
                summary["rejected"] = "whole-take recheck failed"
        if AUDIT["fingerprint"](folder) != baseline["source"]:
            raise RuntimeError("Original changed while rendering")
        summary["elapsed_s"] = round(time.monotonic() - started, 2)
        write(temp / "report.json", summary)
        dest.mkdir(exist_ok=True)
        if summary["accepted"]:
            for name in ("raw.wav", "diction.json"):
                (temp / name).replace(dest / name)
        (temp / "report.json").replace(dest / "report.json")
    print(f"{n:02}", summary["status"], baseline["asr_edits"], "->",
          summary.get("final_edits", baseline["asr_edits"]), summary["elapsed_s"], "s", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("ids", nargs="*", type=int)
    parser.add_argument("--watch", action="store_true")
    parser.add_argument("--threads", type=int, choices=(1, 2, 3, 4), default=1)
    parser.add_argument("--attempts", type=int, choices=(1, 2, 3), default=2)
    args = parser.parse_args()
    pending = set(args.ids or range(1, 31))
    if not pending <= set(range(1, 31)):
        parser.error("use track numbers 1 to 30")
    OUT.mkdir(parents=True, exist_ok=True)
    loaded = []
    while pending:
        for n in sorted(pending):
            folder, dest = AUDIT["ALBUM"] / f"{n:02}", OUT / f"{n:02}"
            report = AUDIT["REPORT"] / f"{n:02}.json"
            if not report.exists() or not (folder / "raw.wav").exists():
                continue
            baseline = read(report)
            if AUDIT["fingerprint"](folder) != baseline["source"]:
                continue
            previous = read(dest / "report.json") if (dest / "report.json").exists() else {}
            if previous.get("candidate") == baseline["source"]:
                print(f"{n:02} already adopted", flush=True)
            elif (previous.get("source") == baseline["source"] and previous.get("attempts") == args.attempts
                  and previous.get("script") == AUDIT["file_hash"](Path(__file__))):
                print(f"{n:02} unchanged", flush=True)
            else:
                if dest.exists():
                    dest.rename(OUT / f"{n:02}.previous-{time.time_ns()}")
                run_song(n, folder, dest, baseline, args, loaded)
            pending.remove(n)
        if pending and not args.watch:
            raise SystemExit(f"Missing original or matching audit: {sorted(pending)}")
        if pending:
            time.sleep(10)


if __name__ == "__main__":
    main()
