import { ApiError, hostPermissionPattern, testConnection, validateBaseUrl } from './shared/api';
import { executeOptimization } from './shared/runner';
import type { ClientMessage, MessageResponse, ServerMessage } from './shared/protocol';
import {
  clearApiKey,
  clearSession,
  getApiKey,
  getAuthorizedOrigin,
  getPublicState,
  getSession,
  getSettings,
  recoverStaleRun,
  saveApiKey,
  saveSession,
  saveSettings,
  setAuthorizedOrigin
} from './shared/storage';
import type { FullSettings, PersistedSettings, PublicState, SessionState } from './shared/types';

const ports = new Set<chrome.runtime.Port>();
let activeRunId: string | undefined;
let activeController: AbortController | undefined;
let startingRun = false;
const discardedRuns = new Set<string>();

function messageForError(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : 'The extension could not complete the request.';
}

function post(port: chrome.runtime.Port, message: ServerMessage): void {
  try {
    port.postMessage(message);
  } catch {
    ports.delete(port);
  }
}

function broadcast(message: ServerMessage): void {
  ports.forEach((port) => post(port, message));
}

async function broadcastState(): Promise<PublicState> {
  const state = await getPublicState();
  broadcast({ type: 'state', state });
  return state;
}

async function ensureOriginPermission(baseUrl: string): Promise<string> {
  const validation = validateBaseUrl(baseUrl);
  if (!validation.valid || !validation.origin) {
    throw new ApiError('configuration', validation.message ?? 'Invalid Base URL.');
  }
  const pattern = hostPermissionPattern(baseUrl);
  const granted = await chrome.permissions.contains({ origins: [pattern] });
  if (!granted) {
    const requested = await chrome.permissions.request({ origins: [pattern] });
    if (!requested) {
      throw new ApiError('permission', `Permission was not granted for ${validation.origin}.`);
    }
  }

  const previousOrigin = await getAuthorizedOrigin();
  if (previousOrigin && previousOrigin !== validation.origin) {
    const previousPattern = `${previousOrigin}/*`;
    await chrome.permissions.remove({ origins: [previousPattern] });
  }
  await setAuthorizedOrigin(validation.origin);
  return validation.origin;
}

function stripSecret(settings: FullSettings): PersistedSettings {
  const { apiKey: _apiKey, ...persisted } = settings;
  return persisted;
}

async function saveSettingsMessage(
  settings: FullSettings,
  shouldClearApiKey: boolean
): Promise<PersistedSettings> {
  const previousSettings = await getSettings();
  const existingApiKey = await getApiKey(previousSettings);
  const persisted = await saveSettings(stripSecret(settings));
  if (shouldClearApiKey) {
    await clearApiKey();
  } else if (settings.apiKey.trim()) {
    await saveApiKey(settings.apiKey.trim(), persisted.rememberApiKey);
  } else if (previousSettings.rememberApiKey !== persisted.rememberApiKey && existingApiKey) {
    await saveApiKey(existingApiKey, persisted.rememberApiKey);
  }
  return persisted;
}

async function handleTest(settings: FullSettings): Promise<string> {
  const persisted = await saveSettingsMessage(settings, false);
  await ensureOriginPermission(persisted.baseUrl);
  const apiKey = settings.apiKey.trim() || (await getApiKey(persisted));
  const result = await testConnection(
    { baseUrl: persisted.baseUrl, apiKey, model: persisted.model },
    persisted.requestTimeoutMs
  );
  return result.model ? `Connection test passed: ${result.model}` : 'Connection test passed.';
}

