import type {
  AccountPublicInfo,
  BridgeStatus,
  FlowImageRecord,
  FlowIngredient,
  FlowProject,
  IngredientCategory,
  ModelPreset,
  ProtocolType,
  QueuedWebPrompt,
  StudioPreferences,
  StudioWorkMode,
} from '../server/types.js';

export const CATEGORY_LABELS: Record<IngredientCategory, string> = {
  character: '角色',
  scene: '场景',
  style: '画风',
  prop: '道具',
  other: '其他',
};

export const PROTOCOL_LABELS: Record<ProtocolType, string> = {
  gemini: 'Gemini 原生',
  'openai-chat': 'OpenAI Chat 兼容',
  'openai-images': 'OpenAI Images 兼容',
};

export const SOURCE_LABELS: Record<FlowImageRecord['source'], string> = {
  studio: 'API 创作',
  'flow-web': 'Flow 网页',
  chat: '对话同步',
  import: '本地导入',
  edit: '多轮改图',
  inpaint: '蒙版局改',
  upscale: '高清放大',
};

export const STARTER_PROMPTS: Array<{ title: string; prompt: string; ratio: FlowImageRecord['aspectRatio'] }> = [
  {
    title: '电影感雨夜赛博分镜',
    prompt:
      '电影级宽银幕镜头，暴雨深夜的未来新中式霓虹长街，青橙冷暖对撞光影，湿润柏油路面倒映全息灯牌，身穿深墨色机能风衣的女子侧身回眸，35mm 变形宽银幕镜头，浅景深与细腻胶片颗粒',
    ratio: '21:9',
  },
  {
    title: '国风重彩建筑概念图',
    prompt:
      '盛唐悬空藏经阁全景概念设计，金碧青绿重彩与写实光影融合，云海翻涌间飞檐斗拱泛起琥珀色夕阳余晖，远景仙鹤掠过，极高细节密度，电影美术设定集质感',
    ratio: '16:9',
  },
  {
    title: '棚拍工业产品定妆',
    prompt:
      '极简主义未来派陶瓷与拉丝钛合金降噪耳机，悬停于哑光曜石黑棚拍台面，柔和轮廓边光勾勒曲面金属倒角，微距商业产品摄影，超清材质纹理',
    ratio: '1:1',
  },
  {
    title: '透明底角色设定立绘',
    prompt:
      '东方奇幻年轻机关术士全身角色立绘，手持黄铜星象罗盘与青瓷护甲，干练站姿，清晰服装层次与饰品细节，纯透明背景角色概念设定图',
    ratio: '3:4',
  },
];

export function esc(input: string | undefined | null): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return '';
  }
}

export function cssAspectRatio(img: FlowImageRecord): string {
  if (img.width && img.height && img.width > 0 && img.height > 0) {
    return `${img.width} / ${img.height}`;
  }
  const parts = img.aspectRatio.split(':');
  if (parts.length === 2) {
    return `${parts[0]} / ${parts[1]}`;
  }
  return '1 / 1';
}

export function renderProjectList(
  projects: FlowProject[],
  activeProjectId: string,
  images: FlowImageRecord[]
): string {
  const counts = new Map<string, number>();
  for (const img of images) {
    counts.set(img.projectId, (counts.get(img.projectId) ?? 0) + 1);
  }
  return projects
    .map((p) => {
      const active = p.id === activeProjectId;
      const count = counts.get(p.id) ?? 0;
      return `
        <div class="project-item ${active ? 'active' : ''}" data-project-id="${esc(p.id)}">
          <span class="project-item-name" title="${esc(p.name)}">${esc(p.name)}</span>
          <span class="mono-subtle">${count}</span>
          <div class="project-item-actions">
            <button class="tiny-icon-btn" data-action="rename-project" data-id="${esc(p.id)}" title="重命名">✎</button>
            ${
              projects.length > 1
                ? `<button class="tiny-icon-btn" data-action="delete-project" data-id="${esc(p.id)}" title="删除项目">✕</button>`
                : ''
            }
          </div>
        </div>
      `;
    })
    .join('');
}

