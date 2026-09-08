import type { FullSettings, PersistedSettings, PublicState, SessionState, TierId } from './types';

export type ClientMessage =
  | { type: 'get-state' }
  | { type: 'save-settings'; settings: FullSettings; clearApiKey?: boolean }
  | { type: 'set-default-tier'; tier: TierId }
  | { type: 'test-connection'; settings: FullSettings }
  | { type: 'set-multicall-consent'; value: boolean }
  | { type: 'save-session'; session: SessionState }
  | { type: 'start-run'; tier: TierId; session: SessionState }
  | { type: 'cancel-run'; runId?: string }
  | { type: 'clear-session' }
  | { type: 'revoke-origin' };

export type ServerMessage =
  | { type: 'state'; state: PublicState }
  | { type: 'run-state'; run: NonNullable<PublicState['session']['lastRun']> }
  | { type: 'toast'; level: 'info' | 'success' | 'error'; message: string }
  | { type: 'test-result'; ok: boolean; message: string };

export interface MessageResponse {
  ok: boolean;
  state?: PublicState;
  settings?: PersistedSettings;
  message?: string;
}
