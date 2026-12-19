"""Offline voice reference preparation. Input is a short mono 24 kHz WAV."""
import base64
import io
import json
from pathlib import Path
import re
import sys

import numpy as np
import parselmouth
from scipy import signal
import sherpa_onnx
import soundfile as sf

RATE = 24000
FRAME = 480


def separate(samples, model):
    import onnxruntime as ort
    if not model.is_file():
        raise ValueError("请运行 pnpm voice:prepare --separate 安装人声分离模型。")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 3
    net = ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])
    nfft, hop = 7680, 1024
    x = signal.resample_poly(samples, 147, 80)
    _, _, spec = signal.stft(x, nperseg=nfft, noverlap=nfft-hop)
    spec *= nfft / 2
    features = np.stack([spec.real, spec.imag] * 2)[:, :3072]
    pad = np.pad(features, ((0, 0), (0, 0), (24, 256)))
    out = np.zeros_like(spec)
    for start in range(0, spec.shape[-1], 208):
        inputs = pad[:, :, start:start+256][None].astype("float32")
        result = net.run(None, {net.get_inputs()[0].name: inputs})[0][0]
        width = min(208, spec.shape[-1] - start)
        out[:3072, start:start+width] = (result[0] + 1j * result[1])[:, 24:24+width] / (nfft / 2)
    _, audio = signal.istft(out, nperseg=nfft, noverlap=nfft-hop)
    return signal.resample_poly(audio, 80, 147)[:len(samples)]


def analyze(path, models, split, auto):
    samples, rate = sf.read(path, dtype="float32")
    if rate != RATE or samples.ndim != 1 or not 2 * RATE <= len(samples) <= 30 * RATE:
        raise ValueError("请选择 2–30 秒的单声道清唱。")
    if np.mean(np.abs(samples) >= .999) > .008:
        raise ValueError("录音有明显削波，请降低麦克风增益后重录。")
    if split:
        samples = separate(samples, models / "mdx-vocal.onnx")
    samples = signal.sosfilt(signal.butter(2, 62, fs=RATE, btype="highpass", output="sos"), samples)
    size = len(samples) // FRAME
    samples = samples[:size*FRAME]
    energy = np.sqrt(np.mean(samples.reshape(-1, FRAME)**2, axis=1))
    if np.max(energy) < .006:
        raise ValueError("录音太轻或没有声音，请靠近麦克风重新清唱。")
    pitch = parselmouth.Sound(samples, RATE).to_pitch(time_step=.01, pitch_floor=65, pitch_ceiling=950)
    hz = np.interp((np.arange(size) + .5) / 50, pitch.xs(), pitch.selected_array['frequency'])
    hz[(energy < np.percentile(energy, 90) * .06) | (hz < 65)] = 0
    if np.count_nonzero(hz) < 65:
        raise ValueError("未检测到足够的稳定音高，请单人清唱，减少噪声和混响。")
    begin, end = 0, size
    if auto:
        # Prefer sustained voiced runs and boundaries with low energy.
        width = min(size, 600)
        weights = (hz > 0).astype(float)
        score = np.convolve(weights, np.ones(width), mode="valid")
        edges = (energy[:len(score)] + energy[width-1:]) / energy.max()
        begin = int(np.argmax(score - edges * 18))
        end = begin + width
        voiced = np.flatnonzero(hz[begin:end])
        if len(voiced):
            end = min(end, begin + int(voiced[-1]) + 9)
            begin = max(0, begin + int(voiced[0]) - 6)
    samples = samples[begin*FRAME:end*FRAME]
    hz = hz[begin:end]
    if np.mean(hz > 0) < .28 or len(hz) < 90:
        raise ValueError("有效歌声太短，请重新选取一段连续、清晰的清唱。")
    # Light noise gate only in quiet intervals. Preserve consonants.
    envelope = energy[begin:end]
    gate = np.clip(envelope / (.025 * np.max(envelope)), .22, 1)
    samples *= np.interp(np.arange(len(samples)), np.arange(len(gate))*FRAME + FRAME/2, gate)
    samples *= .85 / np.max(np.abs(samples))
    rec = sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(models/"model.int8.onnx"), tokens=str(models/"tokens.txt"),
        language="zh", num_threads=3, use_itn=False)
    stream = rec.create_stream()
    stream.accept_waveform(16000, signal.resample_poly(samples, 2, 3).astype("float32"))
    rec.decode_stream(stream)
    text = "".join(re.findall(r"[\u3400-\u9fff]", stream.result.text))
    audio = io.BytesIO()
    sf.write(audio, samples, RATE, format="WAV", subtype="PCM_16")
    return dict(wav=base64.b64encode(audio.getvalue()).decode("ascii"), start=begin/50,
                text=text, f0=np.round(hz, 1).tolist(),
                energy=np.round(envelope/envelope.max(), 3).tolist(),
                times=[round(float(t), 3) for t in stream.result.timestamps],
                voiced=round(np.mean(hz > 0)*100))


if __name__ == "__main__":
    try:
        result = analyze(Path(sys.argv[1]), Path(sys.argv[2]), "--separate" in sys.argv, "--auto" in sys.argv)
    except ValueError as error:
        result = {"error": str(error)}
    print(json.dumps(result, ensure_ascii=True, allow_nan=False))
