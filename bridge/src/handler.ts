import { setImmediate } from 'node:timers/promises';
import type { LogFields, Logger } from '../../compute/src/core/logger.js';
import {
  type AppRole,
  type BridgeEvent,
  type BridgePayload,
  buildForwardPayload,
  confirmationActionSchema,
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

export interface CardActionAck {
  toast?: { type: 'info'; content: string };
}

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
  /** 不等待状态服务或 n8n；SDK 直接将此内容用作卡片回调应答。 */
  handleCardAction(raw: unknown): CardActionAck;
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
  const checking = new Set<string>();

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

  const checkAndForward = async (event: BridgeEvent): Promise<HandleOutcome> => {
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

  const processEvent = async (event: BridgeEvent): Promise<HandleOutcome> => {
    if (checking.has(event.eventId)) return 'duplicate';
    checking.add(event.eventId);
    try {
      return await checkAndForward(event);
    } finally {
      checking.delete(event.eventId);
    }
  };

  const accept = (raw: unknown, type: BridgeEvent['type']): BridgeEvent | 'invalid' | 'ignored' => {
    const event = normalizeEvent(raw, clock());
    if (event === null || event.type !== type) {
      deps.logger.warn({ event: 'bridge.event_invalid', appRole: deps.appRole });
      return 'invalid';
    }
    if (!shouldHandle(event, deps.ownerOpenIds)) {
      deps.logger.debug({
        event: 'bridge.event_ignored',
        eventId: event.eventId,
        eventType: event.type,
        appRole: deps.appRole,
      });
      return 'ignored';
    }
    // 当前 n8n 的卡片分支只接 M-07；未知按钮不能交给默认按驳回解释的旧流程。
    if (type === 'cardAction' && !confirmationActionSchema.safeParse(event.action).success) {
      deps.logger.warn({ event: 'bridge.confirmation_invalid', eventId: event.eventId });
      return 'invalid';
    }
    return event;
  };

  return {
    async handle(raw: unknown): Promise<HandleOutcome> {
      const event = accept(raw, 'message');
      if (typeof event === 'string') return event;
      return await withDeadline(processEvent(event), deadlineMs, () => {
        deps.logger.warn({
          event: 'bridge.answer_deadline_exceeded',
          eventId: event.eventId,
          appRole: deps.appRole,
          deadlineMs,
        });
      });
    },

    handleCardAction(raw: unknown): CardActionAck {
      const event = accept(raw, 'cardAction');
      if (typeof event === 'string') return {};
      track(
        setImmediate()
          .then(() => processEvent(event))
          .then(() => undefined)
          .catch((error: unknown) => {
            deps.logger.error({
              event: 'bridge.handler_failed',
              eventId: event.eventId,
              appRole: deps.appRole,
              error: describeError(error),
            });
          }),
      );
      return { toast: { type: 'info', content: '处理中' } };
    },

    async pending(): Promise<void> {
      while (inflight.size > 0) await Promise.all([...inflight]);
    },
  };
}
