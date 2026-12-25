import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { FlowLocalBridgeServer } from './bridge.js';
import { decodeBase64Data, FlowStore } from './store.js';
import { FlowUpstreamClient, MODEL_PRESETS } from './upstream.js';
import type {
  AspectRatio,
  AuthHeaderMode,
  BackgroundMode,
  BridgeStatus,
  ImageSize,
  IngredientCategory,
  OpenStudioIntent,
  ProtocolType,
  StudioBootstrapPayload,
  StudioPreferences,
  StudioWorkMode,
  ThemeOverride,
} from './types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '..');
const EXTENSION_DIR = join(PLUGIN_ROOT, 'chrome-extension');
const PLUGIN_VERSION = '1.2.2';
const APP_URI = 'ui://flow-studio/app.html';

const VALID_ASPECT_RATIOS = new Set<AspectRatio>([
  '1:1',
  '16:9',
  '9:16',
  '4:3',
  '3:4',
  '3:2',
  '2:3',
  '21:9',
  '4:5',
  '5:4',
]);
const VALID_IMAGE_SIZES = new Set<ImageSize>(['1K', '2K', '4K', '8K']);
const VALID_BACKGROUNDS = new Set<BackgroundMode>(['auto', 'opaque', 'transparent']);
const VALID_CATEGORIES = new Set<IngredientCategory>(['character', 'scene', 'style', 'prop', 'other']);
const VALID_PROTOCOLS = new Set<ProtocolType>(['gemini', 'openai-chat', 'openai-images']);
const VALID_AUTH_HEADERS = new Set<AuthHeaderMode>(['x-goog-api-key', 'bearer']);

function parseDataDir(): string {
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--data-dir=')) {
      return arg.slice('--data-dir='.length);
    }
    if (arg.startsWith('--data_dir=')) {
      return arg.slice('--data_dir='.length);
    }
  }
  return process.env.FLOW_STUDIO_DATA_DIR || join(PLUGIN_ROOT, '.data');
}

function resolveAppHtmlPath(): string {
  if (process.env.FLOW_STUDIO_HTML && existsSync(process.env.FLOW_STUDIO_HTML)) {
    return process.env.FLOW_STUDIO_HTML;
  }
  return join(PLUGIN_ROOT, 'dist', 'app.html');
}

const store = new FlowStore(parseDataDir());
const upstream = new FlowUpstreamClient();
const bridge = new FlowLocalBridgeServer(store, EXTENSION_DIR);

let htmlCache: { path: string; stamp: string; content: string } | null = null;

function readAppHtml(): string {
  const htmlPath = resolveAppHtmlPath();
  if (!existsSync(htmlPath)) {
    throw new Error(`未找到 Flow Studio 界面构建文件 ${htmlPath}，请先运行 npm run build。`);
  }
  const st = statSync(htmlPath);
  const stamp = `${st.mtimeMs}:${st.size}`;
  if (!htmlCache || htmlCache.path !== htmlPath || htmlCache.stamp !== stamp) {
    htmlCache = {
      path: htmlPath,
      stamp,
      content: readFileSync(htmlPath, 'utf8'),
    };
  }
  return htmlCache.content;
}

function asAspectRatio(val: unknown, fallback: AspectRatio): AspectRatio {
  return typeof val === 'string' && VALID_ASPECT_RATIOS.has(val as AspectRatio)
    ? (val as AspectRatio)
    : fallback;
}

function asImageSize(val: unknown, fallback: ImageSize): ImageSize {
  return typeof val === 'string' && VALID_IMAGE_SIZES.has(val as ImageSize)
    ? (val as ImageSize)
    : fallback;
}

function asBackground(val: unknown, fallback: BackgroundMode): BackgroundMode {
  return typeof val === 'string' && VALID_BACKGROUNDS.has(val as BackgroundMode)
    ? (val as BackgroundMode)
    : fallback;
}

function getSafeBridgeStatus(includeToken: boolean): BridgeStatus {
  const raw = bridge.getStatus();
  return includeToken ? raw : { ...raw, token: '' };
}

function buildBootstrapPayload(
  intent?: OpenStudioIntent,
  includeBridgeToken = false
): StudioBootstrapPayload {
  return {
    version: PLUGIN_VERSION,
    dataDir: store.dataDir,
    revision: store.getRevision(),
    projects: store.listProjects(),
    activeProjectId: store.getActiveProjectId(),
    images: store.listImages(),
    ingredients: store.listIngredients(),
    accounts: store.listAccounts(),
    activeAccountId: store.getActiveAccountId(),
    preferences: store.getPreferences(),
    modelPresets: MODEL_PRESETS,
    bridge: getSafeBridgeStatus(includeBridgeToken),
    queuedPrompts: store.listQueuedPrompts(false).slice(0, 10),
    intent,
  };
}

function okJson(summary: string, structuredContent: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: summary }],
    structuredContent,
  };
}

function errJson(message: string) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
    structuredContent: { error: message },
  };
}

function resolveIngredientsForPrompt(
  explicitIds: string[],
  prompt: string
): Array<{
  id: string;
  name: string;
  slug: string;
  category: IngredientCategory;
  mimeType: string;
  buffer: Buffer;
}> {
  const all = store.listIngredients();
  const chosenIds = new Set<string>(explicitIds.filter(Boolean));

  const mentionRegex = /@([a-zA-Z0-9_\-\u4e00-\u9fa5]+)/g;
  let match: RegExpExecArray | null;
  while ((match = mentionRegex.exec(prompt)) !== null) {
    const slugLower = match[1].toLowerCase();
    const found = all.find(
      (ing) => ing.slug.toLowerCase() === slugLower || ing.name.toLowerCase() === slugLower
    );
    if (found) chosenIds.add(found.id);
  }

  const resolved: Array<{
    id: string;
    name: string;
    slug: string;
    category: IngredientCategory;
    mimeType: string;
    buffer: Buffer;
  }> = [];

  for (const id of chosenIds) {
    const meta = store.getIngredient(id);
    if (!meta) continue;
    try {
      const { buffer, mimeType } = store.readAssetBuffer('ingredient', id);
      resolved.push({
        id: meta.id,
        name: meta.name,
        slug: meta.slug,
        category: meta.category,
        mimeType,
        buffer,
      });
    } catch {
      // skip missing files
    }
  }
  return resolved.slice(0, 8);
}

