import { ProxyAgent, type Dispatcher } from 'undici';
import { decodeBase64Data, detectImageMime } from './store.js';
import type {
  AccountRuntime,
  AspectRatio,
  BackgroundMode,
  GeneratedBinaryImage,
  ImageSize,
  IngredientCategory,
  ModelPreset,
  UpstreamEditParams,
  UpstreamGenerateParams,
  UpstreamGenerateResult,
} from './types.js';

export const MODEL_PRESETS: ModelPreset[] = [
  {
    id: 'gemini-3.1-flash-image-preview',
    label: 'Nano Banana 2',
    badge: '推荐',
    description: '极速高画质原生生图与改图，支持多参考图与全画幅',
    protocols: ['gemini', 'openai-chat'],
  },
  {
    id: 'gemini-3-pro-image-preview',
    label: 'Nano Banana Pro',
    badge: '旗舰',
    description: '复杂构图、精准排版与高一致性角色精修',
    protocols: ['gemini', 'openai-chat'],
  },
  {
    id: 'gemini-nano-banana-3',
    label: 'Nano Banana 3',
    badge: '新代',
    description: '支持原生透明底、硬蒙版局改与高倍高清放大',
    protocols: ['gemini', 'openai-chat'],
  },
  {
    id: 'gemini-2.5-flash-image',
    label: 'Nano Banana',
    badge: '稳定',
    description: '通用高性价比 Gemini 原生生图与多轮编辑',
    protocols: ['gemini', 'openai-chat'],
  },
  {
    id: 'imagen-4',
    label: 'Imagen 4',
    badge: 'Flow 经典',
    description: 'Google Flow 网页端经典摄影与写实出图模型',
    protocols: ['gemini'],
  },
  {
    id: 'gpt-image-1',
    label: 'GPT Image 1',
    badge: 'OpenAI 兼容',
    description: '适用于 OpenAI Images 兼容中转站',
    protocols: ['openai-images'],
  },
];

const CATEGORY_ZH: Record<IngredientCategory, string> = {
  character: '角色主体',
  scene: '场景环境',
  style: '画风材质',
  prop: '道具元素',
  other: '参考元素',
};

const proxyAgentCache = new Map<string, ProxyAgent>();

function resolveDispatcher(proxyUrl?: string): Dispatcher | undefined {
  const effective =
    proxyUrl?.trim() ||
    process.env.HTTPS_PROXY?.trim() ||
    process.env.https_proxy?.trim() ||
    process.env.HTTP_PROXY?.trim() ||
    process.env.http_proxy?.trim();
  if (!effective) return undefined;
  let agent = proxyAgentCache.get(effective);
  if (!agent) {
    agent = new ProxyAgent(effective);
    proxyAgentCache.set(effective, agent);
  }
  return agent;
}

async function fetchWithProxy(
  url: string,
  init: RequestInit,
  proxyUrl?: string,
  timeoutMs = 150_000
): Promise<Response> {
  const dispatcher = resolveDispatcher(proxyUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const reqInit: RequestInit & { dispatcher?: Dispatcher } = {
      ...init,
      signal: controller.signal,
    };
    if (dispatcher) {
      reqInit.dispatcher = dispatcher;
    }
    return await fetch(url, reqInit);
  } finally {
    clearTimeout(timer);
  }
}

function normalizeGeminiRoot(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  return clean.replace(/\/v1beta$/i, '').replace(/\/v1$/i, '');
}

function normalizeOpenAiRoot(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (/\/v1$/i.test(clean)) return clean;
  return `${clean}/v1`;
}

function buildGeminiHeaders(account: AccountRuntime): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (account.authHeaderMode === 'bearer') {
    headers.Authorization = `Bearer ${account.apiKey}`;
  } else {
    headers['x-goog-api-key'] = account.apiKey;
  }
  return headers;
}

