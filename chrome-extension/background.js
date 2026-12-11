const DEFAULT_PORT = 47822;
const DEFAULT_PROJECT_URL = 'https://flow.google.com/';
const POLL_ALARM = 'flow-studio-poll-prompts';

const inFlightJobIds = new Set();
let longPollActive = false;

async function getConfig() {
  const data = await chrome.storage.local.get([
    'port',
    'token',
    'boundFlowProjectUrl',
    'autoSync',
    'syncedCount',
  ]);
  return {
    port: Number(data.port) || DEFAULT_PORT,
    token: typeof data.token === 'string' ? data.token.trim() : '',
    boundFlowProjectUrl:
      typeof data.boundFlowProjectUrl === 'string' && data.boundFlowProjectUrl.trim()
        ? data.boundFlowProjectUrl.trim()
        : DEFAULT_PROJECT_URL,
    autoSync: data.autoSync !== false,
    syncedCount: Number(data.syncedCount) || 0,
  };
}

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function blobToDataUrl(blob) {
  const buf = await blob.arrayBuffer();
  const mime = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/png';
  return `data:${mime};base64,${arrayBufferToBase64(buf)}`;
}

async function fetchImageAndThumb(url) {
  let resp = null;
  let lastErr = null;
  for (const mode of ['omit', 'include']) {
    try {
      const r = await fetch(url, { credentials: mode });
      const ctype = (r.headers.get('content-type') || '').toLowerCase();
      if (r.ok && (!ctype || ctype.startsWith('image/') || ctype.includes('octet-stream'))) {
        resp = r;
        break;
      }
      lastErr = new Error(`HTTP ${r.status} (${ctype || 'unknown'})`);
    } catch (e) {
      lastErr = e;
    }
  }
  if (!resp) {
    throw lastErr || new Error('拉取网页图片失败');
  }
  const blob = await resp.blob();
  if (blob.size < 256) {
    throw new Error('图像体积过小');
  }
  const imageDataUrl = await blobToDataUrl(blob);
  let thumbDataUrl = undefined;
  let width = undefined;
  let height = undefined;

  try {
    const bmp = await createImageBitmap(blob);
    width = bmp.width;
    height = bmp.height;
    const scale = Math.min(1, 480 / Math.max(width, height, 1));
    const tw = Math.max(1, Math.round(width * scale));
    const th = Math.max(1, Math.round(height * scale));
    const canvas = new OffscreenCanvas(tw, th);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(bmp, 0, 0, tw, th);
      const tBlob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.8 });
      thumbDataUrl = await blobToDataUrl(tBlob);
    }
    bmp.close();
  } catch {
    // fallback: server generates thumbnail
  }

  return { imageDataUrl, thumbDataUrl, width, height };
}

