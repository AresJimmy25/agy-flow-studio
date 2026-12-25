import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { MaskCanvasController } from './maskCanvas.js';
import {
  CATEGORY_LABELS,
  esc,
  formatBytes,
  renderAccountsDialog,
  renderBridgeDialog,
  renderGallery,
  renderIngredientList,
  renderProjectList,
  renderSettingsDialog,
  renderStageInspector,
  STARTER_PROMPTS,
} from './panels.js';
import type {
  AccountPublicInfo,
  AspectRatio,
  BackgroundMode,
  BridgeStatus,
  FlowImageRecord,
  FlowIngredient,
  FlowProject,
  ImageSize,
  IngredientCategory,
  ModelPreset,
  OpenStudioIntent,
  ProtocolType,
  QueuedWebPrompt,
  StudioBootstrapPayload,
  StudioPreferences,
  StudioWorkMode,
  ThemeOverride,
} from '../server/types.js';

const app = new App({ name: 'Flow Studio', version: '1.2.2' }, {});

let hostTheme: 'dark' | 'light' = 'dark';
let canMessageHost = false;
let canUpdateContext = false;
let canOpenLinks = false;
let receivedToolResult = false;

let dataDir = '';
let currentRevision = 0;
let projects: FlowProject[] = [];
let activeProjectId = 'proj-default';
let images: FlowImageRecord[] = [];
let ingredients: FlowIngredient[] = [];
let accounts: AccountPublicInfo[] = [];
let activeAccountId: string | null = null;
let modelPresets: ModelPreset[] = [];
let queuedPrompts: QueuedWebPrompt[] = [];
let bridgeStatus: BridgeStatus = {
  running: false,
  role: 'stopped',
  host: '127.0.0.1',
  port: 47822,
  token: '',
  extensionDir: '',
  revision: 0,
  boundFlowProjectUrl: 'https://flow.google.com/',
  boundFlowProjectId: '',
  heartbeat: { connected: false },
  pendingPromptCount: 0,
};

let preferences: StudioPreferences = {
  workMode: 'web-sync',
  boundFlowProjectUrl: 'https://flow.google.com/',
  boundFlowProjectId: '',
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

let galleryFilter: 'all' | 'web' | 'favorite' | 'edits' = 'all';
let searchQuery = '';
let ingredientCatFilter = 'all';
let selectedIngredientIds = new Set<string>();
let customModelOverride = '';

let pendingGenCount = 0;
let pendingGenPrompt = '';
let isBusyEdit = false;

// Stage state
let stageImageId: string | null = null;
let stageMode: 'view' | 'compare' | 'mask' = 'view';
let comparePercent = 50;

// Caches
const thumbCache = new Map<string, string>();
const thumbLoading = new Set<string>();
const fullImageCache = new Map<string, string>();

// @mention popover state
let mentionCandidates: FlowIngredient[] = [];
let mentionActiveIndex = 0;
let mentionRange: { start: number; end: number } | null = null;

// Editing account inside modal
let editingAccountId: string | null = null;

// DOM refs
const leftDockEl = document.getElementById('left-dock') as HTMLElement;
const selectProjectTopEl = document.getElementById('select-project-top') as HTMLSelectElement;
const projectListEl = document.getElementById('project-list') as HTMLElement;
const ingredientListEl = document.getElementById('ingredient-list') as HTMLElement;
const ingredientDropzoneEl = document.getElementById('ingredient-dropzone') as HTMLElement;
const fileIngredientInputEl = document.getElementById('file-ingredient-input') as HTMLInputElement;
const galleryHeaderStripEl = document.getElementById('gallery-header-strip') as HTMLElement;
const galleryGridEl = document.getElementById('gallery-grid') as HTMLElement;
const searchInputEl = document.getElementById('input-search') as HTMLInputElement;

const btnModeWebEl = document.getElementById('btn-mode-web') as HTMLButtonElement;
const btnModeApiEl = document.getElementById('btn-mode-api') as HTMLButtonElement;
const bridgeDotEl = document.getElementById('bridge-dot') as HTMLElement;
const bridgeLabelEl = document.getElementById('bridge-label') as HTMLElement;
const bridgeMetaEl = document.getElementById('bridge-meta') as HTMLElement;

const accountDotEl = document.getElementById('account-dot') as HTMLElement;
const accountLabelEl = document.getElementById('account-label') as HTMLElement;
const accountHintEl = document.getElementById('account-hint') as HTMLElement;

const composerCardEl = document.getElementById('composer-card') as HTMLElement;
const composerRefsEl = document.getElementById('composer-refs') as HTMLElement;
const composerWebBadgeEl = document.getElementById('composer-web-badge') as HTMLElement;
const wrapSelectModelEl = document.getElementById('wrap-select-model') as HTMLElement;
const btnCustomModelEl = document.getElementById('btn-custom-model') as HTMLButtonElement;
const wrapSelectBgEl = document.getElementById('wrap-select-bg') as HTMLElement;
const promptInputEl = document.getElementById('prompt-input') as HTMLTextAreaElement;
const mentionPopoverEl = document.getElementById('mention-popover') as HTMLElement;
const selectModelEl = document.getElementById('select-model') as HTMLSelectElement;
const selectRatioEl = document.getElementById('select-ratio') as HTMLSelectElement;
const selectSizeEl = document.getElementById('select-size') as HTMLSelectElement;
const selectBatchEl = document.getElementById('select-batch') as HTMLSelectElement;
const selectBgEl = document.getElementById('select-bg') as HTMLSelectElement;
const btnGenerateEl = document.getElementById('btn-generate') as HTMLButtonElement;
const btnGenerateIconEl = document.getElementById('btn-generate-icon') as HTMLElement;
const btnGenerateTextEl = document.getElementById('btn-generate-text') as HTMLElement;

// Stage DOM refs
const stageOverlayEl = document.getElementById('stage-overlay') as HTMLElement;
const stageLoadingEl = document.getElementById('stage-loading') as HTMLElement;
const stageTelemetryEl = document.getElementById('stage-telemetry') as HTMLElement;
const stageViewPaneEl = document.getElementById('stage-view-pane') as HTMLElement;
const stageMainImgEl = document.getElementById('stage-main-img') as HTMLImageElement;
const stageComparePaneEl = document.getElementById('stage-compare-pane') as HTMLElement;
const compareFrameEl = document.getElementById('compare-frame') as HTMLElement;
const compareBeforeImgEl = document.getElementById('compare-before-img') as HTMLImageElement;
const compareAfterImgEl = document.getElementById('compare-after-img') as HTMLImageElement;
const compareBeforeClipEl = document.getElementById('compare-before-clip') as HTMLElement;
const compareDividerEl = document.getElementById('compare-divider') as HTMLElement;
const stageMaskPaneEl = document.getElementById('stage-mask-pane') as HTMLElement;
const stageCanvasAreaEl = document.getElementById('stage-canvas-area') as HTMLElement;
const maskToolsEl = document.getElementById('mask-tools') as HTMLElement;
const btnStageCompareEl = document.getElementById('btn-stage-compare') as HTMLButtonElement;
const stageChainStripEl = document.getElementById('stage-chain-strip') as HTMLElement;
const stageInspectorContentEl = document.getElementById('stage-inspector-content') as HTMLElement;
const stageEditTitleEl = document.getElementById('stage-edit-title') as HTMLElement;
const stageEditInputEl = document.getElementById('stage-edit-input') as HTMLTextAreaElement;
const stageEditSizeEl = document.getElementById('stage-edit-size') as HTMLSelectElement;
const stageEditBgEl = document.getElementById('stage-edit-bg') as HTMLSelectElement;
const btnStageSubmitEditEl = document.getElementById('btn-stage-submit-edit') as HTMLButtonElement;
const inputBrushSizeEl = document.getElementById('input-brush-size') as HTMLInputElement;
const labelBrushSizeEl = document.getElementById('label-brush-size') as HTMLElement;

// Dialog DOM refs
const dialogOverlayEl = document.getElementById('dialog-overlay') as HTMLElement;
const dialogTitleEl = document.getElementById('dialog-title') as HTMLElement;
const dialogBodyEl = document.getElementById('dialog-body') as HTMLElement;
const toastRootEl = document.getElementById('toast-root') as HTMLElement;

const maskController = new MaskCanvasController(
  document.getElementById('mask-base-canvas') as HTMLCanvasElement,
  document.getElementById('mask-draw-canvas') as HTMLCanvasElement,
  document.getElementById('mask-cursor') as HTMLElement,
  () => updateStageEditSubmitLabel()
);

// ================= Utilities =================

function toast(message: string, kind: 'info' | 'success' | 'error' = 'info'): void {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  toastRootEl.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function applyEffectiveTheme(): void {
  const resolved: 'dark' | 'light' =
    preferences.themeOverride === 'auto' ? hostTheme : preferences.themeOverride;
  document.documentElement.dataset.theme = resolved;
  try {
    applyDocumentTheme(resolved);
  } catch {
    // ignore outside host
  }
}

async function copyText(text: string, label = '已复制到剪贴板'): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      toast(label, 'success');
      return true;
    }
  } catch {
    // fall back to execCommand inside sandboxed iframe
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.top = '0';
  ta.style.left = '-9999px';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  try {
    const ok = document.execCommand('copy');
    if (ok) {
      toast(label, 'success');
      return true;
    }
  } catch {
    // ignore
  } finally {
    ta.remove();
  }
  toast('请直接点击上方配置框按 ⌘C 复制', 'info');
  return false;
}

