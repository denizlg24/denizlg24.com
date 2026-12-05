"use client";

export type SoundName =
  | "throw"
  | "hit"
  | "step"
  | "poof"
  | "blip"
  | "open"
  | "achievement"
  | "levelup"
  | "talk";

const MUTE_KEY = "denizlg24:quest-muted";

let audio: AudioContext | null = null;
let muted: boolean | null = null;

export function isMuted() {
  if (muted === null) {
    try {
      muted = localStorage.getItem(MUTE_KEY) === "1";
    } catch {
      muted = false;
    }
  }
  return muted;
}

export function setMuted(value: boolean) {
  muted = value;
  try {
    localStorage.setItem(MUTE_KEY, value ? "1" : "0");
  } catch {}
}

function ctx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!audio) {
    try {
      audio = new AudioContext();
    } catch {
      return null;
    }
  }
  if (audio.state === "suspended") void audio.resume();
  return audio;
}

function tone(
  freq: number,
  start: number,
  duration: number,
  type: OscillatorType,
  volume: number,
  slideTo?: number,
) {
  const a = ctx();
  if (!a) return;
  const t0 = a.currentTime + start;
  const osc = a.createOscillator();
  const gain = a.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo)
    osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + duration);
  gain.gain.setValueAtTime(volume, t0);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(gain).connect(a.destination);
  osc.start(t0);
  osc.stop(t0 + duration + 0.02);
}

function noise(start: number, duration: number, volume: number) {
  const a = ctx();
  if (!a) return;
  const length = Math.floor(a.sampleRate * duration);
  const buffer = a.createBuffer(1, length, a.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1)
    data[i] = (Math.random() * 2 - 1) * (1 - i / length);
  const src = a.createBufferSource();
  const gain = a.createGain();
  const filter = a.createBiquadFilter();
  filter.type = "highpass";
  filter.frequency.value = 1800;
  src.buffer = buffer;
  gain.gain.value = volume;
  src.connect(filter).connect(gain).connect(a.destination);
  src.start(a.currentTime + start);
}

// E major arpeggios: bright, sleigh-bell adjacent.
const JINGLE = [659.25, 830.61, 987.77, 1318.51];

export function play(name: SoundName) {
  if (isMuted()) return;
  switch (name) {
    case "step":
      noise(0, 0.035, 0.02);
      return;
    case "throw":
      tone(520, 0, 0.12, "square", 0.04, 260);
      return;
    case "poof":
      noise(0, 0.12, 0.05);
      return;
    case "hit":
      noise(0, 0.15, 0.07);
      tone(330, 0.02, 0.18, "square", 0.05, 120);
      return;
    case "blip":
      tone(880, 0, 0.06, "square", 0.03);
      return;
    case "talk":
      tone(420 + Math.random() * 80, 0, 0.04, "triangle", 0.035);
      return;
    case "open":
      JINGLE.forEach((f, i) => tone(f, i * 0.07, 0.22, "square", 0.04));
      noise(0, 0.25, 0.03);
      return;
    case "achievement":
      [...JINGLE, 1661.22].forEach((f, i) =>
        tone(f, i * 0.09, 0.3, "triangle", 0.06),
      );
      return;
    case "levelup":
      [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5].forEach((f, i) =>
        tone(f, i * 0.08, 0.2, "square", 0.045),
      );
      return;
  }
}
