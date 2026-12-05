import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from './constants';
import { executeOptimization, type RunRequest } from './runner';
import { createDefaultSession } from './storage';
import type { PersistedSettings, SessionState, TierId } from './types';

function sseResponse(chunks: string[]): Response {
  const lines =
    chunks
      .map((chunk) => `data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}\n\n`)
      .join('') + 'data: [DONE]\n\n';
  return new Response(lines, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' }
  });
}

function jsonCompletion(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

interface FetchCall {
  stage: string;
  stream: boolean;
}

function mockProvider(options: {
  finalChunks: string[];
  stagePayloads?: Record<string, unknown>;
}) {
  const calls: FetchCall[] = [];
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as {
      stream?: boolean;
      messages: Array<{ content: string }>;
    };
    const system = body.messages[0].content;
    const user = body.messages[1].content;
    const stage = body.stream ? 'final' : (/^Stage: (\S+)/m.exec(user)?.[1] ?? 'final');
    calls.push({ stage, stream: Boolean(body.stream) });
    if (body.stream) return sseResponse(options.finalChunks);
    if (system.includes('Required JSON shape')) {
      const payload = options.stagePayloads?.[stage] ?? { ok: true };
      return jsonCompletion(JSON.stringify(payload));
    }
    return jsonCompletion(options.finalChunks.join(''));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

function makeSession(input: string): SessionState {
  return { ...createDefaultSession(), baselineInput: input, currentInput: input };
}

function makeSettings(overrides: Partial<PersistedSettings> = {}): PersistedSettings {
  return {
    ...(DEFAULT_SETTINGS as unknown as PersistedSettings),
    baseUrl: 'https://api.example.com/v1',
    model: 'demo-model',
    ...overrides
  };
}

function makeRequest(overrides: Partial<RunRequest> = {}): RunRequest {
  return {
    runId: 'run-1',
    tier: 'basic' as TierId,
    session: makeSession('Write a demo prompt'),
    settings: makeSettings(),
    apiKey: 'test-key',
    onUpdate: () => undefined,
    signal: new AbortController().signal,
    ...overrides
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('executeOptimization', () => {
  it('throttles streaming updates instead of emitting one per delta', async () => {
    vi.useFakeTimers();
    mockProvider({
      finalChunks: Array.from({ length: 50 }, (_, index) => `chunk-${index}-`)
    });
    let updates = 0;
    const result = await executeOptimization(
      makeRequest({
        onUpdate: () => {
          updates += 1;
        }
      })
    );
    expect(result.output).toBe(
      Array.from({ length: 50 }, (_, index) => `chunk-${index}-`).join('')
    );
    expect(updates).toBeLessThan(15);
  });

  it('stores the result, version, and memory entry after a basic run', async () => {
    mockProvider({ finalChunks: ['Optimized', ' prompt'] });
    const result = await executeOptimization(makeRequest());
    expect(result.output).toBe('Optimized prompt');
    expect(result.session.result).toBe('Optimized prompt');
    expect(result.session.versions).toHaveLength(1);
    expect(result.session.memory).toHaveLength(1);
    expect(result.run.status).toBe('succeeded');
  });
});