async function openExternalUrl(url: string): Promise<void> {
  if (!url) return;
  if (canOpenLinks) {
    try {
      await app.openLink({ url });
      return;
    } catch {
      // fallback
    }
  }
  await copyText(url, `已复制项目链接：${url}`);
}

async function callServer<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown> = {}
): Promise<T> {
  const res = await app.callServerTool({ name, arguments: args });
  if (res.isError) {
    const text =
      (res.structuredContent as { error?: string } | undefined)?.error ||
      res.content?.map((c) => ('text' in c ? c.text : '')).join('\n') ||
      '操作失败';
    throw new Error(text);
  }
  return (res.structuredContent ?? {}) as T;
}

function getActiveAccount(): AccountPublicInfo | undefined {
  return accounts.find((a) => a.id === activeAccountId) ?? accounts[0];
}

function getCurrentProjectImages(): FlowImageRecord[] {
  return images.filter((img) => img.projectId === activeProjectId);
}

function getFilteredImages(): FlowImageRecord[] {
  let list = getCurrentProjectImages();
  if (galleryFilter === 'web') {
    list = list.filter((i) => i.source === 'flow-web');
  } else if (galleryFilter === 'favorite') {
    list = list.filter((i) => i.favorite);
  } else if (galleryFilter === 'edits') {
    list = list.filter((i) => i.source === 'edit' || i.source === 'inpaint' || i.source === 'upscale');
  }
  const q = searchQuery.trim().toLowerCase();
  if (q) {
    list = list.filter(
      (i) =>
        i.prompt.toLowerCase().includes(q) ||
        (i.editInstruction ?? '').toLowerCase().includes(q) ||
        i.model.toLowerCase().includes(q) ||
        i.ingredientNames.some((n) => n.toLowerCase().includes(q))
    );
  }
  return list;
}

