import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * dsh-model-router-gateway — Host half
 *
 * - Enumerate every model DSH can reach (via the llm service).
 * - Ordered fallback route groups: try models in sequence; on error / quota /
 *   rate-limit / timeout, silently switch to the next model in the chain.
 * - OpenAI-compatible gateway: /v1/models and /v1/chat/completions, protected
 *   by a gateway key, exposing route groups + selected local models to
 *   external callers (mobile AI apps and any OpenAI-compatible client).
 * - Optional LAN listener (publicPort) on 0.0.0.0 for non-loopback access.
 * - Admin JSON API backing the visual management card; all UI edits persist
 *   to a small state file next to the profile.
 *
 * Zero runtime dependencies: Node builtins + DSH services only, so the
 * package installs and runs identically on the desktop (Electron/asar) and
 * web deployments regardless of how the host resolves its own modules.
 */

export const name = 'dsh-model-router-gateway';

const NS = 'dsh-model-router-gateway';
const PRIMARY = '/api/model-router-gateway';
const LEGACY = '/api/model-router';

export const inject = ['llm'];

/**
 * Config schema, declared with a schemastery instance resolved at load time:
 * 1. the copy npm installed with this package (normal registry installs — it
 *    is a direct dependency, resolved by standard Node rules from here);
 * 2. the DSH installation inside app.asar (linked-dev / desktop fallback);
 * 3. none — Config stays undefined; apply() reads a plain-object config
 *    defensively, so the gateway still works without the schema surface.
 */
function loadSchema() {
  const usable = (mod) => {
    const z = mod && mod.default ? mod.default : mod;
    try {
      return z && typeof z.object === 'function' && typeof z.number().volatile === 'function';
    } catch {
      return false;
    }
  };
  const own = createRequire(import.meta.url);
  try {
    const z = own('@deepseek-ai/schemastery');
    if (usable(z)) return z;
  } catch {
    /* own chain missed */
  }
  if (process.resourcesPath) {
    try {
      const fromDsh = createRequire(
        path.join(process.resourcesPath, 'app.asar', 'dsh', 'package.json'),
      );
      const z = fromDsh('@deepseek-ai/schemastery');
      if (usable(z)) return z;
    } catch {
      /* not an Electron/asar layout */
    }
  }
  return undefined;
}

const schemaMod = loadSchema();

export const Config =
  schemaMod && typeof schemaMod.object === 'function'
    ? schemaMod.object({
        gatewayKey: schemaMod.string().default('').volatile(),
        defaultTimeoutMs: schemaMod.number().default(60000).volatile(),
        maxRetryPerModel: schemaMod.number().default(1).volatile(),
        failureCooldownMs: schemaMod.number().default(60000).volatile(),
        publicPort: schemaMod.number().default(0).volatile(),
        debugLog: schemaMod.boolean().default(false).volatile(),
        modelVisibility: schemaMod.dict(schemaMod.array(schemaMod.string())).default({}).volatile(),
        gatewayKeys: schemaMod
          .array(
            schemaMod.object({
              name: schemaMod.string().default(''),
              key: schemaMod.string().required(),
              route: schemaMod.string().default(''),
            }),
          )
          .default([])
          .volatile(),
        navEnabled: schemaMod.boolean().default(false).volatile(),
        routes: schemaMod
          .array(
            schemaMod.object({
              id: schemaMod.string().required(),
              name: schemaMod.string().default(''),
              models: schemaMod
                .array(
                  schemaMod.object({
                    provider: schemaMod.string().required(),
                    model: schemaMod.string().required(),
                  }),
                )
                .default([]),
              enabled: schemaMod.boolean().default(true),
            }),
          )
          .default([])
          .volatile(),
      })
    : undefined;

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function getLlm(ctx) {
  try {
    if (typeof ctx.get === 'function') return ctx.get('llm');
    return ctx.llm;
  } catch {
    return undefined;
  }
}

function getWebServer(ctx) {
  try {
    if (typeof ctx.get === 'function') {
      const ws = ctx.get('webServer');
      if (ws && typeof ws.register === 'function') return ws;
    }
  } catch {
    /* fall through */
  }
  try {
    const ws = ctx.webServer;
    if (ws && typeof ws.register === 'function') return ws;
  } catch {
    /* ignored */
  }
  return undefined;
}

function json(res, status, obj) {
  try {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  } catch {
    /* response may already be gone */
  }
}

function readJson(req, maxBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    const cleanup = () => {
      req.off?.('data', onData);
      req.off?.('end', onEnd);
      req.off?.('error', onError);
      req.off?.('aborted', onAborted);
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const onAborted = () => onError(new Error('request body aborted'));
    const onData = (chunk) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > maxBytes) {
        onError(new Error('request body too large'));
        req.resume?.();
        return;
      }
      chunks.push(bytes);
    };
    const onEnd = () => {
      cleanup();
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch (error) {
        reject(error);
      }
    };
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
  });
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

/** Non-loopback IPv4 addresses this host currently owns (hotspot / LAN). */
function lanAddresses() {
  const out = [];
  try {
    const ifaces = os.networkInterfaces();
    for (const list of Object.values(ifaces)) {
      for (const item of list ?? []) {
        if (item && item.family === 'IPv4' && !item.internal) out.push(item.address);
      }
    }
  } catch {
    /* ignore */
  }
  return out;
}

function newCompletionId() {
  return `chatcmpl-${crypto.randomBytes(12).toString('hex')}`;
}

function openAiError(res, status, message, type = 'upstream_error') {
  json(res, status, { error: { message: String(message), type } });
}

function toDshMessages(openaiMessages) {
  const list = Array.isArray(openaiMessages) ? openaiMessages : [];
  return list.map((m) => {
    let role = 'user';
    if (m.role === 'system' || m.role === 'developer') role = 'system';
    else if (m.role === 'assistant') role = 'assistant';
    else if (m.role === 'tool') role = 'tool';

    // Tool result turn: the model's tool call id and the textual result.
    if (role === 'tool') {
      const callId = String(m.tool_call_id ?? m.toolCallId ?? '');
      return {
        role: 'tool',
        source: { kind: 'tool', callId },
        toolCallId: callId,
        content: [{ type: 'text', text: String(m.content ?? '') }],
        ...(m.is_error === true ? { isError: true } : {}),
      };
    }

    let content;
    if (Array.isArray(m.content)) {
      content = m.content.map((part) => {
        if (part && part.type === 'text') return { type: 'text', text: String(part.text ?? '') };
        if (part && part.type === 'image_url') {
          return { type: 'text', text: '[image omitted: this gateway forwards text only]' };
        }
        return { type: 'text', text: typeof part === 'string' ? part : '' };
      });
    } else {
      content = [{ type: 'text', text: String(m.content ?? '') }];
    }

    // Assistant turns must carry a model `source`: the harness adapters read
    // `message.source.replayState` off replayed assistant history, and a plain
    // `{ role, content }` makes that read throw "Cannot read properties of
    // undefined (reading 'replayState')". `replayState` itself is optional, so
    // a synthetic source is enough — it must exist, not carry a replay.
    if (role === 'assistant') {
      // Assistant turns may carry tool calls from earlier steps; keep them so
      // the upstream sees the call/result pairs it produced.
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        for (const tc of m.tool_calls) {
          if (!tc || !tc.function) continue;
          content.push({
            type: 'tool-call',
            id: String(tc.id ?? ''),
            name: String(tc.function.name ?? ''),
            arguments: String(tc.function.arguments ?? ''),
          });
        }
      }
      return {
        role,
        source: { kind: 'model', provider: 'gateway', model: 'history' },
        content,
      };
    }

    return { role, content };
  });
}

function toDshTools(openaiTools) {
  if (!Array.isArray(openaiTools)) return undefined;
  const out = [];
  for (const t of openaiTools) {
    const fn = t && (t.function || t);
    if (!fn || typeof fn.name !== 'string' || !fn.name) continue;
    out.push({
      name: fn.name,
      description: typeof fn.description === 'string' ? fn.description : '',
      parameters: fn.parameters && typeof fn.parameters === 'object' ? fn.parameters : {},
    });
  }
  return out.length ? out : undefined;
}