export function renderIngredientList(
  ingredients: FlowIngredient[],
  selectedIds: Set<string>,
  thumbCache: Map<string, string>,
  categoryFilter: string
): string {
  const filtered =
    categoryFilter === 'all'
      ? ingredients
      : ingredients.filter((i) => i.category === categoryFilter);

  if (filtered.length === 0) {
    return `<div class="helper-text" style="grid-column:1/-1;padding:12px 4px;text-align:center;">暂无参考素材，点击「+ 上传」、拖入图片，或在画廊作品上点「设为素材」。</div>`;
  }

  return filtered
    .map((ing) => {
      const thumb = thumbCache.get(`ingredient:${ing.id}`);
      const selected = selectedIds.has(ing.id);
      return `
        <div class="ingredient-card ${selected ? 'selected' : ''}" data-ingredient-id="${esc(ing.id)}" title="点击挂载或取消挂载 @${esc(ing.slug)}">
          <div class="ingredient-thumb-wrap">
            ${thumb ? `<img src="${thumb}" alt="${esc(ing.name)}" />` : `<span class="mono-subtle">加载中</span>`}
          </div>
          <div class="ingredient-card-ops">
            <button class="overlay-mini-btn" data-action="insert-mention" data-id="${esc(ing.id)}" title="插入 @${esc(ing.slug)} 到提示词">@</button>
            <button class="overlay-mini-btn" data-action="rename-ingredient" data-id="${esc(ing.id)}" title="重命名 / 改分类">✎</button>
            <button class="overlay-mini-btn danger" data-action="delete-ingredient" data-id="${esc(ing.id)}" title="删除素材">✕</button>
          </div>
          <div class="ingredient-meta">
            <span class="ingredient-slug">@${esc(ing.slug)}</span>
            <span class="ingredient-cat">${esc(CATEGORY_LABELS[ing.category] ?? '素材')}</span>
          </div>
        </div>
      `;
    })
    .join('');
}

