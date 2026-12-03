/**
 * Vowel shapes from the sound of the voice, for lip sync.
 *
 * Every frame (~40 ms) we estimate the voice's first two formants — the
 * resonances that make "ah" different from "ee" — with linear prediction
 * (LPC), then blend five vowel mouth shapes (aa, ih, ou, ee, oh) by how close
 * (F1, F2) sits to each vowel. Loudness sets how open the mouth is.
 */

export type Visemes = { aa: number; ih: number; ou: number; ee: number; oh: number };

export const CLOSED: Visemes = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };

/** Linear-prediction coefficients a[1..order] via autocorrelation + Levinson-Durbin. */
export function lpc(signal: Float32Array, order: number): Float64Array | null {
  const n = signal.length;
  const r = new Float64Array(order + 1);
  for (let lag = 0; lag <= order; lag += 1) {
    let sum = 0;
    for (let i = lag; i < n; i += 1) sum += signal[i]! * signal[i - lag]!;
    r[lag] = sum;
  }
  if (r[0]! <= 1e-9) return null;
  r[0]! *= 1.0001; // tiny white-noise floor keeps it stable
  const a = new Float64Array(order + 1);
  a[0] = 1;
  let error = r[0]!;
  for (let i = 1; i <= order; i += 1) {
    let acc = r[i]!;
    for (let j = 1; j < i; j += 1) acc += a[j]! * r[i - j]!;
    const k = -acc / error;
    const prev = a.slice();
    for (let j = 1; j < i; j += 1) a[j] = prev[j]! + k * prev[i - j]!;
    a[i] = k;
    error *= 1 - k * k;
    if (error <= 0) return null;
  }
  return a;
}

/**
 * Formant frequencies from the LPC filter's roots (how Praat does it): each
 * complex root pair is a resonance at angle → frequency, with radius →
 * bandwidth. Close formants that merge into one envelope peak (F1/F2 of "ah"
 * and "oh") stay separate this way. Sharp resonances only, lowest first.
 */
export function formants(a: Float64Array, sampleRate: number): number[] {
  const p = a.length - 1;
  // Durand–Kerner on z^p + a1 z^(p-1) + … + ap.
  const re = new Float64Array(p);
  const im = new Float64Array(p);
  for (let i = 0; i < p; i += 1) {
    const angle = (2 * Math.PI * i) / p + 0.4;
    re[i] = 0.9 * Math.cos(angle);
    im[i] = 0.9 * Math.sin(angle);
  }
  for (let iter = 0; iter < 80; iter += 1) {
    let moved = 0;
    for (let i = 0; i < p; i += 1) {
      // Evaluate the polynomial at root i (Horner).
      let vr = 1;
      let vi = 0;
      for (let k = 1; k <= p; k += 1) {
        const nr = vr * re[i]! - vi * im[i]! + a[k]!;
        vi = vr * im[i]! + vi * re[i]!;
        vr = nr;
      }
      // Divide by the product of differences to the other roots.
      let dr = 1;
      let di = 0;
      for (let j = 0; j < p; j += 1) {
        if (j === i) continue;
        const xr = re[i]! - re[j]!;
        const xi = im[i]! - im[j]!;
        const nr = dr * xr - di * xi;
        di = dr * xi + di * xr;
        dr = nr;
      }
      const den = dr * dr + di * di || 1e-12;
      const qr = (vr * dr + vi * di) / den;
      const qi = (vi * dr - vr * di) / den;
      re[i] = re[i]! - qr;
      im[i] = im[i]! - qi;
      moved = Math.max(moved, Math.abs(qr) + Math.abs(qi));
    }
    if (moved < 1e-9) break;
  }
  const out: number[] = [];
  for (let i = 0; i < p; i += 1) {
    if (im[i]! <= 0) continue;
    const radius = Math.hypot(re[i]!, im[i]!);
    const frequency = (Math.atan2(im[i]!, re[i]!) * sampleRate) / (2 * Math.PI);
    const bandwidth = (-Math.log(Math.max(radius, 1e-6)) * sampleRate) / Math.PI;
    if (frequency > 90 && bandwidth < 500) out.push(frequency);
  }
  return out.sort((x, y) => x - y);
}

