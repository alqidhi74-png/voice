"""Combined Vercel entrypoint for the internal ML service."""

from fastapi import FastAPI, HTTPException

from services.antispoof_service import (
    AntiSpoofRequest,
    AntiSpoofResponse,
    service as antispoof_service,
)
from services.embedding_service import (
    EmbedRequest,
    EmbedResponse,
    service as embedding_service,
)


app = FastAPI(
    title="Voice Identity Shield ML Service",
    version="1.0.0",
    description="Internal speaker-embedding and anti-spoof inference service.",
)


@app.get("/health")
async def health() -> dict:
    return {
        "status": "ok",
        "embeddingModelVersion": embedding_service.model_version,
        "antiSpoofModelVersion": antispoof_service.model_version,
    }


@app.get("/health/embedding")
async def embedding_health() -> dict:
    if embedding_service.model.classifier is None:
        raise HTTPException(status_code=503, detail="Speaker embedding model unavailable")
    return {
        "status": "ok",
        "modelVersion": embedding_service.model_version,
        "embeddingDim": embedding_service.model.embedding_dim,
    }


@app.get("/health/antispoof")
async def antispoof_health() -> dict:
    return {
        "status": "ok",
        "modelVersion": antispoof_service.model_version,
        "threshold": antispoof_service.model.threshold,
        "modelType": "heuristic_placeholder",
        "productionReady": False,
    }


@app.post("/embed", response_model=EmbedResponse)
async def embed(request: EmbedRequest) -> EmbedResponse:
    return embedding_service.embed(request)


@app.post("/batch/embed")
async def batch_embed(requests: list[EmbedRequest]) -> dict:
    responses = [embedding_service.embed(item) for item in requests]
    return {
        "results": [response.model_dump() for response in responses],
        "count": len(responses),
    }


@app.post("/antispoof", response_model=AntiSpoofResponse)
async def antispoof(request: AntiSpoofRequest) -> AntiSpoofResponse:
    return antispoof_service.score(request)
