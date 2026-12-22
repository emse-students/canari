"""Scores the recordings `bench.mjs` wrote against the source speech: STOI (intelligibility, 0..1,
higher is better), extended STOI, and a log-spectral distance in dB (lower is better), all at 16 kHz.

    python -I tools/voice-encode-quality/score.py F:/scratch/aud/speech.wav F:/scratch/work

Needs numpy, scipy, soundfile and pystoi (pip --user) and ffmpeg. The recording starts a few tens
of milliseconds after the source: the two are aligned by cross-correlation before scoring.
"""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from pystoi import stoi
from scipy.signal import correlate, stft

SR = 16000


def load16k(path: Path) -> np.ndarray:
    """Decodes any container ffmpeg knows to mono 16 kHz float samples."""
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
        capture_output=True,
        check=True,
    ).stdout
    return np.frombuffer(raw, dtype=np.float32)


def align(ref: np.ndarray, dec: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Trims both to the overlap after finding the lag of `dec` against `ref`."""
    n = min(len(ref), len(dec), SR * 12)
    corr = correlate(dec[: SR * 12], ref[: SR * 12], mode="full", method="fft")
    lag = int(np.argmax(corr)) - (min(len(ref), SR * 12) - 1)
    if lag > 0:
        dec = dec[lag:]
    else:
        ref = ref[-lag:]
    n = min(len(ref), len(dec))
    return ref[:n], dec[:n]


def lsd(ref: np.ndarray, dec: np.ndarray) -> float:
    """Mean log-spectral distance in dB over the frames that carry speech energy."""
    _, _, a = stft(ref, SR, nperseg=512)
    _, _, b = stft(dec, SR, nperseg=512)
    la = 20 * np.log10(np.abs(a) + 1e-6)
    lb = 20 * np.log10(np.abs(b) + 1e-6)
    loud = la.max(axis=0) > la.max() - 40
    return float(np.sqrt(((la - lb) ** 2).mean(axis=0))[loud].mean())


def main() -> None:
    source, work = Path(sys.argv[1]), Path(sys.argv[2])
    ref_all = load16k(source)
    rows = json.loads((work / "rec.json").read_text())
    for row in rows:
        ref, dec = align(ref_all, load16k(work / "rec" / row["file"]))
        row["stoi"] = float(stoi(ref, dec, SR))
        row["estoi"] = float(stoi(ref, dec, SR, extended=True))
        row["lsd"] = lsd(ref, dec)
        row["kbps"] = row["bytes"] * 8 / row["seconds"] / 1000
        print(f'{row["file"]}: {row["kbps"]:.1f} kb/s stoi {row["stoi"]:.4f} estoi {row["estoi"]:.4f} lsd {row["lsd"]:.2f}')
    (work / "scores.json").write_text(json.dumps(rows, indent=1))


if __name__ == "__main__":
    main()