async function bridgeFetch(path, init = {}) {
  const cfg = await getConfig();
  if (!cfg.token) {
    throw new Error('尚未配置配对 Token，请点击扩展图标粘贴 Flow Studio 配置。');
  }
  const resp = await fetch(`http://127.0.0.1:${cfg.port}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-Flow-Bridge-Token': cfg.token,
      ...(init.headers || {}),
    },
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || data.ok === false) {
    throw new Error(data.error || `本地桥接返回 HTTP ${resp.status}`);
  }
  return data;
}

async function ackJob(jobId, status, note, resultImageId) {
  try {
    await bridgeFetch(`/pending-prompts/${encodeURIComponent(jobId)}/ack`, {
      method: 'POST',
      body: JSON.stringify({ status, note, resultImageId }),
    });
  } catch {
    // non-fatal
  }
}

async function findOrOpenFlowTab(flowProjectId, flowProjectUrl, preferredTabId) {
  if (preferredTabId) {
    try {
      const tab = await chrome.tabs.get(preferredTabId);
      if (tab?.url?.includes('flow.google.com')) return { tab, openedFresh: false };
    } catch {
      // ignore
    }
  }

  const tabs = await chrome.tabs.query({
    url: ['https://flow.google.com/*', 'https://labs.google/fx/tools/flow*'],
  });
  const exact = flowProjectId ? tabs.find((t) => (t.url || '').includes(flowProjectId)) : null;
  if (exact?.id) return { tab: exact, openedFresh: false };
  if (tabs[0]?.id) return { tab: tabs[0], openedFresh: false };

  const created = await chrome.tabs.create({
    url: flowProjectUrl || DEFAULT_PROJECT_URL,
    active: false,
  });
  return { tab: created, openedFresh: true };
}

async function waitForTabReady(tabId, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const ping = await chrome.tabs.sendMessage(tabId, { type: 'FLOW_PING' });
      if (ping?.ok) return true;
    } catch {
      // content script still loading
    }
    await new Promise((r) => setTimeout(r, 450));
  }
  return false;
}

async function executePendingJobs(pendingPrompts, preferredTabId) {
  if (!Array.isArray(pendingPrompts) || pendingPrompts.length === 0) return;

  for (const job of pendingPrompts) {
    if (!job?.id || inFlightJobIds.has(job.id)) continue;
    inFlightJobIds.add(job.id);
    try {
      const { tab, openedFresh } = await findOrOpenFlowTab(
        job.flowProjectId,
        job.flowProjectUrl,
        preferredTabId
      );
      if (!tab?.id) {
        await ackJob(job.id, 'failed', '无法定位或打开 Chrome Flow 项目标签页');
        continue;
      }

      if (openedFresh) {
        const ready = await waitForTabReady(tab.id, 14000);
        if (!ready) {
          await ackJob(job.id, 'needs_action', '已为你打开 Flow 网页项目，请在 Chrome 确认登录后重试生图');
          continue;
        }
      } else {
        // Ensure the Flow tab is the active tab within its Chrome window (without stealing focus from Antigravity)
        try {
          await chrome.tabs.update(tab.id, { active: true });
        } catch {
          // ignore
        }
      }

      const resp = await chrome.tabs.sendMessage(tab.id, {
        type: 'FLOW_EXECUTE_GENERATE',
        job,
      });

      if (resp?.ok) {
        if (resp.needsUserClick) {
          // Bring the pre-filled Flow tab to front so the user only needs 1 click on the highlighted Generate button
          try {
            await chrome.tabs.update(tab.id, { active: true });
            if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
          } catch {
            // ignore
          }
          await ackJob(job.id, 'needs_action', resp.note || '参数与提示词已就绪，请点一下高亮的「开始生成 →」按钮');
        } else {
          await ackJob(job.id, 'submitted', resp.note || '已提交到 Flow 网页端生成中，完成后自动回传…');
        }
      } else if (resp?.needsAction) {
        try {
          await chrome.tabs.update(tab.id, { active: true });
          if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
        } catch {
          // ignore
        }
        await ackJob(job.id, 'needs_action', resp.note || 'Flow 页面需要登录或验证，请切到 Chrome 处理');
      } else {
        await ackJob(job.id, 'failed', resp?.note || '未能在 Flow 页面就绪生图参数，请确认项目页已完全加载');
      }
    } catch (err) {
      await ackJob(
        job.id,
        'failed',
        `无法与 Flow 标签页通信（请刷新 Flow 项目页后重试）：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setTimeout(() => inFlightJobIds.delete(job.id), 4000);
    }
  }
}

async function runLongPollLoop(preferredTabId) {
  if (longPollActive) return;
  longPollActive = true;
  try {
    for (let rounds = 0; rounds < 6; rounds++) {
      const cfg = await getConfig();
      if (!cfg.token) break;
      const tabs = await chrome.tabs.query({
        url: ['https://flow.google.com/*', 'https://labs.google/fx/tools/flow*'],
      });
      if (tabs.length === 0) break;

      try {
        const res = await bridgeFetch('/pending-prompts?wait=18000', { method: 'GET' });
        if (Array.isArray(res.pendingPrompts) && res.pendingPrompts.length > 0) {
          await executePendingJobs(res.pendingPrompts, preferredTabId || tabs[0]?.id);
        }
      } catch {
        await new Promise((r) => setTimeout(r, 2500));
      }
    }
  } finally {
    longPollActive = false;
  }
}

