import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import type {
  AccountPublicInfo,
  AccountRuntime,
  AspectRatio,
  AuthHeaderMode,
  BackgroundMode,
  BridgeConfig,
  BridgeHeartbeat,
  FlowImageRecord,
  FlowIngredient,
  FlowProject,
  ImageSize,
  ImageSourceKind,
  IngredientCategory,
  ProtocolType,
  QueuedWebPrompt,
  QueuedWebDownload,
  QueuedWebDownloadStatus,
  StudioPreferences,
  SyncWebItemInput,
} from './types.js';

export const DEFAULT_FLOW_PROJECT_URL = 'https://flow.google.com/';
export const DEFAULT_FLOW_PROJECT_ID = '';
export const DEFAULT_BRIDGE_PORT = 47822;

interface PersistedState {
  version: number;
  revision: number;
  activeProjectId: string;
  activeAccountId: string | null;
  bridgePort: number;
  projects: FlowProject[];
  images: FlowImageRecord[];
  ingredients: FlowIngredient[];
  accounts: AccountPublicInfo[];
  preferences: StudioPreferences;
  queuedPrompts: QueuedWebPrompt[];
  queuedDownloads: QueuedWebDownload[];
  heartbeat?: Omit<BridgeHeartbeat, 'connected'>;
}

const DEFAULT_BASE_URL_BY_PROTOCOL: Record<ProtocolType, string> = {
  gemini: 'https://generativelanguage.googleapis.com',
  'openai-chat': 'https://api.openai.com/v1',
  'openai-images': 'https://api.openai.com/v1',
};

const DEFAULT_MODEL_BY_PROTOCOL: Record<ProtocolType, string> = {
  gemini: 'gemini-3.1-flash-image-preview',
  'openai-chat': 'gemini-3.1-flash-image-preview',
  'openai-images': 'gpt-image-1',
};

const DEFAULT_PREFERENCES: StudioPreferences = {
  workMode: 'web-sync',
  boundFlowProjectUrl: DEFAULT_FLOW_PROJECT_URL,
  boundFlowProjectId: DEFAULT_FLOW_PROJECT_ID,
  themeOverride: 'auto',
  defaultModel: 'gemini-3.1-flash-image-preview',
  defaultAspectRatio: '16:9',
  defaultImageSize: '2K',
  defaultBackground: 'auto',
  defaultBatchCount: 1,
  defaultExportDir: '',
  autoExportEnabled: false,
  autoSyncChatImages: true,
  sidebarCollapsed: false,
};

function nowIso(): string {
  return new Date().toISOString();
}

export function extractFlowProjectId(urlOrId?: string): string {
  const raw = String(urlOrId ?? '').trim();
  if (!raw) return '';
  const match = raw.match(/flow\.google\.com\/project\/([a-zA-Z0-9_-]+)/i);
  if (match) return match[1];
  if (/^[a-zA-Z0-9_-]{8,64}$/.test(raw)) return raw;
  return '';
}

export function normalizeFlowProjectUrl(urlOrId?: string): { url: string; projectId: string } {
  const raw = String(urlOrId ?? '').trim();
  if (!raw) {
    return { url: DEFAULT_FLOW_PROJECT_URL, projectId: DEFAULT_FLOW_PROJECT_ID };
  }
  const id = extractFlowProjectId(raw);
  if (id) {
    return {
      url: `https://flow.google.com/project/${id}`,
      projectId: id,
    };
  }
  return { url: raw, projectId: '' };
}

export function maskSecret(secret: string): string {
  const clean = secret.trim();
  if (!clean) return '未设置';
  if (clean.length <= 4) return '••••';
  return `••••${clean.slice(-4)}`;
}

export function sanitizeSlug(raw: string, fallback = 'asset'): string {
  const cleaned = raw
    .trim()
    .replace(/^@+/, '')
    .replace(/[\s/\\:*?"<>|@#]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return cleaned || fallback;
}

export function mimeToExt(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('jpeg') || lower.includes('jpg')) return '.jpg';
  if (lower.includes('webp')) return '.webp';
  if (lower.includes('gif')) return '.gif';
  if (lower.includes('svg')) return '.svg';
  return '.png';
}

export function extToMime(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  switch (ext) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.svg':
      return 'image/svg+xml';
    default:
      return 'image/png';
  }
}

export function detectImageMime(buf: Buffer, fallback = 'image/png'): string {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (buf.length >= 6 && buf.toString('ascii', 0, 3) === 'GIF') {
    return 'image/gif';
  }
  return fallback;
}

export function readImageDimensions(buf: Buffer): { width?: number; height?: number } {
  try {
    if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let offset = 2;
      while (offset + 4 < buf.length) {
        if (buf[offset] !== 0xff) break;
        const marker = buf[offset + 1];
        if (marker === 0xd9 || marker === 0xda) break;
        const length = buf.readUInt16BE(offset + 2);
        const isSof =
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf);
        if (isSof && offset + 9 < buf.length) {
          return { height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7) };
        }
        if (length < 2) break;
        offset += 2 + length;
      }
    }
    if (
      buf.length >= 30 &&
      buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'WEBP'
    ) {
      const chunk = buf.toString('ascii', 12, 16);
      if (chunk === 'VP8X') {
        return {
          width: 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)),
          height: 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16)),
        };
      }
      if (chunk === 'VP8L' && buf.length >= 25) {
        const bits = buf.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
      if (chunk === 'VP8 ' && buf.length >= 30) {
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      }
    }
  } catch {
    // ignore malformed headers
  }
  return {};
}

export function inferAspectRatio(width?: number, height?: number): AspectRatio {
  if (!width || !height || width <= 0 || height <= 0) return '1:1';
  const r = width / height;
  const presets: Array<[AspectRatio, number]> = [
    ['21:9', 21 / 9],
    ['16:9', 16 / 9],
    ['3:2', 3 / 2],
    ['4:3', 4 / 3],
    ['5:4', 5 / 4],
    ['1:1', 1],
    ['4:5', 4 / 5],
    ['3:4', 3 / 4],
    ['2:3', 2 / 3],
    ['9:16', 9 / 16],
  ];
  let best: AspectRatio = '1:1';
  let minDiff = Infinity;
  for (const [label, ratio] of presets) {
    const diff = Math.abs(r - ratio);
    if (diff < minDiff) {
      minDiff = diff;
      best = label;
    }
  }
  return best;
}

export function decodeBase64Data(input: string): { buffer: Buffer; mimeType: string } {
  const trimmed = input.trim();
  const dataUrlMatch = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
  if (dataUrlMatch) {
    const buffer = Buffer.from(dataUrlMatch[2], 'base64');
    return {
      buffer,
      mimeType: detectImageMime(buffer, dataUrlMatch[1]),
    };
  }
  const buffer = Buffer.from(trimmed, 'base64');
  return {
    buffer,
    mimeType: detectImageMime(buffer, 'image/png'),
  };
}

let sipsAvailable: boolean | null = null;
function hasSips(): boolean {
  if (sipsAvailable !== null) return sipsAvailable;
  sipsAvailable = process.platform === 'darwin' && existsSync('/usr/bin/sips');
  return sipsAvailable;
}

