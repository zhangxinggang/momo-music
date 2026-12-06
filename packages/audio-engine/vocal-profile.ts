// Measure the source, before the user's faders. Cache only the small control
// curves so replaying or seeking cannot change the reference level.
type Profile = { gain: Float32Array; presence: Float32Array };
const profiles = new WeakMap<AudioBuffer, Profile | null>();
const step = .1;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

function measure(audio: AudioBuffer): Profile | null {
  const hop = Math.round(audio.sampleRate * step);
  const power = new Float64Array(Math.ceil(audio.length / hop));
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const x = audio.getChannelData(c);
    for (let frame = 0, start = 0; start < x.length; frame++, start += hop) {
      const end = Math.min(start + hop, x.length);
      let sum = 0;
      for (let i = start; i < end; i++) sum += x[i] * x[i];
      power[frame] += sum / ((end - start) * audio.numberOfChannels);
    }
  }
  const db = power.map(p => 10 * Math.log10(p + 1e-12));
  const sorted = db.filter(d => d > -60).sort();
  if (sorted.length < 4) return null;
  // A relative gate removes long rests. A single click or loud consonant
  // should not determine an entire song's gain.
  const gate = sorted[Math.floor(.95 * sorted.length)] - 24;
  const voiced = sorted.filter(d => d >= gate);
  if (voiced.length < 4) return null;
  const ref = voiced[Math.floor(.65 * voiced.length)];
  if (ref < -42) return null;
  const trim = clamp(-21.5 - ref, -8, 8);
  const gain = new Float32Array(db.length);
  const presence = new Float32Array(db.length);
  for (let i = 0; i < db.length; i++) {
    // A 100 ms look-ahead and 200 ms hold keep the band steady between
    // syllables. Reduce the boost for breaths and room tone.
    const near = Math.max(db[i-2] ?? -120, db[i-1] ?? -120, db[i], db[i+1] ?? -120);
    const active = clamp((near - ref + 23) / 12, 0, 1);
    const ride = clamp((ref - 2 - db[i]) * .48, -4, 3.5) * active;
    gain[i] = 10 ** ((trim + ride) / 20);
    presence[i] = -2.8 * active;
  }
  for (const curve of [gain, presence]) {
    const raw = curve.slice();
    for (let i = 0; i < curve.length; i++)
      curve[i] = ((raw[i-1] ?? raw[i]) + 2*raw[i] + (raw[i+1] ?? raw[i])) / 4;
  }
  return { gain, presence };
}

export function vocalProfile(audio: AudioBuffer) {
  if (!profiles.has(audio)) profiles.set(audio, measure(audio));
  return profiles.get(audio);
}

// Anchor the curve to source seconds, including when seeking into a syllable.
export function applyCurve(param: AudioParam, curve: Float32Array, origin: number, offset: number, duration: number) {
  const pos = Math.max(0, offset / step - .5);
  const i = Math.min(curve.length - 1, Math.floor(pos));
  param.setValueAtTime(curve[i] + ((curve[i+1] ?? curve[i]) - curve[i]) * (pos - i), origin);
  for (let j = i+1; j < curve.length; j++) {
    const dt = (j+.5)*step - offset;
    if (dt >= duration) break;
    param.linearRampToValueAtTime(curve[j], origin + dt);
  }
}
