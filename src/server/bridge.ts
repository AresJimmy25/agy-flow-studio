import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { FlowStore } from './store.js';
import type { BridgeStatus, SyncWebItemInput } from './types.js';

const MAX_BODY_BYTES = 80 * 1024 * 1024;

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // Local test / non-browser client with valid token
  return origin.startsWith('chrome-extension://');
}

function setCorsHeaders(res: ServerResponse, origin: string | undefined): void {
  if (origin && origin.startsWith('chrome-extension://')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Flow-Bridge-Token');
  res.setHeader('Access-Control-Max-Age', '600');
}

function sendJson(res: ServerResponse, status: number, body: unknown, origin?: string): void {
  setCorsHeaders(res, origin);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  return JSON.parse(text);
}

export class FlowLocalBridgeServer {
  private server: Server | null = null;
  private role: 'leader' | 'follower' | 'stopped' = 'stopped';
  private lastError?: string;
  private readonly store: FlowStore;
  private readonly extensionDir: string;
  private promptWaiters = new Set<() => void>();
  private downloadWaiters = new Set<() => void>();

  constructor(store: FlowStore, extensionDir: string) {
    this.store = store;
    this.extensionDir = extensionDir;
  }

  public notifyNewPrompt(): void {
    for (const wake of this.promptWaiters) {
      wake();
    }
    this.promptWaiters.clear();
  }

  public notifyNewDownload(): void {
    for (const wake of this.downloadWaiters) wake();
    this.downloadWaiters.clear();
  }

  private enrichPendingPrompts() {
    const pending = this.store.listQueuedPrompts(true);
    return pending.map((job) => {
      const refImages: Array<{ name: string; mimeType: string; dataUrl: string }> = [];
      for (const ingId of job.ingredientIds ?? []) {
        const meta = this.store.getIngredient(ingId);
        if (!meta) continue;
        try {
          const { buffer, mimeType } = this.store.readAssetBuffer('ingredient', ingId);
          // Cap each attached reference image to 6 MiB for fast browser transfer
          if (buffer.length <= 6 * 1024 * 1024) {
            refImages.push({
              name: `${meta.slug}.png`,
              mimeType,
              dataUrl: `data:${mimeType};base64,${buffer.toString('base64')}`,
            });
          }
        } catch {
          // ignore
        }
      }
      return {
        ...job,
        refImages,
      };
    });
  }

  public getStatus(): BridgeStatus {
    const cfg = this.store.getBridgeConfig();
    const prefs = this.store.getPreferences();
    return {
      running: this.role === 'leader' || this.role === 'follower',
      role: this.role,
      host: cfg.host,
      port: cfg.port,
      token: cfg.token,
      extensionDir: this.extensionDir,
      revision: this.store.getRevision(),
      boundFlowProjectUrl: prefs.boundFlowProjectUrl,
      boundFlowProjectId: prefs.boundFlowProjectId,
      heartbeat: this.store.getHeartbeat(),
      pendingPromptCount: this.store.listQueuedPrompts(true).length,
      pendingDownloads: this.store.listQueuedDownloads(true),
      error: this.lastError,
    };
  }

  public async start(): Promise<BridgeStatus> {
    const cfg = this.store.getBridgeConfig();
    if (this.server) return this.getStatus();

    const srv = createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    return await new Promise<BridgeStatus>((resolveStart) => {
      srv.once('error', async (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE') {
          const healthyPeer = await this.probeExistingPeer(cfg.host, cfg.port);
          if (healthyPeer) {
            this.role = 'follower';
            this.lastError = undefined;
            resolveStart(this.getStatus());
            return;
          }
        }
        this.role = 'stopped';
        this.lastError = err.message;
        resolveStart(this.getStatus());
      });

      srv.listen(cfg.port, cfg.host, () => {
        this.server = srv;
        this.role = 'leader';
        this.lastError = undefined;
        resolveStart(this.getStatus());
      });
    });
  }

  public async stop(): Promise<void> {
    const srv = this.server;
    this.server = null;
    this.role = 'stopped';
    if (!srv) return;
    await new Promise<void>((resolveClose) => {
      srv.close(() => resolveClose());
    });
  }

  private async probeExistingPeer(host: string, port: number): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1200);
      const resp = await fetch(`http://${host}:${port}/health`, { signal: controller.signal });
      clearTimeout(timer);
      if (!resp.ok) return false;
      const body = (await resp.json()) as { service?: string; dataDirHash?: string };
      return body.service === 'flow-studio' && body.dataDirHash === this.store.dataDirHash;
    } catch {
      return false;
    }
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (!isAllowedOrigin(origin)) {
      sendJson(res, 403, { ok: false, error: 'Origin not permitted' });
      return;
    }

    if (req.method === 'OPTIONS') {
      setCorsHeaders(res, origin);
      res.statusCode = 204;
      res.end();
      return;
    }

    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const path = urlObj.pathname;

    // Public loopback health probe (never exposes token or user data)
    if (req.method === 'GET' && path === '/health') {
      sendJson(
        res,
        200,
        {
          ok: true,
          service: 'flow-studio',
          dataDirHash: this.store.dataDirHash,
          revision: this.store.getRevision(),
          imageCount: this.store.listImages().length,
        },
        origin
      );
      return;
    }

    // All operational endpoints require the shared pairing token
    const tokenHeader = String(req.headers['x-flow-bridge-token'] || '');
    const expectedToken = this.store.getBridgeConfig().token;
    if (!tokenHeader || !constantTimeTokenMatch(tokenHeader, expectedToken)) {
      sendJson(
        res,
        401,
        { ok: false, error: '配对 Token 无效，请在 Antigravity Flow Studio 中复制最新配置。' },
        origin
      );
      return;
    }

    try {
      if (req.method === 'GET' && path === '/status') {
        const prefs = this.store.getPreferences();
        sendJson(
          res,
          200,
          {
            ok: true,
            revision: this.store.getRevision(),
            imageCount: this.store.listImages().length,
            boundFlowProjectUrl: prefs.boundFlowProjectUrl,
            boundFlowProjectId: prefs.boundFlowProjectId,
            pendingPrompts: this.store.listQueuedPrompts(true),
            pendingDownloads: this.store.listQueuedDownloads(true),
          },
          origin
        );
        return;
      }

      if (req.method === 'POST' && path === '/heartbeat') {
        const body = (await readJsonBody(req)) as {
          tabUrl?: string;
          flowProjectId?: string;
          flowProjectTitle?: string;
          creditsText?: string;
          autoSync?: boolean;
          domDiag?: Record<string, unknown>;
        };
        const heartbeat = this.store.recordHeartbeat(body);
        sendJson(
          res,
          200,
          {
            ok: true,
            heartbeat,
            pendingPrompts: this.enrichPendingPrompts(),
            pendingDownloads: this.store.listQueuedDownloads(true),
            revision: this.store.getRevision(),
          },
          origin
        );
        return;
      }

      if (req.method === 'POST' && path === '/sync-item') {
        const body = (await readJsonBody(req)) as SyncWebItemInput;
        const { image, created } = this.store.syncWebItem(body);
        sendJson(
          res,
          created ? 201 : 200,
          {
            ok: true,
            created,
            image: {
              id: image.id,
              projectId: image.projectId,
              flowProjectId: image.flowProjectId,
              externalId: image.externalId,
              prompt: image.prompt,
            },
            revision: this.store.getRevision(),
          },
          origin
        );
        return;
      }

      if (req.method === 'GET' && path === '/pending-prompts') {
        const waitMs = Math.max(0, Math.min(25_000, Number(urlObj.searchParams.get('wait') || 0)));
        let pending = this.enrichPendingPrompts();
        if (pending.length === 0 && waitMs > 0) {
          await new Promise<void>((resolveWait) => {
            const done = () => {
              clearTimeout(timer);
              this.promptWaiters.delete(done);
              resolveWait();
            };
            const timer = setTimeout(done, waitMs);
            this.promptWaiters.add(done);
            req.once('close', done);
          });
          pending = this.enrichPendingPrompts();
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            pendingPrompts: pending,
          },
          origin
        );
        return;
      }

      if (req.method === 'GET' && path === '/pending-downloads') {
        const waitMs = Math.max(0, Math.min(25_000, Number(urlObj.searchParams.get('wait') || 0)));
        let pending = this.store.listQueuedDownloads(true);
        if (pending.length === 0 && waitMs > 0) {
          await new Promise<void>((resolveWait) => {
            const done = () => {
              clearTimeout(timer);
              this.downloadWaiters.delete(done);
              resolveWait();
            };
            const timer = setTimeout(done, waitMs);
            this.downloadWaiters.add(done);
            req.once('close', done);
          });
          pending = this.store.listQueuedDownloads(true);
        }
        sendJson(res, 200, { ok: true, pendingDownloads: pending }, origin);
        return;
      }

      const downloadAckMatch = path.match(/^\/download-jobs\/([a-zA-Z0-9_-]+)\/ack$/);
      if (req.method === 'POST' && downloadAckMatch) {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const updated = this.store.ackQueuedDownload(downloadAckMatch[1], {
          status: typeof body.status === 'string' ? body.status as any : undefined,
          localPath: typeof body.localPath === 'string' ? body.localPath : undefined,
          filename: typeof body.filename === 'string' ? body.filename : undefined,
          fileSize: typeof body.fileSize === 'number' ? body.fileSize : undefined,
          mime: typeof body.mime === 'string' ? body.mime : undefined,
          note: typeof body.note === 'string' ? body.note : undefined,
        });
        if (!updated) {
          sendJson(res, 404, { ok: false, error: '未找到下载任务' }, origin);
          return;
        }
        sendJson(res, 200, { ok: true, item: updated, revision: this.store.getRevision() }, origin);
        return;
      }

      const ackMatch = path.match(/^\/pending-prompts\/([a-zA-Z0-9_-]+)\/ack$/);
      if (req.method === 'POST' && ackMatch) {
        const promptId = ackMatch[1];
        const body = (await readJsonBody(req)) as {
          status?: 'submitted' | 'completed' | 'needs_action' | 'failed' | 'filled';
          note?: string;
          resultImageId?: string;
        };
        const normalizedStatus =
          body.status === 'filled'
            ? 'submitted'
            : body.status === 'completed' || body.status === 'needs_action' || body.status === 'failed'
              ? body.status
              : 'submitted';
        const updated = this.store.ackQueuedPrompt(promptId, normalizedStatus, body.note, body.resultImageId);
        if (!updated) {
          sendJson(res, 404, { ok: false, error: '未找到生图任务' }, origin);
          return;
        }
        sendJson(res, 200, { ok: true, item: updated, revision: this.store.getRevision() }, origin);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' }, origin);
    } catch (err) {
      if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
        sendJson(res, 413, { ok: false, error: '图片体积超出 80 MB 上限' }, origin);
        return;
      }
      sendJson(
        res,
        400,
        { ok: false, error: err instanceof Error ? err.message : '请求解析失败' },
        origin
      );
    }
  }
}
