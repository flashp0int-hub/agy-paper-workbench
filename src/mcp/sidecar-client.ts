/**
 * HTTP Bearer-authenticated client talking to the local Sidecar bridge daemon
 * discovered through `<dataDir>/bridge.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  SIDECAR_ENDPOINTS,
  type BridgeFileInfo,
  type SidecarAskRequest,
  type SidecarAskResponse,
  type SidecarCancelResponse,
  type SidecarCompactRequest,
  type SidecarCompactResponse,
  type SidecarHealthCheckResult,
  type SidecarHealthResponse,
  type SidecarJobResponse,
} from '../shared/types';

export const SIDECAR_NOT_READY_MESSAGE =
  '尚未检测到「论文工作台 AI 会话桥接」Sidecar。请在左侧「插件 → 已安装 → 论文工作台」中启用插件并确认权限，然后点击重新检测。';

export class SidecarClient {
  readonly dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
  }

  getBridgeFilePath(): string {
    return path.join(this.dataDir, 'bridge.json');
  }

  readBridgeInfo(): BridgeFileInfo | null {
    const filePath = this.getBridgeFilePath();
    if (!fs.existsSync(filePath)) return null;
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<BridgeFileInfo>;
      if (
        typeof raw.port === 'number' &&
        raw.port > 0 &&
        raw.port <= 65535 &&
        typeof raw.token === 'string' &&
        raw.token.length >= 16
      ) {
        return {
          port: raw.port,
          token: raw.token,
          pid: typeof raw.pid === 'number' ? raw.pid : 0,
          startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : '',
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  private async request<T>(
    method: 'GET' | 'POST',
    endpoint: string,
    body?: unknown,
    timeoutMs = 8000
  ): Promise<T> {
    const info = this.readBridgeInfo();
    if (!info) {
      throw new Error(SIDECAR_NOT_READY_MESSAGE);
    }

    const url = `http://127.0.0.1:${info.port}${endpoint}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${info.token}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });

      const text = await res.text();
      if (!res.ok) {
        let msg = text || `HTTP ${res.status}`;
        try {
          const errJson = JSON.parse(text) as { error?: string };
          if (errJson?.error) msg = errJson.error;
        } catch {
          // keep text
        }
        throw new Error(`Sidecar 请求失败 (${res.status})：${msg}`);
      }
      return JSON.parse(text) as T;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('Sidecar 响应超时，请稍后重试。');
      }
      if (err instanceof Error && err.message.startsWith('Sidecar 请求失败')) {
        throw err;
      }
      throw new Error(SIDECAR_NOT_READY_MESSAGE);
    } finally {
      clearTimeout(timer);
    }
  }

  async checkHealth(): Promise<SidecarHealthCheckResult> {
    try {
      const health = await this.request<SidecarHealthResponse>(
        'GET',
        SIDECAR_ENDPOINTS.health,
        undefined,
        3000
      );
      if (!health.agentapiAvailable) {
        return {
          ready: false,
          health,
          message: 'Sidecar 已启动，但未检测到可用的 agentapi 命令，请确认 Antigravity 安装完整。',
        };
      }
      return { ready: true, health };
    } catch (err) {
      return {
        ready: false,
        message: err instanceof Error ? err.message : SIDECAR_NOT_READY_MESSAGE,
      };
    }
  }

  async ask(req: SidecarAskRequest): Promise<SidecarAskResponse> {
    return this.request<SidecarAskResponse>('POST', SIDECAR_ENDPOINTS.sessionAsk, req, 15000);
  }

  async compact(req: SidecarCompactRequest): Promise<SidecarCompactResponse> {
    return this.request<SidecarCompactResponse>(
      'POST',
      SIDECAR_ENDPOINTS.sessionCompact,
      req,
      15000
    );
  }

  async getJob(jobId: string): Promise<SidecarJobResponse> {
    const endpoint = SIDECAR_ENDPOINTS.jobStatus.replace(':jobId', encodeURIComponent(jobId));
    return this.request<SidecarJobResponse>('GET', endpoint, undefined, 5000);
  }

  async cancelJob(jobId: string): Promise<SidecarCancelResponse> {
    const endpoint = SIDECAR_ENDPOINTS.jobCancel.replace(':jobId', encodeURIComponent(jobId));
    return this.request<SidecarCancelResponse>('POST', endpoint, {}, 5000);
  }
}