// ---------------------------------------------------------------------------
// model call + ordered fallback
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Per-provider serialization
// ---------------------------------------------------------------------------
// The harness adapters keep per-provider state in the host process — notably
// `deepseek-account`'s replay state, which several agent clients made crash
// with "Cannot read properties of undefined (reading 'replayState')" when two
// requests for the same provider were in flight at once. Retrying a failed
// call does not help while the other request is still running, so calls for the
// same provider are queued instead: one in flight, the rest waiting in order.
//
// The queue is keyed by provider id, so different providers still run in
// parallel. A call that is aborted while waiting leaves the queue immediately.
const providerQueues = new Map(); // provider -> { tail: Promise<void>, pending: number }

function providerQueueOf(provider) {
  let q = providerQueues.get(provider);
  if (!q) {
    q = { tail: Promise.resolve(), pending: 0 };
    providerQueues.set(provider, q);
  }
  return q;
}

/** Number of calls currently queued or running for one provider. */
function providerQueueDepth(provider) {
  return providerQueues.get(provider)?.pending ?? 0;
}

/**
 * Run `task` after every earlier call for the same provider has settled.
 * Resolves/rejects with the task's own outcome; the queue never swallows it.
 */
async function withProviderLock(provider, signal, task) {
  const q = providerQueueOf(provider);
  q.pending += 1;
  const previous = q.tail;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  // Chain the next caller behind this one *before* awaiting, so ordering is
  // the order of arrival rather than the order of completion.
  q.tail = previous.then(() => gate);

  try {
    await previous;
  } catch {
    // A previous task's failure must not fail this one.
  }

  try {
    if (signal?.aborted) {
      const reason = signal.reason;
      throw reason instanceof Error ? reason : new Error('aborted while queued');
    }
    return await task();
  } finally {
    q.pending -= 1;
    release();
    // Drop an idle queue so long-lived processes do not accumulate entries.
    if (q.pending === 0 && providerQueues.get(provider) === q) {
      providerQueues.delete(provider);
    }
  }
}

// Streaming variants (v1.1): forward token deltas as they arrive instead of
// buffering the whole answer. Pre-first-token failures fall back down the
// route; once a token has been emitted the stream must not silently switch.
async function streamSingleModel(ctx, provider, model, opts, signal, emit) {
  return withProviderLock(provider, signal, () => streamSingleModelUnlocked(ctx, provider, model, opts, signal, emit));
}

