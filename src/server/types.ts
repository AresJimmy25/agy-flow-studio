export type ProtocolType = 'gemini' | 'openai-chat' | 'openai-images';
export type AuthHeaderMode = 'x-goog-api-key' | 'bearer';
export type ThemeOverride = 'auto' | 'dark' | 'light';
export type StudioWorkMode = 'web-sync' | 'api';

export type AspectRatio =
  | '1:1'
  | '16:9'
  | '9:16'
  | '4:3'
  | '3:4'
  | '3:2'
  | '2:3'
  | '21:9'
  | '4:5'
  | '5:4';

export type ImageSize = '1K' | '2K' | '4K' | '8K';
export type BackgroundMode = 'auto' | 'opaque' | 'transparent';
export type IngredientCategory = 'character' | 'scene' | 'style' | 'prop' | 'other';
export type ImageSourceKind = 'studio' | 'chat' | 'import' | 'edit' | 'inpaint' | 'upscale' | 'flow-web';

export interface AccountPublicInfo {
  id: string;
  label: string;
  protocol: ProtocolType;
  authHeaderMode: AuthHeaderMode;
  baseUrl: string;
  proxyUrl?: string;
  defaultModel: string;
  keyHint: string;
  hasKey: boolean;
  isEnvFallback?: boolean;
  isActive: boolean;
  lastTestedAt?: string;
  lastStatus?: 'ok' | 'error' | 'untested';
  lastLatencyMs?: number;
  lastError?: string;
  discoveredModels?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface AccountRuntime extends AccountPublicInfo {
  apiKey: string;
}

export interface FlowProject {
  id: string;
  name: string;
  description?: string;
  flowProjectId?: string;
  flowProjectUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface FlowIngredient {
  id: string;
  projectId: string;
  name: string;
  slug: string;
  category: IngredientCategory;
  mimeType: string;
  filePath: string;
  thumbPath?: string;
  width?: number;
  height?: number;
  sizeBytes: number;
  sourceImageId?: string;
  createdAt: string;
}

export interface FlowImageRecord {
  id: string;
  projectId: string;
  prompt: string;
  editInstruction?: string;
  revisedText?: string;
  model: string;
  aspectRatio: AspectRatio;
  imageSize: ImageSize;
  background: BackgroundMode;
  mimeType: string;
  filePath: string;
  thumbPath?: string;
  width?: number;
  height?: number;
  sizeBytes: number;
  favorite: boolean;
  source: ImageSourceKind;
  externalId?: string;
  contentHash?: string;
  flowProjectId?: string;
  flowProjectUrl?: string;
  sourceUrl?: string;
  parentImageId?: string;
  rootImageId?: string;
  ingredientIds: string[];
  ingredientNames: string[];
  hadMask?: boolean;
  accountId?: string;
  accountLabel?: string;
  warnings?: string[];
  exportedPaths?: string[];
  highResPath?: string;
  highResSize?: ImageSize;
  createdAt: string;
}

export interface StudioPreferences {
  workMode: StudioWorkMode;
  boundFlowProjectUrl: string;
  boundFlowProjectId: string;
  themeOverride: ThemeOverride;
  defaultModel: string;
  defaultAspectRatio: AspectRatio;
  defaultImageSize: ImageSize;
  defaultBackground: BackgroundMode;
  defaultBatchCount: number;
  defaultExportDir: string;
  autoExportEnabled: boolean;
  autoSyncChatImages: boolean;
  sidebarCollapsed: boolean;
}

export interface BridgeConfig {
  host: string;
  port: number;
  token: string;
}

export interface BridgeHeartbeat {
  connected: boolean;
  lastSeenAt?: string;
  tabUrl?: string;
  flowProjectId?: string;
  flowProjectTitle?: string;
  creditsText?: string;
  autoSync?: boolean;
  domDiag?: Record<string, unknown>;
}

export interface BridgeStatus {
  running: boolean;
  role: 'leader' | 'follower' | 'stopped';
  host: string;
  port: number;
  token: string;
  extensionDir: string;
  revision: number;
  boundFlowProjectUrl: string;
  boundFlowProjectId: string;
  heartbeat: BridgeHeartbeat;
  pendingPromptCount: number;
  pendingDownloads?: QueuedWebDownload[];
  error?: string;
}

export type QueuedWebPromptStatus = 'pending' | 'submitted' | 'completed' | 'needs_action' | 'failed';

export type QueuedWebDownloadStatus = 'pending' | 'started' | 'completed' | 'failed' | 'cancelled';

export interface QueuedWebDownload {
  id: string;
  assetId?: string;
  imageId?: string;
  externalId?: string;
  sourceUrl?: string;
  contentHash?: string;
  flowProjectUrl?: string;
  resolution: ImageSize;
  subDir: string;
  createdAt: string;
  updatedAt?: string;
  status: QueuedWebDownloadStatus;
  localPath?: string;
  filename?: string;
  fileSize?: number;
  mime?: string;
  note?: string;
  probeOnly?: boolean;
}

export interface QueuedWebPrompt {
  id: string;
  prompt: string;
  flowProjectUrl: string;
  flowProjectId?: string;
  model?: string;
  modelLabel?: string;
  aspectRatio?: AspectRatio;
  imageSize?: ImageSize;
  batchCount?: number;
  background?: BackgroundMode;
  ingredientIds?: string[];
  ingredientNames?: string[];
  createdAt: string;
  updatedAt?: string;
  status: QueuedWebPromptStatus;
  resultImageIds?: string[];
  note?: string;
}

export interface SyncWebItemInput {
  externalId?: string;
  sourceUrl?: string;
  jobId?: string;
  flowProjectId?: string;
  flowProjectUrl?: string;
  flowProjectTitle?: string;
  prompt?: string;
  model?: string;
  aspectRatio?: string;
  imageDataUrl?: string;
  thumbDataUrl?: string;
  width?: number;
  height?: number;
  createdAt?: string;
}

export interface ModelPreset {
  id: string;
  label: string;
  badge: string;
  description: string;
  protocols: ProtocolType[];
}

export interface OpenStudioIntent {
  prompt?: string;
  projectId?: string;
  imageId?: string;
  focusStage?: boolean;
  openMaskEditor?: boolean;
  openBridgeModal?: boolean;
  prefillIngredientIds?: string[];
}

export interface StudioBootstrapPayload {
  version: string;
  dataDir: string;
  revision: number;
  projects: FlowProject[];
  activeProjectId: string;
  images: FlowImageRecord[];
  ingredients: FlowIngredient[];
  accounts: AccountPublicInfo[];
  activeAccountId: string | null;
  preferences: StudioPreferences;
  modelPresets: ModelPreset[];
  bridge: BridgeStatus;
  queuedPrompts: QueuedWebPrompt[];
  intent?: OpenStudioIntent;
}

export interface GeneratedBinaryImage {
  buffer: Buffer;
  mimeType: string;
  revisedText?: string;
}

export interface UpstreamGenerateParams {
  account: AccountRuntime;
  prompt: string;
  model: string;
  aspectRatio: AspectRatio;
  imageSize: ImageSize;
  background: BackgroundMode;
  batchCount: number;
  ingredients?: Array<{
    name: string;
    slug: string;
    category: IngredientCategory;
    mimeType: string;
    buffer: Buffer;
  }>;
}

export interface UpstreamEditParams {
  account: AccountRuntime;
  mode: 'edit' | 'inpaint' | 'upscale';
  instruction: string;
  model: string;
  aspectRatio: AspectRatio;
  imageSize: ImageSize;
  background: BackgroundMode;
  baseImage: {
    mimeType: string;
    buffer: Buffer;
  };
  historyTurns?: Array<{
    instruction: string;
    image?: { mimeType: string; buffer: Buffer };
  }>;
  maskPngBuffer?: Buffer;
  ingredients?: Array<{
    name: string;
    slug: string;
    category: IngredientCategory;
    mimeType: string;
    buffer: Buffer;
  }>;
}

export interface UpstreamGenerateResult {
  images: GeneratedBinaryImage[];
  warnings: string[];
  errors: string[];
  modelUsed: string;
}