export function renderGallery(params: {
  images: FlowImageRecord[];
  thumbCache: Map<string, string>;
  pendingCount: number;
  pendingPrompt: string;
  activeWebJobs: QueuedWebPrompt[];
  workMode: StudioWorkMode;
  bridgeConnected: boolean;
  boundFlowProjectId: string;
  hasActiveKey: boolean;
  totalInProject: number;
  filterActive: boolean;
}): string {
  const {
    images,
    thumbCache,
    pendingCount,
    pendingPrompt,
    activeWebJobs,
    workMode,
    bridgeConnected,
    boundFlowProjectId,
    hasActiveKey,
    totalInProject,
    filterActive,
  } = params;
  const parts: string[] = [];

  for (const job of activeWebJobs) {
    const needsAction = job.status === 'needs_action';
    const title =
      job.status === 'pending'
        ? '正在同步参数到 Flow 网页端…'
        : job.status === 'submitted'
          ? 'Flow 网页端正在生成中…'
          : '参数与提示词已就绪 · 请点 Chrome 高亮「→」';
    parts.push(`
      <div class="skeleton-card" style="${needsAction ? 'border-color:rgba(56,189,248,0.65);' : ''}">
        ${needsAction ? `<div style="font-size:20px;z-index:1;">✨</div>` : `<div class="spinner" style="z-index:1;"></div>`}
        <div style="font-weight:600;font-size:12px;z-index:1;text-align:center;">${title}</div>
        <div class="helper-text" style="text-align:center;z-index:1;max-width:92%;">${esc(job.note || job.prompt.slice(0, 72))}</div>
        <div class="mono-subtle" style="z-index:1;">${esc(job.modelLabel || job.model || 'Flow 默认模型')} · ${esc(job.aspectRatio || '16:9')} · ×${job.batchCount || 1}</div>
        <div style="display:flex;gap:6px;z-index:1;margin-top:4px;">
          ${needsAction ? `<button class="btn-secondary small" data-action="open-flow-web">切到 Flow 页面 ↗</button>` : ''}
          <button class="btn-secondary small" data-action="cancel-web-job" data-id="${esc(job.id)}">取消等待</button>
        </div>
      </div>
    `);
  }

  for (let i = 0; i < pendingCount; i++) {
    parts.push(`
      <div class="skeleton-card">
        <div class="spinner"></div>
        <div style="font-weight:500;font-size:12px;z-index:1;">正在生成作品 (${i + 1}/${pendingCount})…</div>
        <div class="helper-text" style="text-align:center;z-index:1;max-width:90%;">${esc(pendingPrompt.slice(0, 60))}</div>
      </div>
    `);
  }

  if (images.length === 0 && pendingCount === 0 && activeWebJobs.length === 0) {
    if (filterActive && totalInProject > 0) {
      return `
        <div class="empty-hero">
          <h1>没有匹配的筛选结果</h1>
          <p>当前项目共有 ${totalInProject} 张作品，清空搜索关键词或切回「全部」即可查看。</p>
        </div>
      `;
    }

    const setupBanner =
      workMode === 'web-sync'
        ? bridgeConnected
          ? `<strong style="color:var(--success);">已连接到 Chrome Flow 项目（${esc(
              boundFlowProjectId.slice(0, 8) || '已绑定'
            )}…）——在网页端点击「同步画廊」或直接生图即可自动回流到这里。</strong>`
          : `<strong style="color:var(--warning);">当前处于「Flow 网页同步模式」（共享 flow.google.com 网页积分与项目记录）。请先花 10 秒配对 Chrome 同步桥即可实时同步该项目作品。</strong>`
        : !hasActiveKey
          ? `<strong style="color:var(--warning);">当前处于「Gemini API 模式」。请先点击右上角「API 账号」填入 Gemini API Key 或中转站地址。</strong>`
          : '';

    const setupButtons =
      workMode === 'web-sync'
        ? `
          <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:4px;">
            <button class="btn-primary" data-action="open-bridge">${bridgeConnected ? '查看同步桥 / 绑定项目' : '10 秒配对 Chrome 同步桥'}</button>
            <button class="btn-secondary" data-action="open-flow-web">打开绑定的 Flow 网页项目 ↗</button>
          </div>
        `
        : !hasActiveKey
          ? `<button class="btn-primary" data-action="open-accounts" style="margin-top:4px;">立即配置 Gemini API Key / 中转站</button>`
          : '';

    return `
      <div class="empty-hero">
        <h1>Flow Studio · 灵感即画布</h1>
        <p>
          支持 <strong>Flow 网页项目同步（共享网页积分与记录）</strong> 与 <strong>Gemini API 直连精修</strong> 双模式。<br/>
          ${setupBanner}
        </p>
        ${setupButtons}
        <div class="starter-grid">
          ${STARTER_PROMPTS.map(
            (s, idx) => `
              <button class="starter-card" data-action="use-starter" data-starter-idx="${idx}">
                <strong>✦ ${esc(s.title)} · ${esc(s.ratio)}</strong>
                <span>${esc(s.prompt)}</span>
              </button>
            `
          ).join('')}
        </div>
      </div>
    `;
  }

  for (const img of images) {
    const thumb = thumbCache.get(`image:${img.id}`);
    const ratio = cssAspectRatio(img);
    const sourceLabel = img.source !== 'studio' ? SOURCE_LABELS[img.source] : '';
    parts.push(`
      <article class="gallery-card" data-image-id="${esc(img.id)}">
        <div class="gallery-card-media" style="aspect-ratio:${esc(ratio)};">
          ${
            thumb
              ? `<img src="${thumb}" alt="${esc(img.prompt.slice(0, 48))}" loading="lazy" />`
              : `<div class="thumb-placeholder">加载缩略图…</div>`
          }
          <div class="card-badges-top">
            <span class="glass-badge">${esc(img.aspectRatio)}</span>
            <span class="glass-badge">${esc(img.imageSize)}</span>
            ${sourceLabel ? `<span class="glass-badge accent">${esc(sourceLabel)}</span>` : ''}
            ${img.background === 'transparent' ? `<span class="glass-badge">透明底</span>` : ''}
          </div>
          <div class="card-hover-actions ${img.favorite ? 'always-fav' : ''}">
            <button class="overlay-mini-btn" data-action="toggle-fav" data-id="${esc(img.id)}" title="${img.favorite ? '取消收藏' : '收藏'}">
              ${img.favorite ? '★' : '☆'}
            </button>
          </div>
          <div class="card-bottom-overlay">
            <div class="card-prompt-preview">${esc(img.editInstruction || img.prompt)}</div>
            <div class="card-quick-row">
              <button class="card-chip-btn" data-action="open-stage-mask" data-id="${esc(img.id)}">蒙版局改</button>
              <button class="card-chip-btn" data-action="promote-ingredient" data-id="${esc(img.id)}">设为素材</button>
              <button class="card-chip-btn" data-action="remix-image" data-id="${esc(img.id)}">Remix</button>
            </div>
          </div>
        </div>
      </article>
    `);
  }

  return parts.join('');
}