function getImageChain(imageId: string): FlowImageRecord[] {
  const target = images.find((i) => i.id === imageId);
  if (!target) return [];
  const rootId = target.rootImageId || target.id;
  return images
    .filter((i) => i.id === rootId || i.rootImageId === rootId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

// ================= Thumbnail & Chunked Full-Res Loading =================

async function ensureThumbnails(kind: 'image' | 'ingredient', ids: string[]): Promise<void> {
  const missing = ids.filter((id) => !thumbCache.has(`${kind}:${id}`) && !thumbLoading.has(`${kind}:${id}`));
  if (missing.length === 0) return;

  for (const id of missing) thumbLoading.add(`${kind}:${id}`);
  try {
    let queue = [...missing];
    while (queue.length > 0) {
      const batch = queue.slice(0, 12);
      queue = queue.slice(12);
      const res = await callServer<{ thumbnails?: Record<string, string>; deferred?: string[] }>(
        'app_get_thumbnails',
        { kind, ids: batch }
      );
      let loadedAny = false;
      for (const [id, dataUrl] of Object.entries(res.thumbnails ?? {})) {
        thumbCache.set(`${kind}:${id}`, dataUrl);
        loadedAny = true;
      }
      if (loadedAny) {
        if (kind === 'image') renderGalleryView();
        else {
          renderIngredientsDock();
          renderComposerRefs();
        }
      }
      if (Array.isArray(res.deferred) && res.deferred.length > 0) {
        queue = [...res.deferred, ...queue];
      }
    }
  } catch {
    // non-fatal
  } finally {
    for (const id of missing) thumbLoading.delete(`${kind}:${id}`);
  }
}

async function loadFullAssetUrl(kind: 'image' | 'ingredient', id: string): Promise<string> {
  const cacheKey = `${kind}:${id}`;
  const cached = fullImageCache.get(cacheKey);
  if (cached) return cached;

  const chunks: Uint8Array[] = [];
  let offset = 0;
  let mimeType = 'image/png';

  while (true) {
    const res = await callServer<{
      mimeType: string;
      totalBytes: number;
      offset: number;
      bytesRead: number;
      eof: boolean;
      base64: string;
    }>('app_read_asset_chunk', {
      kind,
      id,
      offset,
      chunkBytes: 384 * 1024,
    });
    mimeType = res.mimeType || mimeType;
    if (res.base64) {
      const bin = atob(res.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      chunks.push(bytes);
    }
    if (res.eof || res.bytesRead <= 0) break;
    offset += res.bytesRead;
  }

  const blob = new Blob(chunks as BlobPart[], { type: mimeType });
  const blobUrl = URL.createObjectURL(blob);
  fullImageCache.set(cacheKey, blobUrl);
  return blobUrl;
}

// ================= Rendering =================

function getActiveWebJobs(): QueuedWebPrompt[] {
  return queuedPrompts.filter(
    (q) => q.status === 'pending' || q.status === 'submitted' || q.status === 'needs_action'
  );
}

function renderModeAndBridge(): void {
  const isWeb = preferences.workMode === 'web-sync';
  btnModeWebEl.classList.toggle('active', isWeb);
  btnModeApiEl.classList.toggle('active', !isWeb);

  const hb = bridgeStatus.heartbeat;
  if (!bridgeStatus.running) {
    bridgeDotEl.className = 'status-dot err';
    bridgeLabelEl.textContent = '同步桥异常';
    bridgeMetaEl.textContent = '';
  } else if (hb.connected) {
    bridgeDotEl.className = 'status-dot ok';
    bridgeLabelEl.textContent = hb.creditsText ? `网页在线 · ${hb.creditsText}` : '网页已同步';
    bridgeMetaEl.textContent = (hb.flowProjectId || bridgeStatus.boundFlowProjectId || '').slice(0, 8);
  } else {
    bridgeDotEl.className = 'status-dot warn';
    bridgeLabelEl.textContent = '配对同步桥';
    bridgeMetaEl.textContent = `:${bridgeStatus.port}`;
  }

  // Always keep full creation controls (including image model selector!) visible in BOTH modes
  composerWebBadgeEl.classList.toggle('hidden', !isWeb);
  wrapSelectModelEl.classList.remove('hidden');
  btnCustomModelEl.classList.remove('hidden');
  wrapSelectBgEl.classList.toggle('hidden', isWeb);

  if (isWeb) {
    const activeWebCount = getActiveWebJobs().length;
    composerWebBadgeEl.textContent = hb.connected
      ? `🌐 网页积分${hb.creditsText ? ` · ${hb.creditsText}` : ' · 在线'}`
      : '🌐 网页同步 · 待连';
    promptInputEl.placeholder =
      '直接在这里选择模型、画幅、张数或挂载 @参考素材，点「生成」即经已登录 Flow 项目消耗网页积分出图并自动回流画廊（⌘/Ctrl + Enter）';
    btnGenerateIconEl.textContent = '✦';
    btnGenerateTextEl.textContent = activeWebCount > 0 ? `生成中 (${activeWebCount})` : '生成';
  } else {
    promptInputEl.placeholder =
      '描述你想生成的画面，输入 @ 可直接引用 Ingredients 素材…（独立 Gemini API 额度 · ⌘/Ctrl + Enter 生成）';
    btnGenerateIconEl.textContent = '✦';
    btnGenerateTextEl.textContent = pendingGenCount > 0 ? '生成中…' : '生成';
  }
}

function renderTopAccount(): void {
  const acc = getActiveAccount();
  if (!acc || !acc.hasKey) {
    accountDotEl.className = 'status-dot idle';
    accountLabelEl.textContent = 'API 账号';
    accountHintEl.textContent = '';
    return;
  }
  accountDotEl.className = `status-dot ${
    acc.lastStatus === 'ok' ? 'ok' : acc.lastStatus === 'error' ? 'err' : 'ok'
  }`;
  accountLabelEl.textContent = acc.label;
  accountHintEl.textContent = acc.keyHint;
}

function renderModelSelector(): void {
  const acc = getActiveAccount();
  const currentVal = customModelOverride || selectModelEl.value || acc?.defaultModel || preferences.defaultModel;
  const seen = new Set<string>();
  const options: string[] = [];

  const addOpt = (id: string, label: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    options.push(`<option value="${esc(id)}" ${id === currentVal ? 'selected' : ''}>${esc(label)}</option>`);
  };

  if (customModelOverride) addOpt(customModelOverride, `${customModelOverride}（自定义）`);
  if (acc?.defaultModel) {
    const preset = modelPresets.find((p) => p.id === acc.defaultModel);
    addOpt(acc.defaultModel, preset ? `${preset.label} · ${preset.badge}` : `${acc.defaultModel}（账号默认）`);
  }
  for (const p of modelPresets) addOpt(p.id, `${p.label} · ${p.badge}`);
  for (const discovered of acc?.discoveredModels ?? []) addOpt(discovered, `${discovered}（探测）`);

  selectModelEl.innerHTML = options.join('');
  if (currentVal && seen.has(currentVal)) selectModelEl.value = currentVal;
}

function renderProjects(): void {
  selectProjectTopEl.innerHTML = projects
    .map((p) => `<option value="${esc(p.id)}" ${p.id === activeProjectId ? 'selected' : ''}>${esc(p.name)}</option>`)
    .join('');
  projectListEl.innerHTML = renderProjectList(projects, activeProjectId, images);
}

function renderIngredientsDock(): void {
  const scoped = [...ingredients].sort((a, b) => {
    const aIn = a.projectId === activeProjectId ? 0 : 1;
    const bIn = b.projectId === activeProjectId ? 0 : 1;
    return aIn - bIn;
  });
  ingredientListEl.innerHTML = renderIngredientList(
    scoped,
    selectedIngredientIds,
    thumbCache,
    ingredientCatFilter
  );
  void ensureThumbnails(
    'ingredient',
    scoped.map((i) => i.id)
  );
}

function renderComposerRefs(): void {
  const chosen = [...selectedIngredientIds]
    .map((id) => ingredients.find((i) => i.id === id))
    .filter((x): x is FlowIngredient => Boolean(x));

  composerRefsEl.innerHTML = chosen
    .map((ing) => {
      const thumb = thumbCache.get(`ingredient:${ing.id}`);
      return `
        <span class="ref-chip">
          ${thumb ? `<img src="${thumb}" alt="" />` : ''}
          <span>@${esc(ing.slug)}</span>
          <button type="button" data-remove-ref="${esc(ing.id)}" title="移除引用">✕</button>
        </span>
      `;
    })
    .join('');
}

function renderGalleryView(): void {
  const projectImages = getCurrentProjectImages();
  const filtered = getFilteredImages();
  const proj = projects.find((p) => p.id === activeProjectId);
  const acc = getActiveAccount();

  galleryHeaderStripEl.innerHTML = `
    <div>
      <strong style="color:var(--text-primary);">${esc(proj?.name || '默认项目')}</strong>
      <span style="margin-left:8px;">${filtered.length} 张作品${
        filtered.length !== projectImages.length ? `（共 ${projectImages.length} 张）` : ''
      }</span>
      ${
        proj?.flowProjectId
          ? `<span class="mono-subtle" style="margin-left:10px;">绑定网页项目 ${esc(proj.flowProjectId.slice(0, 8))}…</span>`
          : ''
      }
    </div>
    <div class="mono-subtle">${ingredients.length} 个 Ingredients 素材</div>
  `;

  galleryGridEl.innerHTML = renderGallery({
    images: filtered,
    thumbCache,
    pendingCount: pendingGenCount,
    pendingPrompt: pendingGenPrompt,
    activeWebJobs: getActiveWebJobs(),
    workMode: preferences.workMode,
    bridgeConnected: bridgeStatus.heartbeat.connected,
    boundFlowProjectId: preferences.boundFlowProjectId,
    hasActiveKey: Boolean(acc?.hasKey),
    totalInProject: projectImages.length,
    filterActive: galleryFilter !== 'all' || searchQuery.trim().length > 0,
  });

  void ensureThumbnails(
    'image',
    filtered.slice(0, 36).map((i) => i.id)
  );
}

function renderAll(): void {
  applyEffectiveTheme();
  leftDockEl.classList.toggle('collapsed', preferences.sidebarCollapsed);
  renderModeAndBridge();
  renderTopAccount();
  renderProjects();
  renderModelSelector();
  renderIngredientsDock();
  renderComposerRefs();
  renderGalleryView();
  if (stageImageId) {
    renderStageInspectorPane();
    renderStageChain();
  }
}

function applyBootstrapPayload(payload: StudioBootstrapPayload): void {
  dataDir = payload.dataDir || dataDir;
  currentRevision = payload.revision || currentRevision;
  projects = payload.projects ?? [];
  activeProjectId = payload.activeProjectId || projects[0]?.id || 'proj-flow-bound';
  images = payload.images ?? [];
  ingredients = payload.ingredients ?? [];
  accounts = payload.accounts ?? [];
  activeAccountId = payload.activeAccountId ?? null;
  if (payload.modelPresets?.length) modelPresets = payload.modelPresets;
  if (payload.preferences) preferences = { ...preferences, ...payload.preferences };
  if (payload.bridge) bridgeStatus = payload.bridge;
  if (Array.isArray(payload.queuedPrompts)) queuedPrompts = payload.queuedPrompts;

  selectRatioEl.value = preferences.defaultAspectRatio;
  selectSizeEl.value = preferences.defaultImageSize;
  selectBatchEl.value = String(preferences.defaultBatchCount || 1);
  selectBgEl.value = preferences.defaultBackground;

  renderAll();

  if (payload.intent) {
    void applyOpenIntent(payload.intent);
  }
}

async function applyOpenIntent(intent: OpenStudioIntent): Promise<void> {
  if (intent.prompt) {
    promptInputEl.value = intent.prompt;
    autoResizeTextarea(promptInputEl);
  }
  if (intent.prefillIngredientIds?.length) {
    for (const id of intent.prefillIngredientIds) selectedIngredientIds.add(id);
    renderIngredientsDock();
    renderComposerRefs();
  }
  if (intent.openBridgeModal) {
    await openBridgeDialog();
    return;
  }
  if (intent.imageId && intent.focusStage !== false) {
    await openStage(intent.imageId, intent.openMaskEditor ? 'mask' : 'view');
  }
}

// ================= Live Background Sync Polling =================

let pollInFlight = false;
async function pollSyncRevision(): Promise<void> {
  if (pollInFlight) return;
  pollInFlight = true;
  try {
    const prevCount = images.length;
    const prevConnected = bridgeStatus.heartbeat.connected;
    const res = await callServer<{
      changed: boolean;
      revision: number;
      bridge: BridgeStatus;
      queuedPrompts?: QueuedWebPrompt[];
      projects?: FlowProject[];
      activeProjectId?: string;
      images?: FlowImageRecord[];
      ingredients?: FlowIngredient[];
    }>('app_poll_sync', { lastRevision: currentRevision });

    bridgeStatus = res.bridge || bridgeStatus;
    if (Array.isArray(res.queuedPrompts)) queuedPrompts = res.queuedPrompts;

    if (res.changed) {
      currentRevision = res.revision;
      if (Array.isArray(res.projects)) projects = res.projects;
      if (typeof res.activeProjectId === 'string') activeProjectId = res.activeProjectId;
      if (Array.isArray(res.images)) images = res.images;
      if (Array.isArray(res.ingredients)) ingredients = res.ingredients;

      const added = images.length - prevCount;
      if (added > 0 && pendingGenCount === 0 && !isBusyEdit) {
        toast(`已从 Flow 网页项目自动同步 ${added} 张新作品！`, 'success');
      }
      renderAll();
    } else if (prevConnected !== bridgeStatus.heartbeat.connected) {
      renderModeAndBridge();
      renderGalleryView();
    } else {
      renderModeAndBridge();
    }
  } catch {
    // ignore transient poll errors
  } finally {
    pollInFlight = false;
  }
}

// ================= Stage (View / Compare / Brush Mask / Multi-Turn Edit) =================

function updateStageEditSubmitLabel(): void {
  if (stageMode === 'mask') {
    stageEditTitleEl.textContent = maskController.hasMask()
      ? '蒙版局改（已绘选区）'
      : '蒙版局改（请先涂抹）';
    btnStageSubmitEditEl.textContent = isBusyEdit ? '局改中…' : '执行蒙版局改';
  } else {
    stageEditTitleEl.textContent = '多轮对话改图';
    btnStageSubmitEditEl.textContent = isBusyEdit ? '改图中…' : '执行多轮改图';
  }
  btnStageSubmitEditEl.disabled = isBusyEdit;
}

function renderStageInspectorPane(): void {
  const img = images.find((i) => i.id === stageImageId);
  if (!img) return;
  stageInspectorContentEl.innerHTML = renderStageInspector({
    image: img,
    canUpdateContext,
    canMessageHost,
  });
  stageTelemetryEl.textContent = `${img.width ?? '?'}×${img.height ?? '?'} · ${formatBytes(img.sizeBytes)}`;
  btnStageCompareEl.disabled = !img.parentImageId;
  stageEditSizeEl.value = img.imageSize || '2K';
  stageEditBgEl.value = img.background || 'auto';
  updateStageEditSubmitLabel();
}

function renderStageChain(): void {
  if (!stageImageId) {
    stageChainStripEl.classList.add('hidden');
    return;
  }
  const chain = getImageChain(stageImageId);
  if (chain.length <= 1) {
    stageChainStripEl.classList.add('hidden');
    return;
  }
  stageChainStripEl.classList.remove('hidden');
  stageChainStripEl.innerHTML = chain
    .map((item, idx) => {
      const thumb = thumbCache.get(`image:${item.id}`) || '';
      const active = item.id === stageImageId;
      return `
        <div class="chain-thumb ${active ? 'active' : ''}" data-chain-id="${esc(item.id)}">
          ${thumb ? `<img src="${thumb}" alt="" />` : ''}
          <div>
            <div style="font-size:11px;font-weight:600;">v${idx + 1} · ${item.hadMask ? '蒙版' : idx === 0 ? '原图' : item.source === 'upscale' ? '放大' : '改图'}</div>
            <div class="mono-subtle">${esc(item.imageSize)}</div>
          </div>
        </div>
      `;
    })
    .join('');
}

async function setStageMode(mode: 'view' | 'compare' | 'mask'): Promise<void> {
  const img = images.find((i) => i.id === stageImageId);
  if (!img) return;
  if (mode === 'compare' && !img.parentImageId) {
    toast('当前图片为初始作品，尚无上一版本可供对比。', 'info');
    return;
  }
  stageMode = mode;

  document.querySelectorAll<HTMLButtonElement>('.stage-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.stageMode === mode);
  });

  stageViewPaneEl.classList.toggle('hidden', mode !== 'view');
  stageComparePaneEl.classList.toggle('hidden', mode !== 'compare');
  stageMaskPaneEl.classList.toggle('hidden', mode !== 'mask');
  maskToolsEl.classList.toggle('hidden', mode !== 'mask');
  updateStageEditSubmitLabel();

  if (mode === 'compare' && img.parentImageId) {
    stageLoadingEl.classList.remove('hidden');
    try {
      const [afterUrl, beforeUrl] = await Promise.all([
        loadFullAssetUrl('image', img.id),
        loadFullAssetUrl('image', img.parentImageId),
      ]);
      compareAfterImgEl.src = afterUrl;
      compareBeforeImgEl.src = beforeUrl;
      applyCompareSplit(50);
    } finally {
      stageLoadingEl.classList.add('hidden');
    }
  } else if (mode === 'mask') {
    stageLoadingEl.classList.remove('hidden');
    try {
      const url = await loadFullAssetUrl('image', img.id);
      const imageObj = new Image();
      await new Promise<void>((resolve, reject) => {
        imageObj.onload = () => resolve();
        imageObj.onerror = () => reject(new Error('无法解码图片到蒙版画布'));
        imageObj.src = url;
      });
      const rect = stageCanvasAreaEl.getBoundingClientRect();
      maskController.loadImage(imageObj, rect.width || 720, rect.height || 520);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      stageLoadingEl.classList.add('hidden');
    }
  }
}

async function openStage(imageId: string, initialMode: 'view' | 'compare' | 'mask' = 'view'): Promise<void> {
  const img = images.find((i) => i.id === imageId);
  if (!img) return;
  stageImageId = imageId;
  stageOverlayEl.classList.remove('hidden');
  stageEditInputEl.value = '';
  renderStageInspectorPane();
  renderStageChain();

  const thumb = thumbCache.get(`image:${img.id}`);
  if (thumb) stageMainImgEl.src = thumb;

  stageLoadingEl.classList.remove('hidden');
  try {
    const fullUrl = await loadFullAssetUrl('image', img.id);
    if (stageImageId === img.id) stageMainImgEl.src = fullUrl;
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  } finally {
    stageLoadingEl.classList.add('hidden');
  }

  await setStageMode(initialMode);
}

function closeStage(): void {
  stageImageId = null;
  stageOverlayEl.classList.add('hidden');
}

function applyCompareSplit(pct: number): void {
  comparePercent = Math.max(2, Math.min(98, pct));
  compareBeforeClipEl.style.clipPath = `inset(0 ${100 - comparePercent}% 0 0)`;
  compareDividerEl.style.left = `${comparePercent}%`;
}

// ================= Primary Actions =================

async function runComposerAction(): Promise<void> {
  const prompt = promptInputEl.value.trim();
  if (!prompt) {
    toast('请先输入生图提示词。', 'error');
    promptInputEl.focus();
    return;
  }

  if (preferences.workMode === 'web-sync') {
    const selectedModel = selectModelEl.value || preferences.defaultModel;
    const matchedPreset = modelPresets.find((p) => p.id === selectedModel);
    const modelLabel = matchedPreset?.label || selectedModel;

    btnGenerateEl.disabled = true;
    try {
      const res = await callServer<{
        queued: QueuedWebPrompt;
        queuedPrompts: QueuedWebPrompt[];
        revision?: number;
        bridge: BridgeStatus;
      }>('app_queue_web_prompt', {
        prompt,
        flowProjectUrl: preferences.boundFlowProjectUrl,
        model: selectedModel,
        modelLabel,
        aspectRatio: selectRatioEl.value,
        imageSize: selectSizeEl.value,
        batchCount: Number(selectBatchEl.value) || 1,
        background: selectBgEl.value,
        ingredientIds: [...selectedIngredientIds],
      });
      queuedPrompts = res.queuedPrompts ?? queuedPrompts;
      if (typeof res.revision === 'number') currentRevision = res.revision;
      bridgeStatus = res.bridge ?? bridgeStatus;

      void callServer('app_save_preferences', {
        defaultModel: selectedModel,
        defaultAspectRatio: selectRatioEl.value,
        defaultImageSize: selectSizeEl.value,
        defaultBatchCount: Number(selectBatchEl.value) || 1,
      }).catch(() => {});

      if (bridgeStatus.heartbeat.connected) {
        toast(`已使用 ${modelLabel} 提交 Flow 网页端生图，出图后将自动回流到画廊！`, 'success');
      } else {
        toast('任务已创建，请确认 Chrome 中的 Flow 项目页已打开并已配对扩展。', 'info');
        await openBridgeDialog();
      }
      renderModeAndBridge();
      renderGalleryView();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      btnGenerateEl.disabled = false;
    }
    return;
  }

  // Gemini API Direct Mode
  const acc = getActiveAccount();
  if (!acc || !acc.hasKey) {
    toast('尚未配置 Gemini API Key，已为你打开账号配置窗口。', 'info');
    openAccountsDialog();
    return;
  }

  const batchCount = Number(selectBatchEl.value) || 1;
  const model = selectModelEl.value || acc.defaultModel;
  const aspectRatio = selectRatioEl.value as AspectRatio;
  const imageSize = selectSizeEl.value as ImageSize;
  const background = selectBgEl.value as BackgroundMode;

  pendingGenCount = batchCount;
  pendingGenPrompt = prompt;
  btnGenerateEl.disabled = true;
  renderModeAndBridge();
  renderGalleryView();

  try {
    const res = await callServer<{
      created?: FlowImageRecord[];
      images?: FlowImageRecord[];
      revision?: number;
      warnings?: string[];
      partialErrors?: string[];
    }>('app_generate', {
      prompt,
      model,
      aspectRatio,
      imageSize,
      background,
      batchCount,
      projectId: activeProjectId,
      ingredientIds: [...selectedIngredientIds],
    });

    if (Array.isArray(res.images)) images = res.images;
    if (typeof res.revision === 'number') currentRevision = res.revision;
    toast(`已生成 ${res.created?.length ?? 0} 张新作品。`, 'success');
    if (res.warnings?.length) toast(res.warnings[0], 'info');
    if (res.partialErrors?.length) toast(`部分并发失败：${res.partialErrors[0]}`, 'error');

    void callServer('app_save_preferences', {
      defaultModel: model,
      defaultAspectRatio: aspectRatio,
      defaultImageSize: imageSize,
      defaultBackground: background,
      defaultBatchCount: batchCount,
    }).catch(() => {});
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  } finally {
    pendingGenCount = 0;
    pendingGenPrompt = '';
    btnGenerateEl.disabled = false;
    renderModeAndBridge();
    renderProjects();
    renderGalleryView();
  }
}

async function runStageEdit(mode: 'edit' | 'inpaint' | 'upscale', upscaleTarget?: ImageSize): Promise<void> {
  if (!stageImageId || isBusyEdit) return;
  const img = images.find((i) => i.id === stageImageId);
  if (!img) return;

  const instruction = stageEditInputEl.value.trim();
  let maskBase64: string | undefined;

  if (mode === 'inpaint') {
    const exported = maskController.exportBinaryMaskPng();
    if (!exported) {
      toast('请先在左侧画布上用画笔涂抹需要局改的区域。', 'error');
      return;
    }
    if (!instruction) {
      toast('请输入蒙版局改的具体修改指令。', 'error');
      stageEditInputEl.focus();
      return;
    }
    maskBase64 = exported;
  } else if (mode === 'edit' && !instruction) {
    toast('请输入多轮改图指令。', 'error');
    stageEditInputEl.focus();
    return;
  }

  isBusyEdit = true;
  updateStageEditSubmitLabel();
  stageLoadingEl.textContent =
    mode === 'inpaint'
      ? '正在执行画笔蒙版局改…'
      : mode === 'upscale'
        ? `正在高清放大至 ${upscaleTarget}…`
        : '正在执行多轮改图…';
  stageLoadingEl.classList.remove('hidden');

  try {
    const res = await callServer<{
      primaryImage?: FlowImageRecord;
      images?: FlowImageRecord[];
      revision?: number;
      warnings?: string[];
    }>('app_edit_image', {
      imageId: img.id,
      mode,
      instruction,
      model: selectModelEl.value || undefined,
      aspectRatio: img.aspectRatio,
      imageSize: upscaleTarget || (stageEditSizeEl.value as ImageSize),
      background: stageEditBgEl.value as BackgroundMode,
      maskBase64,
      ingredientIds: [...selectedIngredientIds],
    });

    if (Array.isArray(res.images)) images = res.images;
    if (typeof res.revision === 'number') currentRevision = res.revision;
    toast(
      mode === 'inpaint' ? '蒙版局改已完成！' : mode === 'upscale' ? '高清放大已完成！' : '多轮改图已完成！',
      'success'
    );
    if (res.warnings?.length) toast(res.warnings[0], 'info');

    renderProjects();
    renderGalleryView();
    if (res.primaryImage) {
      await openStage(res.primaryImage.id, mode === 'upscale' ? 'view' : 'compare');
    }
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  } finally {
    isBusyEdit = false;
    stageLoadingEl.textContent = '正在加载无损原图…';
    stageLoadingEl.classList.add('hidden');
    updateStageEditSubmitLabel();
  }
}

async function uploadFilesAsIngredients(files: FileList | File[], autoAttach = false): Promise<void> {
  const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
  if (list.length === 0) return;

  for (const file of list) {
    const base64Data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error(`读取文件失败: ${file.name}`));
      reader.readAsDataURL(file);
    });
    try {
      const name = file.name.replace(/\.[^.]+$/, '');
      const res = await callServer<{ ingredient: FlowIngredient; ingredients: FlowIngredient[] }>(
        'app_add_ingredient',
        { name, category: 'character', projectId: activeProjectId, base64Data }
      );
      ingredients = res.ingredients;
      if (autoAttach && res.ingredient) selectedIngredientIds.add(res.ingredient.id);
      toast(`已添加参考素材 @${res.ingredient.slug}`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  }
  renderIngredientsDock();
  renderComposerRefs();
}

// ================= Dialog Helpers =================

function openDialog(title: string, bodyHtml: string): void {
  dialogTitleEl.textContent = title;
  dialogBodyEl.innerHTML = bodyHtml;
  dialogOverlayEl.classList.remove('hidden');
}

function closeDialog(): void {
  dialogOverlayEl.classList.add('hidden');
  editingAccountId = null;
}

async function openBridgeDialog(): Promise<void> {
  try {
    const res = await callServer<{ bridge: BridgeStatus; pairingPayload: string }>('app_get_bridge_config');
    bridgeStatus = res.bridge;
    openDialog(
      'Flow 网页同步桥 · 共享网页积分与项目记录',
      renderBridgeDialog({
        bridge: res.bridge,
        pairingPayload: res.pairingPayload,
        queuedPrompts,
      })
    );

    document.getElementById('btn-bridge-open-project')?.addEventListener('click', () => {
      void openExternalUrl(res.bridge.boundFlowProjectUrl);
    });

    const pairingBox = document.getElementById('pairing-json-box') as HTMLTextAreaElement | null;
    pairingBox?.addEventListener('click', () => {
      pairingBox.focus();
      pairingBox.select();
    });

    document.getElementById('btn-copy-ext-dir')?.addEventListener('click', () => {
      void copyText(res.bridge.extensionDir, '已复制 Chrome 扩展目录路径！');
    });

    document.getElementById('btn-copy-pairing')?.addEventListener('click', () => {
      pairingBox?.select();
      void copyText(res.pairingPayload, '已复制完整配对配置，请到 Chrome 扩展弹窗粘贴并保存！');
    });

    document.getElementById('btn-copy-token-only')?.addEventListener('click', () => {
      void copyText(res.bridge.token, '已复制配对 Token！');
    });

    document.getElementById('btn-rotate-token')?.addEventListener('click', async () => {
      const rotated = await callServer<{ bridge: BridgeStatus; pairingPayload: string }>(
        'app_rotate_bridge_token'
      );
      bridgeStatus = rotated.bridge;
      toast('配对 Token 已重置，请重新粘贴到 Chrome 扩展。', 'info');
      await openBridgeDialog();
    });

    const projForm = document.getElementById('bridge-project-form') as HTMLFormElement | null;
    projForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(projForm);
      const url = String(fd.get('boundFlowProjectUrl') || '').trim();
      const saved = await callServer<{
        preferences: StudioPreferences;
        projects: FlowProject[];
        activeProjectId: string;
        bridge: BridgeStatus;
      }>('app_save_preferences', { boundFlowProjectUrl: url });
      preferences = saved.preferences;
      projects = saved.projects;
      activeProjectId = saved.activeProjectId;
      bridgeStatus = saved.bridge;
      renderAll();
      toast('已更新绑定的 Flow 网页项目链接。', 'success');
      await openBridgeDialog();
    });
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  }
}