export class FlowStore {
  readonly dataDir: string;
  readonly dataDirHash: string;
  private readonly statePath: string;
  private readonly secretsDir: string;
  private readonly bridgeTokenPath: string;
  private readonly imagesDir: string;
  private readonly thumbsDir: string;
  private readonly ingredientsDir: string;
  private readonly ingredientThumbsDir: string;
  private state: PersistedState;
  private stateMtimeMs = 0;

  constructor(dataDir: string) {
    this.dataDir = resolve(dataDir);
    this.dataDirHash = createHash('sha256').update(this.dataDir).digest('hex').slice(0, 12);
    this.statePath = join(this.dataDir, 'flow-state.json');
    this.secretsDir = join(this.dataDir, 'secrets');
    this.bridgeTokenPath = join(this.secretsDir, 'bridge.token');
    this.imagesDir = join(this.dataDir, 'images');
    this.thumbsDir = join(this.dataDir, 'thumbs');
    this.ingredientsDir = join(this.dataDir, 'ingredients');
    this.ingredientThumbsDir = join(this.dataDir, 'ingredients', 'thumbs');

    this.ensureDirectories();
    this.ensureBridgeToken();
    this.state = this.loadState();
    this.ensureDefaultProject();
    this.ensureEnvFallbackAccount();
  }

  private ensureDirectories(): void {
    mkdirSync(this.dataDir, { recursive: true });
    mkdirSync(this.secretsDir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(this.secretsDir, 0o700);
    } catch {
      // ignore
    }
    mkdirSync(this.imagesDir, { recursive: true });
    mkdirSync(this.thumbsDir, { recursive: true });
    mkdirSync(this.ingredientsDir, { recursive: true });
    mkdirSync(this.ingredientThumbsDir, { recursive: true });
  }

  private ensureBridgeToken(): string {
    if (existsSync(this.bridgeTokenPath)) {
      const existing = readFileSync(this.bridgeTokenPath, 'utf8').trim();
      if (existing.length >= 24) return existing;
    }
    const token = `flw_${randomBytes(24).toString('hex')}`;
    writeFileSync(this.bridgeTokenPath, token, { encoding: 'utf8', mode: 0o600 });
    try {
      chmodSync(this.bridgeTokenPath, 0o600);
    } catch {
      // ignore
    }
    return token;
  }

  rotateBridgeToken(): string {
    const token = `flw_${randomBytes(24).toString('hex')}`;
    writeFileSync(this.bridgeTokenPath, token, { encoding: 'utf8', mode: 0o600 });
    try {
      chmodSync(this.bridgeTokenPath, 0o600);
    } catch {
      // ignore
    }
    return token;
  }

  getBridgeConfig(): BridgeConfig {
    this.reloadIfChanged();
    const envPort = Number(process.env.FLOW_BRIDGE_PORT || 0);
    const port =
      envPort >= 1024 && envPort <= 65535
        ? envPort
        : this.state.bridgePort || DEFAULT_BRIDGE_PORT;
    return {
      host: '127.0.0.1',
      port,
      token: this.ensureBridgeToken(),
    };
  }

  reloadIfChanged(): void {
    if (!existsSync(this.statePath)) return;
    try {
      const st = statSync(this.statePath);
      if (st.mtimeMs > this.stateMtimeMs) {
        this.state = this.loadState();
      }
    } catch {
      // ignore
    }
  }

  private loadState(): PersistedState {
    if (existsSync(this.statePath)) {
      try {
        const st = statSync(this.statePath);
        this.stateMtimeMs = st.mtimeMs;
        const raw = JSON.parse(readFileSync(this.statePath, 'utf8')) as Partial<PersistedState>;
        const envPort = Number(process.env.FLOW_BRIDGE_PORT || 0);
        return {
          version: 2,
          revision: typeof raw.revision === 'number' ? raw.revision : 1,
          activeProjectId: typeof raw.activeProjectId === 'string' ? raw.activeProjectId : '',
          activeAccountId: typeof raw.activeAccountId === 'string' ? raw.activeAccountId : null,
          bridgePort:
            envPort >= 1024 && envPort <= 65535
              ? envPort
              : typeof raw.bridgePort === 'number' && raw.bridgePort >= 1024
                ? raw.bridgePort
                : DEFAULT_BRIDGE_PORT,
          projects: Array.isArray(raw.projects) ? raw.projects : [],
          images: Array.isArray(raw.images) ? raw.images : [],
          ingredients: Array.isArray(raw.ingredients) ? raw.ingredients : [],
          accounts: Array.isArray(raw.accounts) ? raw.accounts : [],
          preferences: {
            ...DEFAULT_PREFERENCES,
            ...(raw.preferences ?? {}),
          },
          queuedPrompts: Array.isArray(raw.queuedPrompts) ? raw.queuedPrompts : [],
          queuedDownloads: Array.isArray(raw.queuedDownloads) ? raw.queuedDownloads : [],
          heartbeat: raw.heartbeat,
        };
      } catch {
        // fall through
      }
    }

    const envPort = Number(process.env.FLOW_BRIDGE_PORT || 0);
    return {
      version: 2,
      revision: 1,
      activeProjectId: '',
      activeAccountId: null,
      bridgePort: envPort >= 1024 && envPort <= 65535 ? envPort : DEFAULT_BRIDGE_PORT,
      projects: [],
      images: [],
      ingredients: [],
      accounts: [],
      preferences: { ...DEFAULT_PREFERENCES },
      queuedPrompts: [],
      queuedDownloads: [],
    };
  }