async function pollOnceFromAlarm() {
  const cfg = await getConfig();
  if (!cfg.token) return;
  try {
    const res = await bridgeFetch('/pending-prompts', { method: 'GET' });
    if (Array.isArray(res.pendingPrompts) && res.pendingPrompts.length > 0) {
      await executePendingJobs(res.pendingPrompts);
    }
    void runLongPollLoop();
  } catch {
    // bridge offline
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(POLL_ALARM, { periodInMinutes: 0.5 });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLL_ALARM) {
    void pollOnceFromAlarm();
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'FLOW_GET_CONFIG') {
        sendResponse({ ok: true, config: await getConfig() });
        return;
      }

      if (msg.type === 'FLOW_SAVE_CONFIG') {
        const patch = {};
        if (typeof msg.port === 'number' && msg.port >= 1024) patch.port = msg.port;
        if (typeof msg.token === 'string') patch.token = msg.token.trim();
        if (typeof msg.boundFlowProjectUrl === 'string' && msg.boundFlowProjectUrl.trim()) {
          patch.boundFlowProjectUrl = msg.boundFlowProjectUrl.trim();
        }
        if (typeof msg.autoSync === 'boolean') patch.autoSync = msg.autoSync;
        await chrome.storage.local.set(patch);
        void runLongPollLoop(sender.tab?.id);
        sendResponse({ ok: true, config: await getConfig() });
        return;
      }

      if (msg.type === 'FLOW_TEST_BRIDGE') {
        const status = await bridgeFetch('/status', { method: 'GET' });
        if (status.boundFlowProjectUrl) {
          await chrome.storage.local.set({ boundFlowProjectUrl: status.boundFlowProjectUrl });
        }
        void runLongPollLoop(sender.tab?.id);
        sendResponse({ ok: true, status });
        return;
      }

      if (msg.type === 'FLOW_OPEN_BOUND_PROJECT') {
        const cfg = await getConfig();
        const url = msg.url || cfg.boundFlowProjectUrl || DEFAULT_PROJECT_URL;
        const tabs = await chrome.tabs.query({ url: ['https://flow.google.com/*'] });
        const existing = tabs.find((t) => t.url && t.url.includes(url.split('/').pop() || ''));
        if (existing?.id) {
          await chrome.tabs.update(existing.id, { active: true });
          if (existing.windowId) await chrome.windows.update(existing.windowId, { focused: true });
        } else {
          await chrome.tabs.create({ url, active: true });
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'FLOW_HEARTBEAT') {
        const data = await bridgeFetch('/heartbeat', {
          method: 'POST',
          body: JSON.stringify({
            tabUrl: msg.tabUrl || sender.tab?.url,
            flowProjectId: msg.flowProjectId,
            flowProjectTitle: msg.flowProjectTitle,
            creditsText: msg.creditsText,
            autoSync: msg.autoSync,
            domDiag: msg.domDiag,
          }),
        });
        if (Array.isArray(data.pendingPrompts) && data.pendingPrompts.length > 0) {
          void executePendingJobs(data.pendingPrompts, sender.tab?.id);
        }
        void runLongPollLoop(sender.tab?.id);
        sendResponse({ ok: true, data });
        return;
      }

      if (msg.type === 'FLOW_ACK_JOB') {
        await ackJob(msg.jobId, msg.status, msg.note, msg.resultImageId);
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'FLOW_SYNC_ITEM') {
        let imageDataUrl = msg.imageDataUrl;
        let thumbDataUrl = msg.thumbDataUrl;
        let width = msg.width;
        let height = msg.height;

        if (!imageDataUrl && msg.sourceUrl) {
          const fetched = await fetchImageAndThumb(msg.sourceUrl);
          imageDataUrl = fetched.imageDataUrl;
          thumbDataUrl = fetched.thumbDataUrl;
          width = fetched.width || width;
          height = fetched.height || height;
        }

        if (!imageDataUrl) {
          throw new Error('未能读取图像二进制数据');
        }

        const result = await bridgeFetch('/sync-item', {
          method: 'POST',
          body: JSON.stringify({
            externalId: msg.externalId,
            sourceUrl: msg.sourceUrl,
            jobId: msg.jobId,
            flowProjectId: msg.flowProjectId,
            flowProjectUrl: msg.flowProjectUrl,
            flowProjectTitle: msg.flowProjectTitle,
            prompt: msg.prompt,
            model: msg.model || 'Flow 网页端',
            imageDataUrl,
            thumbDataUrl,
            width,
            height,
            createdAt: msg.createdAt,
          }),
        });

        if (result.created) {
          const cfg = await getConfig();
          await chrome.storage.local.set({ syncedCount: cfg.syncedCount + 1 });
        }
        sendResponse({ ok: true, result });
        return;
      }

      sendResponse({ ok: false, error: '未知消息类型' });
    } catch (err) {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  })();
  return true;
});