export function renderStageInspector(params: {
  image: FlowImageRecord;
  canUpdateContext: boolean;
  canMessageHost: boolean;
}): string {
  const { image, canUpdateContext, canMessageHost } = params;
  const dimsText = image.width && image.height ? `${image.width} × ${image.height}` : '未知尺寸';

  return `
    <div class="inspector-block">
      <div class="inspector-label">提示词</div>
      <div class="prompt-box">${esc(image.prompt)}</div>
    </div>

    ${
      image.editInstruction
        ? `
          <div class="inspector-block">
            <div class="inspector-label">${image.hadMask ? '蒙版局改指令' : '本轮修改指令'}</div>
            <div class="prompt-box">${esc(image.editInstruction)}</div>
          </div>
        `
        : ''
    }

    ${
      image.revisedText
        ? `
          <div class="inspector-block">
            <div class="inspector-label">模型附注</div>
            <div class="prompt-box" style="color:var(--text-secondary);">${esc(image.revisedText)}</div>
          </div>
        `
        : ''
    }

    ${
      image.warnings && image.warnings.length > 0
        ? `
          <div class="inspector-block">
            <div class="inspector-label" style="color:var(--warning);">兼容性提示</div>
            <div class="prompt-box" style="border-color:rgba(251,191,36,0.35);color:var(--warning);">${esc(
              image.warnings.join('\n')
            )}</div>
          </div>
        `
        : ''
    }

    <div class="inspector-block">
      <div class="inspector-label">资产参数</div>
      <div class="meta-grid">
        <div class="meta-cell"><span>模型</span><strong>${esc(image.model)}</strong></div>
        <div class="meta-cell"><span>来源</span><strong>${esc(SOURCE_LABELS[image.source])}</strong></div>
        <div class="meta-cell"><span>分辨率</span><strong>${esc(dimsText)} (${esc(image.imageSize)})</strong></div>
        <div class="meta-cell"><span>画幅 / 体积</span><strong>${esc(image.aspectRatio)} · ${formatBytes(image.sizeBytes)}</strong></div>
        <div class="meta-cell"><span>创建时间</span><strong>${esc(formatTime(image.createdAt))}</strong></div>
        <div class="meta-cell"><span>账号</span><strong>${esc(image.accountLabel || '本地')}</strong></div>
      </div>
    </div>

    ${
      image.ingredientNames.length > 0
        ? `
          <div class="inspector-block">
            <div class="inspector-label">关联参考素材</div>
            <div class="helper-text">${image.ingredientNames.map((n) => `@${esc(n)}`).join(' · ')}</div>
          </div>
        `
        : ''
    }

    <div class="inspector-block">
      <div class="inspector-label">快捷操作</div>
      <div class="action-grid">
        <button class="btn-secondary small" data-stage-op="download">下载原图 PNG</button>
        <button class="btn-secondary small" data-stage-op="export">导出到目录</button>
        <button class="btn-secondary small" data-stage-op="promote">设为 @素材</button>
        <button class="btn-secondary small" data-stage-op="remix">Remix 参数</button>
        <button class="btn-secondary small" data-stage-op="copy-prompt">复制提示词</button>
        <button class="btn-secondary small" data-stage-op="copy-path">复制绝对路径</button>
        ${
          canUpdateContext
            ? `<button class="btn-secondary small" data-stage-op="attach-chat">附加到对话上下文</button>`
            : ''
        }
        ${
          canMessageHost
            ? `<button class="btn-secondary small" data-stage-op="send-chat">发送到当前对话</button>`
            : ''
        }
        <button class="btn-secondary small" data-stage-op="favorite">${image.favorite ? '★ 已收藏' : '☆ 收藏'}</button>
        <button class="btn-danger" data-stage-op="delete">删除此图</button>
      </div>
    </div>

    <div class="inspector-block">
      <div class="inspector-label">磁盘落位</div>
      <div class="mono-subtle" style="word-break:break-all;">${esc(image.filePath)}</div>
    </div>
  `;
}

