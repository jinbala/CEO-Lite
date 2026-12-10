import type { LogFields, Logger } from '../../compute/src/core/logger.js';
import {
  type AppRole,
  type BridgeEvent,
  type BridgePayload,
  buildForwardPayload,
  decideDedupe,
  dedupeKey,
  normalizeEvent,
  shouldHandle,
  summarizeTextForLog,
} from './events.js';
import type { ForwardOutcome } from './forwarder.js';
import { describeError } from './json.js';
import type { StateClient } from './state-client.js';

export type HandleOutcome = 'invalid' | 'ignored' | 'duplicate' | 'forwarded' | 'timeout';

/** 3 秒硬性应答（F6-04、EP-F6-07）：留 500ms 余量给 SDK 与网络。 */
export const ANSWER_DEADLINE_MS = 2500;

export type AlertSender = (message: string, fields: Record<string, unknown>) => Promise<void>;

export interface BridgeHandlerDeps {
  appRole: AppRole;
  ownerOpenIds: readonly string[];
  state: StateClient;
  forward: (payload: BridgePayload) => Promise<ForwardOutcome>;
  logger: Logger;
  clock?: () => Date;
  alert?: AlertSender;
  stateTtlSeconds?: number;
  deadlineMs?: number;
}

export interface BridgeHandler {
  handle(raw: unknown): Promise<HandleOutcome>;
  /** 等待后台转发收尾（优雅退出、测试用）。 */
  pending(): Promise<void>;
}

async function withDeadline<T>(
  work: Promise<T>,
  deadlineMs: number,
  onTimeout: () => void,
): Promise<T | 'timeout'> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      onTimeout();
      resolve('timeout');
    }, deadlineMs);
    timer.unref();
  });
  try {
    return await Promise.race<T | 'timeout'>([work, timeout]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export function createBridgeHandler(deps: BridgeHandlerDeps): BridgeHandler {
  const clock = deps.clock ?? (() => new Date());
  const deadlineMs = deps.deadlineMs ?? ANSWER_DEADLINE_MS;
  const ttlSeconds = deps.stateTtlSeconds ?? 7 * 24 * 60 * 60;
  const inflight = new Set<Promise<void>>();

  const track = (task: Promise<void>): void => {
    inflight.add(task);
    void task.then(
      () => inflight.delete(task),
      () => inflight.delete(task),
    );
  };

  const sendAlert = async (message: string, fields: Record<string, unknown>): Promise<void> => {
    if (deps.alert === undefined) {
      return;
    }
    try {
      await deps.alert(message, fields);
    } catch (error) {
      deps.logger.error({
        event: 'bridge.alert_failed',
        alert: message,
        error: describeError(error),
      });
    }
  };

  const scheduleForward = (payload: BridgePayload): void => {
    const fields: LogFields = {
      event: 'bridge.forward_scheduled',
      eventId: payload.eventId,
      eventType: payload.type,
      appRole: payload.appRole,
    };
    if (payload.text !== undefined) {
      const summary = summarizeTextForLog(payload.text);
      fields['textLength'] = summary.length;
      fields['textDigest'] = summary.digest;
    }
    deps.logger.info(fields);

    const task = deps
      .forward(payload)
      .then(async (outcome: ForwardOutcome) => {
        if (outcome.ok) {
          deps.logger.info({
            event: 'bridge.forward_ok',
            eventId: payload.eventId,
            appRole: payload.appRole,
            attempts: outcome.attempts,
          });
          return;
        }
        deps.logger.error({
          event: 'bridge.forward_failed',
          eventId: payload.eventId,
          appRole: payload.appRole,
          attempts: outcome.attempts,
          status: outcome.status,
          error: outcome.error,
        });
        await sendAlert('bridge.forward_failed', {
          eventId: payload.eventId,
          appRole: payload.appRole,
          attempts: outcome.attempts,
          error: outcome.error,
        });
      })
      .catch(async (error: unknown) => {
        deps.logger.error({
          event: 'bridge.forward_crashed',
          eventId: payload.eventId,
          appRole: payload.appRole,
          error: describeError(error),
        });
        await sendAlert('bridge.forward_crashed', {
          eventId: payload.eventId,
          appRole: payload.appRole,
          error: describeError(error),
        });
      });
    track(task);
  };

  const processEvent = async (event: BridgeEvent): Promise<HandleOutcome> => {
    const key = dedupeKey(event.eventId);
    let decision: 'forward' | 'skip';
    try {
      decision = decideDedupe(await deps.state.get(key));
    } catch (error) {
      // 状态接口不可用时放行（至少送达一次），并告警，避免丢消息。
      deps.logger.warn({
        event: 'bridge.state_unavailable',
        eventId: event.eventId,
        key,
        error: describeError(error),
      });
      await sendAlert('bridge.state_unavailable', {
        eventId: event.eventId,
        appRole: deps.appRole,
        error: describeError(error),
      });
      decision = 'forward';
    }

    if (decision === 'skip') {
      deps.logger.info({
        event: 'bridge.event_duplicate',
        eventId: event.eventId,
        appRole: deps.appRole,
      });
      return 'duplicate';
    }

    try {
      await deps.state.put(
        key,
        { processedAt: clock().toISOString(), appRole: deps.appRole, eventType: event.type },
        ttlSeconds,
      );
    } catch (error) {
      deps.logger.error({
        event: 'bridge.state_put_failed',
        eventId: event.eventId,
        key,
        error: describeError(error),
      });
    }

    scheduleForward(buildForwardPayload(event, deps.appRole));
    return 'forwarded';
  };

  return {
    async handle(raw: unknown): Promise<HandleOutcome> {
      const event = normalizeEvent(raw, clock());
      if (event === null) {
        deps.logger.warn({ event: 'bridge.event_invalid', appRole: deps.appRole });
        return 'invalid';
      }
      const normalized = event;
      if (!shouldHandle(normalized, deps.ownerOpenIds)) {
        deps.logger.debug({
          event: 'bridge.event_ignored',
          eventId: normalized.eventId,
          eventType: normalized.type,
          appRole: deps.appRole,
        });
        return 'ignored';
      }
      return await withDeadline(processEvent(normalized), deadlineMs, () => {
        deps.logger.warn({
          event: 'bridge.answer_deadline_exceeded',
          eventId: normalized.eventId,
          appRole: deps.appRole,
          deadlineMs,
        });
      });
    },

    async pending(): Promise<void> {
      await Promise.all([...inflight]);
    },
  };
}