function buildOpenAiHeaders(account: AccountRuntime, json = true): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${account.apiKey}`,
  };
  if (json) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

function stripKeyFromError(text: string, apiKey: string): string {
  if (!apiKey) return text;
  return text.split(apiKey).join('***');
}

function parseErrorMessage(raw: string, status: number, apiKey: string): string {
  let message = raw.trim();
  try {
    const parsed = JSON.parse(raw) as {
      error?: { message?: string; status?: string; code?: number };
      message?: string;
    };
    if (parsed.error?.message) {
      message = parsed.error.message;
    } else if (parsed.message) {
      message = parsed.message;
    }
  } catch {
    // keep raw text
  }
  const safe = stripKeyFromError(message, apiKey).slice(0, 420);
  return `HTTP ${status}: ${safe || '上游请求失败'}`;
}

function mapAspectAndSizeToOpenAiPixels(aspectRatio: AspectRatio, imageSize: ImageSize): string {
  const scale = imageSize === '4K' ? 2 : imageSize === '2K' ? 1.5 : 1;
  switch (aspectRatio) {
    case '16:9':
    case '21:9':
    case '3:2':
    case '4:3':
    case '5:4':
      return scale >= 1.5 ? '1536x1024' : '1536x1024';
    case '9:16':
    case '2:3':
    case '3:4':
    case '4:5':
      return '1024x1536';
    default:
      return '1024x1024';
  }
}

interface GeminiPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
  inline_data?: { mime_type: string; data: string };
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: GeminiPart[];
    };
    finishReason?: string;
  }>;
  promptFeedback?: {
    blockReason?: string;
  };
}

function extractGeminiImages(data: GeminiResponse): GeneratedBinaryImage[] {
  const out: GeneratedBinaryImage[] = [];
  const textSnippets: string[] = [];

  for (const cand of data.candidates ?? []) {
    const parts = cand.content?.parts ?? [];
    for (const part of parts) {
      if (typeof part.text === 'string' && part.text.trim()) {
        textSnippets.push(part.text.trim());
      }
      const inline = part.inlineData ?? part.inline_data;
      if (inline && typeof inline.data === 'string' && inline.data.length > 0) {
        const buf = Buffer.from(inline.data, 'base64');
        const declaredMime =
          'mimeType' in inline
            ? inline.mimeType
            : 'mime_type' in inline
              ? inline.mime_type
              : 'image/png';
        out.push({
          buffer: buf,
          mimeType: detectImageMime(buf, declaredMime || 'image/png'),
        });
      }
    }
  }

  const combinedText = textSnippets.join('\n').trim() || undefined;
  if (combinedText && out.length > 0) {
    out[0].revisedText = combinedText;
  }

  if (out.length === 0) {
    const reason =
      data.promptFeedback?.blockReason ||
      data.candidates?.[0]?.finishReason ||
      combinedText ||
      '模型未返回图片内容，请检查模型是否支持图像输出或调整提示词。';
    throw new Error(reason);
  }

  return out;
}

async function callGeminiOnce(
  account: AccountRuntime,
  model: string,
  contents: Array<{ role: string; parts: GeminiPart[] }>,
  imageConfig: Record<string, unknown>,
  warnings: string[]
): Promise<GeneratedBinaryImage[]> {
  const root = normalizeGeminiRoot(account.baseUrl);
  const cleanModel = model.replace(/^models\//, '').trim();
  const url = `${root}/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;
  const headers = buildGeminiHeaders(account);

  const attempt = async (cfg: Record<string, unknown>): Promise<Response> => {
    const generationConfig: Record<string, unknown> = {
      responseModalities: ['IMAGE', 'TEXT'],
    };
    if (Object.keys(cfg).length > 0) {
      generationConfig.imageConfig = cfg;
    }
    return fetchWithProxy(
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          contents,
          generationConfig,
        }),
      },
      account.proxyUrl
    );
  };

  let res = await attempt(imageConfig);

  // Graceful fallback if an upstream model or relay rejects newer optional imageConfig fields
  if (res.status === 400 && Object.keys(imageConfig).length > 0) {
    const errBody = await res.text();
    const looksLikeSchemaError =
      /unknown name|invalid.*imageConfig|background|task|imageSize|aspectRatio|cannot find field/i.test(errBody);

    if (looksLikeSchemaError) {
      const reduced: Record<string, unknown> = {};
      if (imageConfig.aspectRatio && !/aspectRatio/i.test(errBody)) {
        reduced.aspectRatio = imageConfig.aspectRatio;
      }
      if (imageConfig.imageSize && !/imageSize/i.test(errBody)) {
        reduced.imageSize = imageConfig.imageSize;
      }
      warnings.push('当前模型或中转站不支持部分扩展 imageConfig 参数，已自动降级为兼容参数重试。');
      res = await attempt(reduced);
      if (res.status === 400) {
        const errBody2 = await res.text();
        if (/imageConfig|unknown name|cannot find field/i.test(errBody2)) {
          warnings.push('已回退为基础 responseModalities 生图模式。');
          res = await attempt({});
        } else {
          throw new Error(parseErrorMessage(errBody2, 400, account.apiKey));
        }
      }
    } else {
      throw new Error(parseErrorMessage(errBody, 400, account.apiKey));
    }
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(parseErrorMessage(errText, res.status, account.apiKey));
  }

  const json = (await res.json()) as GeminiResponse;
  return extractGeminiImages(json);
}