  private saveState(bumpRevision = true): void {
    if (bumpRevision) {
      this.state.revision = (this.state.revision || 0) + 1;
    }
    const tmp = `${this.statePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    renameSync(tmp, this.statePath);
    try {
      this.stateMtimeMs = statSync(this.statePath).mtimeMs;
    } catch {
      // ignore
    }
  }

  getRevision(): number {
    this.reloadIfChanged();
    return this.state.revision || 1;
  }

  private ensureDefaultProject(): void {
    if (this.state.projects.length === 0) {
      const ts = nowIso();
      const proj: FlowProject = {
        id: 'proj-default',
        name: '默认项目',
        description: 'Flow Studio 默认创作空间（绑定网页项目或同步后将自动归组）',
        createdAt: ts,
        updatedAt: ts,
      };
      this.state.projects.push(proj);
      this.state.activeProjectId = proj.id;
      this.saveState(false);
      return;
    }

    const boundId = this.state.preferences.boundFlowProjectId;
    const boundUrl = this.state.preferences.boundFlowProjectUrl;
    if (boundId && !this.state.projects.some((p) => p.flowProjectId === boundId)) {
      const first = this.state.projects[0];
      if (first && !first.flowProjectId) {
        first.flowProjectId = boundId;
        first.flowProjectUrl = boundUrl;
        this.saveState(false);
      }
    }

    if (!this.state.projects.some((p) => p.id === this.state.activeProjectId)) {
      this.state.activeProjectId = this.state.projects[0].id;
      this.saveState(false);
    }
  }

  private ensureEnvFallbackAccount(): void {
    const envKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
    if (!envKey) return;
    const existingEnv = this.state.accounts.find((a) => a.isEnvFallback);
    if (existingEnv) {
      existingEnv.keyHint = maskSecret(envKey);
      existingEnv.hasKey = true;
      return;
    }
    if (this.state.accounts.length === 0) {
      const ts = nowIso();
      const acc: AccountPublicInfo = {
        id: 'acc-env-default',
        label: '环境变量 Gemini Key',
        protocol: 'gemini',
        authHeaderMode: 'x-goog-api-key',
        baseUrl: process.env.GEMINI_BASE_URL?.trim() || DEFAULT_BASE_URL_BY_PROTOCOL.gemini,
        proxyUrl: process.env.HTTPS_PROXY?.trim() || process.env.HTTP_PROXY?.trim() || undefined,
        defaultModel: DEFAULT_MODEL_BY_PROTOCOL.gemini,
        keyHint: maskSecret(envKey),
        hasKey: true,
        isEnvFallback: true,
        isActive: true,
        lastStatus: 'untested',
        createdAt: ts,
        updatedAt: ts,
      };
      this.state.accounts.push(acc);
      this.state.activeAccountId = acc.id;
      this.saveState(false);
    }
  }

  private secretFilePath(accountId: string): string {
    const safeId = accountId.replace(/[^a-zA-Z0-9_-]/g, '');
    return join(this.secretsDir, `${safeId}.key`);
  }

  private writeSecret(accountId: string, apiKey: string): void {
    const path = this.secretFilePath(accountId);
    writeFileSync(path, apiKey.trim(), { encoding: 'utf8', mode: 0o600 });
    try {
      chmodSync(path, 0o600);
    } catch {
      // ignore
    }
  }

  private readSecret(account: AccountPublicInfo): string {
    if (account.isEnvFallback) {
      const envKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
      if (envKey) return envKey;
    }
    const path = this.secretFilePath(account.id);
    if (!existsSync(path)) return '';
    return readFileSync(path, 'utf8').trim();
  }

  private removeSecret(accountId: string): void {
    const path = this.secretFilePath(accountId);
    if (existsSync(path)) {
      rmSync(path, { force: true });
    }
  }

  private generateThumbnail(srcPath: string, thumbPath: string, sizeBytes: number): string | undefined {
    if (!hasSips() || sizeBytes <= 140 * 1024) {
      return undefined;
    }
    try {
      execFileSync(
        '/usr/bin/sips',
        ['-Z', '512', '-s', 'format', 'jpeg', '-s', 'formatOptions', '78', srcPath, '--out', thumbPath],
        { stdio: 'ignore', timeout: 5000 }
      );
      if (existsSync(thumbPath) && statSync(thumbPath).size > 0) {
        return thumbPath;
      }
    } catch {
      // fallback cleanly
    }
    return undefined;
  }

  // ---------------- Heartbeat & Web Prompt Queue ----------------

  recordHeartbeat(input: {
    tabUrl?: string;
    flowProjectId?: string;
    flowProjectTitle?: string;
    creditsText?: string;
    autoSync?: boolean;
    domDiag?: Record<string, unknown>;
  }): BridgeHeartbeat {
    this.reloadIfChanged();
    const projectId = input.flowProjectId?.trim() || extractFlowProjectId(input.tabUrl);
    this.state.heartbeat = {
      lastSeenAt: nowIso(),
      tabUrl: input.tabUrl?.trim() || this.state.heartbeat?.tabUrl,
      flowProjectId: projectId || this.state.heartbeat?.flowProjectId,
      flowProjectTitle: input.flowProjectTitle?.trim() || this.state.heartbeat?.flowProjectTitle,
      creditsText: input.creditsText?.trim() || this.state.heartbeat?.creditsText,
      autoSync: typeof input.autoSync === 'boolean' ? input.autoSync : this.state.heartbeat?.autoSync,
      domDiag: input.domDiag ?? this.state.heartbeat?.domDiag,
    };
    // Update matching project display name if Flow web tab provides a real title
    if (projectId && input.flowProjectTitle?.trim()) {
      const proj = this.state.projects.find((p) => p.flowProjectId === projectId);
      if (proj && proj.name.startsWith('Flow 项目 (')) {
        proj.name = input.flowProjectTitle.trim().slice(0, 48);
      }
    }
    this.saveState(false);
    return this.getHeartbeat();
  }

  getHeartbeat(): BridgeHeartbeat {
    this.reloadIfChanged();
    const hb = this.state.heartbeat;
    if (!hb?.lastSeenAt) {
      return { connected: false };
    }
    const ageMs = Date.now() - Date.parse(hb.lastSeenAt);
    return {
      ...hb,
      connected: Number.isFinite(ageMs) && ageMs < 45_000,
    };
  }

  enqueueWebPrompt(input: {
    prompt: string;
    flowProjectUrl?: string;
    model?: string;
    modelLabel?: string;
    aspectRatio?: AspectRatio;
    imageSize?: ImageSize;
    batchCount?: number;
    background?: BackgroundMode;
    ingredientIds?: string[];
    ingredientNames?: string[];
  }): QueuedWebPrompt {
    this.reloadIfChanged();
    const cleanPrompt = input.prompt.trim();
    if (!cleanPrompt) throw new Error('请输入要生成的提示词');
    const normalized = normalizeFlowProjectUrl(
      input.flowProjectUrl || this.state.preferences.boundFlowProjectUrl
    );
    const ts = nowIso();
    const item: QueuedWebPrompt = {
      id: `wp-${randomUUID().slice(0, 8)}`,
      prompt: cleanPrompt,
      flowProjectUrl: normalized.url,
      flowProjectId: normalized.projectId || undefined,
      model: input.model?.trim() || undefined,
      modelLabel: input.modelLabel?.trim() || undefined,
      aspectRatio: input.aspectRatio,
      imageSize: input.imageSize,
      batchCount: Math.max(1, Math.min(4, Math.round(input.batchCount || 1))),
      background: input.background,
      ingredientIds: input.ingredientIds ?? [],
      ingredientNames: input.ingredientNames ?? [],
      createdAt: ts,
      updatedAt: ts,
      status: 'pending',
      resultImageIds: [],
      note: '等待 Chrome 同步桥接收任务…',
    };
    this.state.queuedPrompts.unshift(item);
    if (this.state.queuedPrompts.length > 30) {
      this.state.queuedPrompts = this.state.queuedPrompts.slice(0, 30);
    }
    this.saveState(true);
    return { ...item };
  }

  listQueuedPrompts(onlyPending = false): QueuedWebPrompt[] {
    this.reloadIfChanged();
    // Auto-expire stale submitted jobs older than 6 minutes so UI skeletons never get stuck forever
    const now = Date.now();
    let dirty = false;
    for (const q of this.state.queuedPrompts) {
      if ((q.status === 'pending' || q.status === 'submitted') && now - Date.parse(q.createdAt) > 6 * 60_000) {
        q.status = 'failed';
        q.note = '等待网页端出图超时（若网页端已出图，点击网页右下角「同步画廊」即可补回）';
        q.updatedAt = nowIso();
        dirty = true;
      }
    }
    if (dirty) this.saveState(true);

    const list = onlyPending
      ? this.state.queuedPrompts.filter((q) => q.status === 'pending')
      : this.state.queuedPrompts;
    return list.map((q) => ({ ...q }));
  }

  ackQueuedPrompt(
    id: string,
    status: 'submitted' | 'completed' | 'needs_action' | 'failed',
    note?: string,
    resultImageId?: string
  ): QueuedWebPrompt | null {
    this.reloadIfChanged();
    const item = this.state.queuedPrompts.find((q) => q.id === id);
    if (!item) return null;
    item.status = status;
    item.updatedAt = nowIso();
    if (note?.trim()) item.note = note.trim();
    if (resultImageId) {
      if (!item.resultImageIds) item.resultImageIds = [];
      if (!item.resultImageIds.includes(resultImageId)) {
        item.resultImageIds.push(resultImageId);
      }
    }
    this.saveState(true);
    return { ...item };
  }

  cancelWebJob(id: string): boolean {
    this.reloadIfChanged();
    const item = this.state.queuedPrompts.find((q) => q.id === id);
    if (!item) return false;
    item.status = 'failed';
    item.note = '已手动取消等待';
    item.updatedAt = nowIso();
    this.saveState(true);
    return true;
  }

  enqueueWebDownload(input: {
    assetId?: string;
    imageId?: string;
    externalId?: string;
    sourceUrl?: string;
    flowProjectUrl?: string;
    resolution?: ImageSize;
    subDir?: string;
    probeOnly?: boolean;
  }): QueuedWebDownload {
    this.reloadIfChanged();
    const resolution = input.resolution === '1K' || input.resolution === '2K' || input.resolution === '4K' || input.resolution === '8K'
      ? input.resolution
      : '8K';
    const matched = this.state.images.find((img) =>
      (input.imageId && img.id === input.imageId) ||
      (input.externalId && img.externalId === input.externalId) ||
      (input.sourceUrl && img.sourceUrl === input.sourceUrl)
    );
    const item: QueuedWebDownload = {
      id: `wd-${randomUUID().slice(0, 10)}`,
      assetId: input.assetId?.trim() || undefined,
      imageId: input.imageId?.trim() || undefined,
      externalId: input.externalId?.trim() || undefined,
      sourceUrl: input.sourceUrl?.trim() || undefined,
      flowProjectUrl: input.flowProjectUrl?.trim() || this.state.preferences.boundFlowProjectUrl,
      resolution,
      subDir: sanitizeSlug(input.subDir || 'Flow-8K', 'Flow-8K'),
      createdAt: nowIso(),
      status: 'pending',
      probeOnly: input.probeOnly === true,
      contentHash: matched?.contentHash,
    };
    this.state.queuedDownloads.unshift(item);
    if (this.state.queuedDownloads.length > 200) this.state.queuedDownloads = this.state.queuedDownloads.slice(0, 200);
    this.saveState(true);
    return { ...item };
  }

  listQueuedDownloads(onlyPending = false): QueuedWebDownload[] {
    this.reloadIfChanged();
    const list = onlyPending
      ? this.state.queuedDownloads.filter((q) => q.status === 'pending' || q.status === 'started')
      : this.state.queuedDownloads;
    return list.map((q) => ({ ...q }));
  }

  ackQueuedDownload(id: string, patch: Partial<QueuedWebDownload>): QueuedWebDownload | null {
    this.reloadIfChanged();
    const item = this.state.queuedDownloads.find((q) => q.id === id);
    if (!item) return null;
    const allowed: QueuedWebDownloadStatus[] = ['pending', 'started', 'completed', 'failed', 'cancelled'];
    if (typeof patch.status === 'string' && allowed.includes(patch.status as QueuedWebDownloadStatus)) item.status = patch.status as QueuedWebDownloadStatus;
    for (const key of ['localPath', 'filename', 'mime', 'note'] as const) {
      if (typeof patch[key] === 'string') item[key] = patch[key];
    }
    if (typeof patch.fileSize === 'number' && Number.isFinite(patch.fileSize)) item.fileSize = patch.fileSize;
    item.updatedAt = nowIso();
    if (item.status === 'completed' && item.localPath && existsSync(item.localPath)) {
      try {
        const dims = readImageDimensions(readFileSync(item.localPath));
        const match = this.state.images.find((img) =>
          (item.imageId && img.id === item.imageId) ||
          (item.externalId && img.externalId === item.externalId)
        );
        if (match) {
          match.highResPath = item.localPath;
          match.highResSize = item.resolution;
          if (dims.width) match.width = dims.width;
          if (dims.height) match.height = dims.height;
          if (dims.width && dims.height) match.imageSize = item.resolution;
        }
      } catch {
        // Keep acknowledgement successful even when a downloaded file is unavailable.
      }
    }
    this.saveState(true);
    return { ...item };
  }

  // ---------------- Sync From Flow Web Tab ----------------

  syncWebItem(input: SyncWebItemInput): { image: FlowImageRecord; created: boolean } {
    this.reloadIfChanged();
    const flowProjectId =
      input.flowProjectId?.trim() ||
      extractFlowProjectId(input.flowProjectUrl) ||
      this.state.preferences.boundFlowProjectId ||
      DEFAULT_FLOW_PROJECT_ID;
    const flowProjectUrl =
      input.flowProjectUrl?.trim() ||
      (flowProjectId ? `https://flow.google.com/project/${flowProjectId}` : DEFAULT_FLOW_PROJECT_URL);

    // Ensure matching Flow project exists in local workspace
    let project = this.state.projects.find((p) => p.flowProjectId === flowProjectId);
    if (!project) {
      const ts = nowIso();
      project = {
        id: `proj-${randomUUID().slice(0, 8)}`,
        name: input.flowProjectTitle?.trim() || `Flow 项目 (${flowProjectId.slice(0, 8)})`,
        description: '自动同步自 Flow 网页端项目',
        flowProjectId,
        flowProjectUrl,
        createdAt: ts,
        updatedAt: ts,
      };
      this.state.projects.unshift(project);
    } else if (input.flowProjectTitle?.trim() && project.name.startsWith('Flow 项目 (')) {
      project.name = input.flowProjectTitle.trim().slice(0, 48);
    }

    const externalId = input.externalId?.trim() || undefined;
    if (externalId) {
      const existingByExt = this.state.images.find(
        (img) => img.externalId === externalId && existsSync(img.filePath)
      );
      if (existingByExt) {
        if (input.prompt?.trim() && (!existingByExt.prompt || existingByExt.prompt === 'Flow 网页端同步作品')) {
          existingByExt.prompt = input.prompt.trim();
          this.saveState(true);
        }
        return { image: { ...existingByExt }, created: false };
      }
    }

    if (!input.imageDataUrl) {
      throw new Error('同步记录缺少 imageDataUrl 图像数据');
    }

    const decoded = decodeBase64Data(input.imageDataUrl);
    const contentHash = createHash('sha256').update(decoded.buffer).digest('hex').slice(0, 24);

    // Deduplicate identical image bytes within the same Flow project
    const existingByHash = this.state.images.find(
      (img) =>
        img.contentHash === contentHash &&
        img.flowProjectId === flowProjectId &&
        existsSync(img.filePath)
    );
    if (existingByHash) {
      let healed = false;
      if (externalId && existingByHash.externalId !== externalId) { existingByHash.externalId = externalId; healed = true; }
      const sourceUrl = input.sourceUrl?.trim();
      if (sourceUrl && existingByHash.sourceUrl !== sourceUrl) { existingByHash.sourceUrl = sourceUrl; healed = true; }
      if (healed) this.saveState(true);
      return { image: { ...existingByHash }, created: false };
    }

    const id = `img-${randomUUID().slice(0, 10)}`;
    const mimeType = detectImageMime(decoded.buffer, decoded.mimeType || 'image/png');
    const ext = mimeToExt(mimeType);
    const filePath = join(this.imagesDir, `${id}${ext}`);
    writeFileSync(filePath, decoded.buffer);

    const dims = readImageDimensions(decoded.buffer);
    const width = dims.width || input.width;
    const height = dims.height || input.height;

    let thumbPath: string | undefined;
    if (input.thumbDataUrl && input.thumbDataUrl.startsWith('data:image/')) {
      const thumbDecoded = decodeBase64Data(input.thumbDataUrl);
      const thumbExt = mimeToExt(thumbDecoded.mimeType);
      thumbPath = join(this.thumbsDir, `${id}${thumbExt}`);
      writeFileSync(thumbPath, thumbDecoded.buffer);
    } else {
      thumbPath = this.generateThumbnail(filePath, join(this.thumbsDir, `${id}.jpg`), decoded.buffer.length);
    }

    const maxEdge = Math.max(width || 0, height || 0);
    const inferredSize: ImageSize = maxEdge >= 3200 ? '4K' : maxEdge >= 1600 ? '2K' : '1K';
    const aspectRatio = inferAspectRatio(width, height);

    const record: FlowImageRecord = {
      id,
      projectId: project.id,
      prompt: input.prompt?.trim() || 'Flow 网页端同步作品',
      model: input.model?.trim() || 'Flow 网页端',
      aspectRatio,
      imageSize: inferredSize,
      background: 'auto',
      mimeType,
      filePath,
      thumbPath,
      width,
      height,
      sizeBytes: decoded.buffer.length,
      favorite: false,
      source: 'flow-web',
      externalId,
      contentHash,
      flowProjectId,
      flowProjectUrl,
      sourceUrl: input.sourceUrl?.trim() || undefined,
      ingredientIds: [],
      ingredientNames: [],
      accountLabel: 'Flow 网页端 (共享网页积分)',
      exportedPaths: [],
      createdAt: input.createdAt && !Number.isNaN(Date.parse(input.createdAt)) ? input.createdAt : nowIso(),
    };

    if (this.state.preferences.autoExportEnabled && this.state.preferences.defaultExportDir.trim()) {
      try {
        const exported = this.copyToExportDir(filePath, this.state.preferences.defaultExportDir.trim(), id, ext);
        record.exportedPaths = [exported];
      } catch {
        // non-fatal
      }
    }

    this.state.images.unshift(record);
    project.updatedAt = nowIso();

    // Link synced image back to active web generation job if jobId provided or a recent submitted job exists
    const linkedJob = input.jobId
      ? this.state.queuedPrompts.find((q) => q.id === input.jobId)
      : this.state.queuedPrompts.find(
          (q) =>
            (q.status === 'submitted' || q.status === 'pending' || q.status === 'needs_action') &&
            (!q.flowProjectId || q.flowProjectId === flowProjectId) &&
            Date.now() - Date.parse(q.createdAt) < 5 * 60_000
        );
    if (linkedJob) {
      if (!linkedJob.resultImageIds) linkedJob.resultImageIds = [];
      if (!linkedJob.resultImageIds.includes(record.id)) {
        linkedJob.resultImageIds.push(record.id);
      }
      if (linkedJob.prompt && (!record.prompt || record.prompt === 'Flow 网页端同步作品')) {
        record.prompt = linkedJob.prompt;
      }
      if ((linkedJob.modelLabel || linkedJob.model) && record.model === 'Flow 网页端') {
        record.model = linkedJob.modelLabel || linkedJob.model || record.model;
      }
      const targetCount = Math.max(1, linkedJob.batchCount || 1);
      linkedJob.status = linkedJob.resultImageIds.length >= targetCount ? 'completed' : 'submitted';
      linkedJob.note =
        linkedJob.status === 'completed'
          ? `已生成并回传 ${linkedJob.resultImageIds.length} 张成品`
          : `已回传 ${linkedJob.resultImageIds.length}/${targetCount} 张成品…`;
      linkedJob.updatedAt = nowIso();
    }

    this.saveState(true);
    return { image: { ...record }, created: true };
  }