async function streamSingleModelUnlocked(ctx, provider, model, opts, signal, emit) {
  const llm = getLlm(ctx);
  if (!llm || typeof llm.stream !== 'function') {
    throw new Error('llm service is unavailable');
  }
  const label = `${provider}/${model}`;
  let started = false;
  let failure = null;
  let stream;
  const toolSeq = new Map(); // DSH block index -> OpenAI tool-call index
  let nextToolIndex = 0;
  try {
    stream = llm.stream({
      provider,
      model,
      messages: opts.messages,
      ...(opts.tools ? { tools: opts.tools } : {}),
      ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
      ...(opts.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    throw new Error(`${label}: ${error?.message ?? error}`);
  }
  try {
    for await (const chunk of stream) {
      if (!chunk || typeof chunk !== 'object') continue;
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text) {
        if (!started) {
          started = true;
          emit({ kind: 'start' });
        }
        emit({ kind: 'text', text: chunk.text });
      } else if (chunk.type === 'reasoning-delta' && typeof chunk.text === 'string' && chunk.text) {
        if (!started) {
          started = true;
          emit({ kind: 'start' });
        }
        emit({ kind: 'reasoning', text: chunk.text });
      } else if (chunk.type === 'tool-call-delta') {
        if (!started) {
          started = true;
          emit({ kind: 'start' });
        }
        const key = chunk.index ?? 0;
        if (!toolSeq.has(key)) {
          toolSeq.set(key, nextToolIndex++);
          emit({ kind: 'tool-open', index: toolSeq.get(key), id: chunk.id ?? '', name: chunk.name ?? '' });
        }
        if (typeof chunk.argumentsDelta === 'string' && chunk.argumentsDelta) {
          emit({ kind: 'tool-args', index: toolSeq.get(key), args: chunk.argumentsDelta });
        }
      } else if (chunk.type === 'finish') {
        const reason = chunk.reason;
        if (reason && (reason.kind === 'error' || reason.kind === 'aborted')) {
          const f = reason.failure ?? {};
          failure = `${f.code ?? 'UNKNOWN'}: ${f.message ?? 'stream failed'}`;
        }
      }
    }
  } catch (error) {
    throw new Error(`${label}: ${error?.message ?? error}`);
  }
  if (failure) throw new Error(`${label}: ${failure}`);
  if (!started) throw new Error(`${label}: empty response`);
}

async function streamRoute(ctx, route, opts, signal, state, emit, reqMeta) {
  const { timeoutMs, maxRetry, failures } = state;
  const now = Date.now();
  const models = routeOrder(route, route.models, state);
  const errors = [];
  debugPush(state, { ev: 'route-start', kind: 'stream', route: route.id, models: models.map((m) => `${m.provider}/${m.model}`), client: reqMeta });
  for (const ref of models) {
    if (!ref || !ref.provider || !ref.model) continue;
    const key = `${ref.provider}/${ref.model}`;
    const cooldownUntil = failures.get(key);
    if (cooldownUntil && cooldownUntil > now) {
      errors.push(`${key}: cooling`);
      debugPush(state, { ev: 'skip-cooling', route: route.id, model: key, cooldownLeftMs: cooldownUntil - now });
      continue;
    }
    if (cooldownUntil) failures.delete(key);
    let started = false;
    let firstTokenMs = null;
    const attemptStartedAt = Date.now();
    const track = (ev) => {
      if (ev.kind === 'start') started = true;
      if (ev.kind === 'start' && firstTokenMs === null) {
        firstTokenMs = Date.now() - attemptStartedAt;
        debugPush(state, { ev: 'first-token', route: route.id, model: key, attempt: attempt + 1, firstTokenMs });
      }
      emit(ev);
    };
    for (let attempt = 0; attempt <= maxRetry; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
      const onAbort = () => controller.abort(signal?.reason);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      try {
        await streamSingleModel(ctx, ref.provider, ref.model, opts, controller.signal, track);
        failures.delete(key);
        debugPush(state, { ev: 'attempt-ok', route: route.id, model: key, attempt: attempt + 1, durationMs: Date.now() - attemptStartedAt });
        return { model: ref };
      } catch (error) {
        const dur = Date.now() - attemptStartedAt;
        const isTimeout = /timeout|abort/i.test(String(error?.message ?? ''));
        debugPush(state, {
          ev: 'attempt-fail',
          route: route.id,
          model: key,
          attempt: attempt + 1,
          durationMs: dur,
          timeoutBudgetMs: timeoutMs,
          hitTimeout: isTimeout,
          firstTokenMs,
          emittedSomething: started,
          error: String(error?.message ?? error).slice(0, 300),
        });
        if (signal?.aborted) {
          debugPush(state, { ev: 'client-abort', route: route.id, model: key, durationMs: dur });
          throw error;
        }
        if (started) throw error; // partial output: do not switch silently
        errors.push(`${key}: ${error?.message ?? error}`);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }
    }
    failures.set(key, now + state.failureCooldownMs);
    debugPush(state, { ev: 'cooldown-set', route: route.id, model: key, cooldownMs: state.failureCooldownMs });
  }
  if (models.length === 0) throw new Error('route has no models');
  debugPush(state, { ev: 'route-exhausted', kind: 'stream', route: route.id, errors: errors.map((e) => e.slice(0, 160)) });
  throw new Error(`all models failed: ${errors.join('; ')}`);
}

async function callSingleModel(ctx, provider, model, opts, signal) {
  return withProviderLock(provider, signal, () => callSingleModelUnlocked(ctx, provider, model, opts, signal));
}

async function callSingleModelUnlocked(ctx, provider, model, opts, signal) {
  const llm = getLlm(ctx);
  if (!llm || typeof llm.stream !== 'function') {
    throw new Error('llm service is unavailable');
  }
  const label = `${provider}/${model}`;
  let text = '';
  let sawFinish = false;
  let failure = null;
  let stream;
  const toolCalls = new Map();
  try {
    stream = llm.stream({
      provider,
      model,
      messages: opts.messages,
      ...(opts.tools ? { tools: opts.tools } : {}),
      ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
      ...(opts.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    throw new Error(`${label}: ${error?.message ?? error}`);
  }
  try {
    for await (const chunk of stream) {
      if (!chunk || typeof chunk !== 'object') continue;
      if (chunk.type === 'text-delta') {
        if (typeof chunk.text === 'string') text += chunk.text;
      } else if (chunk.type === 'tool-call-delta') {
        const key = chunk.index ?? 0;
        if (!toolCalls.has(key)) {
          toolCalls.set(key, { id: String(chunk.id ?? ''), name: String(chunk.name ?? ''), arguments: '' });
        }
        if (typeof chunk.argumentsDelta === 'string') toolCalls.get(key).arguments += chunk.argumentsDelta;
      } else if (chunk.type === 'finish') {
        sawFinish = true;
        const reason = chunk.reason;
        if (reason && (reason.kind === 'error' || reason.kind === 'aborted')) {
          const f = reason.failure ?? {};
          failure = `${f.code ?? 'UNKNOWN'}: ${f.message ?? 'stream failed'}`;
        }
      }
    }
  } catch (error) {
    throw new Error(`${label}: ${error?.message ?? error}`);
  }
  if (failure) throw new Error(`${label}: ${failure}`);
  const calls = [...toolCalls.values()];
  if (!sawFinish && text === '' && calls.length === 0) throw new Error(`${label}: empty response`);
  return { text, toolCalls: calls };
}

/**
 * Ordered attempt list for one call. `fallback` keeps the declared order; in
 * `round-robin` mode the starting point rotates per request while failures
 * still walk the rest of the chain.
 */
function routeOrder(route, models, state) {
  const list = Array.isArray(models) ? models : [];
  if (route.strategy !== 'round-robin' || list.length < 2) return list;
  const key = String(route.id ?? '');
  const prev = state.routeCursor.get(key) ?? 0;
  const start = ((prev % list.length) + list.length) % list.length;
  state.routeCursor.set(key, start + 1);
  return list.slice(start).concat(list.slice(0, start));
}

async function callRoute(ctx, route, opts, signal, state, reqMeta) {
  const { timeoutMs, maxRetry, failures } = state;
  const errors = [];
  const skipped = [];
  const now = Date.now();
  const models = routeOrder(route, route.models, state);
  debugPush(state, { ev: 'route-start', kind: 'buffered', route: route.id, models: models.map((m) => `${m.provider}/${m.model}`), client: reqMeta });
  for (const ref of models) {
    if (!ref || !ref.provider || !ref.model) continue;
    const key = `${ref.provider}/${ref.model}`;
    const cooldownUntil = failures.get(key);
    if (cooldownUntil && cooldownUntil > now) {
      skipped.push(`${key} (cooling ${Math.ceil((cooldownUntil - now) / 1000)}s)`);
      debugPush(state, { ev: 'skip-cooling', route: route.id, model: key, cooldownLeftMs: cooldownUntil - now });
      continue;
    }
    if (cooldownUntil) failures.delete(key);
    let lastError = null;
    for (let attempt = 0; attempt <= maxRetry; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
      const onAbort = () => controller.abort(signal?.reason);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      const attemptStartedAt = Date.now();
      try {
        const result = await callSingleModel(ctx, ref.provider, ref.model, opts, controller.signal);
        if (result.text.trim() !== '' || result.toolCalls.length > 0) {
          failures.delete(key); // success clears any history
          debugPush(state, {
            ev: 'attempt-ok',
            route: route.id,
            model: key,
            attempt: attempt + 1,
            durationMs: Date.now() - attemptStartedAt,
            outChars: result.text.length,
          });
          return { text: result.text, toolCalls: result.toolCalls, model: ref };
        }
        lastError = new Error('empty response');
        debugPush(state, { ev: 'attempt-fail', route: route.id, model: key, attempt: attempt + 1, durationMs: Date.now() - attemptStartedAt, error: 'empty response' });
      } catch (error) {
        lastError = error;
        debugPush(state, {
          ev: 'attempt-fail',
          route: route.id,
          model: key,
          attempt: attempt + 1,
          durationMs: Date.now() - attemptStartedAt,
          timeoutBudgetMs: timeoutMs,
          hitTimeout: /timeout|abort/i.test(String(error?.message ?? '')),
          error: String(error?.message ?? error).slice(0, 300),
        });
        if (signal?.aborted) throw error;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }
    }
    // Failed end-to-end: park this model so the next request skips it.
    failures.set(key, now + state.failureCooldownMs);
    errors.push(`${key}: ${lastError?.message ?? 'failed'}`);
    debugPush(state, { ev: 'cooldown-set', route: route.id, model: key, cooldownMs: state.failureCooldownMs });
  }
  if (models.length === 0) throw new Error('route has no models');
  const parts = [...errors];
  if (skipped.length) parts.push(`skipped: ${skipped.join(', ')}`);
  if (errors.length === 0 && skipped.length > 0) {
    debugPush(state, { ev: 'route-all-cooling', route: route.id, skipped: skipped.map((x) => x.slice(0, 120)) });
    throw new Error(`every model is cooling: ${skipped.join(', ')} — retry later`);
  }
  debugPush(state, { ev: 'route-exhausted', kind: 'buffered', route: route.id, errors: errors.map((e) => e.slice(0, 160)) });
  throw new Error(`all models in route failed: ${parts.join(' | ')}`);
}

// ---------------------------------------------------------------------------
// persistence (plain JSON file next to the profile; no loader round-trip)
// ---------------------------------------------------------------------------

function stateDir() {
  return (
    process.env.DSH_PROFILE_DIR ||
    process.env.DSH_HOME ||
    path.join(os.homedir(), '.dsh')
  );
}

function stateFilePath() {
  return path.join(stateDir(), `${NS}-state.json`);
}

function readStateFile() {
  try {
    return JSON.parse(fs.readFileSync(stateFilePath(), 'utf8'));
  } catch {
    return null;
  }
}

function writeStateFile(state) {
  try {
    const file = stateFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const payload = {
      gatewayKey: state.gatewayKey,
      gatewayKeys: state.gatewayKeys ?? [],
      modelVisibility: state.modelVisibility ?? {},
      navEnabled: state.navEnabled === true,
      debugLog: state.debugLog === true,
      routes: [...state.routes.values()],
      settings: {
        defaultTimeoutMs: state.timeoutMs,
        maxRetryPerModel: state.maxRetry,
        publicPort: state.publicPort,
      },
    };
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch (error) {
    state.ctx?.logger?.warn?.(`[${NS}] state write failed: ${error?.message ?? error}`);
    return false;
  }
}

function persistSettings(ctx, state) {
  return writeStateFile(state)
    ? { ok: true }
    : { ok: false, reason: `cannot write ${stateFilePath()}` };
}

// ---------------------------------------------------------------------------
// debug log: opt-in ring buffer + JSONL file for diagnosing timeouts/failures
// ---------------------------------------------------------------------------

const DEBUG_BUFFER_MAX = 200; // lines kept in memory for the card viewer
const DEBUG_FILE_MAX = 2 * 1024 * 1024; // rotate past 2 MB, keep one .old

function debugLogPath() {
  return path.join(stateDir(), `${NS}-debug.log`);
}

function debugPush(state, entry) {
  try {
    if (state.debugLog !== true) return;
    const line = JSON.stringify({ ts: new Date().toISOString(), ...entry });
    // Ring buffer first: the card viewer reads from memory, cheap and bounded.
    const buf = state.debugBuffer || (state.debugBuffer = []);
    buf.push(line);
    if (buf.length > DEBUG_BUFFER_MAX) buf.splice(0, buf.length - DEBUG_BUFFER_MAX);
    // JSONL file for offline analysis, rotated to keep the volume bounded.
    const file = debugLogPath();
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > DEBUG_FILE_MAX) {
        fs.renameSync(file, `${file}.old`);
      }
    } catch {
      /* rotation is best-effort */
    }
    fs.appendFileSync(file, line + '\n', 'utf8');
  } catch {
    /* logging must never break requests */
  }
}

function debugTail(state, limit) {
  const buf = state.debugBuffer || [];
  const n = Math.max(1, Math.min(Number(limit) || 50, DEBUG_BUFFER_MAX));
  return buf.slice(-n).map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return { raw: l };
    }
  });
}

/** Character count of the OpenAI messages array (text parts only). */
function messagesChars(messages) {
  let n = 0;
  if (!Array.isArray(messages)) return 0;
  for (const m of messages) {
    if (typeof m?.content === 'string') n += m.content.length;
    else if (Array.isArray(m?.content)) {
      for (const p of m.content) {
        if (typeof p === 'string') n += p.length;
        else if (typeof p?.text === 'string') n += p.text.length;
      }
    }
  }
  return n;
}

// ---------------------------------------------------------------------------
// trust fence: the host webServer dispatches our prefix before its own auth
// (longest-prefix wins), so on a public deployment these routes must gate
// themselves. We reuse the composition's `connection` admission service when
// mounted; on the LAN listener every request is already by-passing DSH auth,
// so that socket path skips the fence and relies on the gateway key alone.
// ---------------------------------------------------------------------------

function makeTrustedRequestCheck(ctx) {
  return async function isTrusted(req) {
    let connection;
    try {
      connection = typeof ctx.get === 'function' ? ctx.get('connection') : undefined;
    } catch {
      connection = undefined;
    }
    if (!connection) {
      try {
        connection = ctx.connection;
      } catch {
        connection = undefined;
      }
    }
    try {
      // The kernel admission decision, both historical shapes: `admit`
      // returns { rejection? }, the older requestRejection returns a status.
      if (connection && typeof connection.admit === 'function') {
        const decision = await connection.admit(req);
        return !(decision && decision.rejection !== undefined);
      }
      if (connection && typeof connection.requestRejection === 'function') {
        return connection.requestRejection(req) === undefined;
      }
    } catch {
      // Never bypass browser authentication when the mounted service fails.
      return false;
    }
    // No admission service in this composition: fall back to a structural
    // loopback + same-origin fence, mirroring the kernel's own replica.
    return structuralTrust(req);
  };
}

const LOOPBACK_NAMES = new Set(['127.0.0.1', '[::1]', '::1', 'localhost']);

function structuralTrust(req) {
  const host = authorityOf(req.headers?.host, 'http');
  if (host === null || !LOOPBACK_NAMES.has(host.hostname)) return false;
  const site = String(req.headers?.['sec-fetch-site'] ?? '').toLowerCase();
  if (site === 'cross-site') return false;
  for (const header of ['origin', 'referer']) {
    const raw = req.headers?.[header];
    if (typeof raw !== 'string' || raw.trim() === '') continue;
    const authority = authorityOf(raw.trim());
    if (authority === null) return false;
    if (
      authority.scheme !== host.scheme ||
      authority.hostname !== host.hostname ||
      authority.port !== host.port
    )
      return false;
  }
  return true;
}

function authorityOf(value, defaultScheme) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  let url;
  try {
    url = new URL(value.includes('://') ? value.trim() : `${defaultScheme ?? 'http'}://${value.trim()}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const port = url.port === '' ? (url.protocol === 'https:' ? '443' : '80') : url.port;
  return { scheme: url.protocol.replace(':', ''), hostname: url.hostname.toLowerCase(), port };
}

function maskKey(key) {
  const s = String(key ?? '');
  if (s.length <= 8) return '••••';
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

// ---------------------------------------------------------------------------
// self-update (card-driven upgrade through the host plugin manager)
// ---------------------------------------------------------------------------

function readInstalledVersion() {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
    );
    if (pkg && pkg.name === NS && typeof pkg.version === 'string') return pkg.version;
  } catch {
    /* dev trees may differ; fall through */
  }
  return '0.0.0';
}

function compareVersions(a, b) {
  const pa = String(a).split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function getPluginManager(ctx) {
  try {
    if (typeof ctx.get === 'function') {
      const pm = ctx.get('pluginManager');
      if (pm && typeof pm.installBundle === 'function' && typeof pm.removeBundle === 'function') {
        return pm;
      }
    }
  } catch {
    /* not injected in this composition */
  }
  try {
    const pm = ctx.pluginManager;
    if (pm && typeof pm.installBundle === 'function' && typeof pm.removeBundle === 'function') {
      return pm;
    }
  } catch {
    /* proxy trap */
  }
  return undefined;
}

async function fetchLatestFromRegistry(timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('registry request timed out')), timeoutMs);
  try {
    const res = await fetch(`https://registry.npmjs.org/${NS}/latest`, {
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`registry HTTP ${res.status}`);
    const data = await res.json();
    if (!data || typeof data.version !== 'string') throw new Error('registry answered without a version');
    return data.version;
  } finally {
    clearTimeout(timer);
  }
}

