import { EventEmitter } from 'events';
import { Logger } from 'homebridge';
import WebSocket from 'ws';
import * as constants from './const';

/**
 * A device update pushed by Kwikset's AppSync API (the same real-time feed the
 * Kwikset mobile app uses). Fields the event does not carry are null.
 */
export type DeviceUpdate = {
  deviceid: string;
  devicename?: string | null;
  operationtype?: string | null;
  devicestatus?: string | null;
  batterypercentage?: number | null;
};

const DEVICE_SUBSCRIPTION =
  'subscription deviceSubscription($email: String!) {' +
  '  onManageDevice(email: $email) {' +
  '    __typename email operationtype deviceid devicename devicestatus batterypercentage' +
  '  }' +
  '}';

const SUBSCRIPTION_ID = 'kwikset-devices';

/**
 * Keeps a WebSocket open to Kwikset's AppSync real-time endpoint and emits
 * `update` (DeviceUpdate) for every lock change, so HomeKit learns about manual
 * and keypad operations immediately instead of on the next poll.
 *
 * Uses the AppSync `graphql-ws` protocol: connection_init -> connection_ack ->
 * start -> start_ack, then `data` messages and `ka` keep-alives. Reconnects with
 * exponential backoff and a fresh ID token whenever the socket drops, the
 * keep-alives stop, or the token is about to expire.
 *
 * Events: `update` (DeviceUpdate), `connected`, `disconnected`.
 */
export class KwiksetSubscription extends EventEmitter {
  private ws?: WebSocket;
  private stopped = false;
  private reconnectDelay = constants.REALTIME_MIN_RECONNECT_DELAY;
  private reconnectTimer?: NodeJS.Timeout;
  private keepAliveTimer?: NodeJS.Timeout;
  private tokenTimer?: NodeJS.Timeout;
  private keepAliveTimeout = constants.REALTIME_DEFAULT_KA_TIMEOUT;
  private subscribed = false;

  constructor(
    private readonly log: Logger,
    private readonly email: string,
    private readonly getIdToken: () => string | undefined,
  ) {
    super();
  }

  start() {
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    this.clearTimers();
    clearTimer(this.reconnectTimer);
    this.ws?.removeAllListeners();
    this.ws?.on('error', () => undefined);
    this.ws?.terminate();
    this.ws = undefined;
  }

  get isSubscribed() {
    return this.subscribed;
  }

  private connect() {
    const idToken = this.getIdToken();
    if (!idToken) {
      this.log.debug('Real-time updates: no ID token yet, retrying');
      this.scheduleReconnect();
      return;
    }

    const host = constants.APPSYNC_API_HOST;
    const header = Buffer.from(JSON.stringify({ host, Authorization: idToken })).toString('base64');
    const url =
      `wss://${constants.APPSYNC_REALTIME_HOST}/graphql` +
      `?header=${encodeURIComponent(header)}&payload=e30=`;

    const ws = new WebSocket(url, ['graphql-ws']);
    this.ws = ws;

    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'connection_init' }));
    });

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      this.handleMessage(ws, msg, idToken);
    });

    ws.on('error', (err) => {
      this.log.debug(`Real-time updates: socket error: ${err.message}`);
    });

    ws.on('close', (code) => {
      if (this.ws !== ws) {
        return;
      }
      this.ws = undefined;
      this.clearTimers();
      if (this.subscribed) {
        this.subscribed = false;
        this.emit('disconnected');
      }
      if (!this.stopped) {
        this.log.debug(`Real-time updates: connection closed (${code}), reconnecting`);
        this.scheduleReconnect();
      }
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private handleMessage(ws: WebSocket, msg: any, idToken: string) {
    switch (msg.type) {
      case 'connection_ack': {
        const timeout = Number(msg.payload?.connectionTimeoutMs);
        if (timeout > 0) {
          this.keepAliveTimeout = timeout;
        }
        this.resetKeepAlive();
        ws.send(
          JSON.stringify({
            id: SUBSCRIPTION_ID,
            type: 'start',
            payload: {
              data: JSON.stringify({ query: DEVICE_SUBSCRIPTION, variables: { email: this.email } }),
              extensions: {
                authorization: { host: constants.APPSYNC_API_HOST, Authorization: idToken },
              },
            },
          }),
        );
        break;
      }
      case 'start_ack':
        this.subscribed = true;
        this.reconnectDelay = constants.REALTIME_MIN_RECONNECT_DELAY;
        this.scheduleTokenRenewal(idToken);
        this.log.info('Real-time lock updates connected');
        this.emit('connected');
        break;
      case 'ka':
        this.resetKeepAlive();
        break;
      case 'data': {
        this.resetKeepAlive();
        const update = msg.payload?.data?.onManageDevice;
        if (update && update.deviceid) {
          delete update.email;
          this.emit('update', update as DeviceUpdate);
        }
        break;
      }
      case 'error':
      case 'connection_error': {
        const errors = msg.payload?.errors ?? [];
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const text = errors.map((e: any) => e.errorType || e.message).join(', ') || 'unknown error';
        this.log.warn(`Real-time updates: ${msg.type} (${text}); will retry`);
        ws.terminate();
        break;
      }
      default:
        break;
    }
  }

  /** Close the socket if AppSync stops sending keep-alives, so we reconnect. */
  private resetKeepAlive() {
    clearTimer(this.keepAliveTimer);
    this.keepAliveTimer = setTimeout(() => {
      this.log.debug('Real-time updates: keep-alive timed out');
      this.ws?.terminate();
    }, this.keepAliveTimeout * 1.5);
  }

  /** Reconnect with a fresh token shortly before the current one expires. */
  private scheduleTokenRenewal(idToken: string) {
    clearTimer(this.tokenTimer);
    const exp = tokenExpiry(idToken);
    if (!exp) {
      return;
    }
    const delay = Math.max(60_000, exp - Date.now() - 5 * 60_000);
    this.tokenTimer = setTimeout(() => {
      this.log.debug('Real-time updates: renewing connection with a fresh token');
      this.ws?.close(1000);
    }, delay);
  }

  private scheduleReconnect() {
    clearTimer(this.reconnectTimer);
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, constants.REALTIME_MAX_RECONNECT_DELAY);
    this.reconnectTimer = setTimeout(() => {
      if (!this.stopped) {
        this.connect();
      }
    }, delay);
  }

  private clearTimers() {
    clearTimer(this.keepAliveTimer);
    clearTimer(this.tokenTimer);
  }
}

/** Expiry of a JWT in ms since epoch, or undefined if it cannot be read. */
const tokenExpiry = (jwt: string): number | undefined => {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64').toString());
    return typeof payload.exp === 'number' ? payload.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
};

const clearTimer = (timer?: NodeJS.Timeout) => {
  if (timer) {
    clearTimeout(timer);
  }
};
