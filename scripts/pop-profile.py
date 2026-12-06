"""Build versioned, anonymous song statistics. Optional --stems contains authorized NN.wav / NN.txt pairs."""
import argparse
import csv
import json
import re
from pathlib import Path
from statistics import median, quantiles

ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT / "docs/architecture"
DEFAULT_SHEET = DOCS / "douyin-hot50-20270101.csv"
LYRIC_SOURCE_DATES = {"2027-01-01T01:35:04+08:00": "2026-12-19"}
parser = argparse.ArgumentParser()
parser.add_argument("--sheet", type=Path, default=DEFAULT_SHEET)
parser.add_argument("--stems", type=Path, help="Directory of isolated vocal excerpts and optional Chinese lines, named by rank")
parser.add_argument("--out", type=Path, default=ROOT / "packages/music-core/chart-profile.ts")
args = parser.parse_args()

# December and January snapshots contain the same features in different columns.
aliases = {
    "榜单快照时间": "榜单采集时间", "相邻标记中位间隔（拍）": "标记间隔中位数拍",
    "最高行重复次数": "最高单行重复次数", "中文行字数中位数": "中文句长中位数",
    "其他句长中位数": "其他段句长中位数",
}
with args.sheet.open(encoding="utf-8-sig", newline="") as f:
    rows = [{aliases.get(k, k): v for k, v in r.items()} for r in csv.DictReader(f)]
if ([int(r["排名"]) for r in rows] != list(range(1, 51)) or
        len({r["抖音链接"] for r in rows}) != 50 or len({r["榜单采集时间"] for r in rows}) != 1):
    raise ValueError("Expected one dated list of 50 unique recording URLs in rank order")
captured = rows[0]["榜单采集时间"]
profile_file = args.sheet.with_suffix(".profile.json")
profile = None
if profile_file.is_file() or args.sheet.resolve() == DEFAULT_SHEET:
    profile = json.loads(profile_file.read_text(encoding="utf-8"))
    if profile["chart"]["captured_at"] != captured or profile["chart"]["selected"] != len(rows):
        raise ValueError("Profile and chart snapshot differ")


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
lyric_index = None
features = args.sheet.with_suffix(".lyric-features.json")
# Link by timestamp so exporting the same CSV under a new path does not
# silently discard historical fingerprints or redate them as January lyrics.
source_date = LYRIC_SOURCE_DATES.get(captured)
if source_date:
    features = DOCS / f"douyin-hot50-{source_date.replace('-', '')}.lyric-features.json"
if source_date or features.is_file():
    index = json.loads(features.read_text(encoding="utf-8"))
    if index["date"] != (source_date or captured[:10]):
        raise ValueError("Unexpected lyric index date")
    lines.update(index["windows"])
    lyric_index = dict(file=features.name, date=index["date"], recordings=index["recordings"], windows=len(lines))
for row in rows:
    if not row["BPM"]:
        continue  # No timing metadata for this version, keep the missing value visible in the CSV.
    bpm = float(row["BPM"])
    if not 30 <= bpm <= 260:
        raise ValueError(row["排名"])
    item = dict(bpm=bpm)
    if row["标记间隔中位数拍"]:
        item["phrase"] = float(row["标记间隔中位数拍"])
    if row["关联发行版短样本通过筛选"] == "True" and row["短样本音域（半音）"]:
        item["span"] = float(row["短样本音域（半音）"])
    if row["片段类型"] != "speech":
        for field, name in [("重复段句长中位数", "refrain"), ("其他段句长中位数", "verse"), ("中文句长中位数", "units")]:
            if row.get(field):
                item[name] = float(row[field])
        if row["最高单行重复次数"]:
            item["repeat"] = int(float(row["最高单行重复次数"]) > 1)
        if args.stems:
            file = args.stems / f"{int(row['排名']):02d}.wav"
            if file.is_file() and row["片段类型"] != "music":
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
data = dict(date=captured[:10], capturedAt=captured, lyricIndex=lyric_index,
            groups={s: summary([x for x in songs if lo <= x["bpm"] < hi]) for s,(lo,hi) in styles.items()},
            melodies=sorted(melodies), lines=sorted(lines))
if profile and not args.stems:
    # Compare the studio's independently computed quartiles to the archived
    # album statistics. Speech metadata must not affect sung phrase lengths.
    vocal = profile["vocal_only"]
    expected = {"bpm": profile["bpm"], "phrase": profile["marker_beats"],
                "units": vocal["chinese_characters"], "refrain": vocal["repeated_characters"],
                "verse": vocal["other_characters"]}
    for field, value in expected.items():
        if data["groups"]["all"][field] != {"count": value["n"], "quartiles": value["quartiles"]}:
            raise ValueError(f"Chart and profile disagree on {field}")
    if data["groups"]["all"]["span"]["count"] != profile["short_samples"]["passed"]:
        raise ValueError("Chart and profile disagree on screened samples")
args.out.write_text("// Generated by scripts/pop-profile.py\nexport const chart = " +
                    json.dumps(data, ensure_ascii=False, indent=2) + ";\n", encoding="utf8")
print(data["date"], data["groups"]["all"])
