import { EventDispatcher, WSClient } from '@larksuiteoapi/node-sdk';
import type { Logger } from '../../compute/src/core/logger.js';
import type { CardActionAck } from './handler.js';
import { describeError } from './json.js';

export interface LarkEventHandlers {
  onMessage(raw: unknown): Promise<void>;
  onCardAction(raw: unknown): CardActionAck;
}

export interface LarkConnection {
  start(handlers: LarkEventHandlers): Promise<void>;
  close(): void;
}

export interface LarkConnectionOptions {
  appId: string;
  appSecret: string;
  logger: Logger;
  /** SDK 日志回调，用于把连接状态变化反映到 healthz。 */
  onLog?: (message: string) => void;
}

interface WsClientLike {
  start(params: { eventDispatcher: unknown }): Promise<void>;
  close?: () => void;
}

interface DispatcherLike {
  register(handles: Record<string, (data: unknown) => unknown>): unknown;
}

type WsClientConstructor = new (params: Record<string, unknown>) => WsClientLike;

type SdkLogLevel = 'debug' | 'info' | 'warn' | 'error';

function createSdkLogger(
  options: LarkConnectionOptions,
): Record<string, (...args: unknown[]) => void> {
  const emit = (level: SdkLogLevel, args: unknown[]): void => {
    const message = args.map((item) => (typeof item === 'string' ? item : String(item))).join(' ');
    options.onLog?.(message);
    if (level === 'debug') {
      return;
    }
    options.logger[level]({ event: 'bridge.sdk', sdkLevel: level, message });
  };
  return {
    debug: (...args: unknown[]) => emit('debug', args),
    info: (...args: unknown[]) => emit('info', args),
    warn: (...args: unknown[]) => emit('warn', args),
    error: (...args: unknown[]) => emit('error', args),
  };
}

async function runSafely(
  handler: (raw: unknown) => Promise<void>,
  raw: unknown,
  logger: Logger,
): Promise<void> {
  try {
    await handler(raw);
  } catch (error) {
    logger.error({ event: 'bridge.handler_failed', error: describeError(error) });
  }
}

/**
 * 每个飞书应用一条长连接（F6-01、F6-03）。
 * 消息立即返回空应答，卡片立即返回接入回执；都不等待 n8n（F6-04、EP-F6-07）。
 */
export function createLarkConnection(options: LarkConnectionOptions): LarkConnection {
  const WsClientCtor = WSClient as unknown as WsClientConstructor;
  const client = new WsClientCtor({
    appId: options.appId,
    appSecret: options.appSecret,
    autoReconnect: true,
    loggerLevel: 'info',
    logger: createSdkLogger(options),
  });

  return {
    async start(handlers: LarkEventHandlers): Promise<void> {
      const dispatcher = new EventDispatcher({}) as unknown as DispatcherLike;
      dispatcher.register({
        'im.message.receive_v1': (data: unknown) => {
          void runSafely(handlers.onMessage, data, options.logger);
          return {};
        },
        'card.action.trigger': (data: unknown): CardActionAck => {
          try {
            return handlers.onCardAction(data);
          } catch (error) {
            options.logger.error({ event: 'bridge.handler_failed', error: describeError(error) });
            return {};
          }
        },
      });
      await client.start({ eventDispatcher: dispatcher });
    },

    close(): void {
      if (typeof client.close === 'function') {
        client.close();
      }
    },
  };
}