function openAccountsDialog(): void {
  const editing = editingAccountId ? accounts.find((a) => a.id === editingAccountId) ?? null : null;
  openDialog('Gemini API Key / 中转账号管理（可选通道）', renderAccountsDialog(accounts, editing, modelPresets));

  const protoSelect = document.getElementById('acc-protocol-select') as HTMLSelectElement | null;
  const baseUrlInput = document.getElementById('acc-baseurl-input') as HTMLInputElement | null;
  protoSelect?.addEventListener('change', () => {
    if (!baseUrlInput) return;
    if (protoSelect.value === 'gemini' && baseUrlInput.value.includes('openai.com')) {
      baseUrlInput.value = 'https://generativelanguage.googleapis.com';
    } else if (protoSelect.value !== 'gemini' && baseUrlInput.value.includes('googleapis.com')) {
      baseUrlInput.value = 'https://api.openai.com/v1';
    }
  });

  document.getElementById('btn-cancel-edit-acc')?.addEventListener('click', () => {
    editingAccountId = null;
    openAccountsDialog();
  });

  const form = document.getElementById('account-form') as HTMLFormElement | null;
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    try {
      const res = await callServer<{
        account: AccountPublicInfo;
        accounts: AccountPublicInfo[];
        activeAccountId: string | null;
      }>('app_save_account', {
        id: String(fd.get('id') || '').trim() || undefined,
        label: String(fd.get('label') || '').trim(),
        protocol: String(fd.get('protocol') || 'gemini') as ProtocolType,
        authHeaderMode: String(fd.get('authHeaderMode') || 'x-goog-api-key'),
        baseUrl: String(fd.get('baseUrl') || '').trim(),
        proxyUrl: String(fd.get('proxyUrl') || '').trim(),
        defaultModel: String(fd.get('defaultModel') || '').trim(),
        apiKey: String(fd.get('apiKey') || '').trim() || undefined,
        activate: true,
      });
      accounts = res.accounts;
      activeAccountId = res.activeAccountId;
      editingAccountId = null;
      renderTopAccount();
      renderModelSelector();
      renderGalleryView();
      toast(`账号「${res.account.label}」已保存并激活。`, 'success');
      openAccountsDialog();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  });
}