const STUDIO_TOOLS = [
  {
    name: 'open_flow_studio',
    title: 'Flow Studio',
    description:
      '打开 Flow Studio 中文生图工坊（左侧列表与对话侧边栏原生页面）。支持「Flow 网页项目同步模式（与 flow.google.com 共享同一积分并自动同步项目生成记录）」和「Gemini API 直连模式」。',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '可选：预填到底部提示词输入框的文案。' },
        projectId: { type: 'string', description: '可选：切换到指定项目 ID。' },
        imageId: { type: 'string', description: '可选：直接在精修舞台打开指定图片 ID。' },
        imagePath: { type: 'string', description: '可选：本地图片路径，登记进画廊并聚焦打开。' },
        ingredientPaths: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：本地参考图路径列表，自动加入 Ingredients 并挂载。',
        },
        focusStage: { type: 'boolean', description: '可选：是否立即聚焦打开精修舞台（默认 true）。' },
        openMaskEditor: { type: 'boolean', description: '可选：打开舞台后直接进入画笔蒙版模式。' },
        openBridgeModal: { type: 'boolean', description: '可选：直接打开 Chrome 同步桥配对向导。' },
      },
      additionalProperties: false,
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'global', title: 'Flow Studio' },
          { type: 'aux_pane', title: 'Flow Studio' },
        ],
      },
    },
  },
  {
    name: 'flow_send_prompt_to_web',
    title: 'Send Prompt to Flow Web Project',
    description:
      '将提示词投喂到用户绑定的 flow.google.com 网页项目（通过本地 Chrome 同步扩展自动选择生图模型、填入输入框并触发生成，100% 消耗网页端同一个 Flow Credits，生成后自动同步回 Flow Studio 画廊）。',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '要填入 Flow 网页项目输入框的完整提示词。' },
        model: { type: 'string', description: '可选：目标生图模型 ID 或名称（如 Nano Banana 2 / Nano Banana Pro / Imagen 4）。' },
        flowProjectUrl: {
          type: 'string',
          description: '可选：覆盖当前绑定的 flow.google.com/project/... 链接。',
        },
        aspectRatio: {
          type: 'string',
          enum: ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9', '4:5', '5:4'],
        },
        batchCount: { type: 'integer', minimum: 1, maximum: 4 },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'flow_generate_image',
    title: 'Generate Image via Flow Studio (Gemini API)',
    description:
      '通过 Flow Studio 中配置的 Gemini API / 中转账号直接生成 1–4 张图片并归档。注意：此通道消耗的是 Gemini API 额度而非 flow.google.com 网页积分；如需消耗网页端积分并写入网页项目记录，请改用 flow_send_prompt_to_web。',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '生图提示词（支持 @素材名 引用 Ingredients）。' },
        model: { type: 'string', description: '可选：指定模型 ID。' },
        aspectRatio: {
          type: 'string',
          enum: ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9', '4:5', '5:4'],
        },
        imageSize: { type: 'string', enum: ['1K', '2K', '4K', '8K'] },
        background: { type: 'string', enum: ['auto', 'opaque', 'transparent'] },
        batchCount: { type: 'integer', minimum: 1, maximum: 4 },
        ingredientIds: { type: 'array', items: { type: 'string' } },
        referenceImagePaths: { type: 'array', items: { type: 'string' } },
        projectId: { type: 'string' },
        exportDir: { type: 'string' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'register_flow_image',
    title: 'Sync Image into Flow Studio',
    description:
      '将本地图片文件同步登记到 Flow Studio 画廊（或同时加入 Ingredients 参考素材库），不消耗任何额度。',
    inputSchema: {
      type: 'object',
      properties: {
        localPath: { type: 'string' },
        prompt: { type: 'string' },
        model: { type: 'string' },
        projectId: { type: 'string' },
        alsoAddIngredient: { type: 'boolean' },
        ingredientName: { type: 'string' },
        ingredientCategory: { type: 'string', enum: ['character', 'scene', 'style', 'prop', 'other'] },
      },
      required: ['localPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'flow_download_web_8k',
    title: 'Download Flow Web Images in 8K',
    description: '在用户已登录的 Flow Chrome 标签页中按顺序触发网页图片下载或探测 8K 下载控件。',
    inputSchema: {
      type: 'object',
      properties: {
        items: { type: 'array', items: { type: 'object' } },
        imageIds: { type: 'array', items: { type: 'string' } },
        resolution: { type: 'string', enum: ['1K', '2K', '4K', '8K'], default: '8K' },
        subDir: { type: 'string', default: 'Flow-8K' },
        probeOnly: { type: 'boolean', default: false },
        flowProjectUrl: { type: 'string' },
      },
      additionalProperties: false,
    },
  },

  // ================= App-Only Tools =================
  {
    name: 'app_get_state',
    title: 'Get Flow Studio State',
    description: 'App-only: 读取完整工作台状态、绑定项目与同步桥运行态。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_poll_sync',
    title: 'Poll Sync Revision',
    description: 'App-only: 轻量轮询本地同步桥版本号、Chrome 活体心跳与待投喂队列状态。',
    inputSchema: {
      type: 'object',
      properties: { lastRevision: { type: 'integer' } },
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_get_bridge_config',
    title: 'Get Local Bridge Pairing Config',
    description: 'App-only: 获取本地同步桥完整配置（含配对 Token 与 Chrome 扩展目录，仅限插件 UI 内展示）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_rotate_bridge_token',
    title: 'Rotate Bridge Pairing Token',
    description: 'App-only: 重新生成 256-bit 本地同步桥配对 Token。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_queue_web_prompt',
    title: 'Generate via Bound Flow Web Project',
    description: 'App-only: 通过本地同步桥向已登录的 Flow 网页项目提交完整生图任务（含模型、画幅、张数与参考图），出图后自动回流画廊。',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        flowProjectUrl: { type: 'string' },
        model: { type: 'string' },
        modelLabel: { type: 'string' },
        aspectRatio: { type: 'string' },
        imageSize: { type: 'string' },
        batchCount: { type: 'integer', minimum: 1, maximum: 4 },
        background: { type: 'string' },
        ingredientIds: { type: 'array', items: { type: 'string' } },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_cancel_web_job',
    title: 'Cancel Pending Web Generation Job',
    description: 'App-only: 取消正在等待回流的网页生图任务卡片。',
    inputSchema: {
      type: 'object',
      properties: { jobId: { type: 'string' } },
      required: ['jobId'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_save_account',
    title: 'Save Account Profile',
    description: 'App-only: 新增或更新 Gemini API / 中转账号配置，密钥写入 0600 私有文件。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        label: { type: 'string' },
        protocol: { type: 'string', enum: ['gemini', 'openai-chat', 'openai-images'] },
        authHeaderMode: { type: 'string', enum: ['x-goog-api-key', 'bearer'] },
        baseUrl: { type: 'string' },
        proxyUrl: { type: 'string' },
        defaultModel: { type: 'string' },
        apiKey: { type: 'string' },
        activate: { type: 'boolean' },
      },
      required: ['label', 'protocol'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_switch_account',
    title: 'Switch Account',
    description: 'App-only: 切换当前激活的 API 账号配置。',
    inputSchema: {
      type: 'object',
      properties: { accountId: { type: 'string' } },
      required: ['accountId'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_delete_account',
    title: 'Delete Account',
    description: 'App-only: 删除账号配置及其本地 0600 密钥文件。',
    inputSchema: {
      type: 'object',
      properties: { accountId: { type: 'string' } },
      required: ['accountId'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_test_account',
    title: 'Test Account Connection',
    description: 'App-only: 测试指定账号的连通性、延迟并探测可用模型列表。',
    inputSchema: {
      type: 'object',
      properties: { accountId: { type: 'string' } },
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_fetch_models',
    title: 'Fetch Upstream Models',
    description: 'App-only: 动态拉取当前或指定账号上游可用模型 ID 列表。',
    inputSchema: {
      type: 'object',
      properties: { accountId: { type: 'string' } },
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_create_project',
    title: 'Create Project',
    description: 'App-only: 新建 Flow 项目空间（可选绑定 flow.google.com/project/... 链接）。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        flowProjectUrl: { type: 'string' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_select_project',
    title: 'Select Project',
    description: 'App-only: 切换当前活跃项目。',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' } },
      required: ['projectId'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_rename_project',
    title: 'Rename Project',
    description: 'App-only: 重命名项目。',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' }, name: { type: 'string' } },
      required: ['projectId', 'name'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_delete_project',
    title: 'Delete Project',
    description: 'App-only: 删除项目（资产安全迁入保留项目）。',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' } },
      required: ['projectId'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_generate',
    title: 'Generate Images (Gemini API)',
    description: 'App-only: 通过 Gemini API / 中转执行生图并持久化入库。',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        model: { type: 'string' },
        aspectRatio: { type: 'string' },
        imageSize: { type: 'string' },
        background: { type: 'string' },
        batchCount: { type: 'integer', minimum: 1, maximum: 4 },
        projectId: { type: 'string' },
        ingredientIds: { type: 'array', items: { type: 'string' } },
        accountId: { type: 'string' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_edit_image',
    title: 'Edit / Inpaint / Upscale Image',
    description: 'App-only: 执行多轮对话改图、画笔蒙版局改或高清放大。',
    inputSchema: {
      type: 'object',
      properties: {
        imageId: { type: 'string' },
        mode: { type: 'string', enum: ['edit', 'inpaint', 'upscale'] },
        instruction: { type: 'string' },
        model: { type: 'string' },
        aspectRatio: { type: 'string' },
        imageSize: { type: 'string' },
        background: { type: 'string' },
        maskBase64: { type: 'string' },
        ingredientIds: { type: 'array', items: { type: 'string' } },
        accountId: { type: 'string' },
      },
      required: ['imageId', 'mode'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_get_thumbnails',
    title: 'Load Thumbnails Batch',
    description: 'App-only: 按 ID 批量获取轻量缩略图 data URL。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['image', 'ingredient'] },
        ids: { type: 'array', items: { type: 'string' }, maxItems: 24 },
      },
      required: ['kind', 'ids'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_read_asset_chunk',
    title: 'Read Full-Res Asset Chunk',
    description: 'App-only: 分片读取无损原图 Base64。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['image', 'ingredient'] },
        id: { type: 'string' },
        offset: { type: 'integer', minimum: 0 },
        chunkBytes: { type: 'integer', minimum: 16384, maximum: 460800 },
      },
      required: ['kind', 'id'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_toggle_favorite',
    title: 'Toggle Favorite',
    description: 'App-only: 收藏或取消收藏图片。',
    inputSchema: {
      type: 'object',
      properties: { imageId: { type: 'string' } },
      required: ['imageId'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_delete_image',
    title: 'Delete Image',
    description: 'App-only: 删除图片记录与文件。',
    inputSchema: {
      type: 'object',
      properties: { imageId: { type: 'string' } },
      required: ['imageId'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_move_image_project',
    title: 'Move Image to Project',
    description: 'App-only: 将图片移动到指定项目。',
    inputSchema: {
      type: 'object',
      properties: { imageId: { type: 'string' }, projectId: { type: 'string' } },
      required: ['imageId', 'projectId'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_add_ingredient',
    title: 'Add Ingredient Reference',
    description: 'App-only: 添加参考素材。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        category: { type: 'string', enum: ['character', 'scene', 'style', 'prop', 'other'] },
        projectId: { type: 'string' },
        base64Data: { type: 'string' },
        localPath: { type: 'string' },
        sourceImageId: { type: 'string' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_rename_ingredient',
    title: 'Rename Ingredient',
    description: 'App-only: 修改参考素材名称与分类。',
    inputSchema: {
      type: 'object',
      properties: {
        ingredientId: { type: 'string' },
        name: { type: 'string' },
        category: { type: 'string', enum: ['character', 'scene', 'style', 'prop', 'other'] },
      },
      required: ['ingredientId', 'name'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_delete_ingredient',
    title: 'Delete Ingredient',
    description: 'App-only: 删除参考素材。',
    inputSchema: {
      type: 'object',
      properties: { ingredientId: { type: 'string' } },
      required: ['ingredientId'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_export_image',
    title: 'Export Image to Folder',
    description: 'App-only: 将原图导出到指定本地目录。',
    inputSchema: {
      type: 'object',
      properties: {
        imageId: { type: 'string' },
        targetDir: { type: 'string' },
        fileName: { type: 'string' },
      },
      required: ['imageId', 'targetDir'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_save_preferences',
    title: 'Save Preferences',
    description: 'App-only: 保存工作模式（web-sync/api）、绑定 Flow 项目链接、主题、默认参数与导出目录。',
    inputSchema: {
      type: 'object',
      properties: {
        workMode: { type: 'string', enum: ['web-sync', 'api'] },
        boundFlowProjectUrl: { type: 'string' },
        themeOverride: { type: 'string', enum: ['auto', 'dark', 'light'] },
        defaultModel: { type: 'string' },
        defaultAspectRatio: { type: 'string' },
        defaultImageSize: { type: 'string' },
        defaultBackground: { type: 'string' },
        defaultBatchCount: { type: 'integer', minimum: 1, maximum: 4 },
        defaultExportDir: { type: 'string' },
        autoExportEnabled: { type: 'boolean' },
        autoSyncChatImages: { type: 'boolean' },
        sidebarCollapsed: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
];

const server = new Server(
  { name: 'flow-studio', version: PLUGIN_VERSION },
  { capabilities: { tools: {}, resources: {} } }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Flow Studio',
      description: 'Flow 风格中文 AI 生图与网页同步工坊（单文件 MCP App）',
      mimeType: 'text/html;profile=mcp-app',
      _meta: { ui: { prefersBorder: false } },
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
  if (req.params.uri !== APP_URI) {
    throw new Error(`未知资源: ${req.params.uri}`);
  }
  const html = readAppHtml();
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: 'text/html;profile=mcp-app',
        text: html,
        _meta: { ui: { prefersBorder: false } },
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: STUDIO_TOOLS,
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const name = req.params.name;
  const args = (req.params.arguments ?? {}) as Record<string, unknown>;

  try {
    switch (name) {
      case 'open_flow_studio': {
        const intent: OpenStudioIntent = {};

        if (typeof args.projectId === 'string' && args.projectId.trim()) {
          try {
            store.setActiveProject(args.projectId.trim());
            intent.projectId = args.projectId.trim();
          } catch {
            // keep current active project
          }
        }
        if (typeof args.prompt === 'string' && args.prompt.trim()) {
          intent.prompt = args.prompt.trim();
        }
        if (typeof args.imagePath === 'string' && args.imagePath.trim()) {
          const imported = store.registerLocalImage({
            localPath: args.imagePath.trim(),
            prompt: intent.prompt,
            source: 'chat',
          });
          intent.imageId = imported.id;
          intent.focusStage = args.focusStage !== false;
        } else if (typeof args.imageId === 'string' && args.imageId.trim()) {
          intent.imageId = args.imageId.trim();
          intent.focusStage = args.focusStage !== false;
        }
        if (args.openMaskEditor === true) {
          intent.openMaskEditor = true;
          intent.focusStage = true;
        }
        if (args.openBridgeModal === true) {
          intent.openBridgeModal = true;
        }
        if (Array.isArray(args.ingredientPaths) && args.ingredientPaths.length > 0) {
          const importedIds: string[] = [];
          for (const rawPath of args.ingredientPaths) {
            if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
            try {
              const ing = store.addIngredient({
                name: basename(rawPath.trim()).replace(/\.[^.]+$/, ''),
                localPath: rawPath.trim(),
                category: 'character',
              });
              importedIds.push(ing.id);
            } catch {
              // skip invalid path
            }
          }
          if (importedIds.length > 0) intent.prefillIngredientIds = importedIds;
        }

        // Security: never put bridge token in model-visible tool results!
        const payload = buildBootstrapPayload(
          Object.keys(intent).length > 0 ? intent : undefined,
          false
        );
        const modeLabel =
          payload.preferences.workMode === 'web-sync'
            ? `Flow 网页项目同步模式（绑定项目 ${payload.preferences.boundFlowProjectId || '未设置'}，Chrome 同步桥${payload.bridge.heartbeat.connected ? '在线' : '待连接'}）`
            : 'Gemini API 直连模式';
        const summary = intent.imageId
          ? `已在 Flow Studio 精修舞台打开图片 ${intent.imageId}（画廊共 ${payload.images.length} 张作品）。`
          : `已打开 Flow Studio（当前：${modeLabel}，画廊共 ${payload.images.length} 张作品）。`;

        return okJson(summary, payload as unknown as Record<string, unknown>);
      }

      case 'flow_send_prompt_to_web': {
        const prompt = String(args.prompt ?? '').trim();
        if (!prompt) return errJson('请提供要投喂到 Flow 网页端的 prompt。');
        const requestedModel = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : undefined;
        const matchedPreset = requestedModel
          ? MODEL_PRESETS.find((p) => p.id === requestedModel || p.label.toLowerCase() === requestedModel.toLowerCase())
          : undefined;
        const queued = store.enqueueWebPrompt({
          prompt,
          flowProjectUrl: typeof args.flowProjectUrl === 'string' ? args.flowProjectUrl : undefined,
          model: requestedModel,
          modelLabel: matchedPreset?.label || requestedModel,
          aspectRatio: asAspectRatio(args.aspectRatio, store.getPreferences().defaultAspectRatio),
          batchCount: typeof args.batchCount === 'number' ? args.batchCount : 1,
        });
        bridge.notifyNewPrompt();
        const hb = store.getHeartbeat();
        return okJson(
          hb.connected
            ? `已向 Flow 网页项目提交生图任务（目标项目：${queued.flowProjectUrl}，jobId: ${queued.id}），Chrome 同步桥将自动触发生成并把成片回流至 Flow Studio 画廊。`
            : `已创建生图任务（目标项目：${queued.flowProjectUrl}，jobId: ${queued.id}），但当前未检测到在线的 Flow Chrome 标签页。请在 Chrome 中打开该 Flow 项目页并确认扩展在线。`,
          {
            queued,
            chromeConnected: hb.connected,
            boundFlowProjectUrl: queued.flowProjectUrl,
          }
        );
      }

      case 'flow_generate_image': {
        const prompt = String(args.prompt ?? '').trim();
        if (!prompt) return errJson('请提供生图提示词 prompt。');

        const account = store.getAccountRuntime();
        if (!account || !account.apiKey) {
          return errJson(
            'Flow Studio 尚未配置 Gemini API Key。如需消耗 flow.google.com 网页端积分并同步项目记录，请改用 flow_send_prompt_to_web；如需 API 直连，请先在右上角「API 账号」中配置密钥。'
          );
        }

        const prefs = store.getPreferences();
        const model =
          (typeof args.model === 'string' && args.model.trim()) ||
          account.defaultModel ||
          prefs.defaultModel;
        const aspectRatio = asAspectRatio(args.aspectRatio, prefs.defaultAspectRatio);
        const imageSize = asImageSize(args.imageSize, prefs.defaultImageSize);
        const background = asBackground(args.background, prefs.defaultBackground);
        const batchCount = Math.max(
          1,
          Math.min(4, typeof args.batchCount === 'number' ? Math.round(args.batchCount) : 1)
        );
        const projectId =
          typeof args.projectId === 'string' && args.projectId.trim()
            ? args.projectId.trim()
            : store.getActiveProjectId();

        const ingredientIds: string[] = Array.isArray(args.ingredientIds)
          ? args.ingredientIds.filter((x): x is string => typeof x === 'string')
          : [];

        if (Array.isArray(args.referenceImagePaths)) {
          for (const refPath of args.referenceImagePaths) {
            if (typeof refPath !== 'string' || !refPath.trim()) continue;
            const ing = store.addIngredient({
              name: basename(refPath.trim()).replace(/\.[^.]+$/, ''),
              localPath: refPath.trim(),
              projectId,
              category: 'character',
            });
            ingredientIds.push(ing.id);
          }
        }

        const ingredients = resolveIngredientsForPrompt(ingredientIds, prompt);
        const result = await upstream.generateImages({
          account,
          prompt,
          model,
          aspectRatio,
          imageSize,
          background,
          batchCount,
          ingredients,
        });

        const exportDir = typeof args.exportDir === 'string' && args.exportDir.trim() ? args.exportDir.trim() : '';
        const savedImages = result.images.map((item) => {
          const rec = store.saveGeneratedImage({
            buffer: item.buffer,
            mimeType: item.mimeType,
            prompt,
            revisedText: item.revisedText,
            model: result.modelUsed,
            aspectRatio,
            imageSize,
            background,
            projectId,
            source: 'chat',
            ingredientIds: ingredients.map((i) => i.id),
            ingredientNames: ingredients.map((i) => i.name),
            accountId: account.id,
            accountLabel: account.label,
            warnings: result.warnings,
          });
          if (exportDir) {
            const exported = store.exportImage(rec.id, exportDir);
            rec.exportedPaths = [...(rec.exportedPaths ?? []), exported.exportPath];
          }
          return rec;
        });

        const primary = savedImages[0];
        return okJson(
          `已通过 Gemini API（${result.modelUsed}）生成 ${savedImages.length} 张图片并归档。主图 ID: ${primary.id}，路径: ${primary.filePath}`,
          {
            images: savedImages,
            primaryImageId: primary.id,
            warnings: result.warnings,
            partialErrors: result.errors,
          }
        );
      }

      case 'register_flow_image': {
        const localPath = String(args.localPath ?? '').trim();
        if (!localPath) return errJson('请提供 localPath。');
        const projectId =
          typeof args.projectId === 'string' && args.projectId.trim()
            ? args.projectId.trim()
            : store.getActiveProjectId();

        const record = store.registerLocalImage({
          localPath,
          prompt: typeof args.prompt === 'string' ? args.prompt : undefined,
          model: typeof args.model === 'string' ? args.model : 'chat-sync',
          projectId,
          source: 'chat',
        });

        let ingredient = undefined;
        if (args.alsoAddIngredient === true) {
          const cat =
            typeof args.ingredientCategory === 'string' &&
            VALID_CATEGORIES.has(args.ingredientCategory as IngredientCategory)
              ? (args.ingredientCategory as IngredientCategory)
              : 'character';
          ingredient = store.addIngredient({
            name:
              (typeof args.ingredientName === 'string' && args.ingredientName.trim()) ||
              basename(localPath).replace(/\.[^.]+$/, ''),
            category: cat,
            projectId,
            sourceImageId: record.id,
          });
        }

        return okJson(
          `已同步至 Flow Studio（imageId: ${record.id}${ingredient ? `，同时加入参考素材 @${ingredient.slug}` : ''}）。`,
          { image: record, ingredient }
        );
      }

      case 'flow_download_web_8k': {
        const resolution = asImageSize(args.resolution, '8K');
        const subDir = typeof args.subDir === 'string' && args.subDir.trim() ? args.subDir.trim() : 'Flow-8K';
        const probeOnly = args.probeOnly === true;
        const rawItems = Array.isArray(args.items) ? args.items : [];
        const imageIds = Array.isArray(args.imageIds)
          ? args.imageIds.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())).map((x) => x.trim())
          : [];
        const items = rawItems.length > 0
          ? rawItems.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
          : imageIds.map((imageId) => ({ imageId } as Record<string, unknown>));
        if (items.length === 0) return errJson('请提供 items 或 imageIds。');
        const queued = items.map((item) => store.enqueueWebDownload({
          assetId: typeof item.assetId === 'string' ? item.assetId : undefined,
          imageId: typeof item.imageId === 'string' ? item.imageId : undefined,
          externalId: typeof item.externalId === 'string' ? item.externalId : undefined,
          sourceUrl: typeof item.sourceUrl === 'string' ? item.sourceUrl : undefined,
          flowProjectUrl: typeof args.flowProjectUrl === 'string' ? args.flowProjectUrl : undefined,
          resolution,
          subDir,
          probeOnly,
        }));
        bridge.notifyNewDownload();
        return okJson(`已排队 ${queued.length} 个网页 ${resolution} 下载任务，Chrome 扩展将按顺序处理。`, {
          queued,
          count: queued.length,
          resolution,
          probeOnly,
        });
      }

      // ================= App-Only Handlers =================

      case 'app_get_state': {
        const payload = buildBootstrapPayload(undefined, false);
        return okJson('状态已加载。', payload as unknown as Record<string, unknown>);
      }

      case 'app_poll_sync': {
        const lastRevision = typeof args.lastRevision === 'number' ? args.lastRevision : 0;
        const currentRevision = store.getRevision();
        const changed = currentRevision !== lastRevision;
        const bridgeStatus = getSafeBridgeStatus(false);
        return okJson('已检查同步状态。', {
          changed,
          revision: currentRevision,
          bridge: bridgeStatus,
          queuedPrompts: store.listQueuedPrompts(false).slice(0, 10),
          ...(changed
            ? {
                projects: store.listProjects(),
                activeProjectId: store.getActiveProjectId(),
                images: store.listImages(),
                ingredients: store.listIngredients(),
              }
            : {}),
        });
      }

      case 'app_get_bridge_config': {
        const fullBridge = getSafeBridgeStatus(true);
        return okJson('已读取本地同步桥配对配置。', {
          bridge: fullBridge,
          pairingPayload: JSON.stringify(
            {
              port: fullBridge.port,
              token: fullBridge.token,
              boundFlowProjectUrl: fullBridge.boundFlowProjectUrl,
            },
            null,
            2
          ),
        });
      }

      case 'app_rotate_bridge_token': {
        store.rotateBridgeToken();
        const fullBridge = getSafeBridgeStatus(true);
        return okJson('已重置配对 Token，请重新在 Chrome 扩展中粘贴配置。', {
          bridge: fullBridge,
          pairingPayload: JSON.stringify(
            {
              port: fullBridge.port,
              token: fullBridge.token,
              boundFlowProjectUrl: fullBridge.boundFlowProjectUrl,
            },
            null,
            2
          ),
        });
      }

      case 'app_queue_web_prompt': {
        const prompt = String(args.prompt ?? '').trim();
        if (!prompt) return errJson('请输入提示词。');
        const prefs = store.getPreferences();
        const explicitIds = Array.isArray(args.ingredientIds)
          ? args.ingredientIds.filter((x): x is string => typeof x === 'string')
          : [];
        const resolvedIngs = resolveIngredientsForPrompt(explicitIds, prompt);
        const queued = store.enqueueWebPrompt({
          prompt,
          flowProjectUrl: typeof args.flowProjectUrl === 'string' ? args.flowProjectUrl : undefined,
          model: typeof args.model === 'string' ? args.model : prefs.defaultModel,
          modelLabel: typeof args.modelLabel === 'string' ? args.modelLabel : undefined,
          aspectRatio: asAspectRatio(args.aspectRatio, prefs.defaultAspectRatio),
          imageSize: asImageSize(args.imageSize, prefs.defaultImageSize),
          batchCount:
            typeof args.batchCount === 'number'
              ? Math.max(1, Math.min(4, Math.round(args.batchCount)))
              : prefs.defaultBatchCount,
          background: asBackground(args.background, prefs.defaultBackground),
          ingredientIds: resolvedIngs.map((i) => i.id),
          ingredientNames: resolvedIngs.map((i) => i.name),
        });
        bridge.notifyNewPrompt();
        return okJson('已提交至 Flow 网页端生图队列。', {
          queued,
          queuedPrompts: store.listQueuedPrompts(false).slice(0, 10),
          revision: store.getRevision(),
          bridge: getSafeBridgeStatus(false),
        });
      }

      case 'app_cancel_web_job': {
        const jobId = String(args.jobId ?? '').trim();
        const cancelled = store.cancelWebJob(jobId);
        return okJson(cancelled ? '已取消等待中的任务。' : '未找到该任务。', {
          cancelled,
          queuedPrompts: store.listQueuedPrompts(false).slice(0, 10),
          revision: store.getRevision(),
        });
      }

      case 'app_save_account': {
        const label = String(args.label ?? '').trim();
        const protocol = VALID_PROTOCOLS.has(args.protocol as ProtocolType)
          ? (args.protocol as ProtocolType)
          : 'gemini';
        const authHeaderMode = VALID_AUTH_HEADERS.has(args.authHeaderMode as AuthHeaderMode)
          ? (args.authHeaderMode as AuthHeaderMode)
          : protocol === 'gemini'
            ? 'x-goog-api-key'
            : 'bearer';

        const saved = store.saveAccount({
          id: typeof args.id === 'string' && args.id.trim() ? args.id.trim() : undefined,
          label,
          protocol,
          authHeaderMode,
          baseUrl: typeof args.baseUrl === 'string' ? args.baseUrl : undefined,
          proxyUrl: typeof args.proxyUrl === 'string' ? args.proxyUrl : undefined,
          defaultModel: typeof args.defaultModel === 'string' ? args.defaultModel : undefined,
          apiKey: typeof args.apiKey === 'string' ? args.apiKey : undefined,
          activate: typeof args.activate === 'boolean' ? args.activate : true,
        });

        return okJson(`已保存账号「${saved.label}」（${saved.keyHint}）。`, {
          account: saved,
          accounts: store.listAccounts(),
          activeAccountId: store.getActiveAccountId(),
        });
      }

      case 'app_switch_account': {
        const accountId = String(args.accountId ?? '').trim();
        const active = store.switchAccount(accountId);
        return okJson(`已切换至账号「${active.label}」。`, {
          account: active,
          accounts: store.listAccounts(),
          activeAccountId: store.getActiveAccountId(),
        });
      }

      case 'app_delete_account': {
        const accountId = String(args.accountId ?? '').trim();
        const deleted = store.deleteAccount(accountId);
        return okJson(deleted ? '已删除账号及其本地密钥文件。' : '未找到该账号。', {
          deleted,
          accounts: store.listAccounts(),
          activeAccountId: store.getActiveAccountId(),
        });
      }

      case 'app_test_account': {
        const accountId = typeof args.accountId === 'string' ? args.accountId.trim() : undefined;
        const runtime = store.getAccountRuntime(accountId);
        if (!runtime) return errJson('尚未配置任何账号。');
        const result = await upstream.testConnection(runtime);
        const updated = store.updateAccountTestResult(runtime.id, result);
        return okJson(
          result.ok
            ? `连通性测试成功（${result.latencyMs}ms，发现 ${result.discoveredModels.length} 个模型）。`
            : `连通性测试失败：${result.error}`,
          {
            ok: result.ok,
            latencyMs: result.latencyMs,
            discoveredModels: result.discoveredModels,
            error: result.error,
            account: updated,
            accounts: store.listAccounts(),
          }
        );
      }

      case 'app_fetch_models': {
        const accountId = typeof args.accountId === 'string' ? args.accountId.trim() : undefined;
        const runtime = store.getAccountRuntime(accountId);
        if (!runtime) return errJson('尚未配置任何账号。');
        const models = await upstream.fetchModels(runtime);
        store.updateAccountTestResult(runtime.id, {
          ok: true,
          latencyMs: 0,
          discoveredModels: models,
        });
        return okJson(`获取到 ${models.length} 个可用模型。`, {
          models,
          accounts: store.listAccounts(),
        });
      }

      case 'app_create_project': {
        const project = store.createProject(
          String(args.name ?? ''),
          typeof args.description === 'string' ? args.description : undefined,
          typeof args.flowProjectUrl === 'string' ? args.flowProjectUrl : undefined
        );
        return okJson(`已创建项目「${project.name}」。`, {
          project,
          projects: store.listProjects(),
          activeProjectId: store.getActiveProjectId(),
        });
      }

      case 'app_select_project': {
        const project = store.setActiveProject(String(args.projectId ?? ''));
        return okJson(`已切换到项目「${project.name}」。`, {
          project,
          activeProjectId: store.getActiveProjectId(),
        });
      }

      case 'app_rename_project': {
        const project = store.renameProject(String(args.projectId ?? ''), String(args.name ?? ''));
        return okJson(`项目已重命名为「${project.name}」。`, {
          project,
          projects: store.listProjects(),
        });
      }

      case 'app_delete_project': {
        const deleted = store.deleteProject(String(args.projectId ?? ''));
        return okJson(deleted ? '项目已删除，原有资产已迁入保留项目。' : '未找到该项目。', {
          deleted,
          projects: store.listProjects(),
          activeProjectId: store.getActiveProjectId(),
          images: store.listImages(),
          ingredients: store.listIngredients(),
        });
      }

      case 'app_generate': {
        const prompt = String(args.prompt ?? '').trim();
        if (!prompt) return errJson('请输入生图提示词。');

        const accountId = typeof args.accountId === 'string' ? args.accountId.trim() : undefined;
        const account = store.getAccountRuntime(accountId);
        if (!account || !account.apiKey) {
          return errJson('当前未配置 API Key，请先点击右上角「API 账号」添加 Gemini API Key 或切回「Flow 网页同步」模式。');
        }

        const prefs = store.getPreferences();
        const model =
          (typeof args.model === 'string' && args.model.trim()) ||
          account.defaultModel ||
          prefs.defaultModel;
        const aspectRatio = asAspectRatio(args.aspectRatio, prefs.defaultAspectRatio);
        const imageSize = asImageSize(args.imageSize, prefs.defaultImageSize);
        const background = asBackground(args.background, prefs.defaultBackground);
        const batchCount = Math.max(
          1,
          Math.min(4, typeof args.batchCount === 'number' ? Math.round(args.batchCount) : prefs.defaultBatchCount)
        );
        const projectId =
          typeof args.projectId === 'string' && args.projectId.trim()
            ? args.projectId.trim()
            : store.getActiveProjectId();

        const explicitIds = Array.isArray(args.ingredientIds)
          ? args.ingredientIds.filter((x): x is string => typeof x === 'string')
          : [];
        const ingredients = resolveIngredientsForPrompt(explicitIds, prompt);

        const result = await upstream.generateImages({
          account,
          prompt,
          model,
          aspectRatio,
          imageSize,
          background,
          batchCount,
          ingredients,
        });

        const created = result.images.map((item) =>
          store.saveGeneratedImage({
            buffer: item.buffer,
            mimeType: item.mimeType,
            prompt,
            revisedText: item.revisedText,
            model: result.modelUsed,
            aspectRatio,
            imageSize,
            background,
            projectId,
            source: 'studio',
            ingredientIds: ingredients.map((i) => i.id),
            ingredientNames: ingredients.map((i) => i.name),
            accountId: account.id,
            accountLabel: account.label,
            warnings: result.warnings,
          })
        );

        return okJson(`已生成 ${created.length} 张作品。`, {
          created,
          images: store.listImages(),
          revision: store.getRevision(),
          warnings: result.warnings,
          partialErrors: result.errors,
        });
      }

      case 'app_edit_image': {
        const imageId = String(args.imageId ?? '').trim();
        const mode = (args.mode as 'edit' | 'inpaint' | 'upscale') || 'edit';
        const baseMeta = store.getImage(imageId);
        if (!baseMeta) return errJson(`未找到源图片: ${imageId}`);

        const accountId = typeof args.accountId === 'string' ? args.accountId.trim() : undefined;
        const account = store.getAccountRuntime(accountId);
        if (!account || !account.apiKey) {
          return errJson('多轮改图/蒙版局改/高清放大需要 Gemini API Key，请先点击右上角「API 账号」配置，或到 Flow 网页端内直接编辑。');
        }

        const instruction = String(args.instruction ?? '').trim();
        if (mode !== 'upscale' && !instruction) {
          return errJson(mode === 'inpaint' ? '请输入蒙版局改指令。' : '请输入多轮改图指令。');
        }

        let maskPngBuffer: Buffer | undefined;
        if (mode === 'inpaint') {
          const rawMask = String(args.maskBase64 ?? '').trim();
          if (!rawMask) return errJson('蒙版局改需要先在画布上涂抹选区。');
          maskPngBuffer = decodeBase64Data(rawMask).buffer;
        }

        const baseBinary = store.readAssetBuffer('image', imageId);
        const prefs = store.getPreferences();
        const model =
          (typeof args.model === 'string' && args.model.trim()) ||
          account.defaultModel ||
          prefs.defaultModel;
        const aspectRatio = asAspectRatio(args.aspectRatio, baseMeta.aspectRatio);
        const imageSize = asImageSize(
          args.imageSize,
          mode === 'upscale' ? '4K' : baseMeta.imageSize || prefs.defaultImageSize
        );
        const background = asBackground(args.background, baseMeta.background || 'auto');

        const historyTurns: Array<{
          instruction: string;
          image?: { mimeType: string; buffer: Buffer };
        }> = [];
        if (mode === 'edit') {
          const chain = store.getImageEditChain(imageId).filter((item) => item.id !== imageId);
          for (const step of chain.slice(-2)) {
            try {
              const stepBin = store.readAssetBuffer('image', step.id);
              historyTurns.push({
                instruction: step.editInstruction || step.prompt,
                image: stepBin,
              });
            } catch {
              // ignore
            }
          }
        }

        const explicitIds = Array.isArray(args.ingredientIds)
          ? args.ingredientIds.filter((x): x is string => typeof x === 'string')
          : [];
        const ingredients = resolveIngredientsForPrompt(explicitIds, instruction);

        const result = await upstream.editImage({
          account,
          mode,
          instruction,
          model,
          aspectRatio,
          imageSize,
          background,
          baseImage: baseBinary,
          historyTurns,
          maskPngBuffer,
          ingredients,
        });

        const created = result.images.map((item) =>
          store.saveGeneratedImage({
            buffer: item.buffer,
            mimeType: item.mimeType,
            prompt: baseMeta.prompt,
            editInstruction:
              mode === 'upscale' ? `高清放大至 ${imageSize}${instruction ? `：${instruction}` : ''}` : instruction,
            revisedText: item.revisedText,
            model: result.modelUsed,
            aspectRatio,
            imageSize,
            background,
            projectId: baseMeta.projectId,
            source: mode,
            parentImageId: baseMeta.id,
            ingredientIds: ingredients.map((i) => i.id),
            ingredientNames: ingredients.map((i) => i.name),
            hadMask: mode === 'inpaint',
            accountId: account.id,
            accountLabel: account.label,
            warnings: result.warnings,
          })
        );

        return okJson(`已完成${mode === 'inpaint' ? '蒙版局改' : mode === 'upscale' ? '高清放大' : '多轮改图'}。`, {
          created,
          primaryImage: created[0],
          images: store.listImages(),
          revision: store.getRevision(),
          warnings: result.warnings,
        });
      }

      case 'app_get_thumbnails': {
        const kind = args.kind === 'ingredient' ? 'ingredient' : 'image';
        const ids = Array.isArray(args.ids)
          ? args.ids.filter((x): x is string => typeof x === 'string').slice(0, 24)
          : [];
        const thumbnails: Record<string, string> = {};
        const deferred: string[] = [];
        let totalChars = 0;
        const CHAR_BUDGET = 620_000;

        for (const id of ids) {
          const dataUrl = store.readThumbnailDataUrl(kind, id);
          if (!dataUrl) continue;
          if (totalChars > 0 && totalChars + dataUrl.length > CHAR_BUDGET) {
            deferred.push(id);
            continue;
          }
          thumbnails[id] = dataUrl;
          totalChars += dataUrl.length;
        }
        return okJson(`已加载 ${Object.keys(thumbnails).length} 张缩略图。`, {
          kind,
          thumbnails,
          deferred,
        });
      }

      case 'app_read_asset_chunk': {
        const kind = args.kind === 'ingredient' ? 'ingredient' : 'image';
        const id = String(args.id ?? '').trim();
        const offset = typeof args.offset === 'number' ? args.offset : 0;
        const chunkBytes = typeof args.chunkBytes === 'number' ? args.chunkBytes : 384 * 1024;
        const chunk = store.readAssetChunk(kind, id, offset, chunkBytes);
        return okJson(`已读取 ${chunk.bytesRead} 字节。`, chunk);
      }

      case 'app_toggle_favorite': {
        const img = store.toggleFavorite(String(args.imageId ?? ''));
        return okJson(img.favorite ? '已收藏。' : '已取消收藏。', {
          image: img,
          images: store.listImages(),
          revision: store.getRevision(),
        });
      }

      case 'app_delete_image': {
        const deleted = store.deleteImage(String(args.imageId ?? ''));
        return okJson(deleted ? '已删除作品。' : '未找到该作品。', {
          deleted,
          images: store.listImages(),
          revision: store.getRevision(),
        });
      }

      case 'app_move_image_project': {
        const image = store.moveImageProject(String(args.imageId ?? ''), String(args.projectId ?? ''));
        return okJson('已移动至目标项目。', {
          image,
          images: store.listImages(),
          revision: store.getRevision(),
        });
      }

      case 'app_add_ingredient': {
        const cat =
          typeof args.category === 'string' && VALID_CATEGORIES.has(args.category as IngredientCategory)
            ? (args.category as IngredientCategory)
            : 'character';
        const ingredient = store.addIngredient({
          name: String(args.name ?? ''),
          category: cat,
          projectId: typeof args.projectId === 'string' ? args.projectId : undefined,
          base64Data: typeof args.base64Data === 'string' ? args.base64Data : undefined,
          localPath: typeof args.localPath === 'string' ? args.localPath : undefined,
          sourceImageId: typeof args.sourceImageId === 'string' ? args.sourceImageId : undefined,
        });
        return okJson(`已添加参考素材 @${ingredient.slug}。`, {
          ingredient,
          ingredients: store.listIngredients(),
          revision: store.getRevision(),
        });
      }

      case 'app_rename_ingredient': {
        const cat =
          typeof args.category === 'string' && VALID_CATEGORIES.has(args.category as IngredientCategory)
            ? (args.category as IngredientCategory)
            : undefined;
        const ingredient = store.renameIngredient(
          String(args.ingredientId ?? ''),
          String(args.name ?? ''),
          cat
        );
        return okJson(`素材已更新为 @${ingredient.slug}。`, {
          ingredient,
          ingredients: store.listIngredients(),
          revision: store.getRevision(),
        });
      }

      case 'app_delete_ingredient': {
        const deleted = store.deleteIngredient(String(args.ingredientId ?? ''));
        return okJson(deleted ? '已删除参考素材。' : '未找到该素材。', {
          deleted,
          ingredients: store.listIngredients(),
          revision: store.getRevision(),
        });
      }

      case 'app_export_image': {
        const imageId = String(args.imageId ?? '').trim();
        const targetDir = String(args.targetDir ?? '').trim();
        if (!targetDir) return errJson('请提供导出目标目录路径。');
        const exported = store.exportImage(
          imageId,
          targetDir,
          typeof args.fileName === 'string' ? args.fileName : undefined
        );
        return okJson(`原图已导出至 ${exported.exportPath}。`, {
          ...exported,
          images: store.listImages(),
          revision: store.getRevision(),
        });
      }

      case 'app_save_preferences': {
        const patch: Partial<StudioPreferences> = {};
        if (typeof args.workMode === 'string' && ['web-sync', 'api'].includes(args.workMode)) {
          patch.workMode = args.workMode as StudioWorkMode;
        }
        if (typeof args.boundFlowProjectUrl === 'string' && args.boundFlowProjectUrl.trim()) {
          patch.boundFlowProjectUrl = args.boundFlowProjectUrl.trim();
        }
        if (typeof args.themeOverride === 'string' && ['auto', 'dark', 'light'].includes(args.themeOverride)) {
          patch.themeOverride = args.themeOverride as ThemeOverride;
        }
        if (typeof args.defaultModel === 'string' && args.defaultModel.trim()) {
          patch.defaultModel = args.defaultModel.trim();
        }
        if (typeof args.defaultAspectRatio === 'string' && VALID_ASPECT_RATIOS.has(args.defaultAspectRatio as AspectRatio)) {
          patch.defaultAspectRatio = args.defaultAspectRatio as AspectRatio;
        }
        if (typeof args.defaultImageSize === 'string' && VALID_IMAGE_SIZES.has(args.defaultImageSize as ImageSize)) {
          patch.defaultImageSize = args.defaultImageSize as ImageSize;
        }
        if (typeof args.defaultBackground === 'string' && VALID_BACKGROUNDS.has(args.defaultBackground as BackgroundMode)) {
          patch.defaultBackground = args.defaultBackground as BackgroundMode;
        }
        if (typeof args.defaultBatchCount === 'number') {
          patch.defaultBatchCount = Math.max(1, Math.min(4, Math.round(args.defaultBatchCount)));
        }
        if (typeof args.defaultExportDir === 'string') {
          patch.defaultExportDir = args.defaultExportDir.trim();
        }
        if (typeof args.autoExportEnabled === 'boolean') {
          patch.autoExportEnabled = args.autoExportEnabled;
        }
        if (typeof args.autoSyncChatImages === 'boolean') {
          patch.autoSyncChatImages = args.autoSyncChatImages;
        }
        if (typeof args.sidebarCollapsed === 'boolean') {
          patch.sidebarCollapsed = args.sidebarCollapsed;
        }
        const preferences = store.updatePreferences(patch);
        return okJson('设置已保存。', {
          preferences,
          projects: store.listProjects(),
          activeProjectId: store.getActiveProjectId(),
          bridge: getSafeBridgeStatus(false),
        });
      }

      default:
        return errJson(`未知工具: ${name}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return errJson(msg);
  }
});

async function shutdown() {
  await bridge.stop();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
process.stdin.on('close', () => {
  void bridge.stop();
});

await bridge.start();
const transport = new StdioServerTransport();
await server.connect(transport);