async function handleStartRun(
  tier: Parameters<typeof executeOptimization>[0]['tier'],
  incomingSession: SessionState
): Promise<void> {
  if (activeController || startingRun) {
    throw new ApiError('configuration', 'An optimization is already running.');
  }
  startingRun = true;
  try {
    const settings = await getSettings();
    const apiKey = await getApiKey(settings);
    if (!apiKey) throw new ApiError('configuration', 'Add an API Key before optimizing.');
    if (!settings.baseUrl || !settings.model) {
      throw new ApiError('configuration', 'Add a Base URL and Model before optimizing.');
    }
    await ensureOriginPermission(settings.baseUrl);
    const runId = crypto.randomUUID();
    activeRunId = runId;
    activeController = new AbortController();

    const onUpdate = async (run: NonNullable<PublicState['session']['lastRun']>) => {
      if (discardedRuns.has(run.id)) return;
      const session = await getSession();
      await saveSession({ ...session, lastRun: run });
      broadcast({ type: 'run-state', run });
    };

    try {
      const result = await executeOptimization({
        runId,
        tier,
        session: incomingSession,
        settings,
        apiKey,
        onUpdate,
        signal: activeController.signal
      });
      if (!discardedRuns.has(runId)) {
        await saveSession(result.session);
        await broadcastState();
        broadcast({ type: 'toast', level: 'success', message: 'Optimization complete.' });
      }
    } catch (error) {
      if (!discardedRuns.has(runId)) {
        await broadcastState();
        if (!(error instanceof ApiError && error.kind === 'cancelled')) {
          broadcast({ type: 'toast', level: 'error', message: messageForError(error) });
        }
      }
    } finally {
      discardedRuns.delete(runId);
      activeRunId = undefined;
      activeController = undefined;
    }
  } finally {
    startingRun = false;
  }
}

async function handleMessage(message: ClientMessage): Promise<MessageResponse> {
  switch (message.type) {
    case 'get-state':
      return { ok: true, state: await getPublicState() };
    case 'save-settings':
      return {
        ok: true,
        settings: await saveSettingsMessage(message.settings, message.clearApiKey === true)
      };
    case 'set-default-tier': {
      const settings = await getSettings();
      const saved = await saveSettings({ ...settings, defaultTier: message.tier });
      await broadcastState();
      return { ok: true, settings: saved };
    }
    case 'test-connection': {
      const result = await handleTest(message.settings);
      return { ok: true, message: result };
    }
    case 'set-multicall-consent': {
      const settings = await getSettings();
      const saved = await saveSettings({ ...settings, multiCallConsent: message.value });
      await broadcastState();
      return { ok: true, settings: saved };
    }
    case 'save-session':
      await saveSession(message.session);
      await broadcastState();
      return { ok: true };
    case 'start-run':
      void handleStartRun(message.tier, message.session).catch((error) => {
        broadcast({ type: 'toast', level: 'error', message: messageForError(error) });
        void broadcastState();
      });
      return { ok: true };
    case 'cancel-run':
      if (!activeController || (message.runId && message.runId !== activeRunId)) {
        return { ok: false, message: 'No matching optimization is running.' };
      }
      activeController.abort();
      return { ok: true };
    case 'clear-session':
      if (activeRunId) discardedRuns.add(activeRunId);
      if (activeController) activeController.abort();
      await clearSession();
      await broadcastState();
      broadcast({ type: 'toast', level: 'info', message: 'Session data cleared.' });
      return { ok: true };
    case 'revoke-origin': {
      const origin = await getAuthorizedOrigin();
      if (origin) await chrome.permissions.remove({ origins: [`${origin}/*`] });
      await setAuthorizedOrigin(undefined);
      await broadcastState();
      return { ok: true };
    }
  }
}

chrome.runtime.onConnect.addListener((port) => {
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  void recoverStaleRun(Boolean(activeController))
    .then(() => getPublicState())
    .then((state) => post(port, { type: 'state', state }));
});

chrome.runtime.onMessage.addListener((message: ClientMessage, _sender, sendResponse) => {
  void handleMessage(message)
    .then(sendResponse)
    .catch((error) => {
      sendResponse({ ok: false, message: messageForError(error) } satisfies MessageResponse);
    });
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  void broadcastState();
});