function openSettingsDialog(): void {
  openDialog('Flow Studio 设置与导出', renderSettingsDialog(preferences, dataDir));
  const form = document.getElementById('settings-form') as HTMLFormElement | null;
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    try {
      const res = await callServer<{ preferences: StudioPreferences }>('app_save_preferences', {
        themeOverride: String(fd.get('themeOverride') || 'auto') as ThemeOverride,
        defaultExportDir: String(fd.get('defaultExportDir') || '').trim(),
        autoExportEnabled: fd.get('autoExportEnabled') === 'on',
        autoSyncChatImages: fd.get('autoSyncChatImages') === 'on',
      });
      preferences = res.preferences;
      applyEffectiveTheme();
      toast('设置已保存。', 'success');
      closeDialog();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  });
}

function openCustomModelDialog(): void {
  const acc = getActiveAccount();
  openDialog(
    '自定义模型 ID / 刷新上游模型',
    `
      <div class="form-group">
        <label>输入任意模型 ID（覆盖预设列表）</label>
        <input class="text-input" id="custom-model-input" value="${esc(
          customModelOverride || selectModelEl.value
        )}" placeholder="例如 gemini-3.1-flash-image-preview" />
        <span class="helper-text">可直接填写最新发布的 Nano Banana / Gemini / 中转站模型 ID。</span>
      </div>
      <div style="display:flex;justify-content:space-between;gap:8px;">
        <button type="button" class="btn-secondary" id="btn-refresh-models-now">从当前账号动态探测模型</button>
        <button type="button" class="btn-primary" id="btn-apply-custom-model">应用模型 ID</button>
      </div>
    `
  );

  document.getElementById('btn-apply-custom-model')?.addEventListener('click', () => {
    const val = (document.getElementById('custom-model-input') as HTMLInputElement).value.trim();
    if (!val) return;
    customModelOverride = val;
    renderModelSelector();
    selectModelEl.value = val;
    toast(`已切换模型为 ${val}`, 'success');
    closeDialog();
  });

  document.getElementById('btn-refresh-models-now')?.addEventListener('click', async () => {
    if (!acc?.hasKey) {
      toast('请先配置 API Key。', 'error');
      return;
    }
    try {
      const res = await callServer<{ models: string[]; accounts: AccountPublicInfo[] }>('app_fetch_models', {
        accountId: acc.id,
      });
      accounts = res.accounts;
      renderModelSelector();
      toast(`已探测到 ${res.models.length} 个可用模型并加入下拉列表。`, 'success');
      closeDialog();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  });
}

function openExportDialog(imageId: string): void {
  const img = images.find((i) => i.id === imageId);
  if (!img) return;
  openDialog(
    '导出原图到本地目录',
    `
      <form id="export-form" style="display:flex;flex-direction:column;gap:12px;">
        <div class="form-group">
          <label>目标目录绝对路径</label>
          <input class="text-input" name="targetDir" required value="${esc(
            preferences.defaultExportDir || '~/Pictures/FlowStudio'
          )}" placeholder="/Users/.../outputs/flow" />
        </div>
        <div class="form-group">
          <label>自定义文件名（可选，不含后缀）</label>
          <input class="text-input" name="fileName" placeholder="flow_${esc(img.id)}" />
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="submit" class="btn-primary">立即导出</button>
        </div>
      </form>
    `
  );
  const form = document.getElementById('export-form') as HTMLFormElement | null;
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const targetDir = String(fd.get('targetDir') || '').trim();
    const fileName = String(fd.get('fileName') || '').trim();
    try {
      const res = await callServer<{ exportPath: string; images: FlowImageRecord[] }>('app_export_image', {
        imageId,
        targetDir,
        fileName: fileName || undefined,
      });
      if (Array.isArray(res.images)) images = res.images;
      toast(`已导出到 ${res.exportPath}`, 'success');
      closeDialog();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  });
}