async function refreshLatest(state) {
  state.update.current = state.version;
  state.update.checkedAt = Date.now();
  try {
    const latest = await fetchLatestFromRegistry();
    state.update.latest = latest;
    state.update.available = compareVersions(latest, state.version) > 0;
    state.update.error = '';
  } catch (error) {
    state.update.error = String(error?.message ?? error);
  }
  return state.update;
}

function describeChange(result) {
  const e = result?.error;
  if (e === undefined || e === null) return String(result?.application ?? 'unknown');
  if (typeof e === 'string') return e;
  return String(e.message ?? e.code ?? JSON.stringify(e));
}

/** Persist the update intent beside the ordinary state so a remounted fiber can report the outcome. */
function markPendingUpdate(patch) {
  try {
    const file = stateFilePath();
    let current = {};
    try {
      current = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      /* fresh file */
    }
    current.pendingUpdate = patch;
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(current, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/** Bound a manager operation so a wedged pnpm cannot hang the upgrade forever. */
function withDeadline(promise, ms, label) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    }),
  ]);
}

function beginUpgrade(ctx, state) {
  if (state.update.phase === 'removing' || state.update.phase === 'installing') {
    return { started: false, reason: 'an update is already running' };
  }
  if (state.pending && state.pending.to && state.pending.to !== state.version) {
    // A marker from a dead generation; allow retry, its own marker write
    // overwrites it.
    state.pending = null;
  }
  const manager = getPluginManager(ctx);
  if (!manager) {
    return {
      started: false,
      reason: 'pluginManager is unavailable in this composition — upgrade from the plugin manager page instead',
    };
  }
  const from = state.version;
  const to = state.update.latest;
  if (!to) return { started: false, reason: 'no known latest version — run "check for updates" first' };
  if (compareVersions(to, from) <= 0) {
    return { started: false, reason: `installed ${from} is already at or ahead of ${to}` };
  }

  state.update.phase = 'removing';
  state.update.message = 'removing the old version';
  state.update.startedAt = Date.now();
  state.update.error = '';
  markPendingUpdate({ from, to, at: Date.now(), state: 'started' });

  // Detached: the response flushes first, then the two manager operations run.
  // The removal disposes this fiber mid-flight, but this closure keeps running
  // to completion and records the outcome for the new generation to report.
  (async () => {
    try {
      const removed = await withDeadline(
        manager.removeBundle(NS),
        60000,
        'remove',
      );
      if (removed && removed.application === 'failed') {
        throw new Error(`remove failed: ${describeChange(removed)}`);
      }
      state.update.phase = 'installing';
      state.update.message = `installing ${to}`;
      const installed = await withDeadline(
        manager.installBundle(`${NS}@${to}`),
        120000,
        `install ${NS}@${to}`,
      );
      if (installed && installed.application === 'failed') {
        throw new Error(`install failed: ${describeChange(installed)}`);
      }
      const application = installed ? installed.application : 'unknown';
      state.update.phase = application === 'restart-required' ? 'restart-required' : 'done';
      state.update.message = `upgraded ${from} → ${to} (${application})`;
      markPendingUpdate({ from, to, at: Date.now(), state: 'done', application });
    } catch (error) {
      const message = String(error?.message ?? error);
      state.update.phase = 'failed';
      state.update.message = message;
      state.update.error = message;
      markPendingUpdate({ from, to, at: Date.now(), state: 'failed', error: message });
    }
  })().catch(() => {
    /* the journal above already recorded what we know */
  });

  return { started: true };
}

/** Remove the pendingUpdate marker from the state file once reported. */
function consumePendingMarker() {
  try {
    const file = stateFilePath();
    const current = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!current || current.pendingUpdate === undefined) return;
    delete current.pendingUpdate;
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(current, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    /* best effort */
  }
}

/**
 * The card-facing update state. A pending marker left by a self-update is
 * judged against this fiber's own version: the new generation proves the
 * upgrade landed and consumes the marker; the old generation holding a
 * started marker whose closure is gone means the run died — surface it as
 * interrupted and let the user retry.
 */
