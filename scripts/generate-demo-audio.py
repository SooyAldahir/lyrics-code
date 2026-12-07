#!/usr/bin/env python3
"""
Synthesize a clean, atmospheric cyberpunk/synthwave demo track (WAV + MP3)
with clear musical structure: Intro (0-4s), Verse (4-12s), Build (12-16s),
Chorus/Drop (16-24s), Outro (24-28s) for testing & demonstration.
"""
import math
import os
import struct
import subprocess
import wave

SAMPLE_RATE = 44100
DURATION = 28.0
BPM = 112.0
BEAT_SEC = 60.0 / BPM


def clamp(v, lo=-1.0, hi=1.0):
    return max(lo, min(hi, v))


def midi_to_freq(m):
    return 440.0 * (2.0 ** ((m - 69.0) / 12.0))


def generate_wav(path):
    n_samples = int(SAMPLE_RATE * DURATION)
    # Chord progression in A minor / F major / C major / G major (cyberpunk nocturnal)
    chords = [
        [45, 52, 57, 60, 64],  # Am
        [41, 48, 53, 57, 60],  # Fmaj7
        [48, 55, 60, 64, 67],  # C
        [43, 50, 55, 59, 62],  # G
    ]
    arp_notes = [
        [57, 60, 64, 67, 64, 60],
        [53, 57, 60, 64, 60, 57],
        [60, 64, 67, 72, 67, 64],
        [55, 59, 62, 67, 62, 59],
    ]

    frames = bytearray()
    noise_seed = 1234567

    for i in range(n_samples):
        t = i / SAMPLE_RATE
        beat_pos = t / BEAT_SEC
        beat_idx = int(beat_pos)
        beat_frac = beat_pos - beat_idx
        bar_idx = (beat_idx // 4) % 4
        sixteenth_idx = int(beat_pos * 4)
        sixteenth_frac = (beat_pos * 4) - sixteenth_idx

        # Musical sections envelope
        if t < 4.0:
            section_energy = 0.35 + 0.15 * (t / 4.0)
            kick_on = False
            snare_on = False
            arp_on = True
        elif t < 12.0:
            section_energy = 0.65
            kick_on = True
            snare_on = True
            arp_on = True
        elif t < 16.0:
            # Build
            section_energy = 0.72 + 0.28 * ((t - 12.0) / 4.0)
            kick_on = True
            snare_on = True
            arp_on = True
        elif t < 24.0:
            # Chorus / Drop
            section_energy = 1.0
            kick_on = True
            snare_on = True
            arp_on = True
        else:
            # Outro fade
            section_energy = max(0.0, 1.0 - (t - 24.0) / 4.0) * 0.7
            kick_on = False
            snare_on = False
            arp_on = True

        # 1. Warm sub-bass & pad
        chord = chords[bar_idx]
        bass_freq = midi_to_freq(chord[0] - 12)
        bass = math.sin(2.0 * math.pi * bass_freq * t) * 0.32
        bass += math.sin(2.0 * math.pi * bass_freq * 2.0 * t) * 0.12

        # Sidechain pump on beats
        pump = 1.0 - 0.55 * math.exp(-beat_frac * 6.0) if kick_on else 1.0
        bass *= pump

        # Pad (soft saw-ish harmonic stack)
        pad = 0.0
        for note in chord[1:4]:
            f = midi_to_freq(note)
            pad += (
                0.65 * math.sin(2.0 * math.pi * f * t)
                + 0.22 * math.sin(2.0 * math.pi * f * 2.002 * t)
                + 0.12 * math.sin(2.0 * math.pi * f * 0.998 * t)
            )
        pad = (pad / 3.0) * 0.22 * (0.5 + 0.5 * section_energy) * pump

        # 2. Cyberpunk Pluck Arpeggio (16th notes)
        arp = 0.0
        if arp_on:
            arp_seq = arp_notes[bar_idx]
            arp_midi = arp_seq[sixteenth_idx % len(arp_seq)]
            if t >= 16.0 and t < 24.0:
                arp_midi += 12  # octave lift in chorus
            af = midi_to_freq(arp_midi)
            arp_env = math.exp(-sixteenth_frac * 5.2)
            arp = (
                0.6 * math.sin(2.0 * math.pi * af * t)
                + 0.3 * math.sin(2.0 * math.pi * af * 2.0 * t)
                + 0.1 * math.sin(2.0 * math.pi * af * 3.0 * t)
            ) * arp_env * 0.22 * section_energy

        # 3. Kick drum on beats 0, 1, 2, 3
        kick = 0.0
        if kick_on:
            kt = beat_frac * BEAT_SEC
            if kt < 0.22:
                k_freq = 44.0 + 130.0 * math.exp(-kt * 32.0)
                k_env = math.exp(-kt * 14.0)
                kick = math.sin(2.0 * math.pi * k_freq * kt) * k_env * 0.52

        # 4. Crisp electronic snare / hat (deterministic LCG noise)
        noise_seed = (1103515245 * noise_seed + 12345) & 0x7FFFFFFF
        white = (noise_seed / 0x3FFFFFFF) - 1.0

        perc = 0.0
        if snare_on and (beat_idx % 2 == 1):
            st = beat_frac * BEAT_SEC
            if st < 0.18:
                s_env = math.exp(-st * 22.0)
                s_tone = math.sin(2.0 * math.pi * 185.0 * st) * 0.35
                perc += (white * 0.45 + s_tone) * s_env * 0.35 * section_energy

        # Off-beat hi-hat
        if kick_on:
            ht = ((beat_pos * 2) - int(beat_pos * 2)) * (BEAT_SEC * 0.5)
            if ht < 0.06:
                perc += white * math.exp(-ht * 65.0) * 0.10 * section_energy

        # Global fade in/out
        fade_in = min(1.0, t / 0.4)
        fade_out = min(1.0, (DURATION - t) / 0.6)
        master = (bass + pad + arp + kick + perc) * fade_in * fade_out
        # Soft saturation
        master = math.tanh(master * 1.15) * 0.88

        sample_int = int(clamp(master) * 32767.0)
        frames += struct.pack("<hh", sample_int, sample_int)

    with wave.open(path, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(frames)


if __name__ == "__main__":
    out_dir = "/Users/aldahirballina/.gemini/antigravity/scratch/lyrics-as-code/public/demo"
    os.makedirs(out_dir, exist_ok=True)
    wav_path = os.path.join(out_dir, "neon-syntax-demo.wav")
    mp3_path = os.path.join(out_dir, "neon-syntax-demo.mp3")
    generate_wav(wav_path)
    subprocess.run(
        ["ffmpeg", "-y", "-i", wav_path, "-c:a", "libmp3lame", "-b:a", "192k", mp3_path],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    os.remove(wav_path)
    print(f"Generated {mp3_path}")