function openNewProjectDialog(): void {
  openDialog(
    '新建项目空间',
    `
      <form id="new-project-form" style="display:flex;flex-direction:column;gap:12px;">
        <div class="form-group">
          <label>项目名称</label>
          <input class="text-input" name="name" required placeholder="例如：国风短片角色定妆" autofocus />
        </div>
        <div class="form-group">
          <label>关联 Flow 网页项目链接（可选）</label>
          <input class="text-input" name="flowProjectUrl" placeholder="https://flow.google.com/project/..." />
        </div>
        <div style="display:flex;justify-content:flex-end;">
          <button type="submit" class="btn-primary">创建项目</button>
        </div>
      </form>
    `
  );
  const form = document.getElementById('new-project-form') as HTMLFormElement | null;
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    try {
      const res = await callServer<{ projects: FlowProject[]; activeProjectId: string }>('app_create_project', {
        name: String(fd.get('name') || '').trim(),
        flowProjectUrl: String(fd.get('flowProjectUrl') || '').trim() || undefined,
      });
      projects = res.projects;
      activeProjectId = res.activeProjectId;
      renderProjects();
      renderGalleryView();
      closeDialog();
      toast('新项目已创建。', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  });
}

function openRenameProjectDialog(projectId: string): void {
  const proj = projects.find((p) => p.id === projectId);
  if (!proj) return;
  openDialog(
    '重命名项目',
    `
      <form id="rename-project-form" style="display:flex;flex-direction:column;gap:12px;">
        <div class="form-group">
          <label>新名称</label>
          <input class="text-input" name="name" required value="${esc(proj.name)}" />
        </div>
        <div style="display:flex;justify-content:flex-end;">
          <button type="submit" class="btn-primary">保存</button>
        </div>
      </form>
    `
  );
  const form = document.getElementById('rename-project-form') as HTMLFormElement | null;
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    try {
      const res = await callServer<{ projects: FlowProject[] }>('app_rename_project', {
        projectId,
        name: String(fd.get('name') || '').trim(),
      });
      projects = res.projects;
      renderProjects();
      renderGalleryView();
      closeDialog();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  });
}

function openRenameIngredientDialog(ingredientId: string): void {
  const ing = ingredients.find((i) => i.id === ingredientId);
  if (!ing) return;
  openDialog(
    '编辑参考素材',
    `
      <form id="rename-ing-form" style="display:flex;flex-direction:column;gap:12px;">
        <div class="form-group">
          <label>素材名称（同时更新 @引用名）</label>
          <input class="text-input" name="name" required value="${esc(ing.name)}" />
        </div>
        <div class="form-group">
          <label>素材分类</label>
          <select class="select-input" name="category">
            ${(Object.keys(CATEGORY_LABELS) as IngredientCategory[])
              .map(
                (c) =>
                  `<option value="${c}" ${ing.category === c ? 'selected' : ''}>${CATEGORY_LABELS[c]}</option>`
              )
              .join('')}
          </select>
        </div>
        <div style="display:flex;justify-content:flex-end;">
          <button type="submit" class="btn-primary">保存</button>
        </div>
      </form>
    `
  );
  const form = document.getElementById('rename-ing-form') as HTMLFormElement | null;
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    try {
      const res = await callServer<{ ingredients: FlowIngredient[] }>('app_rename_ingredient', {
        ingredientId,
        name: String(fd.get('name') || '').trim(),
        category: String(fd.get('category') || 'character'),
      });
      ingredients = res.ingredients;
      renderIngredientsDock();
      renderComposerRefs();
      closeDialog();
      toast('素材信息已更新。', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  });
}

// ================= @Mention Autocomplete =================

function autoResizeTextarea(el: HTMLTextAreaElement): void {
  el.style.height = 'auto';
  el.style.height = `${Math.min(150, Math.max(44, el.scrollHeight))}px`;
}

function updateMentionPopover(): void {
  const val = promptInputEl.value;
  const cursor = promptInputEl.selectionStart ?? val.length;
  const before = val.slice(0, cursor);
  const match = before.match(/(?:^|\s)@([a-zA-Z0-9_\-\u4e00-\u9fa5]*)$/);

  if (!match || ingredients.length === 0) {
    mentionPopoverEl.classList.add('hidden');
    mentionCandidates = [];
    mentionRange = null;
    return;
  }

  const query = match[1].toLowerCase();
  const atOffset = before.lastIndexOf('@');
  mentionRange = { start: atOffset, end: cursor };
  mentionCandidates = ingredients
    .filter((i) => !query || i.slug.toLowerCase().includes(query) || i.name.toLowerCase().includes(query))
    .slice(0, 8);

  if (mentionCandidates.length === 0) {
    mentionPopoverEl.classList.add('hidden');
    return;
  }

  mentionActiveIndex = Math.min(mentionActiveIndex, mentionCandidates.length - 1);
  mentionPopoverEl.innerHTML = mentionCandidates
    .map((ing, idx) => {
      const thumb = thumbCache.get(`ingredient:${ing.id}`);
      return `
        <div class="mention-item ${idx === mentionActiveIndex ? 'active' : ''}" data-mention-idx="${idx}">
          ${thumb ? `<img src="${thumb}" alt="" />` : ''}
          <div>
            <div style="font-weight:600;color:var(--accent);">@${esc(ing.slug)}</div>
            <div class="helper-text">${esc(ing.name)} · ${esc(CATEGORY_LABELS[ing.category])}</div>
          </div>
        </div>
      `;
    })
    .join('');
  mentionPopoverEl.classList.remove('hidden');
}

function applyMentionSelection(ing: FlowIngredient): void {
  if (mentionRange) {
    const val = promptInputEl.value;
    const inserted = `@${ing.slug} `;
    promptInputEl.value = val.slice(0, mentionRange.start) + inserted + val.slice(mentionRange.end);
    const nextPos = mentionRange.start + inserted.length;
    promptInputEl.setSelectionRange(nextPos, nextPos);
  } else {
    promptInputEl.value = `${promptInputEl.value.trimEnd()} @${ing.slug} `.trimStart();
  }
  selectedIngredientIds.add(ing.id);
  mentionPopoverEl.classList.add('hidden');
  mentionRange = null;
  renderIngredientsDock();
  renderComposerRefs();
  promptInputEl.focus();
}

// ================= Event Wiring =================

document.getElementById('btn-toggle-dock')?.addEventListener('click', () => {
  preferences.sidebarCollapsed = !preferences.sidebarCollapsed;
  leftDockEl.classList.toggle('collapsed', preferences.sidebarCollapsed);
  void callServer('app_save_preferences', { sidebarCollapsed: preferences.sidebarCollapsed }).catch(() => {});
});

async function switchWorkMode(mode: StudioWorkMode): Promise<void> {
  if (preferences.workMode === mode) return;
  preferences.workMode = mode;
  renderModeAndBridge();
  renderGalleryView();
  toast(
    mode === 'web-sync'
      ? '已切换至「Flow 网页同步模式」：共享 flow.google.com 网页积分与生成记录'
      : '已切换至「Gemini API 模式」：消耗独立 Gemini API / 中转额度',
    'info'
  );
  void callServer('app_save_preferences', { workMode: mode }).catch(() => {});
}

btnModeWebEl.addEventListener('click', () => void switchWorkMode('web-sync'));
btnModeApiEl.addEventListener('click', () => void switchWorkMode('api'));
document.getElementById('btn-bridge')?.addEventListener('click', () => void openBridgeDialog());
document.getElementById('btn-open-flow-web')?.addEventListener('click', () => {
  void openExternalUrl(preferences.boundFlowProjectUrl);
});

selectProjectTopEl.addEventListener('change', async () => {
  try {
    const res = await callServer<{ activeProjectId: string }>('app_select_project', {
      projectId: selectProjectTopEl.value,
    });
    activeProjectId = res.activeProjectId;
    renderProjects();
    renderGalleryView();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  }
});

document.querySelectorAll<HTMLButtonElement>('.filter-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    galleryFilter = (tab.dataset.filter as 'all' | 'web' | 'favorite' | 'edits') || 'all';
    document.querySelectorAll('.filter-tab').forEach((t) => t.classList.toggle('active', t === tab));
    renderGalleryView();
  });
});

searchInputEl.addEventListener('input', () => {
  searchQuery = searchInputEl.value;
  renderGalleryView();
});

document.getElementById('btn-account')?.addEventListener('click', () => openAccountsDialog());
document.getElementById('btn-settings')?.addEventListener('click', () => openSettingsDialog());
document.getElementById('btn-theme')?.addEventListener('click', async () => {
  const order: ThemeOverride[] = ['auto', 'dark', 'light'];
  const next = order[(order.indexOf(preferences.themeOverride) + 1) % order.length];
  preferences.themeOverride = next;
  applyEffectiveTheme();
  const labels: Record<ThemeOverride, string> = { auto: '跟随系统', dark: '深色曜石', light: '浅色画廊' };
  toast(`主题已切换为：${labels[next]}`, 'info');
  void callServer('app_save_preferences', { themeOverride: next }).catch(() => {});
});

document.getElementById('btn-new-project')?.addEventListener('click', () => openNewProjectDialog());