export function renderAccountsDialog(
  accounts: AccountPublicInfo[],
  editingAccount?: AccountPublicInfo | null,
  presets: ModelPreset[] = []
): string {
  const listHtml =
    accounts.length === 0
      ? `<div class="helper-text" style="padding:8px 0;">还没有配置 API Key，请在下方添加第一个 Gemini API Key 或中转账号。</div>`
      : accounts
          .map((acc) => {
            const dotCls =
              acc.lastStatus === 'ok' ? 'ok' : acc.lastStatus === 'error' ? 'err' : 'warn';
            return `
              <div class="account-card ${acc.isActive ? 'active' : ''}">
                <div class="account-card-head">
                  <div style="display:flex;align-items:center;gap:7px;font-weight:600;">
                    <span class="status-dot ${dotCls}"></span>
                    <span>${esc(acc.label)}</span>
                    ${acc.isActive ? `<span class="glass-badge accent">当前使用</span>` : ''}
                  </div>
                  <span class="mono-subtle">${esc(acc.keyHint)}</span>
                </div>
                <div class="account-card-meta">
                  <span>协议：${esc(PROTOCOL_LABELS[acc.protocol])}</span>
                  <span>模型：${esc(acc.defaultModel)}</span>
                  ${acc.lastLatencyMs !== undefined ? `<span>延迟：${acc.lastLatencyMs}ms</span>` : ''}
                </div>
                <div class="mono-subtle" style="word-break:break-all;">${esc(acc.baseUrl)}${
                  acc.proxyUrl ? ` · 代理 ${esc(acc.proxyUrl)}` : ''
                }</div>
                ${
                  acc.lastError
                    ? `<div class="helper-text" style="color:var(--danger);">最近错误：${esc(acc.lastError)}</div>`
                    : ''
                }
                <div class="account-card-actions">
                  ${
                    !acc.isActive
                      ? `<button class="btn-secondary small" data-acc-op="switch" data-id="${esc(acc.id)}">切换使用</button>`
                      : ''
                  }
                  <button class="btn-secondary small" data-acc-op="test" data-id="${esc(acc.id)}">测连通 / 拉模型</button>
                  <button class="btn-secondary small" data-acc-op="edit" data-id="${esc(acc.id)}">编辑</button>
                  <button class="btn-danger" data-acc-op="delete" data-id="${esc(acc.id)}">删除</button>
                </div>
              </div>
            `;
          })
          .join('');

  const cur = editingAccount;
  const protocol: ProtocolType = cur?.protocol ?? 'gemini';
  const authMode = cur?.authHeaderMode ?? (protocol === 'gemini' ? 'x-goog-api-key' : 'bearer');
  const defaultBase =
    cur?.baseUrl ??
    (protocol === 'gemini' ? 'https://generativelanguage.googleapis.com' : 'https://api.openai.com/v1');
  const defaultModel = cur?.defaultModel ?? presets[0]?.id ?? 'gemini-3.1-flash-image-preview';

  return `
    <div style="display:flex;flex-direction:column;gap:8px;">
      <div class="inspector-label">已配置的账号 / Key（密钥保存在 0600 本地私有文件）</div>
      ${listHtml}
    </div>

    <hr style="border:none;border-top:1px solid var(--border-subtle);margin:2px 0;" />

    <form id="account-form" style="display:flex;flex-direction:column;gap:10px;">
      <div style="display:flex;align-items:center;justify-content:space-between;">
        <div class="inspector-label">${cur ? `编辑账号：${esc(cur.label)}` : '新增账号 / 中转配置'}</div>
        ${cur ? `<button type="button" class="mini-btn" id="btn-cancel-edit-acc">改为新增</button>` : ''}
      </div>
      <input type="hidden" name="id" value="${esc(cur?.id || '')}" />

      <div class="form-row-2">
        <div class="form-group">
          <label>账号备注名称</label>
          <input class="text-input" name="label" required placeholder="例如：Google AI Studio 主号" value="${esc(cur?.label || '')}" />
        </div>
        <div class="form-group">
          <label>接口协议</label>
          <select class="select-input" name="protocol" id="acc-protocol-select">
            <option value="gemini" ${protocol === 'gemini' ? 'selected' : ''}>Gemini 原生（推荐，全功能支持）</option>
            <option value="openai-chat" ${protocol === 'openai-chat' ? 'selected' : ''}>OpenAI Chat 兼容中转（/v1/chat/completions）</option>
            <option value="openai-images" ${protocol === 'openai-images' ? 'selected' : ''}>OpenAI Images 兼容中转（/v1/images/generations）</option>
          </select>
        </div>
      </div>

      <div class="form-row-2">
        <div class="form-group">
          <label>Base URL（可填官方或自定义中转地址）</label>
          <input class="text-input" name="baseUrl" id="acc-baseurl-input" placeholder="https://generativelanguage.googleapis.com" value="${esc(defaultBase)}" />
        </div>
        <div class="form-group">
          <label>鉴权头方式</label>
          <select class="select-input" name="authHeaderMode">
            <option value="x-goog-api-key" ${authMode === 'x-goog-api-key' ? 'selected' : ''}>x-goog-api-key（Gemini 官方标准）</option>
            <option value="bearer" ${authMode === 'bearer' ? 'selected' : ''}>Authorization: Bearer（常见中转站）</option>
          </select>
        </div>
      </div>

      <div class="form-group">
        <label>API Key ${cur ? '（留空则保持原密钥不变）' : '（必填）'}</label>
        <input class="text-input" type="password" name="apiKey" autocomplete="off" placeholder="${cur ? '••••••••（留空不改）' : 'AIza... 或 sk-...'}" ${cur ? '' : 'required'} />
      </div>

      <div class="form-row-2">
        <div class="form-group">
          <label>默认生图模型 ID</label>
          <input class="text-input" name="defaultModel" value="${esc(defaultModel)}" placeholder="gemini-3.1-flash-image-preview" />
        </div>
        <div class="form-group">
          <label>HTTP(S) 代理（可选）</label>
          <input class="text-input" name="proxyUrl" value="${esc(cur?.proxyUrl || '')}" placeholder="例如 http://127.0.0.1:7890" />
        </div>
      </div>

      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
        <button type="submit" class="btn-primary">${cur ? '保存修改并激活' : '保存并激活账号'}</button>
      </div>
    </form>
  `;
}

