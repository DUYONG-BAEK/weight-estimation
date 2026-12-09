#!/usr/bin/env bash
# Qwen3-VL-8B-Instruct를 OpenAI 호환 API(기본 포트 8000)로 띄웁니다.
# Qwen3-VL을 지원하는 vLLM 버전이 필요합니다. --limit-mm-per-prompt 형식은
# vLLM 버전에 따라 다를 수 있습니다(오래된 버전은 image=1 형식).
set -euo pipefail

MODEL="${VLLM_MODEL:-Qwen/Qwen3-VL-8B-Instruct}"
PORT="${VLLM_PORT:-8000}"
mkdir -p "$(dirname "$0")/../logs"

vllm serve "$MODEL" \
  --port "$PORT" \
  --max-model-len 16384 \
  --limit-mm-per-prompt '{"image": 1, "video": 0}' \
  --gpu-memory-utilization "${VLLM_GPU_UTIL:-0.90}" \
  2>&1 | tee -a "$(dirname "$0")/../logs/vllm.log"
