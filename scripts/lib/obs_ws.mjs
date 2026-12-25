import crypto from 'node:crypto';

const OP_HELLO = 0;
const OP_IDENTIFY = 1;
const OP_IDENTIFIED = 2;
const OP_EVENT = 5;
const OP_REQUEST = 6;
const OP_REQUEST_RESPONSE = 7;

// Subscribe to all standard non-high-volume events (General, Scenes, Inputs, Outputs, etc.)
const DEFAULT_EVENT_SUBS = 0x7ff;

/**
 * Computes the OBS WebSocket v5 authentication string:
 * base64(sha256(base64(sha256(password + salt)) + challenge))
 */
export function computeObsAuth(password, salt, challenge) {
  const secret = crypto.createHash('sha256').update(`${password}${salt}`, 'utf8').digest('base64');
  return crypto.createHash('sha256').update(`${secret}${challenge}`, 'utf8').digest('base64');
}

function tryOpenSocket(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      done(reject, new Error(`OBS WS connect timeout (${timeoutMs}ms)`));
    }, timeoutMs);
    ws.addEventListener('open', () => done(resolve, ws), { once: true });
    ws.addEventListener('error', () => done(reject, new Error('OBS WS connection refused')), { once: true });
  });
}

const OBS_WS_READY_LOG_RE = /obs-websocket.*(?:started|listening|port)|WebSocketServer::Start/i;

/**
 * Shared event-wakeup + bounded-retry + process-exit fail-fast state machine for external OBS IPC.
 * Immediately wakes on `subscribeWakeup`, closes/cleans late in-flight results after settlement,
 * and queues a wakeup received mid-attempt so it re-tries immediately on failure.
 */
export function retryWithWakeup({
  attempt,
  proc = null,
  timeoutMs = 15000,
  fallbackMs = 200,
  exitError = (code) => new Error(`Process exited (code=${code}) before ready`),
  timeoutError = () => new Error(`Readiness timeout (${timeoutMs}ms)`),
  subscribeWakeup = null,
  onLateResult = null,
}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let inFlight = false;
    let retryQueued = false;
    let retryTimer = null;
    let lastErr = null;
    let unsubWakeup = null;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(retryTimer);
      clearTimeout(watchdog);
      unsubWakeup?.();
      proc?.off('exit', onExit);
      fn(val);
    };
    const onExit = (code) => finish(reject, exitError(code));
    const watchdog = setTimeout(() => finish(reject, lastErr || timeoutError()), Math.max(1, timeoutMs));
    watchdog.unref?.();
    if (proc && (proc.exitCode !== null || proc.signalCode !== null)) {
      onExit(proc.exitCode);
      return;
    }

    const trigger = () => {
      if (settled) return;
      if (inFlight) {
        retryQueued = true;
        return;
      }
      clearTimeout(retryTimer);
      retryTimer = null;
      inFlight = true;
      retryQueued = false;
      Promise.resolve()
        .then(attempt)
        .then(
          (res) => {
            inFlight = false;
            if (settled) {
              onLateResult?.(res);
              return;
            }
            finish(resolve, res);
          },
          (err) => {
            inFlight = false;
            if (settled) return;
            lastErr = err;
            if (retryQueued) {
              retryQueued = false;
              trigger();
              return;
            }
            retryTimer = setTimeout(trigger, fallbackMs);
            retryTimer.unref?.();
          }
        );
    };

    unsubWakeup = subscribeWakeup?.(trigger) || null;
    proc?.once('exit', onExit);
    trigger();
  });
}

function waitForSocketOpen(url, deadlineMs, proc = null) {
  return retryWithWakeup({
    proc,
    timeoutMs: Math.max(1, deadlineMs - Date.now()),
    fallbackMs: 200,
    exitError: (code) => new Error(`OBS exited (code=${code}) before WebSocket became reachable at ${url}`),
    timeoutError: () => new Error(`OBS WebSocket unreachable at ${url}`),
    attempt: () => tryOpenSocket(url, Math.max(250, Math.min(1500, deadlineMs - Date.now()))),
    onLateResult: (ws) => {
      try {
        ws?.close();
      } catch {}
    },
    subscribeWakeup: (wake) => {
      if (!proc) return null;
      const onLog = (chunk) => {
        if (OBS_WS_READY_LOG_RE.test(chunk.toString('utf8'))) wake();
      };
      proc.stdout?.on('data', onLog);
      proc.stderr?.on('data', onLog);
      return () => {
        proc.stdout?.off('data', onLog);
        proc.stderr?.off('data', onLog);
      };
    },
  });
}