/** First two formants in the ranges vowels use, or null when the frame isn't voiced clearly. */
export function f1f2(frame: Float32Array, sampleRate: number): [number, number] | null {
  // Work near 11 kHz (formants up to ~5.5 kHz, as Praat does for female voices).
  const step = Math.max(1, Math.round(sampleRate / 11025));
  const rate = sampleRate / step;
  const n = Math.floor(frame.length / step);
  if (n < 128) return null;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    let sum = 0;
    for (let j = 0; j < step; j += 1) sum += frame[i * step + j]!;
    x[i] = sum / step;
  }
  // Pre-emphasis and a Hamming window.
  for (let i = n - 1; i > 0; i -= 1) x[i] = x[i]! - 0.94 * x[i - 1]!;
  for (let i = 0; i < n; i += 1) x[i] = x[i]! * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1)));
  const a = lpc(x, 10);
  if (!a) return null;
  const peaks = formants(a, rate).filter((f) => f > 200 && f < 3800);
  const first = peaks.find((f) => f >= 250 && f <= 1100);
  if (first === undefined) return null;
  const second = peaks.find((f) => f > first + 250 && f >= 750 && f <= 3600);
  if (second === undefined) return null;
  return [first, second];
}

/**
 * Blend weights over the five shapes from (F1, F2), summing to 1.
 *
 * Rather than snapping to the nearest textbook vowel (fragile on real voices:
 * Japanese "u" is unrounded, TTS vowels drift), map the two things viewers
 * actually read on a face: how open the jaw is (F1) and whether the lips
 * spread or round (F2).
 */
export function vowelBlend(f1: number, f2: number): Visemes {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  // Calibrated on measured estimates, which read F1 ~100 Hz high on a pitched
  // voice: ~450 Hz ≈ closed (i, u) … ~730+ Hz wide open (a).
  const jaw = clamp((f1 - 380) / 350);
  const spread = clamp((f2 - 1650) / 600); // high F2: lips spread (e, i)
  const round = clamp((1550 - f2) / 550); // low F2: lips round (o, u)
  const neutral = clamp(1 - spread - round);
  const raw: Visemes = {
    aa: jaw * neutral + 0.05,
    ee: spread * jaw,
    ih: spread * (1 - jaw),
    oh: round * jaw,
    ou: round * (1 - jaw),
  };
  const total = raw.aa + raw.ee + raw.ih + raw.oh + raw.ou || 1;
  return {
    aa: raw.aa / total,
    ee: raw.ee / total,
    ih: raw.ih / total,
    oh: raw.oh / total,
    ou: raw.ou / total,
  };
}

/** Root-mean-square loudness of a frame (0..1). */
export function loudness(frame: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < frame.length; i += 1) sum += frame[i]! * frame[i]!;
  return Math.sqrt(sum / Math.max(frame.length, 1));
}

/**
 * Mouth shape for one frame: vowel blend scaled by how open the mouth should
 * be. Quiet or unvoiced frames (consonants, breaths) close toward neutral.
 */
export function visemesFor(frame: Float32Array, sampleRate: number): { open: number; shape: Visemes } {
  const level = loudness(frame);
  const open = Math.min(1, Math.max(0, (level - 0.008) * 7));
  if (open <= 0) return { open: 0, shape: CLOSED };
  const formant = f1f2(frame, sampleRate);
  // Unclear frame: a neutral, half-open "aa"-ish shape so the mouth still moves.
  const shape = formant ? vowelBlend(formant[0], formant[1]) : { ...CLOSED, aa: 0.6, oh: 0.2, ee: 0.2 };
  return { open, shape };
}
