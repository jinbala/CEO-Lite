import type { Logger } from '../../compute/src/core/logger.js';
import type { AppRole } from './events.js';

/** 断线超过 2 分钟告警（F6-07、EP-F6-06）。 */
export const DISCONNECT_ALERT_AFTER_MS = 120_000;

export type TrackerAction = 'none' | 'alert' | 'recover';

export interface AppConnectionState {
  connected: boolean;
  lastEventAt: string | null;
  disconnectedSince: number | null;
  alerted: boolean;
}

export interface ConnectionTrackerDeps {
  appRole: AppRole;
  clock: () => number;
  sendAlert: (message: string, fields: Record<string, unknown>) => Promise<void>;
  logger?: Logger;
  disconnectAfterMs?: number;
}

export interface ConnectionTracker {
  markConnected(): Promise<void>;
  markDisconnected(reason: string): void;
  recordEvent(at?: number): void;
  /** 定时调用：判断是否该发断线告警。 */
  tick(): Promise<TrackerAction>;
  snapshot(): AppConnectionState;
}

export function initialConnectionState(now: number): AppConnectionState {
  return { connected: false, lastEventAt: null, disconnectedSince: now, alerted: false };
}

/** 连上：如果之前已经告警，返回 'recover' 让调用方补发恢复通知。 */
export function applyConnected(state: AppConnectionState): {
  state: AppConnectionState;
  action: TrackerAction;
} {
  const action: TrackerAction = state.alerted ? 'recover' : 'none';
  return {
    state: {
      connected: true,
      lastEventAt: state.lastEventAt,
      disconnectedSince: null,
      alerted: false,
    },
    action,
  };
}

export function applyDisconnected(state: AppConnectionState, now: number): AppConnectionState {
  return {
    connected: false,
    lastEventAt: state.lastEventAt,
    disconnectedSince: state.disconnectedSince ?? now,
    alerted: state.alerted,
  };
}

/** 断线满 2 分钟且还没告警过才发一次；同一个断线周期内不重复发。 */
export function evaluateDisconnectAlert(
  state: AppConnectionState,
  now: number,
  thresholdMs: number,
): { state: AppConnectionState; action: TrackerAction } {
  if (state.connected || state.alerted) {
    return { state, action: 'none' };
  }
  if (state.disconnectedSince === null) {
    return { state: { ...state, disconnectedSince: now }, action: 'none' };
  }
  if (now - state.disconnectedSince < thresholdMs) {
    return { state, action: 'none' };
  }
  return { state: { ...state, alerted: true }, action: 'alert' };
}

/**
 * 长连接状态跟踪：记录 connected/disconnected 与最后事件时间，负责断线告警。
 * 全部时间来自注入的 clock，便于测试。
 */
export function createConnectionTracker(deps: ConnectionTrackerDeps): ConnectionTracker {
  const thresholdMs = deps.disconnectAfterMs ?? DISCONNECT_ALERT_AFTER_MS;
  let state = initialConnectionState(deps.clock());

  const alert = async (message: string, fields: Record<string, unknown>): Promise<void> => {
    try {
      await deps.sendAlert(message, fields);
    } catch (error) {
      deps.logger?.error({
        event: 'bridge.connection_alert_failed',
        appRole: deps.appRole,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return {
    async markConnected(): Promise<void> {
      const transition = applyConnected(state);
      state = transition.state;
      deps.logger?.info({ event: 'bridge.connection_connected', appRole: deps.appRole });
      if (transition.action === 'recover') {
        await alert('bridge.connection_recovered', {
          appRole: deps.appRole,
          recoveredAt: new Date(deps.clock()).toISOString(),
        });
      }
    },

    markDisconnected(reason: string): void {
      state = applyDisconnected(state, deps.clock());
      deps.logger?.warn({ event: 'bridge.connection_disconnected', appRole: deps.appRole, reason });
    },

    recordEvent(at?: number): void {
      const timestamp = at ?? deps.clock();
      state = { ...state, lastEventAt: new Date(timestamp).toISOString() };
    },

    async tick(): Promise<TrackerAction> {
      const transition = evaluateDisconnectAlert(state, deps.clock(), thresholdMs);
      state = transition.state;
      if (transition.action === 'alert') {
        deps.logger?.error({
          event: 'bridge.connection_lost',
          appRole: deps.appRole,
          disconnectedMs: thresholdMs,
        });
        await alert('bridge.connection_lost', {
          appRole: deps.appRole,
          thresholdMs,
          lastEventAt: state.lastEventAt,
        });
      }
      return transition.action;
    },

    snapshot(): AppConnectionState {
      return { ...state };
    },
  };
}

/**
 * SDK 日志归类（启发式）：用于把长连接断开/恢复反映到 /healthz。
 * 真实断线主要以 start() 失败与 SDK 重连日志为准，见 bridge/README.md。
 */
export function classifySdkLog(message: string): 'connected' | 'disconnected' | 'other' {
  const text = message.toLowerCase();
  if (text.includes('success') && (text.includes('connect') || text.includes('reconnect'))) {
    return 'connected';
  }
  if (
    text.includes('disconnect') ||
    text.includes('reconnect') ||
    text.includes('closed') ||
    text.includes('connect failed') ||
    text.includes('error')
  ) {
    return 'disconnected';
  }
  if (text.includes('connect')) {
    return 'connected';
  }
  return 'other';
}