function performHandshake(ws, password, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let helloInfo = null;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.removeEventListener('message', onMsg);
      ws.removeEventListener('close', onClose);
      fn(val);
    };
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      done(reject, new Error(`OBS WS handshake timeout (${timeoutMs}ms)`));
    }, timeoutMs);
    const onClose = (ev) => done(reject, new Error(`OBS WS closed during handshake (code=${ev.code})`));
    const onMsg = (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.op === OP_HELLO) {
        helloInfo = msg.d;
        const identify = { rpcVersion: 1, eventSubscriptions: DEFAULT_EVENT_SUBS };
        if (msg.d?.authentication) {
          identify.authentication = computeObsAuth(
            password,
            msg.d.authentication.salt,
            msg.d.authentication.challenge
          );
        }
        ws.send(JSON.stringify({ op: OP_IDENTIFY, d: identify }));
      } else if (msg.op === OP_IDENTIFIED) {
        done(resolve, { hello: helloInfo, negotiatedRpcVersion: msg.d?.negotiatedRpcVersion ?? 1 });
      }
    };
    ws.addEventListener('message', onMsg);
    ws.addEventListener('close', onClose);
  });
}

function createClientHandle(ws, handshake) {
  let nextReqId = 1;
  const pending = new Map();
  const listeners = new Set();

  ws.addEventListener('message', (ev) => {
    let msg;
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    if (msg.op === OP_REQUEST_RESPONSE) {
      const entry = pending.get(msg.d?.requestId);
      if (!entry) return;
      pending.delete(msg.d.requestId);
      clearTimeout(entry.timer);
      const st = msg.d.requestStatus;
      if (st?.result) entry.resolve(msg.d.responseData || {});
      else entry.reject(new Error(`OBS ${msg.d.requestType} failed (${st?.code}): ${st?.comment || 'unknown'}`));
      return;
    }
    if (msg.op === OP_EVENT) {
      for (const fn of listeners) fn(msg.d.eventType, msg.d.eventData || {});
    }
  });

  ws.addEventListener('close', () => {
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('OBS WebSocket closed while request in flight'));
    }
    pending.clear();
  });

  function call(requestType, requestData = {}, timeoutMs = 15000) {
    const requestId = `req-${nextReqId++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error(`OBS ${requestType} timeout (${timeoutMs}ms)`));
      }, timeoutMs);
      pending.set(requestId, { resolve, reject, timer });
      ws.send(JSON.stringify({ op: OP_REQUEST, d: { requestType, requestId, requestData } }));
    });
  }

  function waitForEvent(eventType, predicate = () => true, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        listeners.delete(onEv);
        reject(new Error(`OBS event ${eventType} timeout (${timeoutMs}ms)`));
      }, timeoutMs);
      const onEv = (type, data) => {
        if (type !== eventType || !predicate(data)) return;
        clearTimeout(timer);
        listeners.delete(onEv);
        resolve(data);
      };
      listeners.add(onEv);
    });
  }

  function close() {
    try {
      ws.close();
    } catch {}
  }

  return {
    handshake,
    call,
    waitForEvent,
    onEvent: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    close,
  };
}

/**
 * Connects and authenticates to an OBS WebSocket v5 server (zero external npm deps).
 */
export async function connectObsWs({ host = '127.0.0.1', port, password = '', timeoutMs = 15000, proc = null }) {
  const url = `ws://${host}:${port}`;
  const deadline = Date.now() + timeoutMs;
  const ws = await waitForSocketOpen(url, deadline, proc);
  const handshake = await performHandshake(ws, password, Math.max(2000, deadline - Date.now()));
  return createClientHandle(ws, handshake);
}