projectListEl.addEventListener('click', async (e) => {
  const target = e.target as HTMLElement;
  const actionBtn = target.closest<HTMLElement>('[data-action]');
  if (actionBtn) {
    e.stopPropagation();
    const action = actionBtn.dataset.action;
    const id = actionBtn.dataset.id || '';
    if (action === 'rename-project') {
      openRenameProjectDialog(id);
    } else if (action === 'delete-project') {
      try {
        const res = await callServer<{
          projects: FlowProject[];
          activeProjectId: string;
          images: FlowImageRecord[];
          ingredients: FlowIngredient[];
        }>('app_delete_project', { projectId: id });
        projects = res.projects;
        activeProjectId = res.activeProjectId;
        images = res.images;
        ingredients = res.ingredients;
        renderAll();
        toast('项目已删除，原有资产已安全迁入保留项目。', 'info');
      } catch (err) {
        toast(err instanceof Error ? err.message : String(err), 'error');
      }
    }
    return;
  }

  const item = target.closest<HTMLElement>('[data-project-id]');
  if (item?.dataset.projectId) {
    const res = await callServer<{ activeProjectId: string }>('app_select_project', {
      projectId: item.dataset.projectId,
    });
    activeProjectId = res.activeProjectId;
    renderProjects();
    renderGalleryView();
  }
});

// Ingredient upload & drag-drop
document.getElementById('btn-upload-ingredient')?.addEventListener('click', () => fileIngredientInputEl.click());
document.getElementById('btn-pick-ref')?.addEventListener('click', () => {
  if (preferences.sidebarCollapsed) {
    preferences.sidebarCollapsed = false;
    leftDockEl.classList.remove('collapsed');
  }
  if (ingredients.length === 0) fileIngredientInputEl.click();
  else toast('点击左侧任意素材卡片即可挂载，或在输入框输入 @ 快捷引用。', 'info');
});

fileIngredientInputEl.addEventListener('change', () => {
  if (fileIngredientInputEl.files?.length) {
    void uploadFilesAsIngredients(fileIngredientInputEl.files, true);
    fileIngredientInputEl.value = '';
  }
});

for (const zone of [ingredientDropzoneEl, composerCardEl]) {
  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    ingredientDropzoneEl.classList.add('dragover');
  });
  zone.addEventListener('dragleave', () => ingredientDropzoneEl.classList.remove('dragover'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    ingredientDropzoneEl.classList.remove('dragover');
    if (e.dataTransfer?.files?.length) void uploadFilesAsIngredients(e.dataTransfer.files, true);
  });
}

document.getElementById('ingredient-cat-pills')?.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.cat-pill');
  if (!btn) return;
  ingredientCatFilter = btn.dataset.cat || 'all';
  document.querySelectorAll('.cat-pill').forEach((el) => el.classList.toggle('active', el === btn));
  renderIngredientsDock();
});

ingredientListEl.addEventListener('click', async (e) => {
  const target = e.target as HTMLElement;
  const actionBtn = target.closest<HTMLElement>('[data-action]');
  if (actionBtn) {
    e.stopPropagation();
    const id = actionBtn.dataset.id || '';
    const action = actionBtn.dataset.action;
    if (action === 'insert-mention') {
      const ing = ingredients.find((i) => i.id === id);
      if (ing) applyMentionSelection(ing);
    } else if (action === 'rename-ingredient') {
      openRenameIngredientDialog(id);
    } else if (action === 'delete-ingredient') {
      try {
        const res = await callServer<{ ingredients: FlowIngredient[] }>('app_delete_ingredient', {
          ingredientId: id,
        });
        ingredients = res.ingredients;
        selectedIngredientIds.delete(id);
        renderIngredientsDock();
        renderComposerRefs();
        toast('素材已删除。', 'info');
      } catch (err) {
        toast(err instanceof Error ? err.message : String(err), 'error');
      }
    }
    return;
  }

  const card = target.closest<HTMLElement>('[data-ingredient-id]');
  if (card?.dataset.ingredientId) {
    const id = card.dataset.ingredientId;
    if (selectedIngredientIds.has(id)) selectedIngredientIds.delete(id);
    else selectedIngredientIds.add(id);
    renderIngredientsDock();
    renderComposerRefs();
  }
});

composerRefsEl.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-remove-ref]');
  if (!btn?.dataset.removeRef) return;
  selectedIngredientIds.delete(btn.dataset.removeRef);
  renderIngredientsDock();
  renderComposerRefs();
});

// Gallery card actions
galleryGridEl.addEventListener('click', async (e) => {
  const target = e.target as HTMLElement;
  const actionBtn = target.closest<HTMLElement>('[data-action]');
  if (actionBtn) {
    e.stopPropagation();
    const action = actionBtn.dataset.action;
    const id = actionBtn.dataset.id || '';

    if (action === 'open-accounts') {
      openAccountsDialog();
    } else if (action === 'open-bridge') {
      void openBridgeDialog();
    } else if (action === 'open-flow-web') {
      void openExternalUrl(preferences.boundFlowProjectUrl);
    } else if (action === 'cancel-web-job') {
      const res = await callServer<{ queuedPrompts: QueuedWebPrompt[]; revision?: number }>(
        'app_cancel_web_job',
        { jobId: id }
      );
      queuedPrompts = res.queuedPrompts ?? queuedPrompts;
      if (typeof res.revision === 'number') currentRevision = res.revision;
      renderModeAndBridge();
      renderGalleryView();
      toast('已取消该等待卡片。', 'info');
    } else if (action === 'use-starter') {
      const idx = Number(actionBtn.dataset.starterIdx ?? 0);
      const starter = STARTER_PROMPTS[idx];
      if (starter) {
        promptInputEl.value = starter.prompt;
        selectRatioEl.value = starter.ratio;
        autoResizeTextarea(promptInputEl);
        promptInputEl.focus();
      }
    } else if (action === 'toggle-fav') {
      const res = await callServer<{ images: FlowImageRecord[] }>('app_toggle_favorite', { imageId: id });
      images = res.images;
      renderGalleryView();
    } else if (action === 'open-stage-mask') {
      void openStage(id, 'mask');
    } else if (action === 'promote-ingredient') {
      const img = images.find((i) => i.id === id);
      if (!img) return;
      const res = await callServer<{ ingredient: FlowIngredient; ingredients: FlowIngredient[] }>(
        'app_add_ingredient',
        {
          name: img.prompt.slice(0, 12) || img.id,
          category: 'character',
          projectId: activeProjectId,
          sourceImageId: img.id,
        }
      );
      ingredients = res.ingredients;
      selectedIngredientIds.add(res.ingredient.id);
      renderIngredientsDock();
      renderComposerRefs();
      toast(`已加入参考素材 @${res.ingredient.slug} 并自动挂载`, 'success');
    } else if (action === 'remix-image') {
      const img = images.find((i) => i.id === id);
      if (!img) return;
      promptInputEl.value = img.prompt;
      selectRatioEl.value = img.aspectRatio;
      selectSizeEl.value = img.imageSize;
      selectBgEl.value = img.background;
      selectedIngredientIds = new Set(img.ingredientIds.filter((iid) => ingredients.some((x) => x.id === iid)));
      autoResizeTextarea(promptInputEl);
      renderIngredientsDock();
      renderComposerRefs();
      promptInputEl.focus();
      toast('已将参数与提示词填充至底部输入框。', 'info');
    }
    return;
  }

  const card = target.closest<HTMLElement>('[data-image-id]');
  if (card?.dataset.imageId) {
    void openStage(card.dataset.imageId, 'view');
  }
});

// Composer prompt input & @mention keyboard navigation
promptInputEl.addEventListener('input', () => {
  autoResizeTextarea(promptInputEl);
  updateMentionPopover();
});

promptInputEl.addEventListener('keydown', (e) => {
  if (!mentionPopoverEl.classList.contains('hidden') && mentionCandidates.length > 0) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      mentionActiveIndex = (mentionActiveIndex + 1) % mentionCandidates.length;
      updateMentionPopover();
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      mentionActiveIndex = (mentionActiveIndex - 1 + mentionCandidates.length) % mentionCandidates.length;
      updateMentionPopover();
      return;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      applyMentionSelection(mentionCandidates[mentionActiveIndex]);
      return;
    }
    if (e.key === 'Escape') {
      mentionPopoverEl.classList.add('hidden');
      return;
    }
  }

  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    void runComposerAction();
  }
});

mentionPopoverEl.addEventListener('click', (e) => {
  const item = (e.target as HTMLElement).closest<HTMLElement>('[data-mention-idx]');
  if (!item) return;
  const ing = mentionCandidates[Number(item.dataset.mentionIdx)];
  if (ing) applyMentionSelection(ing);
});

document.getElementById('btn-custom-model')?.addEventListener('click', () => openCustomModelDialog());
btnGenerateEl.addEventListener('click', () => void runComposerAction());

// Stage events
document.getElementById('btn-close-stage')?.addEventListener('click', () => closeStage());
stageOverlayEl.addEventListener('click', (e) => {
  if (e.target === stageOverlayEl) closeStage();
});

document.querySelectorAll<HTMLButtonElement>('.stage-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    const mode = tab.dataset.stageMode as 'view' | 'compare' | 'mask';
    void setStageMode(mode);
  });
});

let draggingCompare = false;
compareFrameEl.addEventListener('pointerdown', (e) => {
  draggingCompare = true;
  compareFrameEl.setPointerCapture(e.pointerId);
  const rect = compareFrameEl.getBoundingClientRect();
  applyCompareSplit(((e.clientX - rect.left) / Math.max(1, rect.width)) * 100);
});
compareFrameEl.addEventListener('pointermove', (e) => {
  if (!draggingCompare) return;
  const rect = compareFrameEl.getBoundingClientRect();
  applyCompareSplit(((e.clientX - rect.left) / Math.max(1, rect.width)) * 100);
});
compareFrameEl.addEventListener('pointerup', () => {
  draggingCompare = false;
});

