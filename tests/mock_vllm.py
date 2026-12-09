"""vLLM(OpenAI 호환 API) 흉내 서버. GPU 없이 서버 흐름과 로그를 확인할 때 씁니다.

실행: python tests/mock_vllm.py  (포트 8001)
POST /mode {"mode": "ok" | "fenced" | "bad" | "error"} 로 응답 형태를 바꿀 수 있습니다.
"""
import json

import uvicorn
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route

STATE = {"mode": "ok", "last_payload": None}

ANSWER = {
    "candidates": [
        {"category": "cardboard_box_empty", "material": "corrugated_board", "confidence": 0.62},
        {"category": "cardboard_box_packed", "material": "mixed_contents", "confidence": 0.3},
        {"category": "document_box", "material": "paper", "confidence": 0.08},
    ],
    "size_plausible": True,
    "note": "Brown corrugated box with tape on top.",
}


async def models(request):
    return JSONResponse({"data": [{"id": "Qwen/Qwen3-VL-8B-Instruct"}]})


async def chat(request):
    payload = await request.json()
    STATE["last_payload"] = payload
    problems = []
    if payload.get("response_format", {}).get("type") != "json_schema":
        problems.append("no json_schema response_format")
    user = payload["messages"][-1]["content"]
    if not any(part.get("type") == "image_url" for part in user):
        problems.append("no image in user message")
    if problems:
        return JSONResponse({"error": problems}, status_code=400)
    mode = STATE["mode"]
    if mode == "error":
        return JSONResponse({"error": "simulated failure"}, status_code=500)
    content = {
        "ok": json.dumps(ANSWER),
        "fenced": "Here you go:\n```json\n" + json.dumps(ANSWER) + "\n```",
        "bad": "I think it is a box.",
    }[mode]
    return JSONResponse({
        "choices": [{"message": {"role": "assistant", "content": content}}],
        "usage": {"prompt_tokens": 1234, "completion_tokens": 56},
    })


async def set_mode(request):
    STATE["mode"] = (await request.json())["mode"]
    return JSONResponse({"mode": STATE["mode"]})


async def last(request):
    return JSONResponse(STATE["last_payload"] or {})


app = Starlette(routes=[
    Route("/v1/models", models),
    Route("/v1/chat/completions", chat, methods=["POST"]),
    Route("/mode", set_mode, methods=["POST"]),
    Route("/last", last),
])

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8001, log_level="warning")
