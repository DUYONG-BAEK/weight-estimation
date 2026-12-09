# 앱 서버 이미지: 웹 페이지 서빙 + VLM 중계 + 로그 기록 (GPU 불필요)
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8080 \
    LOG_DIR=/app/logs

WORKDIR /app
COPY server/requirements.txt server/requirements.txt
RUN pip install --no-cache-dir -r server/requirements.txt

COPY server/ server/
COPY web/ web/
COPY data/ data/
RUN mkdir -p /app/logs && chmod 777 /app/logs

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/catalog', timeout=3)" || exit 1

WORKDIR /app/server
CMD ["python", "app.py"]