  // ---------------- Preferences ----------------

  getPreferences(): StudioPreferences {
    this.reloadIfChanged();
    return { ...this.state.preferences };
  }

  updatePreferences(patch: Partial<StudioPreferences>): StudioPreferences {
    this.reloadIfChanged();
    const nextPatch = { ...patch };
    if (typeof patch.boundFlowProjectUrl === 'string' && patch.boundFlowProjectUrl.trim()) {
      const normalized = normalizeFlowProjectUrl(patch.boundFlowProjectUrl);
      nextPatch.boundFlowProjectUrl = normalized.url;
      nextPatch.boundFlowProjectId = normalized.projectId;
      // Ensure a local project is linked to this bound Flow project URL
      if (normalized.projectId && !this.state.projects.some((p) => p.flowProjectId === normalized.projectId)) {
        const ts = nowIso();
        const proj: FlowProject = {
          id: `proj-${randomUUID().slice(0, 8)}`,
          name: `Flow 项目 (${normalized.projectId.slice(0, 8)})`,
          description: '与 Flow 网页端绑定的同步项目空间',
          flowProjectId: normalized.projectId,
          flowProjectUrl: normalized.url,
          createdAt: ts,
          updatedAt: ts,
        };
        this.state.projects.unshift(proj);
        this.state.activeProjectId = proj.id;
      }
    }

    this.state.preferences = {
      ...this.state.preferences,
      ...nextPatch,
    };
    this.saveState(true);
    return this.getPreferences();
  }