function updateView(state) {
  const live = state.update;
  const base = {
    current: state.version,
    latest: live.latest,
    available: live.available,
    checkedAt: live.checkedAt,
    error: live.error,
    phase: live.phase,
    message: live.message,
  };
  const pu = state.pending;
  if (!pu) return base;
  if (pu.to && pu.to === state.version) {
    consumePendingMarker();
    state.pending = null;
    return { ...base, latest: pu.to, available: false, phase: 'done', message: `upgraded ${pu.from ?? '?'} → ${pu.to}` };
  }
  if (live.phase === 'removing' || live.phase === 'installing') return base;
  if (pu.state === 'failed') {
    consumePendingMarker();
    state.pending = null;
    return { ...base, phase: 'failed', message: String(pu.error ?? 'the previous update failed'), error: String(pu.error ?? 'update failed') };
  }
  // 'started' marker, version not ours yet. Fresh markers are judged live:
  // the previous generation's detached closure may still be installing, so
  // only an aged marker is truly interrupted.
  const markerAge = Date.now() - Number(pu.at || 0);
  if (markerAge < 300000) {
    return { ...base, latest: pu.to || base.latest, phase: 'installing', message: `upgrade to ${pu.to || '?'} in progress` };
  }
  return {
    ...base,
    latest: pu.to || base.latest,
    phase: 'interrupted',
    message: `the update to ${pu.to || '?'} did not complete — check again and retry`,
  };
}

// ---------------------------------------------------------------------------
// HTTP handler
// ---------------------------------------------------------------------------