async function downloadImageUrl(url: string, account: AccountRuntime): Promise<GeneratedBinaryImage> {
  const res = await fetchWithProxy(url, { method: 'GET' }, account.proxyUrl, 60_000);
  if (!res.ok) {
    throw new Error(`拉取中转返回图片失败 (HTTP ${res.status})`);
  }
  const ab = await res.arrayBuffer();
  const buf = Buffer.from(ab);
  return {
    buffer: buf,
    mimeType: detectImageMime(buf, res.headers.get('content-type') || 'image/png'),
  };
}

async function callOpenAiChatOnce(
  account: AccountRuntime,
  model: string,
  messages: Array<{ role: string; content: unknown }>,
  aspectRatio: AspectRatio,
  imageSize: ImageSize
): Promise<GeneratedBinaryImage[]> {
  const root = normalizeOpenAiRoot(account.baseUrl);
  const url = `${root}/chat/completions`;
  const res = await fetchWithProxy(
    url,
    {
      method: 'POST',
      headers: buildOpenAiHeaders(account, true),
      body: JSON.stringify({
        model,
        messages,
        modalities: ['image', 'text'],
        image_config: {
          aspect_ratio: aspectRatio,
          image_size: imageSize,
        },
      }),
    },
    account.proxyUrl
  );

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(parseErrorMessage(errText, res.status, account.apiKey));
  }

  const data = (await res.json()) as {
    choices?: Array<{
      message?: {
        content?: unknown;
        images?: Array<{ image_url?: { url?: string }; url?: string; b64_json?: string }>;
      };
    }>;
  };

  const out: GeneratedBinaryImage[] = [];
  const texts: string[] = [];

  for (const choice of data.choices ?? []) {
    const msg = choice.message;
    if (!msg) continue;

    // OpenRouter / Gemini-over-OpenAI style message.images
    if (Array.isArray(msg.images)) {
      for (const item of msg.images) {
        const rawUrl = item.image_url?.url || item.url;
        if (item.b64_json) {
          const decoded = decodeBase64Data(item.b64_json);
          out.push(decoded);
        } else if (rawUrl?.startsWith('data:')) {
          out.push(decodeBase64Data(rawUrl));
        } else if (rawUrl && /^https?:\/\//i.test(rawUrl)) {
          out.push(await downloadImageUrl(rawUrl, account));
        }
      }
    }

    if (Array.isArray(msg.content)) {
      for (const part of msg.content as Array<{ type?: string; text?: string; image_url?: { url?: string } }>) {
        if (part.type === 'text' && part.text) {
          texts.push(part.text);
        } else if (part.image_url?.url) {
          const u = part.image_url.url;
          if (u.startsWith('data:')) out.push(decodeBase64Data(u));
          else if (/^https?:\/\//i.test(u)) out.push(await downloadImageUrl(u, account));
        }
      }
    } else if (typeof msg.content === 'string') {
      const contentStr = msg.content;
      const dataUrlRegex = /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+/g;
      const dataMatches = contentStr.match(dataUrlRegex);
      if (dataMatches) {
        for (const m of dataMatches) {
          out.push(decodeBase64Data(m.replace(/\s+/g, '')));
        }
      }
      const mdUrlRegex = /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g;
      let match: RegExpExecArray | null;
      while ((match = mdUrlRegex.exec(contentStr)) !== null) {
        out.push(await downloadImageUrl(match[1], account));
      }
      if (!dataMatches) {
        texts.push(contentStr.trim());
      }
    }
  }

  if (out.length === 0) {
    throw new Error(texts.join('\n') || 'OpenAI 兼容接口未返回图像内容，请确认中转站模型支持生图。');
  }
  if (texts.length > 0) {
    out[0].revisedText = texts.join('\n').slice(0, 600);
  }
  return out;
}

