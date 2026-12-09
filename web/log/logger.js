// 로그: 브라우저 콘솔 + 화면 로그 패널 + 서버(/api/log) 전송.
// 폰에 개발자 도구를 연결하지 않아도 서버의 logs/client.jsonl에서 같은 내용을 볼 수 있습니다.

const FLUSH_INTERVAL_MS = 3000;
const MAX_BATCH = 50;
const MAX_QUEUE = 2000;
const PANEL_LINES = 60;

export function makeId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

const SESSION_ID = makeId();
let measurementId = null;
let panel = null;
const queue = [];
const panelLines = [];

export const sessionId = () => SESSION_ID;
export function setMeasurement(id) {
  measurementId = id;
}

export function log(level, event, data = {}) {
  const entry = {
    ts: new Date().toISOString(),
    t_ms: Math.round(performance.now()),
    level,
    event,
    measurement: measurementId,
    data,
  };
  (console[level] || console.log)(`[${level}] ${event}`, data);
  queue.push(entry);
  if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
  appendToPanel(entry);
  if (queue.length >= MAX_BATCH || level === 'error') flush();
}

export const debug = (event, data) => log('debug', event, data);
export const info = (event, data) => log('info', event, data);
export const warn = (event, data) => log('warn', event, data);
export const error = (event, data) => log('error', event, data);

export async function flush(useBeacon = false) {
  if (!queue.length) return;
  const entries = queue.splice(0, MAX_BATCH);
  const body = JSON.stringify({ session_id: SESSION_ID, entries });
  if (useBeacon && navigator.sendBeacon) {
    navigator.sendBeacon('/api/log', body);
  } else {
    try {
      const r = await fetch('/api/log', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        keepalive: true,
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
    } catch (e) {
      queue.unshift(...entries); // 다음 주기에 다시 보냄
      console.warn('log flush failed', e);
      return;
    }
  }
  if (queue.length) flush(useBeacon);
}

function shortData(data) {
  const text = JSON.stringify(data);
  return text && text !== '{}' ? (text.length > 160 ? text.slice(0, 157) + '...' : text) : '';
}

function appendToPanel(entry) {
  if (!panel) return;
  const time = entry.ts.slice(11, 19);
  panelLines.push(`${time} ${entry.level.toUpperCase().padEnd(5)} ${entry.event} ${shortData(entry.data)}`);
  if (panelLines.length > PANEL_LINES) panelLines.shift();
  panel.textContent = panelLines.join('\n');
  panel.scrollTop = panel.scrollHeight;
}

export function initLogger(panelElement) {
  panel = panelElement;
  setInterval(() => flush(), FLUSH_INTERVAL_MS);
  window.addEventListener('error', (e) =>
    error('window_error', { message: e.message, source: e.filename, line: e.lineno, col: e.colno }));
  window.addEventListener('unhandledrejection', (e) =>
    error('unhandled_rejection', { reason: String(e.reason?.stack || e.reason) }));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush(true);
  });
  window.addEventListener('pagehide', () => flush(true));
  info('app_start', {
    session: SESSION_ID,
    userAgent: navigator.userAgent,
    screen: [screen.width, screen.height],
    viewport: [innerWidth, innerHeight],
    dpr: devicePixelRatio,
    webxr: 'xr' in navigator,
  });
}
