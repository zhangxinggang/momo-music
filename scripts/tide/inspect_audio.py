"""Read local mixes and optional time-aligned stems. Never modify the source files."""
import argparse
import csv
import json
import math
from pathlib import Path

import numpy as np
import pyloudnorm as pyln
import soundfile as sf
from scipy.signal import welch


def rounded(value):
    return round(float(value), 2) if math.isfinite(value) else ""


def level(power):
    return 10 * math.log10(power) if power > 0 else -math.inf


def frame_power(audio, frame):
    full = len(audio) // frame
    return np.mean(np.square(audio[:full*frame].reshape(full, -1)), axis=1, dtype=np.float64)


def loudest(audio, rate):
    # A three-second RMS window stepped every 100 ms, not an integrated LUFS value.
    power = frame_power(audio, round(rate / 10))
    if not len(power) or not power.any():
        return "", ""
    width = min(30, len(power))
    windows = np.convolve(power, np.ones(width) / width, mode="valid")
    index = int(np.argmax(windows))
    return index / 10, rounded(level(windows[index]))


def spectrum(audio, rate):
    frequency, power = welch(audio, rate, nperseg=min(len(audio), 4096), axis=0)
    power = power.mean(axis=1)
    if not power.sum():
        return "", ""
    return rounded(np.average(frequency, weights=power)), rounded(100 * power[frequency >= 6000].sum() / power.sum())


def balance(vocal, backing, rate):
    voice, band = (frame_power(track, round(rate / 10)) for track in (vocal, backing))
    active = voice > 1e-5
    if not active.any():
        return ["", "", ""]
    v, b = (level(power[active].mean()) for power in (voice, band))
    return [rounded(v), rounded(b), rounded(v-b)]


def inspect(path):
    album_track = path.is_dir()
    if album_track:
        path = path / "完整混音.wav"
    audio, rate = sf.read(path, always_2d=True, dtype="float32")
    if audio.shape[1] > 2 or len(audio) < rate or not np.isfinite(audio).all():
        raise ValueError(f"{path} 需要至少一秒的单声道或双声道音频")
    meta = path.with_name("studio.json") if album_track else path.with_suffix(".json")
    info = json.loads(meta.read_text(encoding="utf-8-sig")) if meta.is_file() else {}
    stems = []
    for key in ("vocalFile", "backingFile"):
        if key not in info:
            continue
        track, sr = sf.read(path.parent / info[key], always_2d=True, dtype="float32")
        if sr != rate or len(track) != len(audio) or not np.isfinite(track).all():
            raise ValueError(f"{path} 的分轨时长或采样率与混音不符")
        stems.append(track)
    if len(stems) == 1:
        raise ValueError(f"{path} 请同时指定人声与伴奏文件")
    meter = pyln.Meter(rate)
    unit = 60 / info["bpm"] if album_track or info.get("unit") == "beats" else 1
    spans = [("全曲", 0, len(audio))]
    for item in info.get("sections", []):
        start, end = [round(item[k] * unit * rate) for k in ("start", "end")]
        if not (0 <= start < end <= len(audio)):
            raise ValueError(f"{path} 段落超出音频时长")
        spans.append((item["role"], start, end))
    for role, start, end in spans:
        cut = audio[start:end]
        at, rms = loudest(cut, rate)
        integrated = rounded(meter.integrated_loudness(cut)) if len(cut) >= .4 * rate and cut.any() else ""
        delta = ""
        if start >= rate * 2 and len(cut) >= rate * 2:
            before = level(np.mean(audio[start-2*rate:start]**2))
            after = level(np.mean(cut[:2*rate]**2))
            delta = rounded(after-before)
        relative = balance(stems[0][start:end], stems[1][start:end], rate) if stems else [""] * 3
        yield [info.get("title", path.stem), role, rounded(start/rate), rounded(end/rate), integrated,
               rounded(start/rate + at) if at != "" else "", rms, delta, *spectrum(cut, rate), *relative]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mix", type=Path, nargs="+")
    parser.add_argument("--csv", type=Path, required=True)
    args = parser.parse_args()
    rows = [row for mix in args.mix for row in inspect(mix)]
    with args.csv.open("x", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["曲名", "段落", "起秒", "止秒", "LUFS-I", "最响窗口起秒", "窗口 RMS dBFS",
                         "入段前后两秒差 dB", "频谱重心 Hz", "6kHz以上功率占比 %", "人声 dBFS", "伴奏 dBFS", "人声相对伴奏 dB"])
        writer.writerows(rows)