async function callOpenAiImagesOnce(
  account: AccountRuntime,
  model: string,
  prompt: string,
  aspectRatio: AspectRatio,
  imageSize: ImageSize,
  background: BackgroundMode,
  n: number,
  baseImage?: { mimeType: string; buffer: Buffer },
  maskPngBuffer?: Buffer
): Promise<GeneratedBinaryImage[]> {
  const root = normalizeOpenAiRoot(account.baseUrl);
  const size = mapAspectAndSizeToOpenAiPixels(aspectRatio, imageSize);

  let res: Response;
  if (baseImage) {
    const form = new FormData();
    form.set('model', model);
    form.set('prompt', prompt);
    form.set('n', String(Math.max(1, Math.min(4, n))));
    form.set('size', size);
    form.set(
      'image',
      new Blob([new Uint8Array(baseImage.buffer)], { type: baseImage.mimeType }),
      'image.png'
    );
    if (maskPngBuffer) {
      form.set(
        'mask',
        new Blob([new Uint8Array(maskPngBuffer)], { type: 'image/png' }),
        'mask.png'
      );
    }
    res = await fetchWithProxy(
      `${root}/images/edits`,
      {
        method: 'POST',
        headers: buildOpenAiHeaders(account, false),
        body: form,
      },
      account.proxyUrl
    );
  } else {
    const payload: Record<string, unknown> = {
      model,
      prompt,
      n: Math.max(1, Math.min(4, n)),
      size,
      response_format: 'b64_json',
    };
    if (background !== 'auto') {
      payload.background = background;
    }
    res = await fetchWithProxy(
      `${root}/images/generations`,
      {
        method: 'POST',
        headers: buildOpenAiHeaders(account, true),
        body: JSON.stringify(payload),
      },
      account.proxyUrl
    );
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(parseErrorMessage(errText, res.status, account.apiKey));
  }

  const json = (await res.json()) as {
    data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>;
  };

  const out: GeneratedBinaryImage[] = [];
  for (const item of json.data ?? []) {
    if (item.b64_json) {
      const decoded = decodeBase64Data(item.b64_json);
      out.push({
        ...decoded,
        revisedText: item.revised_prompt,
      });
    } else if (item.url) {
      const downloaded = await downloadImageUrl(item.url, account);
      downloaded.revisedText = item.revised_prompt;
      out.push(downloaded);
    }
  }
  if (out.length === 0) {
    throw new Error('OpenAI Images 接口未返回图片数据。');
  }
  return out;
}