  // ---------------- Accounts ----------------

  listAccounts(): AccountPublicInfo[] {
    this.reloadIfChanged();
    return this.state.accounts.map((a) => ({
      ...a,
      isActive: a.id === this.state.activeAccountId,
    }));
  }

  getActiveAccountId(): string | null {
    this.reloadIfChanged();
    return this.state.activeAccountId;
  }

  getAccountRuntime(accountId?: string): AccountRuntime | null {
    this.reloadIfChanged();
    const targetId = accountId || this.state.activeAccountId;
    const acc =
      (targetId ? this.state.accounts.find((a) => a.id === targetId) : undefined) ??
      this.state.accounts[0];
    if (!acc) return null;
    const apiKey = this.readSecret(acc);
    return {
      ...acc,
      isActive: acc.id === this.state.activeAccountId,
      apiKey,
    };
  }

  saveAccount(input: {
    id?: string;
    label: string;
    protocol: ProtocolType;
    authHeaderMode?: AuthHeaderMode;
    baseUrl?: string;
    proxyUrl?: string;
    defaultModel?: string;
    apiKey?: string;
    activate?: boolean;
  }): AccountPublicInfo {
    this.reloadIfChanged();
    const ts = nowIso();
    const protocol = input.protocol || 'gemini';
    const baseUrl = (input.baseUrl?.trim() || DEFAULT_BASE_URL_BY_PROTOCOL[protocol]).replace(/\/+$/, '');
    const defaultModel = input.defaultModel?.trim() || DEFAULT_MODEL_BY_PROTOCOL[protocol];
    const authHeaderMode: AuthHeaderMode =
      input.authHeaderMode || (protocol === 'gemini' ? 'x-goog-api-key' : 'bearer');
    const proxyUrl = input.proxyUrl?.trim() || undefined;

    if (input.id) {
      const existing = this.state.accounts.find((a) => a.id === input.id);
      if (!existing) throw new Error(`未找到账号配置: ${input.id}`);
      existing.label = input.label.trim() || existing.label;
      existing.protocol = protocol;
      existing.authHeaderMode = authHeaderMode;
      existing.baseUrl = baseUrl;
      existing.proxyUrl = proxyUrl;
      existing.defaultModel = defaultModel;
      existing.updatedAt = ts;
      if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
        existing.isEnvFallback = false;
        this.writeSecret(existing.id, input.apiKey.trim());
        existing.keyHint = maskSecret(input.apiKey.trim());
        existing.hasKey = true;
      }
      if (input.activate) this.state.activeAccountId = existing.id;
      this.syncActiveFlags();
      this.saveState(true);
      return { ...existing };
    }