function makeHandler(ctx, state) {
  const { routes, publicPort } = state;
  const isTrustedRequest = makeTrustedRequestCheck(ctx);

  async function handle(req, res, opts = {}) {
    // API is key-authenticated, not cookie-authenticated, so wildcard CORS is
    // safe here and lets webview-based clients (mobile writing apps) call it.
    try {
      res.setHeader('access-control-allow-origin', '*');
      res.setHeader('access-control-allow-headers', 'authorization, content-type');
      res.setHeader('access-control-allow-methods', 'GET, POST, PUT, DELETE, OPTIONS');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
    } catch {
      /* headers may already be sent */
    }
    // opts.trusted: set by the LAN listener, which has no DSH auth layer at
    // all — those requests rely purely on the gateway key and may read the
    // local-only surfaces only when the operator asked for a LAN exposure.
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      json(res, 400, { error: 'bad url' });
      return;
    }
    let pathname = url.pathname;
    // TEMPORARY diagnostic (remove before release): record what clients send.
    try {
      fs.appendFileSync(
        path.join(os.tmpdir(), 'dsh-gateway-requests.log'),
        `${new Date().toISOString()} ${req.method} ${req.url} auth=${req.headers?.authorization ? 'y' : 'n'} ct=${req.headers?.['content-type'] ?? ''}\n`,
      );
    } catch {
      /* diagnostics must never break requests */
    }
    // Short aliases on the standalone LAN listener: /v1/* and /config.
    if (pathname === '/config' || pathname.startsWith('/v1/')) {
      pathname = PRIMARY + pathname;
    }
    // Legacy path compatibility (pre-rename installs).
    else if (pathname === LEGACY + '/config' || pathname.startsWith(LEGACY + '/')) {
      pathname = PRIMARY + pathname.slice(LEGACY.length);
    }
    if (!pathname.startsWith(PRIMARY + '/')) {
      json(res, 404, { error: 'not found' });
      return;
    }

    // ----- config for the management card -----
    if (pathname === PRIMARY + '/config' && req.method === 'GET') {
      // The full config (key + route ids) is a local/trusted surface. On a
      // public deployment an anonymous caller only gets the masked view; the
      // admin UI itself runs from the already-authenticated DSH page, so it
      // clears the host admission check like every other /api route does.
      const trusted = opts.lanOnly || (await isTrustedRequest(req));
      const providers = await listProviderCatalog(ctx);
      if (!trusted) {
        json(res, 200, {
          ok: true,
          masked: true,
          gatewayKey: maskKey(state.gatewayKey),
          basePath: PRIMARY,
          providers: providers.map((p) => ({ id: p.id, name: p.name, models: [] })),
          routes: [...routes.values()].map((r) => ({ id: r.id, name: r.name, enabled: r.enabled, models: [] })),
        });
        return;
      }
      json(res, 200, {
        ok: true,
        gatewayKey: state.gatewayKey,
        gatewayKeys: state.gatewayKeys ?? [],
        basePath: PRIMARY,
        publicPort,
        lanIps: lanAddresses(),
        modelVisibility: state.modelVisibility ?? {},
        navEnabled: state.navEnabled === true,
        debugLog: state.debugLog === true,
        debugLogPath: debugLogPath(),
        settings: {
          defaultTimeoutMs: state.timeoutMs,
          maxRetryPerModel: state.maxRetry,
          failureCooldownMs: state.failureCooldownMs,
        },
        cooldowns: [...state.failures.entries()]
          .filter(([, until]) => until > Date.now())
          .map(([key, until]) => ({
            model: key,
            remainingSec: Math.ceil((until - Date.now()) / 1000),
          })),
        update: updateView(state),
        routes: [...routes.values()],
        providers,
      });
      return;
    }

    // ----- bundled guide: static package content with no configuration or
    // secrets inside, so it stays outside the auth fence by design (the
    // masked public view can render it too) -----
    if (pathname === PRIMARY + '/docs' && req.method === 'GET') {
      try {
        const text = fs.readFileSync(new URL('./docs/usage.md', import.meta.url), 'utf8');
        json(res, 200, { ok: true, markdown: text });
      } catch (error) {
        json(res, 404, { ok: false, error: `docs unavailable: ${error?.message ?? error}` });
      }
      return;
    }

    // ----- auth -----
    const auth = req.headers?.authorization ?? '';
    const token = String(auth).replace(/^Bearer\s+/i, '').trim();
    const keyEntry = token ? findGatewayKey(state, token) : null;
    if (!token || !keyEntry) {
      openAiError(res, 401, 'Invalid gateway key', 'auth_error');
      return;
    }
    // '' = full access (legacy single key or an unscoped entry); otherwise the
    // key may only see and call that one route.
    const keyScope = keyEntry.route || '';

    // Admin mutations ride the same trust fence: a valid gateway key alone is
    // not enough from off-box; it must come from a local/LAN/trusted surface.
    const isAdmin =
      pathname.startsWith(PRIMARY + '/admin/');
    if (isAdmin && keyScope) {
      openAiError(res, 403, `this key is restricted to route "${keyScope}" and cannot manage the gateway`, 'auth_error');
      return;
    }
    if (isAdmin && !opts.lanOnly) {
      const trusted = await isTrustedRequest(req);
      if (!trusted) {
        openAiError(res, 403, 'admin actions require a local or authenticated session', 'auth_error');
        return;
      }
    }

    // ----- admin settings (gateway key / model visibility / runtime knobs) -----
    if (pathname === PRIMARY + '/admin/settings' && req.method === 'POST') {
      let body;
      try {
        body = await readJson(req);
      } catch {
        json(res, 400, { ok: false, error: 'invalid JSON' });
        return;
      }
      if (typeof body.gatewayKey === 'string' && body.gatewayKey.trim()) {
        state.gatewayKey = body.gatewayKey.trim();
      }
      if (Array.isArray(body.gatewayKeys)) {
        state.gatewayKeys = normalizeGatewayKeys(body.gatewayKeys);
      }
      if (body.modelVisibility && typeof body.modelVisibility === 'object') {
        const next = {};
        for (const [provider, list] of Object.entries(body.modelVisibility)) {
          if (Array.isArray(list)) {
            next[provider] = list.map((x) => String(x)).filter(Boolean);
          }
        }
        state.modelVisibility = next;
      }
      if (typeof body.navEnabled === 'boolean') {
        state.navEnabled = body.navEnabled;
      }
      if (typeof body.debugLog === 'boolean') {
        const was = state.debugLog === true;
        state.debugLog = body.debugLog;
        if (state.debugLog && !was) {
          debugPush(state, { ev: 'debug-log-enabled' });
        }
      }
      const s = body.settings;
      if (s && typeof s === 'object') {
        if (typeof s.defaultTimeoutMs === 'number' && s.defaultTimeoutMs >= 1000) {
          state.timeoutMs = Math.floor(s.defaultTimeoutMs);
        }
        if (typeof s.maxRetryPerModel === 'number' && s.maxRetryPerModel >= 0) {
          state.maxRetry = Math.floor(s.maxRetryPerModel);
        }
        if (typeof s.failureCooldownMs === 'number' && s.failureCooldownMs >= 0) {
          state.failureCooldownMs = Math.floor(s.failureCooldownMs);
        }
      }
      const persist = persistSettings(ctx, state);
      // Never echo the full gateway key back (1.0.5 hardening): the caller
      // just submitted it, and /config remains the only read surface.
      json(res, 200, {
        ok: true,
        persisted: persist.ok,
        ...(persist.reason ? { persistReason: persist.reason } : {}),
        modelVisibility: state.modelVisibility,
        navEnabled: state.navEnabled === true,
        debugLog: state.debugLog === true,
        settings: {
          defaultTimeoutMs: state.timeoutMs,
          maxRetryPerModel: state.maxRetry,
          failureCooldownMs: state.failureCooldownMs,
        },
      });
      return;
    }

  // ----- admin update: check / start / status -----
    // ----- debug log: view the in-memory ring buffer / clear it -----
    // GET  /admin/debuglog?limit=N  → last N entries (oldest first)
    // POST /admin/debuglog {clear:true} → drop the buffer (the file keeps
    // growing independently; rotation handles its size).
    if (pathname === PRIMARY + '/admin/debuglog' && (req.method === 'GET' || req.method === 'POST')) {
      if (req.method === 'POST') {
        let body = {};
        try {
          body = await readJson(req);
        } catch {
          /* empty body is fine */
        }
        if (body.clear === true) {
          state.debugBuffer = [];
          debugPush(state, { ev: 'debug-log-cleared' });
        }
        json(res, 200, { ok: true, enabled: state.debugLog === true, count: state.debugBuffer.length });
        return;
      }
      json(res, 200, {
        ok: true,
        enabled: state.debugLog === true,
        file: debugLogPath(),
        total: state.debugBuffer.length,
        entries: debugTail(state, url.searchParams.get('limit')),
      });
      return;
    }

    if (pathname === PRIMARY + '/admin/update/check' && (req.method === 'POST' || req.method === 'GET')) {
      const view = await refreshLatest(state);
      json(res, 200, { ok: true, update: view });
      return;
    }
    if (pathname === PRIMARY + '/admin/update' && req.method === 'POST') {
      const out = beginUpgrade(ctx, state);
      json(res, out.started ? 202 : 409, {
        ok: out.started,
        update: updateView(state),
        ...(out.reason ? { reason: out.reason } : {}),
      });
      return;
    }
    if (pathname === PRIMARY + '/admin/update' && req.method === 'GET') {
      json(res, 200, { ok: true, update: updateView(state) });
      return;
    }

    // ----- admin route CRUD -----
    if (pathname.startsWith(PRIMARY + '/admin/routes')) {
      await handleAdmin(req, res, pathname, state, ctx);
      return;
    }

    // ----- GET /v1/models -----
    if (pathname === PRIMARY + '/v1/models' && req.method === 'GET') {
      const data = [];
      for (const [id, route] of routes) {
        if (route.enabled === false) continue;
        if (keyScope && id !== keyScope) continue;
        data.push({
          id,
          object: 'model',
          created: nowSeconds(),
          owned_by: NS,
          route: true,
          name: route.name || id,
        });
      }
      if (keyScope) {
        // Route-scoped keys never see the provider catalog.
        json(res, 200, { object: 'list', data });
        return;
      }
      const providers = await listProviderCatalog(ctx);
      const visibility = state.modelVisibility ?? {};
      for (const p of providers) {
        const allow = Array.isArray(visibility[p.id]) ? visibility[p.id] : null;
        for (const m of p.models ?? []) {
          // Empty allow-list means "everything unchecked" (card semantics), so
          // an explicit empty array hides the whole provider. No entry = all visible.
          if (allow && !allow.includes(m.id)) continue;
          data.push({
            id: `${p.id}:${m.id}`,
            object: 'model',
            created: nowSeconds(),
            owned_by: p.id,
            route: false,
            provider: p.id,
            model: m.id,
            name: `${p.name ?? p.id} · ${m.name ?? m.id}`,
          });
        }
      }
      json(res, 200, { object: 'list', data });
      return;
    }

    // ----- POST /v1/chat/completions -----
    if (pathname === PRIMARY + '/v1/chat/completions' && req.method === 'POST') {
      let body;
      try {
        body = await readJson(req);
      } catch (error) {
        openAiError(res, 400, `invalid JSON body: ${error?.message ?? error}`, 'bad_request_error');
        return;
      }
      const model = String(body.model ?? '');
      // TEMPORARY diagnostic (remove before release): capture the exact body.
      try {
        fs.writeFileSync(path.join(os.tmpdir(), 'dsh-gateway-last-body.json'), JSON.stringify(body, null, 1), 'utf8');
      } catch {
        /* ignore */
      }
      if (!model) {
        openAiError(res, 400, 'model is required', 'bad_request_error');
        return;
      }
      const stream = body.stream !== false;
      const opts = {
        messages: toDshMessages(body.messages),
        tools: toDshTools(body.tools),
        temperature: typeof body.temperature === 'number' ? body.temperature : undefined,
        maxTokens:
          typeof body.max_tokens === 'number'
            ? body.max_tokens
            : typeof body.max_completion_tokens === 'number'
              ? body.max_completion_tokens
              : undefined,
      };
      if (!opts.messages.length) {
        openAiError(res, 400, 'messages is required', 'bad_request_error');
        return;
      }

      // One debug line per request: shape of the call (history depth, budget,
      // tools) plus who is calling. This is the surface that shows "the writer
      // agent read five setting files and then the chat call timed out".
      const reqStartedAt = Date.now();
      const reqMeta = {
        model,
        stream,
        msgCount: Array.isArray(body.messages) ? body.messages.length : 0,
        chars: messagesChars(body.messages),
        maxTokens: opts.maxTokens ?? null,
        tools: Array.isArray(body.tools) ? body.tools.length : 0,
      };
      debugPush(state, { ev: 'request', ...reqMeta, timeoutBudgetMs: state.timeoutMs, retryPerModel: state.maxRetry });

      const controller = new AbortController();
      const onClose = () => controller.abort(new Error('client closed'));
      req.on('close', onClose);
      req.on('aborted', onClose);

      const route = routes.get(model);
      let single = null;
      if (!route) {
        const idx = model.indexOf(':');
        const provider = idx > 0 ? model.slice(0, idx) : '';
        const modelId = idx > 0 ? model.slice(idx + 1) : model;
        if (!provider) {
          openAiError(
            res,
            400,
            `unknown model "${model}": use a route id or "provider:model"`,
            'bad_request_error',
          );
          return;
        }
        // Exposure gate: a model hidden on the card must not be callable even
        // when the caller knows its "provider:model" id.
        const exposed = state.modelVisibility?.[provider];
        if (Array.isArray(exposed) && !exposed.includes(modelId)) {
          openAiError(res, 400, `model "${model}" is not exposed on this gateway`, 'invalid_request_error');
          return;
        }
        single = { provider, modelId };
      }

      // Route-scoped keys may only call their own route.
      if (keyScope && (!route || model !== keyScope)) {
        openAiError(
          res,
          400,
          `this key is restricted to route "${keyScope}"; use model "${keyScope}"`,
          'invalid_request_error',
        );
        return;
      }
      // Buffered streaming note: the answer is generated in full before the
      // first token can flow, so open the SSE stream immediately and keep it
      // alive with comment frames. Mobile agent clients with a first-byte
      // watchdog otherwise abort long generations and retry in a loop.
      let heartbeat = null;
      if (stream) {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        res.write(': connected\n\n');
        heartbeat = setInterval(() => {
          try {
            res.write(': ping\n\n');
          } catch {
            /* socket already gone */
          }
        }, 8000);
        res.on('close', () => {
          if (heartbeat) clearInterval(heartbeat);
        });
      }

      try {
        if (stream) {
          const id = newCompletionId();
          const created = nowSeconds();
          const send = (delta, finishReason = null) => {
            res.write(
              `data: ${JSON.stringify({
                id,
                object: 'chat.completion.chunk',
                created,
                model,
                choices: [{ index: 0, delta, finish_reason: finishReason }],
              })}\n\n`,
            );
          };
          send({ role: 'assistant', content: '' });
          let sawTool = false;
          const emit = (ev) => {
            if (heartbeat) {
              clearInterval(heartbeat);
              heartbeat = null;
            }
            if (ev.kind === 'text') send({ content: ev.text });
            else if (ev.kind === 'reasoning') send({ reasoning_content: ev.text });
            else if (ev.kind === 'tool-open') {
              sawTool = true;
              send({
                tool_calls: [
                  {
                    index: ev.index,
                    ...(ev.id ? { id: ev.id } : {}),
                    type: 'function',
                    function: { ...(ev.name ? { name: ev.name } : {}), arguments: '' },
                  },
                ],
              });
            } else if (ev.kind === 'tool-args') {
              send({ tool_calls: [{ index: ev.index, function: { arguments: ev.args } }] });
            }
          };
          if (route) {
            await streamRoute(ctx, route, opts, controller.signal, state, emit, reqMeta);
          } else {
            // Single-model calls have no chain to fall back on; retry once when
            // the upstream adapter fails before anything was emitted (seen with
            // occasional deepseek-account `replayState` failures).
            let emitted = false;
            const track = (ev) => {
              if (ev.kind === 'text' || ev.kind === 'reasoning' || ev.kind === 'tool-open') emitted = true;
              emit(ev);
            };
            try {
              await streamSingleModel(ctx, single.provider, single.modelId, opts, controller.signal, track);
            } catch (error) {
              if (emitted) throw error;
              await streamSingleModel(ctx, single.provider, single.modelId, opts, controller.signal, track);
            }
          }
          send({}, sawTool ? 'tool_calls' : 'stop');
          res.write('data: [DONE]\n\n');
          res.end();
          debugPush(state, { ev: 'request-ok', buffered: false, model, durationMs: Date.now() - reqStartedAt });
          return;
        }

        let result;
        let usedModel = model;
        if (route) {
          result = await callRoute(ctx, route, opts, controller.signal, state, reqMeta);
          const hit = result.model || {};
          usedModel = `${hit.provider || 'unknown'}/${hit.model || '?'}`;
        } else {
          const { provider, modelId } = single;
          let r;
          try {
            r = await callSingleModel(ctx, provider, modelId, opts, controller.signal);
          } catch (error) {
            // One retry for transient adapter failures on the direct path.
            r = await callSingleModel(ctx, provider, modelId, opts, controller.signal);
          }
          result = { text: r.text, toolCalls: r.toolCalls, model: { provider, model: modelId } };
          usedModel = `${provider}/${modelId}`;
        }
        const calls = result.toolCalls ?? [];
        debugPush(state, { ev: 'request-ok', buffered: true, model: usedModel, outChars: result.text.length, toolCalls: calls.length, durationMs: Date.now() - reqStartedAt });
        json(res, 200, {
          id: newCompletionId(),
          object: 'chat.completion',
          created: nowSeconds(),
          model: usedModel,
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: calls.length ? (result.text || null) : result.text,
                ...(calls.length
                  ? {
                      tool_calls: calls.map((call, i) => ({
                        id: call.id || `call_${i}`,
                        type: 'function',
                        function: { name: call.name, arguments: call.arguments },
                      })),
                    }
                  : {}),
              },
              finish_reason: calls.length ? 'tool_calls' : 'stop',
            },
          ],
          usage: {
            prompt_tokens: estimateTokens(opts.messages),
            completion_tokens: result.text.length,
            total_tokens: estimateTokens(opts.messages) + result.text.length,
          },
        });
        return;
      } catch (error) {
        debugPush(state, { ev: 'request-fail', model, buffered: typeof body?.stream === 'boolean' ? body.stream !== false : true, error: String(error?.message ?? error).slice(0, 400), durationMs: Date.now() - reqStartedAt });
        try {
          fs.appendFileSync(
            path.join(os.tmpdir(), 'dsh-gateway-requests.log'),
            `  ERROR ${String(error?.message ?? error)}\n`,
          );
        } catch {
          /* ignore */
        }
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        if (res.headersSent) {
          try {
            res.write(
              `data: ${JSON.stringify({
                error: { message: String(error?.message ?? error), type: 'upstream_error' },
              })}\n\n`,
            );
            res.write('data: [DONE]\n\n');
            res.end();
          } catch {
            res.destroy?.();
          }
        } else {
          openAiError(res, 502, error?.message ?? String(error));
        }
      } finally {
        req.off?.('close', onClose);
        req.off?.('aborted', onClose);
      }
      return;
    }

    json(res, 404, { error: 'not found' });
  }

  return handle;
}

