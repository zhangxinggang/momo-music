"""Derive five pop presets from the bundled SoulX Mandarin prompts, preserving their timing."""
import argparse
import json
from pathlib import Path
import numpy as np
import parselmouth as pm
from scipy import signal
import soundfile as sf

root = Path(__file__).resolve().parents[1] / "apps/desktop/src-tauri/assets/singing"
# Reference, vocal-tract scaling, transposition, tilt in dB, presence band in Hz.
presets = {
    "honey": ("female", 1.105, 2, 2, 3500),
    "mist": ("female", 1.04, 1, -4, 5500),
    "amber": ("female", .895, -3, -2, 900),
    "youth": ("male", 1.035, 1, 1.5, 2400),
    "husk": ("male", .913, -2, -3, 750),
}
parser = argparse.ArgumentParser()
parser.add_argument("--voices", nargs="+", choices=list(presets), default=list(presets))
for name in parser.parse_args().voices:
    reference, tract, shift, tilt, presence = presets[name]
    data, rate = sf.read(root / (reference + ".wav"))
    meta = json.loads((root / (reference + ".json")).read_text(encoding="utf-8-sig"))[0]
    sound = pm.Sound(data, rate)
    factor = 2 ** (shift / 12)
    floor = 70 if reference == "male" else 110
    pitch = sound.to_pitch(pitch_floor=floor, pitch_ceiling=650)
    median = pm.praat.call(pitch, "Get quantile", 0, 0, .5, "Hertz")
    result = pm.praat.call([sound, pitch], "Change gender", tract, median * factor, 1, 1)
    audio = result.values[0][:len(data)]
    if len(audio) < len(data):
        audio = np.pad(audio, (0, len(data)-len(audio)))
    # Gentle high-pass, smooth spectral tilt and broad presence boost. No added noise.
    audio = signal.sosfilt(signal.butter(2, 64, "highpass", fs=rate, output="sos"), audio)
    treble = signal.sosfilt(signal.butter(1, 1800, "highpass", fs=rate, output="sos"), audio)
    band = signal.sosfilt(signal.butter(1, [presence*.7, presence*1.4], "bandpass", fs=rate, output="sos"), audio)
    audio += (10**(tilt/20)-1)*treble + .5*band
    audio /= np.max(abs(audio))
    if name == "husk":
        audio = np.tanh(audio * 1.7)
    sf.write(root / (name + ".wav"), audio*.85, rate, subtype="PCM_16")
    meta["index"] = name
    meta["note_pitch"] = " ".join(str(int(p)+shift if int(p) else 0) for p in meta["note_pitch"].split())
    meta["f0"] = " ".join(f"{float(v)*factor:.1f}" for v in meta["f0"].split())
    (root / (name + ".json")).write_text(json.dumps([meta], ensure_ascii=False), encoding="utf8")
