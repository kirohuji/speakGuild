import { Injectable } from '@nestjs/common';
import { Subject, filter } from 'rxjs';
import type {
  ClientLogDeviceDto,
  ClientLogLevel,
  IngestClientLogsDto,
} from './dto/client-log.dto';

export const DEFAULT_CLIENT_LOG_TTL_MS = 2 * 60 * 60 * 1000;
export const MAX_CLIENT_LOG_ENTRIES = 100;
export const MAX_CLIENT_LOG_BATCH_BYTES = 64 * 1024;
export const MAX_CLIENT_LOG_MESSAGE_LENGTH = 1024;

export interface NormalizedClientLogEntry {
  ts: string;
  seq: number;
  level: ClientLogLevel;
  tag?: string;
  message: string;
  route?: string;
  sessionId: string;
  isCrashRecovery: boolean;
  device: ClientLogDeviceDto;
}

export interface ClientLogStreamEvent {
  userId: string;
  receivedAt: string;
  entries: NormalizedClientLogEntry[];
}

export interface ClientLogConfig {
  enabled: boolean;
  expiresAt: string | null;
}

const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_KV_PATTERN =
  /((?:authorization|set-cookie|cookie|password|passwd|secret|access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|token)["']?\s*[:=]\s*["']?)([^"'\s,;}\]]+)/gi;

export function redactSensitiveText(input: string): string {
  return input
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]')
    .replace(SECRET_KV_PATTERN, '$1[REDACTED]');
}

function cleanString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function normalizeDevice(device?: ClientLogDeviceDto): ClientLogDeviceDto {
  if (!device) return {};
  return {
    platform: cleanString(device.platform, 32),
    deviceId: cleanString(device.deviceId, 128),
    deviceModel: cleanString(device.deviceModel, 128),
    osVersion: cleanString(device.osVersion, 64),
    nativeVersion: cleanString(device.nativeVersion, 64),
    nativeBuild: cleanString(device.nativeBuild, 64),
    bundleVersion: cleanString(device.bundleVersion, 64),
  };
}

@Injectable()
export class ClientLogService {
  private readonly activeUsers = new Map<string, number>();
  private readonly stream$ = new Subject<ClientLogStreamEvent>();

  getConfig(userId: string, now = Date.now()): ClientLogConfig {
    const expiresAt = this.activeUsers.get(userId);
    if (expiresAt === undefined) {
      return { enabled: false, expiresAt: null };
    }
    if (expiresAt <= now) {
      this.activeUsers.delete(userId);
      return { enabled: false, expiresAt: null };
    }
    return { enabled: true, expiresAt: new Date(expiresAt).toISOString() };
  }

  isEnabled(userId: string, now = Date.now()): boolean {
    return this.getConfig(userId, now).enabled;
  }

  setUserEnabled(
    userId: string,
    enabled: boolean,
    ttlMs = DEFAULT_CLIENT_LOG_TTL_MS,
    now = Date.now(),
  ): ClientLogConfig {
    if (!enabled) {
      this.activeUsers.delete(userId);
      return { enabled: false, expiresAt: null };
    }
    const expiresAt = now + ttlMs;
    this.activeUsers.set(userId, expiresAt);
    return { enabled: true, expiresAt: new Date(expiresAt).toISOString() };
  }

  ingest(
    userId: string,
    dto: IngestClientLogsDto,
    now = Date.now(),
  ): { accepted: boolean; enabled: boolean; count: number } {
    if (!this.isEnabled(userId, now)) {
      return { accepted: false, enabled: false, count: 0 };
    }

    const sessionId = cleanString(dto.sessionId, 128) || 'unknown';
    const isCrashRecovery = Boolean(dto.isCrashRecovery);
    const device = normalizeDevice(dto.device);
    const rawEntries = Array.isArray(dto.entries)
      ? dto.entries.slice(0, MAX_CLIENT_LOG_ENTRIES)
      : [];

    const normalized: NormalizedClientLogEntry[] = [];
    let totalBytes = 0;

    for (let i = 0; i < rawEntries.length; i++) {
      const raw = rawEntries[i];
      if (!raw || typeof raw.message !== 'string') continue;

      const redacted = redactSensitiveText(raw.message);
      const message =
        redacted.length > MAX_CLIENT_LOG_MESSAGE_LENGTH
          ? `${redacted.slice(0, MAX_CLIENT_LOG_MESSAGE_LENGTH - 3)}...`
          : redacted;

      const entry: NormalizedClientLogEntry = {
        ts: cleanString(raw.ts, 64) || new Date(now).toISOString(),
        seq: typeof raw.seq === 'number' && Number.isFinite(raw.seq) ? raw.seq : i,
        level: raw.level,
        tag: cleanString(raw.tag, 64),
        message,
        route: cleanString(raw.route, 256),
        sessionId,
        isCrashRecovery,
        device,
      };

      const entryBytes = Buffer.byteLength(JSON.stringify(entry), 'utf8');
      if (totalBytes + entryBytes > MAX_CLIENT_LOG_BATCH_BYTES) {
        break;
      }
      totalBytes += entryBytes;
      normalized.push(entry);
    }

    if (normalized.length > 0) {
      this.stream$.next({
        userId,
        receivedAt: new Date(now).toISOString(),
        entries: normalized,
      });
    }

    return { accepted: true, enabled: true, count: normalized.length };
  }

  subscribeUser(
    userId: string,
    handler: (event: ClientLogStreamEvent) => void,
  ): () => void {
    const subscription = this.stream$
      .pipe(filter((event) => event.userId === userId))
      .subscribe(handler);
    return () => subscription.unsubscribe();
  }
}