function estimateTokens(messages) {
  let n = 0;
  for (const m of messages ?? []) {
    for (const part of m.content ?? []) {
      if (part && part.type === 'text') n += Math.ceil(String(part.text ?? '').length / 4);
    }
  }
  return n;
}

async function listProviderCatalog(ctx) {
  const llm = getLlm(ctx);
  const out = [];
  if (!llm) return out;
  let providers = [];
  try {
    providers = llm.listProviders?.() ?? [];
  } catch {
    providers = [];
  }
  if (!Array.isArray(providers)) return out;
  for (const p of providers) {
    const id = p?.id ?? p?.provider ?? p?.name;
    if (!id) continue;
    let models = [];
    try {
      const list = await llm.listModels?.(id);
      if (Array.isArray(list)) {
        models = list.map((m) => ({
          id: m.id ?? m.name,
          name: m.name ?? m.id,
        }));
      }
    } catch {
      models = [];
    }
    // Providers whose adapter registers unconditionally but has no account
    // (or whose credentials were deleted) still show up here with zero models
    // and cannot serve a call. Skip them so the card never lists a provider
    // the user cannot route to.
    if (models.length === 0) continue;
    out.push({ id, name: p.name ?? p.displayName ?? id, models });
  }
  return out;
}

async function handleAdmin(req, res, pathname, state, ctx) {
  const routes = state.routes;
  const rest = pathname.slice((PRIMARY + '/admin/routes').length).replace(/^\//, '');
  const id = rest ? decodeURIComponent(rest) : '';
  const method = req.method ?? 'GET';

  if (!id) {
    if (method === 'GET') {
      json(res, 200, { ok: true, routes: [...routes.values()] });
      return;
    }
    if (method === 'POST') {
      let body;
      try {
        body = await readJson(req);
      } catch {
        json(res, 400, { ok: false, error: 'invalid JSON' });
        return;
      }
      // Route id is required since 1.0.5: silent random ids made the client
      // form look broken (addressing a route is the user's job, not ours).
      const routeId = String(body.id ?? '').trim();
      if (!routeId) {
        json(res, 400, { ok: false, error: 'route id is required' });
        return;
      }
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(routeId)) {
        json(res, 400, { ok: false, error: 'route id must match [A-Za-z0-9][A-Za-z0-9_.-]{0,63}' });
        return;
      }
      if (routes.has(routeId)) {
        json(res, 409, { ok: false, error: 'route id already exists' });
        return;
      }
      const route = {
        id: routeId,
        name: String(body.name ?? routeId),
        models: normalizeModels(body.models),
        strategy: body.strategy === 'round-robin' ? 'round-robin' : 'fallback',
        enabled: body.enabled !== false,
      };
      routes.set(routeId, route);
      persistSettings(ctx, state);
      json(res, 200, { ok: true, route });
      return;
    }
    json(res, 405, { ok: false, error: 'method not allowed' });
    return;
  }

  const route = routes.get(id);
  if (!route) {
    json(res, 404, { ok: false, error: 'route not found' });
    return;
  }
  if (method === 'GET') {
    json(res, 200, { ok: true, route });
    return;
  }
  if (method === 'PUT') {
    let body;
    try {
      body = await readJson(req);
    } catch {
      json(res, 400, { ok: false, error: 'invalid JSON' });
      return;
    }
    if (body.name !== undefined) route.name = String(body.name);
    if (body.models !== undefined) route.models = normalizeModels(body.models);
    if (body.strategy === 'round-robin' || body.strategy === 'fallback') route.strategy = body.strategy;
    if (body.enabled !== undefined) route.enabled = body.enabled !== false;
    persistSettings(ctx, state);
    json(res, 200, { ok: true, route });
    return;
  }
  if (method === 'DELETE') {
    routes.delete(id);
    persistSettings(ctx, state);
    json(res, 200, { ok: true });
    return;
  }
  json(res, 405, { ok: false, error: 'method not allowed' });
}

function normalizeGatewayKeys(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const e of list) {
    if (!e || typeof e.key !== 'string') continue;
    const key = e.key.trim();
    if (!key) continue;
    out.push({
      name: String(e.name ?? ''),
      key,
      route: typeof e.route === 'string' ? e.route.trim() : '',
    });
  }
  return out;
}

/** Resolve a bearer token to its key entry; the legacy single key stays valid. */
function findGatewayKey(state, token) {
  if (!token) return null;
  if (token === state.gatewayKey) return { name: 'default', key: state.gatewayKey, route: '' };
  for (const entry of state.gatewayKeys ?? []) {
    if (entry && entry.key === token) return entry;
  }
  return null;
}