    const id = `acc-${randomUUID().slice(0, 8)}`;
    const rawKey = (input.apiKey ?? '').trim();
    if (!rawKey) throw new Error('新增账号时必须提供 API Key');
    this.writeSecret(id, rawKey);

    const created: AccountPublicInfo = {
      id,
      label: input.label.trim() || 'Gemini 账号',
      protocol,
      authHeaderMode,
      baseUrl,
      proxyUrl,
      defaultModel,
      keyHint: maskSecret(rawKey),
      hasKey: true,
      isActive: false,
      lastStatus: 'untested',
      createdAt: ts,
      updatedAt: ts,
    };

    this.state.accounts.push(created);
    if (input.activate !== false || !this.state.activeAccountId) {
      this.state.activeAccountId = id;
    }
    this.syncActiveFlags();
    this.saveState(true);
    return { ...created };
  }

  switchAccount(accountId: string): AccountPublicInfo {
    this.reloadIfChanged();
    const target = this.state.accounts.find((a) => a.id === accountId);
    if (!target) throw new Error(`未找到账号: ${accountId}`);
    this.state.activeAccountId = target.id;
    this.syncActiveFlags();
    this.saveState(true);
    return { ...target };
  }

  deleteAccount(accountId: string): boolean {
    this.reloadIfChanged();
    const idx = this.state.accounts.findIndex((a) => a.id === accountId);
    if (idx === -1) return false;
    this.state.accounts.splice(idx, 1);
    this.removeSecret(accountId);
    if (this.state.activeAccountId === accountId) {
      this.state.activeAccountId = this.state.accounts[0]?.id ?? null;
    }
    this.syncActiveFlags();
    this.saveState(true);
    return true;
  }

  updateAccountTestResult(
    accountId: string,
    result: { ok: boolean; latencyMs: number; error?: string; discoveredModels?: string[] }
  ): AccountPublicInfo | null {
    this.reloadIfChanged();
    const acc = this.state.accounts.find((a) => a.id === accountId);
    if (!acc) return null;
    acc.lastTestedAt = nowIso();
    acc.lastStatus = result.ok ? 'ok' : 'error';
    acc.lastLatencyMs = result.latencyMs;
    acc.lastError = result.ok ? undefined : result.error;
    if (result.discoveredModels && result.discoveredModels.length > 0) {
      acc.discoveredModels = result.discoveredModels;
    }
    acc.updatedAt = nowIso();
    this.saveState(true);
    return { ...acc };
  }

  private syncActiveFlags(): void {
    for (const acc of this.state.accounts) {
      acc.isActive = acc.id === this.state.activeAccountId;
    }
  }

  // ---------------- Projects ----------------

  listProjects(): FlowProject[] {
    this.reloadIfChanged();
    return this.state.projects.map((p) => ({ ...p }));
  }

  getActiveProjectId(): string {
    this.reloadIfChanged();
    return this.state.activeProjectId;
  }

  setActiveProject(projectId: string): FlowProject {
    this.reloadIfChanged();
    const proj = this.state.projects.find((p) => p.id === projectId);
    if (!proj) throw new Error(`未找到项目: ${projectId}`);
    this.state.activeProjectId = proj.id;
    this.saveState(true);
    return { ...proj };
  }

  createProject(name: string, description?: string, flowProjectUrl?: string): FlowProject {
    this.reloadIfChanged();
    const clean = name.trim();
    if (!clean) throw new Error('项目名称不能为空');
    const ts = nowIso();
    const normalized = flowProjectUrl?.trim() ? normalizeFlowProjectUrl(flowProjectUrl) : null;
    const proj: FlowProject = {
      id: `proj-${randomUUID().slice(0, 8)}`,
      name: clean,
      description: description?.trim() || undefined,
      flowProjectId: normalized?.projectId || undefined,
      flowProjectUrl: normalized?.url || undefined,
      createdAt: ts,
      updatedAt: ts,
    };
    this.state.projects.unshift(proj);
    this.state.activeProjectId = proj.id;
    this.saveState(true);
    return { ...proj };
  }

  renameProject(projectId: string, name: string): FlowProject {
    this.reloadIfChanged();
    const proj = this.state.projects.find((p) => p.id === projectId);
    if (!proj) throw new Error(`未找到项目: ${projectId}`);
    const clean = name.trim();
    if (!clean) throw new Error('项目名称不能为空');
    proj.name = clean;
    proj.updatedAt = nowIso();
    this.saveState(true);
    return { ...proj };
  }

  deleteProject(projectId: string): boolean {
    this.reloadIfChanged();
    if (this.state.projects.length <= 1) {
      throw new Error('至少保留一个项目，无法删除最后一个项目');
    }
    const idx = this.state.projects.findIndex((p) => p.id === projectId);
    if (idx === -1) return false;

    const fallback = this.state.projects.find((p) => p.id !== projectId)!;
    for (const img of this.state.images) {
      if (img.projectId === projectId) img.projectId = fallback.id;
    }
    for (const ing of this.state.ingredients) {
      if (ing.projectId === projectId) ing.projectId = fallback.id;
    }
    this.state.projects.splice(idx, 1);
    if (this.state.activeProjectId === projectId) {
      this.state.activeProjectId = fallback.id;
    }
    this.saveState(true);
    return true;
  }

  // ---------------- Images ----------------

  listImages(projectId?: string): FlowImageRecord[] {
    this.reloadIfChanged();
    const list = projectId
      ? this.state.images.filter((img) => img.projectId === projectId)
      : this.state.images;
    return list
      .filter((img) => existsSync(img.filePath))
      .map((img) => ({ ...img }));
  }

  getImage(imageId: string): FlowImageRecord | undefined {
    this.reloadIfChanged();
    const found = this.state.images.find((i) => i.id === imageId);
    return found ? { ...found } : undefined;
  }

  getImageEditChain(imageId: string): FlowImageRecord[] {
    this.reloadIfChanged();
    const target = this.state.images.find((i) => i.id === imageId);
    if (!target) return [];
    const rootId = target.rootImageId || target.id;
    return this.state.images
      .filter((i) => i.id === rootId || i.rootImageId === rootId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((i) => ({ ...i }));
  }

  saveGeneratedImage(input: {
    buffer: Buffer;
    mimeType: string;
    prompt: string;
    editInstruction?: string;
    revisedText?: string;
    model: string;
    aspectRatio: AspectRatio;
    imageSize: ImageSize;
    background: BackgroundMode;
    projectId?: string;
    source: ImageSourceKind;
    parentImageId?: string;
    ingredientIds?: string[];
    ingredientNames?: string[];
    hadMask?: boolean;
    accountId?: string;
    accountLabel?: string;
    warnings?: string[];
  }): FlowImageRecord {
    this.reloadIfChanged();
    const projectId =
      input.projectId && this.state.projects.some((p) => p.id === input.projectId)
        ? input.projectId
        : this.state.activeProjectId;

    const id = `img-${randomUUID().slice(0, 10)}`;
    const mimeType = detectImageMime(input.buffer, input.mimeType || 'image/png');
    const ext = mimeToExt(mimeType);
    const filePath = join(this.imagesDir, `${id}${ext}`);
    writeFileSync(filePath, input.buffer);

    const dims = readImageDimensions(input.buffer);
    const thumbCandidate = join(this.thumbsDir, `${id}.jpg`);
    const thumbPath = this.generateThumbnail(filePath, thumbCandidate, input.buffer.length);

    let rootImageId: string | undefined;
    if (input.parentImageId) {
      const parent = this.state.images.find((i) => i.id === input.parentImageId);
      rootImageId = parent?.rootImageId || parent?.id || input.parentImageId;
    }

    const record: FlowImageRecord = {
      id,
      projectId,
      prompt: input.prompt,
      editInstruction: input.editInstruction,
      revisedText: input.revisedText,
      model: input.model,
      aspectRatio: input.aspectRatio,
      imageSize: input.imageSize,
      background: input.background,
      mimeType,
      filePath,
      thumbPath,
      width: dims.width,
      height: dims.height,
      sizeBytes: input.buffer.length,
      favorite: false,
      source: input.source,
      contentHash: createHash('sha256').update(input.buffer).digest('hex').slice(0, 24),
      parentImageId: input.parentImageId,
      rootImageId,
      ingredientIds: input.ingredientIds ?? [],
      ingredientNames: input.ingredientNames ?? [],
      hadMask: input.hadMask,
      accountId: input.accountId,
      accountLabel: input.accountLabel,
      warnings: input.warnings && input.warnings.length > 0 ? input.warnings : undefined,
      exportedPaths: [],
      createdAt: nowIso(),
    };

    if (this.state.preferences.autoExportEnabled && this.state.preferences.defaultExportDir.trim()) {
      try {
        const exported = this.copyToExportDir(filePath, this.state.preferences.defaultExportDir.trim(), id, ext);
        record.exportedPaths = [exported];
      } catch {
        // non-fatal
      }
    }

    this.state.images.unshift(record);
    const proj = this.state.projects.find((p) => p.id === projectId);
    if (proj) proj.updatedAt = nowIso();
    this.saveState(true);
    return { ...record };
  }

  registerLocalImage(input: {
    localPath: string;
    prompt?: string;
    model?: string;
    projectId?: string;
    source?: ImageSourceKind;
    aspectRatio?: AspectRatio;
    imageSize?: ImageSize;
  }): FlowImageRecord {
    const absPath = resolve(input.localPath);
    if (!existsSync(absPath)) {
      throw new Error(`本地图片不存在: ${absPath}`);
    }
    const buf = readFileSync(absPath);
    const mimeType = detectImageMime(buf, extToMime(absPath));
    return this.saveGeneratedImage({
      buffer: buf,
      mimeType,
      prompt: input.prompt?.trim() || basename(absPath),
      model: input.model?.trim() || 'local-import',
      aspectRatio: input.aspectRatio || '1:1',
      imageSize: input.imageSize || '2K',
      background: 'auto',
      projectId: input.projectId,
      source: input.source || 'import',
    });
  }

  toggleFavorite(imageId: string): FlowImageRecord {
    this.reloadIfChanged();
    const img = this.state.images.find((i) => i.id === imageId);
    if (!img) throw new Error(`未找到图片: ${imageId}`);
    img.favorite = !img.favorite;
    this.saveState(true);
    return { ...img };
  }

  moveImageProject(imageId: string, projectId: string): FlowImageRecord {
    this.reloadIfChanged();
    const img = this.state.images.find((i) => i.id === imageId);
    if (!img) throw new Error(`未找到图片: ${imageId}`);
    if (!this.state.projects.some((p) => p.id === projectId)) {
      throw new Error(`目标项目不存在: ${projectId}`);
    }
    img.projectId = projectId;
    this.saveState(true);
    return { ...img };
  }

  deleteImage(imageId: string): boolean {
    this.reloadIfChanged();
    const idx = this.state.images.findIndex((i) => i.id === imageId);
    if (idx === -1) return false;
    const [removed] = this.state.images.splice(idx, 1);
    if (removed.filePath && existsSync(removed.filePath)) {
      try {
        unlinkSync(removed.filePath);
      } catch {
        // ignore
      }
    }
    if (removed.thumbPath && existsSync(removed.thumbPath)) {
      try {
        unlinkSync(removed.thumbPath);
      } catch {
        // ignore
      }
    }
    this.saveState(true);
    return true;
  }

  exportImage(imageId: string, targetDir: string, customFileName?: string): { exportPath: string; sizeBytes: number } {
    this.reloadIfChanged();
    const img = this.state.images.find((i) => i.id === imageId);
    if (!img || !existsSync(img.filePath)) {
      throw new Error(`未找到可导出的图片: ${imageId}`);
    }
    const ext = mimeToExt(img.mimeType);
    const stem = customFileName?.trim()
      ? customFileName.trim().replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]/g, '_').replace(/\.[^.]+$/, '')
      : `flow_${img.id}`;
    const exportPath = this.copyToExportDir(img.filePath, targetDir, stem, ext);
    if (!img.exportedPaths) img.exportedPaths = [];
    if (!img.exportedPaths.includes(exportPath)) {
      img.exportedPaths.unshift(exportPath);
    }
    this.saveState(true);
    return { exportPath, sizeBytes: statSync(exportPath).size };
  }

  private copyToExportDir(srcPath: string, targetDir: string, stem: string, ext: string): string {
    const resolvedDir = resolve(targetDir.replace(/^~(?=\/|$)/, process.env.HOME || ''));
    mkdirSync(resolvedDir, { recursive: true });
    let candidate = join(resolvedDir, `${stem}${ext}`);
    let counter = 1;
    while (existsSync(candidate)) {
      candidate = join(resolvedDir, `${stem}_${counter}${ext}`);
      counter += 1;
    }
    copyFileSync(srcPath, candidate);
    return candidate;
  }

  // ---------------- Ingredients ----------------

  listIngredients(projectId?: string): FlowIngredient[] {
    this.reloadIfChanged();
    const list = projectId
      ? this.state.ingredients.filter((ing) => ing.projectId === projectId)
      : this.state.ingredients;
    return list
      .filter((ing) => existsSync(ing.filePath))
      .map((ing) => ({ ...ing }));
  }

  getIngredient(ingredientId: string): FlowIngredient | undefined {
    this.reloadIfChanged();
    const found = this.state.ingredients.find((i) => i.id === ingredientId);
    return found ? { ...found } : undefined;
  }

  private makeUniqueSlug(rawName: string): string {
    const base = sanitizeSlug(rawName, 'ref');
    const taken = new Set(this.state.ingredients.map((i) => i.slug.toLowerCase()));
    if (!taken.has(base.toLowerCase())) return base;
    let idx = 2;
    while (taken.has(`${base}_${idx}`.toLowerCase())) idx += 1;
    return `${base}_${idx}`;
  }

  addIngredient(input: {
    name: string;
    category?: IngredientCategory;
    projectId?: string;
    base64Data?: string;
    localPath?: string;
    sourceImageId?: string;
  }): FlowIngredient {
    this.reloadIfChanged();
    let buffer: Buffer;
    let mimeType = 'image/png';
    const sourceImageId = input.sourceImageId;

    if (input.sourceImageId) {
      const img = this.state.images.find((i) => i.id === input.sourceImageId);
      if (!img || !existsSync(img.filePath)) throw new Error(`源图片不存在: ${input.sourceImageId}`);
      buffer = readFileSync(img.filePath);
      mimeType = img.mimeType;
    } else if (input.localPath) {
      const absPath = resolve(input.localPath);
      if (!existsSync(absPath)) throw new Error(`本地参考图不存在: ${absPath}`);
      buffer = readFileSync(absPath);
      mimeType = detectImageMime(buffer, extToMime(absPath));
    } else if (input.base64Data) {
      const decoded = decodeBase64Data(input.base64Data);
      buffer = decoded.buffer;
      mimeType = decoded.mimeType;
    } else {
      throw new Error('请提供 base64Data、localPath 或 sourceImageId 之一');
    }

    const projectId =
      input.projectId && this.state.projects.some((p) => p.id === input.projectId)
        ? input.projectId
        : this.state.activeProjectId;

    const id = `ing-${randomUUID().slice(0, 8)}`;
    const ext = mimeToExt(mimeType);
    const filePath = join(this.ingredientsDir, `${id}${ext}`);
    writeFileSync(filePath, buffer);

    const dims = readImageDimensions(buffer);
    const thumbCandidate = join(this.ingredientThumbsDir, `${id}.jpg`);
    const thumbPath = this.generateThumbnail(filePath, thumbCandidate, buffer.length);

    const displayName = input.name.trim() || `参考素材_${id.slice(-4)}`;
    const slug = this.makeUniqueSlug(displayName);

    const record: FlowIngredient = {
      id,
      projectId,
      name: displayName,
      slug,
      category: input.category || 'character',
      mimeType,
      filePath,
      thumbPath,
      width: dims.width,
      height: dims.height,
      sizeBytes: buffer.length,
      sourceImageId,
      createdAt: nowIso(),
    };

    this.state.ingredients.unshift(record);
    this.saveState(true);
    return { ...record };
  }

  renameIngredient(ingredientId: string, name: string, category?: IngredientCategory): FlowIngredient {
    this.reloadIfChanged();
    const ing = this.state.ingredients.find((i) => i.id === ingredientId);
    if (!ing) throw new Error(`未找到参考素材: ${ingredientId}`);
    const clean = name.trim();
    if (clean) {
      ing.name = clean;
      const others = new Set(
        this.state.ingredients.filter((i) => i.id !== ingredientId).map((i) => i.slug.toLowerCase())
      );
      let candidate = sanitizeSlug(clean, ing.slug);
      let idx = 2;
      while (others.has(candidate.toLowerCase())) {
        candidate = `${sanitizeSlug(clean, 'ref')}_${idx}`;
        idx += 1;
      }
      ing.slug = candidate;
    }
    if (category) ing.category = category;
    this.saveState(true);
    return { ...ing };
  }

  deleteIngredient(ingredientId: string): boolean {
    this.reloadIfChanged();
    const idx = this.state.ingredients.findIndex((i) => i.id === ingredientId);
    if (idx === -1) return false;
    const [removed] = this.state.ingredients.splice(idx, 1);
    if (removed.filePath && existsSync(removed.filePath)) {
      try {
        unlinkSync(removed.filePath);
      } catch {
        // ignore
      }
    }
    if (removed.thumbPath && existsSync(removed.thumbPath)) {
      try {
        unlinkSync(removed.thumbPath);
      } catch {
        // ignore
      }
    }
    this.saveState(true);
    return true;
  }

  // ---------------- Binary / Thumbnail Reading ----------------

  readThumbnailDataUrl(kind: 'image' | 'ingredient', id: string): string | null {
    this.reloadIfChanged();
    const item =
      kind === 'image'
        ? this.state.images.find((i) => i.id === id)
        : this.state.ingredients.find((i) => i.id === id);
    if (!item) return null;

    const pathToRead =
      item.thumbPath && existsSync(item.thumbPath)
        ? item.thumbPath
        : existsSync(item.filePath)
          ? item.filePath
          : null;
    if (!pathToRead) return null;

    const st = statSync(pathToRead);
    if (st.size > 480 * 1024 && pathToRead === item.filePath) {
      const targetThumb =
        kind === 'image'
          ? join(this.thumbsDir, `${item.id}.jpg`)
          : join(this.ingredientThumbsDir, `${item.id}.jpg`);
      const generated = this.generateThumbnail(item.filePath, targetThumb, st.size);
      if (generated && existsSync(generated)) {
        item.thumbPath = generated;
        this.saveState(false);
        const buf = readFileSync(generated);
        return `data:image/jpeg;base64,${buf.toString('base64')}`;
      }
    }

    const buf = readFileSync(pathToRead);
    const mime = pathToRead.endsWith('.jpg')
      ? 'image/jpeg'
      : pathToRead.endsWith('.webp')
        ? 'image/webp'
        : item.mimeType;
    return `data:${mime};base64,${buf.toString('base64')}`;
  }

  readAssetChunk(
    kind: 'image' | 'ingredient',
    id: string,
    offset = 0,
    chunkBytes = 384 * 1024
  ): {
    id: string;
    mimeType: string;
    totalBytes: number;
    offset: number;
    bytesRead: number;
    eof: boolean;
    base64: string;
    filePath: string;
  } {
    this.reloadIfChanged();
    const item =
      kind === 'image'
        ? this.state.images.find((i) => i.id === id)
        : this.state.ingredients.find((i) => i.id === id);
    if (!item || !existsSync(item.filePath)) {
      throw new Error(`资产文件不存在: ${kind}/${id}`);
    }
    const totalBytes = statSync(item.filePath).size;
    const safeOffset = Math.max(0, Math.min(offset, totalBytes));
    const clampedChunk = Math.max(16 * 1024, Math.min(chunkBytes, 450 * 1024));
    const toRead = Math.min(clampedChunk, totalBytes - safeOffset);

    const buf = Buffer.alloc(toRead);
    if (toRead > 0) {
      const fd = openSync(item.filePath, 'r');
      try {
        readSync(fd, buf, 0, toRead, safeOffset);
      } finally {
        closeSync(fd);
      }
    }

    return {
      id: item.id,
      mimeType: item.mimeType,
      totalBytes,
      offset: safeOffset,
      bytesRead: toRead,
      eof: safeOffset + toRead >= totalBytes,
      base64: buf.toString('base64'),
      filePath: item.filePath,
    };
  }

  readAssetBuffer(kind: 'image' | 'ingredient', id: string): { buffer: Buffer; mimeType: string } {
    this.reloadIfChanged();
    const item =
      kind === 'image'
        ? this.state.images.find((i) => i.id === id)
        : this.state.ingredients.find((i) => i.id === id);
    if (!item || !existsSync(item.filePath)) {
      throw new Error(`资产不存在: ${kind}/${id}`);
    }
    return { buffer: readFileSync(item.filePath), mimeType: item.mimeType };
  }
}
