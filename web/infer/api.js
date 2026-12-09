// 서버 호출. 모든 호출의 상태 코드·소요 시간을 로그로 남깁니다.
import { sessionId, makeId, info, warn } from '../log/logger.js';

async function post(path, body, timeoutMs) {
  const rid = makeId();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = performance.now();
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': rid },
      body: JSON.stringify({ session_id: sessionId(), ...body }),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    const ms = Math.round(performance.now() - started);
    (response.ok ? info : warn)('api_response', { path, rid, status: response.status, ms });
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`${path} 응답 시간 초과(${timeoutMs / 1000}초)`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchCatalog() {
  const response = await fetch('/api/catalog');
  if (!response.ok) throw new Error(`catalog HTTP ${response.status}`);
  return response.json();
}

export const identify = (payload) => post('/api/identify', payload, 90000);
export const saveResult = (payload) => post('/api/result', payload, 15000);