function normalizeModels(models) {
  if (!Array.isArray(models)) return [];
  return models
    .map((m) => ({
      provider: String(m?.provider ?? '').trim(),
      model: String(m?.model ?? '').trim(),
    }))
    .filter((m) => m.provider && m.model);
}

/**
 * Flatten config values defensively. The host normally passes parsed config,
 * but a volatile-decorated profile layer may hand boxed references; accept
 * both without depending on any schema library.
 */
function plain(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(plain);
  if (typeof value.get === 'function') return plain(value.get());
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
}

// ---------------------------------------------------------------------------
// plugin entry
// ---------------------------------------------------------------------------

export function apply(ctx, config) {
  const cfg = plain(config ?? {});
  const timeoutMs =
    typeof cfg.defaultTimeoutMs === 'number' && cfg.defaultTimeoutMs > 0
      ? cfg.defaultTimeoutMs
      : 60000;
  const maxRetry =
    typeof cfg.maxRetryPerModel === 'number' && cfg.maxRetryPerModel >= 0
      ? Math.floor(cfg.maxRetryPerModel)
      : 1;
  const publicPort = typeof cfg.publicPort === 'number' ? cfg.publicPort : 0;
  const failureCooldownMs =
    typeof cfg.failureCooldownMs === 'number' && cfg.failureCooldownMs >= 0
      ? Math.floor(cfg.failureCooldownMs)
      : 60000;

  const routes = new Map();
  for (const r of Array.isArray(cfg.routes) ? cfg.routes : []) {
    if (!r || typeof r.id !== 'string' || !r.id) continue;
    routes.set(r.id, {
      id: r.id,
      name: String(r.name ?? r.id),
      models: normalizeModels(r.models),
      strategy: r.strategy === 'round-robin' ? 'round-robin' : 'fallback',
      enabled: r.enabled !== false,
    });
  }

  const modelVisibility =
    cfg.modelVisibility && typeof cfg.modelVisibility === 'object' && !Array.isArray(cfg.modelVisibility)
      ? Object.fromEntries(
          Object.entries(cfg.modelVisibility).map(([k, v]) => [
            k,
            Array.isArray(v) ? v.map(String) : [],
          ]),
        )
      : {};

  const state = {
    routes,
    gatewayKey:
      (typeof cfg.gatewayKey === 'string' && cfg.gatewayKey.trim()) || '',
    timeoutMs,
    maxRetry,
    failureCooldownMs,
    publicPort,
    modelVisibility,
    gatewayKeys: normalizeGatewayKeys(cfg.gatewayKeys),
    navEnabled: cfg.navEnabled === true,
    debugLog: cfg.debugLog === true,
    debugBuffer: [],
    failures: new Map(),
    routeCursor: new Map(),
    version: readInstalledVersion(),
    pending: null,
    update: {
      current: readInstalledVersion(),
      latest: '',
      available: false,
      checkedAt: 0,
      error: '',
      phase: 'idle',
      message: '',
      startedAt: 0,
    },
    ctx,
  };

  // A saved state file wins over the bundle-patch defaults (last saved change).
  const saved = readStateFile();
  if (saved && typeof saved === 'object') {
    if (typeof saved.gatewayKey === 'string' && saved.gatewayKey) {
      state.gatewayKey = saved.gatewayKey;
    }
    if (saved.modelVisibility && typeof saved.modelVisibility === 'object') {
      state.modelVisibility = Object.fromEntries(
        Object.entries(saved.modelVisibility).map(([k, v]) => [
          k,
          Array.isArray(v) ? v.map(String) : [],
        ]),
      );
    }
    if (typeof saved.navEnabled === 'boolean') {
      state.navEnabled = saved.navEnabled;
    }
    if (typeof saved.debugLog === 'boolean') {
      state.debugLog = saved.debugLog;
    }
    if (Array.isArray(saved.gatewayKeys)) {
      state.gatewayKeys = normalizeGatewayKeys(saved.gatewayKeys);
    }
    if (Array.isArray(saved.routes)) {
      routes.clear();
      for (const r of saved.routes) {
        if (!r || typeof r.id !== 'string' || !r.id) continue;
        routes.set(r.id, {
          id: r.id,
          name: String(r.name ?? r.id),
          models: normalizeModels(r.models),
          strategy: r.strategy === 'round-robin' ? 'round-robin' : 'fallback',
          enabled: r.enabled !== false,
        });
      }
    }
    const s = saved.settings;
    if (s && typeof s === 'object') {
      if (typeof s.defaultTimeoutMs === 'number' && s.defaultTimeoutMs >= 1000) {
        state.timeoutMs = Math.floor(s.defaultTimeoutMs);
      }
      if (typeof s.maxRetryPerModel === 'number' && s.maxRetryPerModel >= 0) {
        state.maxRetry = Math.floor(s.maxRetryPerModel);
      }
      if (typeof s.failureCooldownMs === 'number' && s.failureCooldownMs >= 0) {
        state.failureCooldownMs = Math.floor(s.failureCooldownMs);
      }
    }
    // A self-update in flight or just finished. The marker is judged lazily on
    // the next trusted /config read, not here: installBundle creates this very
    // fiber before the previous generation can write its outcome, and this
    // generation's version is itself the proof that the upgrade landed.
    const pu = saved.pendingUpdate;
    if (pu && typeof pu === 'object' && typeof pu.state === 'string') {
      state.pending = { ...pu };
    }
  }

  // Generate a stable key once and persist it, so restarts never break
  // external clients that were configured with it.
  if (!state.gatewayKey) {
    state.gatewayKey = `sk-${crypto.randomBytes(16).toString('hex')}`;
    persistSettings(ctx, state);
  }

  const handler = makeHandler(ctx, state);

  const disposers = [];
  const trySetup = (target) => {
    const ws = getWebServer(target);
    if (!ws) return;
    for (const prefix of [PRIMARY, LEGACY]) {
      try {
        disposers.push(ws.register({ kind: 'prefix', path: prefix, handler }));
      } catch (error) {
        ctx.logger?.warn?.(
          `[${NS}] webServer route ${prefix} not registered: ${error?.message ?? error}`,
        );
      }
    }
  };

  if (getWebServer(ctx)) {
    trySetup(ctx);
  } else if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['webServer'], (injectedCtx) => trySetup(injectedCtx));
    } catch {
      /* webServer unavailable in this composition */
    }
  }

  // -------- LAN gateway: a listener on 0.0.0.0 so phones/servers reach it --
  // The host webServer may bind one loopback address only, so an external
  // client on the same hotspot/LAN cannot use it. This plain http server
  // reuses the same handler and is still protected by the gateway key.
  let publicServer = null;
  if (publicPort > 0) {
    try {
      publicServer = http.createServer((req, res) => {
        try {
          res.setHeader('access-control-allow-origin', '*');
          res.setHeader('access-control-allow-headers', 'authorization, content-type');
          res.setHeader('access-control-allow-methods', 'GET, POST, PUT, DELETE, OPTIONS');
        } catch {
          /* headers may already be sent */
        }
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }
        // This socket bypasses DSH's own auth entirely, so requests here are
        // LAN by construction; the gateway key is the only gate.
        Promise.resolve(handler(req, res, { lanOnly: true })).catch((error) => {
          try {
            json(res, 500, { error: { message: String(error?.message ?? error) } });
          } catch {
            /* response gone */
          }
        });
      });
      publicServer.on('error', (error) => {
        ctx.logger?.warn?.(
          `[${NS}] LAN gateway on 0.0.0.0:${publicPort} failed: ${error?.message ?? error}`,
        );
      });
      publicServer.listen(publicPort, '0.0.0.0', () => {
        ctx.logger?.info?.(
          `[${NS}] LAN gateway listening on http://0.0.0.0:${publicPort}${PRIMARY}`,
        );
      });
    } catch (error) {
      publicServer = null;
      ctx.logger?.warn?.(
        `[${NS}] LAN gateway could not start: ${error?.message ?? error}`,
      );
    }
  }

  ctx.effect(() => () => {
    for (const dispose of disposers) {
      try {
        dispose();
      } catch {
        /* ignore */
      }
    }
    if (publicServer) {
      try {
        publicServer.close();
      } catch {
        /* ignore */
      }
      publicServer = null;
    }
  }, `${NS}: http routes`);
}
