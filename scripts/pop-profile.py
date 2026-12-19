"""Build versioned, anonymous song statistics. Optional --stems contains authorized NN.wav / NN.txt pairs."""
import argparse
import csv
import json
import re
from pathlib import Path
from statistics import median, quantiles

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("--sheet", type=Path, default=ROOT / "docs/architecture/douyin-hot50-20261219.csv")
parser.add_argument("--stems", type=Path, help="Directory of isolated vocal excerpts and optional Chinese lines, named by rank")
parser.add_argument("--out", type=Path, default=ROOT / "packages/music-core/chart-profile.ts")
args = parser.parse_args()
with args.sheet.open(encoding="utf-8-sig") as f:
    header, *rows = csv.reader(f)
if [int(r[1]) for r in rows] != list(range(1, 51)) or len({r[4] for r in rows}) != 50 or len({r[0] for r in rows}) != 1:
    raise ValueError("Expected one dated list of 50 unique recording URLs in rank order")


def fingerprint(value):
    # Non-cryptographic sequence identifier. No audio, lyric lines or note sequences are exported.
    h = 5381
    for c in value:
        h = (h * 33 + ord(c)) & 0xffffffff
    return h


def windows(items, length):
    for i in range(len(items) - length + 1):
        yield items[i:i+length]


def analyze(stem, bpm):
    import numpy as np
    import parselmouth
    import soundfile as sf
    from scipy import signal
    data, rate = sf.read(stem, always_2d=True)
    x = data.mean(axis=1)
    if len(x) < rate * 2 or not np.isfinite(x).all():
        raise ValueError(stem)
    pitch = parselmouth.Sound(x, rate).to_pitch(time_step=.01, pitch_floor=65, pitch_ceiling=950)
    hz = pitch.selected_array["frequency"]
    pitches = 69 + 12*np.log2(hz[hz > 0]/440)
    if len(pitches) < 100:
        return {}
    freq, power = signal.welch(x, fs=rate, nperseg=2048)
    magnitude = np.sqrt(power)
    notes = []
    # Estimate stable pitch plateaus on isolated singing, retaining their relative onset grid.
    for i in range(0, len(hz), 10):
        frame = hz[i:i+10]
        if (frame > 0).sum() < 6:
            continue
        note = int(round(69 + 12*np.log2(np.median(frame[frame > 0])/440)))
        if not notes or note != notes[-1][0] or i-notes[-1][2] > 20:
            notes.append([note, i, i])
        notes[-1][2] = i
    notes = [n for n in notes if n[2]-n[1] >= 10]
    intervals = [str(b[0]-a[0]) + "/" + str(int((b[1]-a[1])*bpm/1500+.5)) for a,b in zip(notes, notes[1:])]
    for seq in windows(intervals, 7):
        melodies.add(fingerprint(",".join(seq)))
    diffs = np.abs(np.diff([n[0] for n in notes]))
    return dict(span=float(np.percentile(pitches, 95)-np.percentile(pitches, 5)),
                centroid=float(np.average(freq, weights=magnitude)),
                bassRatio=float(power[freq<180].sum()/power.sum()),
                stepRatio=float(np.mean(diffs <= 2)) if len(diffs) else None,
                onsets=len(notes)*rate/len(x)*480/bpm)


def summary(group):
    stats = {}
    for k in ["bpm", "phrase", "repeat", "units", "refrain", "verse", "span", "centroid", "bassRatio", "stepRatio", "onsets"]:
        values = [x[k] for x in group if x.get(k) is not None]
        stats[k] = {"count": len(values), "quartiles": []}
        if len(values) >= 5:
            stats[k]["quartiles"] = [round(v, 3) for v in quantiles(values, n=4, method="inclusive")]
    return stats


songs, melodies, lines = [], set(), set()
features = args.sheet.with_suffix(".lyric-features.json")
if features.is_file():
    index = json.loads(features.read_text(encoding="utf-8"))
    if index["date"] != rows[0][0][:10]:
        raise ValueError("Lyric features and chart date differ")
    lines.update(index["windows"])
for row in rows:
    if not row[5]:
        continue  # No timing metadata for this version, keep the missing value visible in the CSV.
    bpm = float(row[5])
    if not 30 <= bpm <= 260:
        raise ValueError(row[1])
    item = dict(bpm=bpm)
    if row[7]:
        item["phrase"] = float(row[7])
    if row[11]:
        item["span"] = float(row[11])
    if row[6] != "speech":
        if len(row) >= 19:
            if row[16]:
                item["refrain"] = float(row[16])
            if row[18]:
                item["verse"] = float(row[18])
        if row[9]:
            item["repeat"] = int(int(row[9]) > 1)
        if row[14]:
            item["units"] = float(row[14])
        if args.stems:
            file = args.stems / f"{int(row[1]):02d}.wav"
            if file.is_file() and row[6] != "music":
                item.update(analyze(file, bpm))
            if file.with_suffix(".txt").is_file():
                lyric = [re.sub(r"[^\u3400-\u9fff]", "", l) for l in file.with_suffix(".txt").read_text(encoding="utf8").splitlines()]
                lyric = list(filter(None, lyric))
                if lyric:
                    item["units"] = median(map(len, lyric))
                    item["repeat"] = int(len(set(lyric)) < len(lyric))
                    for line in lyric:
                        lines.update(fingerprint(w) for w in windows(line, 8))
    songs.append(item)
styles = {"all": (30,261), "ballad": (30,90), "pop": (90,120), "dance": (120,261)}
data = dict(date=rows[0][0][:10], groups={s: summary([x for x in songs if lo <= x["bpm"] < hi]) for s,(lo,hi) in styles.items()},
            melodies=sorted(melodies), lines=sorted(lines))
args.out.write_text("// Generated by scripts/pop-profile.py\nexport const chart = " +
                    json.dumps(data, ensure_ascii=False, indent=2) + ";\n", encoding="utf8")
print(data["date"], data["groups"]["all"])