export class FlowUpstreamClient {
  async testConnection(account: AccountRuntime): Promise<{
    ok: boolean;
    latencyMs: number;
    discoveredModels: string[];
    error?: string;
  }> {
    const started = Date.now();
    try {
      if (!account.apiKey) {
        throw new Error('当前账号尚未配置 API Key');
      }
      const models = await this.fetchModels(account);
      return {
        ok: true,
        latencyMs: Date.now() - started,
        discoveredModels: models,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        discoveredModels: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async fetchModels(account: AccountRuntime): Promise<string[]> {
    if (!account.apiKey) {
      throw new Error('请先为账号配置 API Key');
    }

    if (account.protocol === 'gemini') {
      const root = normalizeGeminiRoot(account.baseUrl);
      const url = `${root}/v1beta/models?pageSize=200`;
      const res = await fetchWithProxy(
        url,
        {
          method: 'GET',
          headers: buildGeminiHeaders(account),
        },
        account.proxyUrl,
        25_000
      );
      if (!res.ok) {
        throw new Error(parseErrorMessage(await res.text(), res.status, account.apiKey));
      }
      const data = (await res.json()) as {
        models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
      };
      const allIds = (data.models ?? [])
        .map((m) => (m.name ?? '').replace(/^models\//, '').trim())
        .filter(Boolean);

      // Prioritize image / banana / imagen models at the top
      const imagePriority = allIds.filter((id) => /image|banana|imagen/i.test(id));
      const others = allIds.filter((id) => !/image|banana|imagen/i.test(id) && /gemini/i.test(id));
      return [...new Set([...imagePriority, ...others])];
    }

    const root = normalizeOpenAiRoot(account.baseUrl);
    const res = await fetchWithProxy(
      `${root}/models`,
      {
        method: 'GET',
        headers: buildOpenAiHeaders(account, false),
      },
      account.proxyUrl,
      25_000
    );
    if (!res.ok) {
      throw new Error(parseErrorMessage(await res.text(), res.status, account.apiKey));
    }
    const data = (await res.json()) as { data?: Array<{ id?: string }> };
    const ids = (data.data ?? []).map((m) => (m.id ?? '').trim()).filter(Boolean);
    const imageFirst = ids.filter((id) => /image|banana|imagen|flux|dall/i.test(id));
    const rest = ids.filter((id) => !imageFirst.includes(id));
    return [...new Set([...imageFirst, ...rest])].slice(0, 120);
  }

  async generateImages(params: UpstreamGenerateParams): Promise<UpstreamGenerateResult> {
    const { account, prompt, model, aspectRatio, imageSize, background, ingredients = [] } = params;
    const batchCount = Math.max(1, Math.min(4, Math.round(params.batchCount || 1)));
    const warnings: string[] = [];
    const errors: string[] = [];

    if (!account.apiKey) {
      throw new Error(`账号「${account.label}」未配置 API Key，请先在右上角账号管理中填写。`);
    }

    if (account.protocol === 'openai-images') {
      if (ingredients.length > 0) {
        warnings.push('OpenAI Images 兼容模式不支持多图 Ingredients 参考，将优先按提示词或首张参考图生成。');
      }
      const images = await callOpenAiImagesOnce(
        account,
        model,
        prompt,
        aspectRatio,
        imageSize,
        background,
        batchCount,
        ingredients[0] ? { mimeType: ingredients[0].mimeType, buffer: ingredients[0].buffer } : undefined
      );
      return { images, warnings, errors, modelUsed: model };
    }

    if (account.protocol === 'openai-chat') {
      const contentParts: Array<Record<string, unknown>> = [];
      for (const ing of ingredients) {
        contentParts.push({
          type: 'text',
          text: `参考素材 @${ing.slug}（${ing.name}，类别：${CATEGORY_ZH[ing.category]}）：`,
        });
        contentParts.push({
          type: 'image_url',
          image_url: {
            url: `data:${ing.mimeType};base64,${ing.buffer.toString('base64')}`,
          },
        });
      }
      const bgHint =
        background === 'transparent'
          ? '\n要求：输出透明背景 PNG（无背景底色）。'
          : background === 'opaque'
            ? '\n要求：使用完整不透明背景。'
            : '';
      contentParts.push({
        type: 'text',
        text: `请生成一张高质量图片（比例 ${aspectRatio}，画质档位 ${imageSize}）。${bgHint}\n提示词：${prompt}`,
      });

      const tasks = Array.from({ length: batchCount }, () =>
        callOpenAiChatOnce(account, model, [{ role: 'user', content: contentParts }], aspectRatio, imageSize)
      );
      const settled = await Promise.allSettled(tasks);
      const images: GeneratedBinaryImage[] = [];
      for (const item of settled) {
        if (item.status === 'fulfilled') images.push(...item.value);
        else errors.push(item.reason instanceof Error ? item.reason.message : String(item.reason));
      }
      if (images.length === 0) {
        throw new Error(errors[0] || '生图失败');
      }
      return { images, warnings, errors, modelUsed: model };
    }

    // Gemini native protocol
    const parts: GeminiPart[] = [];
    for (const ing of ingredients) {
      parts.push({
        text: `[参考素材 @${ing.slug} · ${ing.name}（${CATEGORY_ZH[ing.category]}）：请在生成中保持该参考元素的核心特征]`,
      });
      parts.push({
        inlineData: {
          mimeType: ing.mimeType,
          data: ing.buffer.toString('base64'),
        },
      });
    }

    let finalPrompt = prompt.trim();
    if (background === 'transparent') {
      finalPrompt = `${finalPrompt}\n[Requirement: generate on a clean transparent alpha background with no backdrop]`;
    }
    parts.push({ text: finalPrompt });

    const imageConfig: Record<string, unknown> = {
      aspectRatio,
      imageSize,
    };
    if (background !== 'auto') {
      imageConfig.background = background;
    }

    const tasks = Array.from({ length: batchCount }, () =>
      callGeminiOnce(account, model, [{ role: 'user', parts }], imageConfig, warnings)
    );
    const settled = await Promise.allSettled(tasks);
    const images: GeneratedBinaryImage[] = [];
    for (const item of settled) {
      if (item.status === 'fulfilled') images.push(...item.value);
      else errors.push(item.reason instanceof Error ? item.reason.message : String(item.reason));
    }
    if (images.length === 0) {
      throw new Error(errors[0] || '生图失败');
    }
    return {
      images,
      warnings: [...new Set(warnings)],
      errors,
      modelUsed: model,
    };
  }

  async editImage(params: UpstreamEditParams): Promise<UpstreamGenerateResult> {
    const {
      account,
      mode,
      instruction,
      model,
      aspectRatio,
      imageSize,
      background,
      baseImage,
      historyTurns = [],
      maskPngBuffer,
      ingredients = [],
    } = params;
    const warnings: string[] = [];

    if (!account.apiKey) {
      throw new Error(`账号「${account.label}」未配置 API Key，请先在右上角账号管理中填写。`);
    }

    const effectiveInstruction =
      mode === 'upscale'
        ? instruction.trim() ||
          `Upscale and enhance this exact image to crisp ${imageSize} resolution. Strictly preserve composition, subject identity, lighting, colors, and framing while sharpening fine textures and removing compression artifacts.`
        : instruction.trim();

    if (account.protocol === 'openai-images') {
      const images = await callOpenAiImagesOnce(
        account,
        model,
        effectiveInstruction,
        aspectRatio,
        imageSize,
        background,
        1,
        baseImage,
        mode === 'inpaint' ? maskPngBuffer : undefined
      );
      return { images, warnings, errors: [], modelUsed: model };
    }

    if (account.protocol === 'openai-chat') {
      const contentParts: Array<Record<string, unknown>> = [
        { type: 'text', text: '原始待编辑图像：' },
        {
          type: 'image_url',
          image_url: { url: `data:${baseImage.mimeType};base64,${baseImage.buffer.toString('base64')}` },
        },
      ];
      if (mode === 'inpaint' && maskPngBuffer) {
        contentParts.push({
          type: 'text',
          text: '二值编辑蒙版（白色区域为唯一允许修改的区域，黑色区域必须严格保持原像素不变）：',
        });
        contentParts.push({
          type: 'image_url',
          image_url: { url: `data:image/png;base64,${maskPngBuffer.toString('base64')}` },
        });
      }
      for (const ing of ingredients) {
        contentParts.push({
          type: 'text',
          text: `附加参考素材 @${ing.slug}（${ing.name}）：`,
        });
        contentParts.push({
          type: 'image_url',
          image_url: { url: `data:${ing.mimeType};base64,${ing.buffer.toString('base64')}` },
        });
      }
      contentParts.push({ type: 'text', text: `编辑指令：${effectiveInstruction}` });
      const images = await callOpenAiChatOnce(
        account,
        model,
        [{ role: 'user', content: contentParts }],
        aspectRatio,
        imageSize
      );
      return { images, warnings, errors: [], modelUsed: model };
    }

    // Gemini native multi-turn / inpaint / upscale
    const contents: Array<{ role: string; parts: GeminiPart[] }> = [];

    // Include up to 2 recent history turns for multi-turn coherence when doing conversational edit
    if (mode === 'edit' && historyTurns.length > 0) {
      const recent = historyTurns.slice(-2);
      for (const turn of recent) {
        contents.push({
          role: 'user',
          parts: [{ text: turn.instruction }],
        });
        if (turn.image) {
          contents.push({
            role: 'model',
            parts: [
              {
                inlineData: {
                  mimeType: turn.image.mimeType,
                  data: turn.image.buffer.toString('base64'),
                },
              },
            ],
          });
        }
      }
    }

    const editParts: GeminiPart[] = [
      { text: '[BASE_IMAGE: 当前待修改的基础图像]' },
      {
        inlineData: {
          mimeType: baseImage.mimeType,
          data: baseImage.buffer.toString('base64'),
        },
      },
    ];

    if (mode === 'inpaint' && maskPngBuffer) {
      editParts.push({
        text: '[MASK: 二值蒙版图。白色区域代表必须修改的目标区域，黑色区域必须严格保留原始图像的像素、主体与背景不变]',
      });
      editParts.push({
        inlineData: {
          mimeType: 'image/png',
          data: maskPngBuffer.toString('base64'),
        },
      });
    }

    for (const ing of ingredients) {
      editParts.push({
        text: `[参考素材 @${ing.slug} · ${ing.name}（${CATEGORY_ZH[ing.category]}）]`,
      });
      editParts.push({
        inlineData: {
          mimeType: ing.mimeType,
          data: ing.buffer.toString('base64'),
        },
      });
    }

    let finalInstruction = effectiveInstruction;
    if (mode === 'inpaint') {
      finalInstruction = `请严格按照提供的 MASK 蒙版执行局部重绘：仅修改白色蒙版覆盖区域，将蒙版外黑色区域保持与 BASE_IMAGE 完全一致，并确保边缘光影自然融合。局部修改指令：${effectiveInstruction}`;
    }
    if (background === 'transparent') {
      finalInstruction = `${finalInstruction}\n[Requirement: output with clean transparent alpha background]`;
    }
    editParts.push({ text: finalInstruction });
    contents.push({ role: 'user', parts: editParts });

    const imageConfig: Record<string, unknown> = {
      aspectRatio,
      imageSize,
    };
    if (background !== 'auto') {
      imageConfig.background = background;
    }
    if (mode === 'upscale' && /nano-banana-3/i.test(model)) {
      imageConfig.task = 'UPSCALE';
    }

    const images = await callGeminiOnce(account, model, contents, imageConfig, warnings);
    return {
      images,
      warnings: [...new Set(warnings)],
      errors: [],
      modelUsed: model,
    };
  }
}