export function renderBridgeDialog(params: {
  bridge: BridgeStatus;
  pairingPayload: string;
  queuedPrompts: QueuedWebPrompt[];
}): string {
  const { bridge, pairingPayload, queuedPrompts } = params;
  const hb = bridge.heartbeat;
  const statusLine = !bridge.running
    ? `同步桥未启动（${esc(bridge.error || '端口占用')}）`
    : hb.connected
      ? `Chrome 扩展已在线（${esc(hb.flowProjectId || 'Flow 页面')}${hb.creditsText ? ` · ${esc(hb.creditsText)}` : ''}）`
      : `本地同步桥运行中（127.0.0.1:${bridge.port}，等待 Chrome Flow 标签页连接）`;

  return `
    <div class="step-card" style="border-color:${hb.connected ? 'rgba(52,211,153,0.45)' : 'var(--border-subtle)'};">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="status-dot ${hb.connected ? 'ok' : bridge.running ? 'warn' : 'err'}"></span>
          <strong>${statusLine}</strong>
        </div>
        <button type="button" class="btn-secondary small" id="btn-bridge-open-project">打开 Flow 项目 ↗</button>
      </div>
      <div class="helper-text">
        原理：所有生图均在你正常登录的 Chrome <code>flow.google.com</code> 项目页中完成，因此 <strong>100% 消耗完全一致的网页端 Flow 积分</strong>，且生成记录原生留存并实时同步进 Antigravity 左侧栏画廊。
      </div>
    </div>

    <form id="bridge-project-form" class="step-card">
      <div class="step-title">绑定的 Flow 网页项目链接</div>
      <div style="display:flex;gap:8px;">
        <input class="text-input" name="boundFlowProjectUrl" required value="${esc(bridge.boundFlowProjectUrl)}" placeholder="https://flow.google.com/project/..." />
        <button type="submit" class="btn-primary" style="white-space:nowrap;">保存绑定</button>
      </div>
      <div class="helper-text">当前绑定项目 ID：<code>${esc(bridge.boundFlowProjectId || '未解析')}</code></div>
    </form>

    <div class="step-card">
      <div class="step-title">第 1 步：在 Chrome 加载同步扩展（仅首次）</div>
      <div class="helper-text">打开 Chrome 地址栏 <code>chrome://extensions</code> → 开启右上角「开发者模式」→ 点击「加载已解压的扩展程序」→ 选择下方目录：</div>
      <div class="code-inline-box">${esc(bridge.extensionDir)}</div>
      <div style="display:flex;gap:8px;">
        <button type="button" class="btn-secondary small" id="btn-copy-ext-dir">复制扩展目录路径</button>
      </div>
    </div>

    <div class="step-card">
      <div class="step-title">第 2 步：一键配对扩展</div>
      <div class="helper-text">点击 Chrome 工具栏的 <strong>Flow Studio 同步桥</strong> 图标，粘贴下方完整配对配置并点击「保存并测试连接」：</div>
      <textarea id="pairing-json-box" class="code-inline-box" rows="5" readonly style="width:100%;resize:none;white-space:pre;">${esc(pairingPayload)}</textarea>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" class="btn-primary" id="btn-copy-pairing">一键复制完整配对配置</button>
        <button type="button" class="btn-secondary small" id="btn-copy-token-only">仅复制 Token</button>
        <button type="button" class="btn-secondary small" id="btn-rotate-token">重置配对 Token</button>
      </div>
    </div>

    ${
      queuedPrompts.length > 0
        ? `
          <div class="step-card">
            <div class="step-title">最近投喂到 Flow 网页端的提示词</div>
            ${queuedPrompts
              .slice(0, 4)
              .map(
                (q) => `
                  <div style="display:flex;justify-content:space-between;gap:8px;font-size:11px;border-top:1px solid var(--border-subtle);padding-top:6px;">
                    <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;">${esc(q.prompt)}</span>
                    <span class="mono-subtle">${
                      q.status === 'completed'
                        ? `✓ 已回传 (${q.resultImageIds?.length ?? 1} 图)`
                        : q.status === 'submitted'
                          ? '⏳ 网页生成中'
                          : q.status === 'needs_action'
                            ? '⚠ 需网页确认'
                            : q.status === 'failed'
                              ? '✕ 已停止'
                              : '⏳ 派发中'
                    }</span>
                  </div>
                `
              )
              .join('')}
          </div>
        `
        : ''
    }
  `;
}