// Brush mask controls
const btnMaskBrushEl = document.getElementById('btn-mask-brush') as HTMLButtonElement;
const btnMaskEraserEl = document.getElementById('btn-mask-eraser') as HTMLButtonElement;
btnMaskBrushEl.addEventListener('click', () => {
  maskController.setTool('brush');
  btnMaskBrushEl.classList.add('active');
  btnMaskEraserEl.classList.remove('active');
});
btnMaskEraserEl.addEventListener('click', () => {
  maskController.setTool('eraser');
  btnMaskEraserEl.classList.add('active');
  btnMaskBrushEl.classList.remove('active');
});
inputBrushSizeEl.addEventListener('input', () => {
  const val = Number(inputBrushSizeEl.value) || 38;
  maskController.setBrushRadius(val);
  labelBrushSizeEl.textContent = String(val);
});
document.getElementById('btn-mask-undo')?.addEventListener('click', () => maskController.undo());
document.getElementById('btn-mask-invert')?.addEventListener('click', () => maskController.invert());
document.getElementById('btn-mask-clear')?.addEventListener('click', () => maskController.clear());

stageChainStripEl.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-chain-id]');
  if (el?.dataset.chainId) void openStage(el.dataset.chainId, 'view');
});

stageInspectorContentEl.addEventListener('click', async (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-stage-op]');
  if (!btn || !stageImageId) return;
  const img = images.find((i) => i.id === stageImageId);
  if (!img) return;
  const op = btn.dataset.stageOp;

  try {
    if (op === 'download') {
      const url = await loadFullAssetUrl('image', img.id);
      const a = document.createElement('a');
      a.href = url;
      a.download = `flow_${img.id}.png`;
      a.click();
      toast('已触发原图下载。', 'success');
    } else if (op === 'export') {
      openExportDialog(img.id);
    } else if (op === 'promote') {
      const res = await callServer<{ ingredient: FlowIngredient; ingredients: FlowIngredient[] }>(
        'app_add_ingredient',
        {
          name: img.prompt.slice(0, 12) || img.id,
          category: 'character',
          projectId: activeProjectId,
          sourceImageId: img.id,
        }
      );
      ingredients = res.ingredients;
      selectedIngredientIds.add(res.ingredient.id);
      renderIngredientsDock();
      renderComposerRefs();
      toast(`已提升为参考素材 @${res.ingredient.slug}`, 'success');
    } else if (op === 'remix') {
      promptInputEl.value = img.prompt;
      selectRatioEl.value = img.aspectRatio;
      selectSizeEl.value = img.imageSize;
      selectBgEl.value = img.background;
      autoResizeTextarea(promptInputEl);
      closeStage();
      promptInputEl.focus();
      toast('已复现参数到主创作框。', 'info');
    } else if (op === 'copy-prompt') {
      await copyText(
        img.editInstruction ? `${img.prompt}\n修改：${img.editInstruction}` : img.prompt,
        '提示词已复制到剪贴板。'
      );
    } else if (op === 'copy-path') {
      await copyText(img.filePath, '绝对路径已复制到剪贴板。');
    } else if (op === 'favorite') {
      const res = await callServer<{ images: FlowImageRecord[] }>('app_toggle_favorite', { imageId: img.id });
      images = res.images;
      renderStageInspectorPane();
      renderGalleryView();
    } else if (op === 'delete') {
      const res = await callServer<{ images: FlowImageRecord[] }>('app_delete_image', { imageId: img.id });
      images = res.images;
      closeStage();
      renderProjects();
      renderGalleryView();
      toast('图片已删除。', 'info');
    } else if (op === 'attach-chat' && canUpdateContext) {
      await app.updateModelContext({
        content: [
          {
            type: 'text',
            text: `Flow Studio 选定图片\n- imageId: ${img.id}\n- 路径: ${img.filePath}\n- 来源: ${img.source}${img.flowProjectUrl ? `\n- Flow 项目: ${img.flowProjectUrl}` : ''}\n- 提示词: ${img.prompt}`,
            _meta: { 'com.google.antigravity/ui': { label: `Flow 图: ${img.id}` } },
          },
        ],
      });
      toast('已附加到下条对话消息上下文。', 'success');
    } else if (op === 'send-chat' && canMessageHost) {
      await app.sendMessage({
        role: 'user',
        content: [
          {
            type: 'text',
            text: `请处理我在 Flow Studio 中选定的这张图片：${img.filePath}\n原提示词：${img.prompt}`,
          },
        ],
      });
      toast('已发送到当前对话。', 'success');
    }
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  }
});

btnStageSubmitEditEl.addEventListener('click', () => {
  void runStageEdit(stageMode === 'mask' ? 'inpaint' : 'edit');
});
document.getElementById('btn-stage-upscale-2k')?.addEventListener('click', () => {
  void runStageEdit('upscale', '2K');
});
document.getElementById('btn-stage-upscale-4k')?.addEventListener('click', () => {
  void runStageEdit('upscale', '4K');
});

stageEditInputEl.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    void runStageEdit(stageMode === 'mask' ? 'inpaint' : 'edit');
  }
});

// Generic dialog delegation
document.getElementById('btn-close-dialog')?.addEventListener('click', () => closeDialog());
dialogOverlayEl.addEventListener('click', (e) => {
  if (e.target === dialogOverlayEl) closeDialog();
});

dialogBodyEl.addEventListener('click', async (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-acc-op]');
  if (!btn) return;
  const op = btn.dataset.accOp;
  const id = btn.dataset.id || '';

  try {
    if (op === 'switch') {
      const res = await callServer<{ accounts: AccountPublicInfo[]; activeAccountId: string | null }>(
        'app_switch_account',
        { accountId: id }
      );
      accounts = res.accounts;
      activeAccountId = res.activeAccountId;
      renderTopAccount();
      renderModelSelector();
      renderGalleryView();
      openAccountsDialog();
      toast('已切换账号。', 'success');
    } else if (op === 'test') {
      toast('正在测试连通性并拉取模型列表…', 'info');
      const res = await callServer<{
        ok: boolean;
        latencyMs: number;
        discoveredModels: string[];
        error?: string;
        accounts: AccountPublicInfo[];
      }>('app_test_account', { accountId: id });
      accounts = res.accounts;
      renderTopAccount();
      renderModelSelector();
      openAccountsDialog();
      if (res.ok) toast(`连通成功（${res.latencyMs}ms，发现 ${res.discoveredModels.length} 个模型）`, 'success');
      else toast(`测试失败：${res.error}`, 'error');
    } else if (op === 'edit') {
      editingAccountId = id;
      openAccountsDialog();
    } else if (op === 'delete') {
      const res = await callServer<{ accounts: AccountPublicInfo[]; activeAccountId: string | null }>(
        'app_delete_account',
        { accountId: id }
      );
      accounts = res.accounts;
      activeAccountId = res.activeAccountId;
      if (editingAccountId === id) editingAccountId = null;
      renderTopAccount();
      renderModelSelector();
      renderGalleryView();
      openAccountsDialog();
      toast('已删除账号及密钥文件。', 'info');
    }
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  }
});

// Global keyboard shortcuts
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!dialogOverlayEl.classList.contains('hidden')) closeDialog();
    else if (!stageOverlayEl.classList.contains('hidden')) closeStage();
    return;
  }

  if (stageImageId && stageMode === 'mask') {
    const activeTag = document.activeElement?.tagName;
    if (activeTag === 'TEXTAREA' || activeTag === 'INPUT') return;
    if (e.key === '[') {
      const next = Math.max(8, maskController.getBrushRadius() - 8);
      maskController.setBrushRadius(next);
      inputBrushSizeEl.value = String(next);
      labelBrushSizeEl.textContent = String(next);
    } else if (e.key === ']') {
      const next = Math.min(140, maskController.getBrushRadius() + 8);
      maskController.setBrushRadius(next);
      inputBrushSizeEl.value = String(next);
      labelBrushSizeEl.textContent = String(next);
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      maskController.undo();
    }
  }
});

// ================= MCP App SDK Handshake =================

app.ontoolinput = () => {};

app.ontoolresult = (result) => {
  const data = result.structuredContent as Partial<StudioBootstrapPayload> | undefined;
  if (data && Array.isArray(data.projects)) {
    receivedToolResult = true;
    applyBootstrapPayload(data as StudioBootstrapPayload);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme === 'dark' || ctx.theme === 'light') {
    hostTheme = ctx.theme;
    applyEffectiveTheme();
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
};

async function bootstrap(): Promise<void> {
  try {
    await app.connect();
    const ctx = app.getHostContext();
    if (ctx?.theme === 'dark' || ctx?.theme === 'light') hostTheme = ctx.theme;
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

    const caps = app.getHostCapabilities() as Record<string, unknown> | undefined;
    canMessageHost = Boolean(caps?.message);
    canUpdateContext = Boolean(caps?.updateModelContext);
    canOpenLinks = Boolean(caps?.openLinks);

    applyEffectiveTheme();

    if (!receivedToolResult) {
      const state = await callServer<StudioBootstrapPayload>('app_get_state');
      applyBootstrapPayload(state);
    }

    // Live incremental sync poll (1.5s loop so live generation progress & returned images feel instant)
    setInterval(() => {
      void pollSyncRevision();
    }, 1500);
  } catch (err) {
    toast(err instanceof Error ? err.message : '连接 Flow Studio MCP 服务失败', 'error');
  }
}

void bootstrap();
