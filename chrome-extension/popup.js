const pasteEl = document.getElementById('paste-json');
const portEl = document.getElementById('input-port');
const tokenEl = document.getElementById('input-token');
const urlEl = document.getElementById('input-project-url');
const badgeEl = document.getElementById('status-badge');
const msgEl = document.getElementById('msg');

function setStatus(text, cls) {
  badgeEl.textContent = text;
  badgeEl.className = `badge ${cls || ''}`;
}

function showMsg(text) {
  msgEl.textContent = text;
}

pasteEl.addEventListener('input', () => {
  const raw = pasteEl.value.trim();
  if (!raw.startsWith('{')) return;
  try {
    const parsed = JSON.parse(raw);
    if (parsed.port) portEl.value = String(parsed.port);
    if (parsed.token) tokenEl.value = String(parsed.token);
    if (parsed.boundFlowProjectUrl) urlEl.value = String(parsed.boundFlowProjectUrl);
    showMsg('已解析配对 JSON，点击「保存并测试连接」即可启用。');
  } catch {
    // wait for complete json
  }
});

chrome.runtime.sendMessage({ type: 'FLOW_GET_CONFIG' }, (resp) => {
  if (resp?.ok && resp.config) {
    portEl.value = String(resp.config.port || 47822);
    tokenEl.value = resp.config.token || '';
    urlEl.value = resp.config.boundFlowProjectUrl || '';
    if (resp.config.token) {
      chrome.runtime.sendMessage({ type: 'FLOW_TEST_BRIDGE' }, (t) => {
        if (t?.ok) {
          setStatus(`已连接 (${t.status.imageCount} 图)`, 'ok');
        } else {
          setStatus('未连上 Antigravity', 'err');
        }
      });
    }
  }
});

document.getElementById('btn-save').addEventListener('click', () => {
  const port = Number(portEl.value) || 47822;
  const token = tokenEl.value.trim();
  const boundFlowProjectUrl = urlEl.value.trim();
  if (!token) {
    showMsg('请先粘贴来自 Antigravity Flow Studio 的配对 Token。');
    return;
  }
  chrome.runtime.sendMessage(
    { type: 'FLOW_SAVE_CONFIG', port, token, boundFlowProjectUrl },
    () => {
      chrome.runtime.sendMessage({ type: 'FLOW_TEST_BRIDGE' }, (t) => {
        if (t?.ok) {
          setStatus(`已连接 (${t.status.imageCount} 图)`, 'ok');
          showMsg(`配对成功！目标项目：${t.status.boundFlowProjectId || '已绑定'}`);
        } else {
          setStatus('连接失败', 'err');
          showMsg(t?.error || '无法连接本地同步桥，请确认 Antigravity 已开启 Flow Studio。');
        }
      });
    }
  );
});

document.getElementById('btn-open-flow').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'FLOW_OPEN_BOUND_PROJECT', url: urlEl.value.trim() });
});

document.getElementById('btn-sync-tab').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url?.includes('flow.google.com')) {
    showMsg('请先切换到已打开的 flow.google.com 项目标签页。');
    return;
  }
  chrome.tabs.sendMessage(tab.id, { type: 'FLOW_TRIGGER_SCAN' }, (resp) => {
    if (chrome.runtime.lastError || !resp?.ok) {
      showMsg('未能触发同步，请刷新 flow.google.com 页面后重试。');
    } else {
      showMsg(`扫描完成：新同步 ${resp.synced} 张，跳过已有 ${resp.skipped} 张。`);
    }
  });
});
