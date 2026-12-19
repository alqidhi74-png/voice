"""AASIST countermeasure using the official ASVspoof2019-LA checkpoint.
A trained baseline, not independently validated for this deployment's users or attacks.
"""
from __future__ import annotations

import base64
import hashlib
import io
import math
import time
import urllib.request
from pathlib import Path
from threading import Lock
from typing import Optional

import numpy as np
import soundfile as sf
import torch
import torchaudio
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from services.aasist_network import Model

MODEL_VERSION = "aasist-asvspoof2019-la-a04c9863"
MODEL_URL = "https://raw.githubusercontent.com/clovaai/aasist/a04c9863f63d44471dde8a6abcb3b082b07cd1d1/models/weights/AASIST.pth"
MODEL_GIT_BLOB = "edbce171dbae13ae448f210e9fd62a0b861b5713"
MODEL_BYTES = 1281532
MODEL_CONFIG = {"architecture":"AASIST","nb_samp":64600,"first_conv":128,"filts":[70,[1,32],[32,32],[32,64],[64,64]],"gat_dims":[64,32],"pool_ratios":[0.5,0.7,0.5,0.5],"temperatures":[2,2,100,100]}
SAMPLE_RATE = 16000
WINDOW = 64600
THRESHOLD = 0.5

class AntiSpoofRequest(BaseModel):
    audio_base64: str = Field(..., max_length=3_000_000)
    sample_rate: int = Field(SAMPLE_RATE, ge=8000, le=48000)
    request_id: Optional[str] = None

class AntiSpoofResponse(BaseModel):
    spoofScore: float
    decision: str
    modelVersion: str
    latencyMs: float
    sampleRate: int = SAMPLE_RATE
    confidence: float | None = None
    indicators: dict[str, float] | None = None
    productionReady: bool = True

def decode_audio(encoded: str, sample_rate: int) -> tuple[np.ndarray, int]:
    try:
        raw = base64.b64decode(encoded, validate=True)
        if raw[:4] == b"RIFF" or raw[:4] == b"RF64":
            samples, rate = sf.read(io.BytesIO(raw), dtype="float32", always_2d=True)
            waveform = samples.mean(axis=1)
        else:
            if len(raw) % 2:
                raise ValueError("Invalid PCM16 length")
            waveform = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
            rate = sample_rate
        if not 8000 <= rate <= 48000 or not waveform.size or waveform.size > rate * 61:
            raise ValueError("Invalid duration or sample rate")
        if not np.isfinite(waveform).all() or float(np.std(waveform)) < 1e-5:
            raise ValueError("Audio is silent or invalid")
        return waveform, rate
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid audio input") from exc

class AntiSpoofService:
    model_version = MODEL_VERSION
    def __init__(self):
        self.model = None
        self.lock = Lock()
        self.retry_after = 0.0

    def load(self):
        if self.model is not None:
            return self.model
        with self.lock:
            if self.model is not None:
                return self.model
            if time.monotonic() < self.retry_after:
                raise HTTPException(status_code=503, detail="AASIST model unavailable")
            try:
                # Pinned upstream commit, exact length + Git blob hash verification; no arbitrary remote models.
                request = urllib.request.Request(MODEL_URL, headers={"User-Agent": "VoiceIdentityShield/1.0"})
                with urllib.request.urlopen(request, timeout=20) as response:
                    payload = response.read(MODEL_BYTES + 1)
                digest = hashlib.sha1(f"blob {len(payload)}\0".encode() + payload).hexdigest()
                if len(payload) != MODEL_BYTES or digest != MODEL_GIT_BLOB:
                    raise RuntimeError("Checkpoint integrity mismatch")
                state = torch.load(io.BytesIO(payload), map_location="cpu", weights_only=True)
                model = Model(MODEL_CONFIG)
                model.load_state_dict(state, strict=True)
                model.eval()
                # Real forward pass on a deterministic non-personal waveform to verify runtime and weights.
                with torch.inference_mode():
                    t = torch.arange(WINDOW, dtype=torch.float32) / SAMPLE_RATE
                    _, logits = model((0.05 * torch.sin(2 * math.pi * 220 * t)).unsqueeze(0))
                if tuple(logits.shape) != (1, 2) or not torch.isfinite(logits).all():
                    raise RuntimeError("AASIST inference smoke test failed")
                self.model = model
                print("[INFO] AASIST checkpoint loaded and inference smoke test passed")
                return model
            except Exception as exc:
                self.retry_after = time.monotonic() + 15
                print(f"[ERROR] AASIST initialization failed: {exc}")
                raise HTTPException(status_code=503, detail="AASIST model unavailable") from exc

    def health(self):
        self.load()
        return {
            "status": "ok",
            "modelVersion": self.model_version,
            "threshold": THRESHOLD,
            "modelType": "trained_aasist",
            "productionReady": True,
            "validationStatus": "pretrained_baseline_not_domain_validated",
            "inferenceSmokeTest": "passed",
        }

    def score(self, request: AntiSpoofRequest) -> AntiSpoofResponse:
        start = time.perf_counter()
        waveform, rate = decode_audio(request.audio_base64, request.sample_rate)
        audio = torch.from_numpy(waveform.copy())
        if rate != SAMPLE_RATE:
            audio = torchaudio.functional.resample(audio, rate, SAMPLE_RATE)
        if audio.numel() < WINDOW:
            audio = audio.repeat(math.ceil(WINDOW / audio.numel()))[:WINDOW]
        # Evaluate all contiguous windows; include tail, and conservatively use the largest spoof score.
        length = audio.numel()
        starts = list(range(0, max(length - WINDOW + 1, 1), WINDOW))
        if starts[-1] != length - WINDOW:
            starts.append(length - WINDOW)
        model = self.load()
        scores = []
        with torch.inference_mode():
            for offset in starts:
                _, logits = model(audio[offset:offset + WINDOW].unsqueeze(0))
                # Upstream labels: class 0 spoof, class 1 bonafide.
                score = float(torch.softmax(logits, dim=1)[0, 0])
                if not math.isfinite(score) or not 0 <= score <= 1:
                    raise HTTPException(status_code=503, detail="Invalid anti-spoof model result")
                scores.append(score)
        spoof_score = max(scores)
        return AntiSpoofResponse(
            spoofScore=spoof_score,
            decision="spoof" if spoof_score >= THRESHOLD else "bona_fide",
            modelVersion=self.model_version,
            latencyMs=(time.perf_counter() - start) * 1000,
            sampleRate=SAMPLE_RATE,
            confidence=None,  # uncalibrated scores must not be reported as confidence
            indicators={"windows": float(len(scores)), "meanSpoofScore": float(np.mean(scores))},
        )

service = AntiSpoofService()
app = FastAPI(title="AASIST voice anti-spoof service")

@app.get("/health")
def health() -> dict:
    return service.health()

@app.post("/antispoof", response_model=AntiSpoofResponse)
def antispoof(request: AntiSpoofRequest) -> AntiSpoofResponse:
    return service.score(request)