export function renderSettingsDialog(preferences: StudioPreferences, dataDir: string): string {
  return `
    <form id="settings-form" style="display:flex;flex-direction:column;gap:12px;">
      <div class="form-group">
        <label>外观主题</label>
        <select class="select-input" name="themeOverride">
          <option value="auto" ${preferences.themeOverride === 'auto' ? 'selected' : ''}>跟随 Antigravity 宿主主题</option>
          <option value="dark" ${preferences.themeOverride === 'dark' ? 'selected' : ''}>深色曜石（Flow 默认）</option>
          <option value="light" ${preferences.themeOverride === 'light' ? 'selected' : ''}>浅色画廊</option>
        </select>
      </div>

      <div class="form-group">
        <label>默认导出目录（可选）</label>
        <input
          class="text-input"
          name="defaultExportDir"
          value="${esc(preferences.defaultExportDir)}"
          placeholder="例如 /Users/你的用户名/Desktop/AIGC/Video/outputs/flow"
        />
        <span class="helper-text">在精修页点击「导出到目录」时默认填充此路径。</span>
      </div>

      <label class="checkbox-row">
        <input type="checkbox" name="autoExportEnabled" ${preferences.autoExportEnabled ? 'checked' : ''} />
        <span>每次生图完成后，自动额外导出原图副本到上方目录</span>
      </label>

      <label class="checkbox-row">
        <input type="checkbox" name="autoSyncChatImages" ${preferences.autoSyncChatImages ? 'checked' : ''} />
        <span>允许对话 Agent 生成或处理的图片自动同步进 Flow Studio 画廊</span>
      </label>

      <div class="form-group">
        <label>插件持久化数据目录（\${PLUGIN_DATA}）</label>
        <div class="prompt-box mono-subtle">${esc(dataDir)}</div>
      </div>

      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button type="submit" class="btn-primary">保存设置</button>
      </div>
    </form>
  `;
}
