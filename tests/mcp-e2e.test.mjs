import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const SERVER_ENTRY = join(ROOT, 'dist', 'server.mjs');

// Valid 1x1 red PNG
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SAMPLE_PNG_BUF = Buffer.from(SAMPLE_PNG_BASE64, 'base64');

async function startMockUpstream() {
  const calls = [];
  let rejectImageConfigOnce = false;

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    let parsedBody = null;
    try {
      parsedBody = bodyText ? JSON.parse(bodyText) : null;
    } catch {
      // non-json
    }

    calls.push({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: parsedBody,
    });

    // Gemini list models
    if (req.method === 'GET' && req.url?.startsWith('/v1beta/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          models: [
            { name: 'models/gemini-3.1-flash-image-preview' },
            { name: 'models/gemini-3-pro-image-preview' },
            { name: 'models/gemini-nano-banana-3' },
          ],
        })
      );
      return;
    }

    // Gemini generateContent
    if (req.method === 'POST' && req.url?.includes(':generateContent')) {
      if (rejectImageConfigOnce && parsedBody?.generationConfig?.imageConfig?.background) {
        rejectImageConfigOnce = false;
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: { message: 'Invalid JSON payload: unknown name "background" in imageConfig' },
          })
        );
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { text: 'Mock Gemini generation note' },
                  {
                    inlineData: {
                      mimeType: 'image/png',
                      data: SAMPLE_PNG_BASE64,
                    },
                  },
                ],
              },
            },
          ],
        })
      );
      return;
    }

    // OpenAI compatible models
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gemini-3.1-flash-image-preview' }] }));
      return;
    }

    // OpenAI chat completions relay
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: 'Relay generated image',
                images: [{ image_url: { url: `data:image/png;base64,${SAMPLE_PNG_BASE64}` } }],
              },
            },
          ],
        })
      );
      return;
    }

    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    calls,
    triggerBackgroundFallbackOnce() {
      rejectImageConfigOnce = true;
    },
    close: () => new Promise((r) => server.close(r)),
  };
}

async function withServer(fn, bridgePort = 0) {
  const dataDir = mkdtempSync(join(tmpdir(), 'flow-studio-test-'));
  const port = bridgePort || 48000 + Math.floor(Math.random() * 10000);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY, `--data-dir=${dataDir}`],
    env: {
      ...process.env,
      FLOW_BRIDGE_PORT: String(port),
      GEMINI_API_KEY: '',
      GOOGLE_API_KEY: '',
      HTTPS_PROXY: '',
      HTTP_PROXY: '',
      https_proxy: '',
      http_proxy: '',
    },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'flow-test-harness', version: '1.1.0' }, { capabilities: {} });
  try {
    await client.connect(transport);
    await fn(client, dataDir, port);
  } finally {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
    rmSync(dataDir, { recursive: true, force: true });
  }
}

test('registers Flow Studio global & aux_pane entrypoints, valid single-file MCP App HTML, and isolates secrets (0600)', async () => {
  await withServer(async (client, dataDir) => {
    const toolsRes = await client.listTools();
    const openTool = toolsRes.tools.find((t) => t.name === 'open_flow_studio');
    assert.ok(openTool, 'open_flow_studio must be registered');
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://flow-studio/app.html');

    const entrypoints = openTool._meta?.['com.google.antigravity/ui']?.entrypoints ?? [];
    assert.ok(entrypoints.some((e) => e.type === 'global' && e.title === 'Flow Studio'));
    assert.ok(entrypoints.some((e) => e.type === 'aux_pane' && e.title === 'Flow Studio'));
    assert.ok(toolsRes.tools.some((t) => t.name === 'flow_generate_image'));
    assert.ok(toolsRes.tools.some((t) => t.name === 'register_flow_image'));

    const resList = await client.listResources();
    assert.ok(resList.resources.some((r) => r.uri === 'ui://flow-studio/app.html'));

    const readRes = await client.readResource({ uri: 'ui://flow-studio/app.html' });
    const content = readRes.contents?.[0];
    assert.equal(content?.mimeType, 'text/html;profile=mcp-app');
    const html = content?.text ?? '';
    assert.ok(html.length > 20_000, 'single-file HTML should contain bundled SDK & styles');
    assert.ok(Buffer.byteLength(html, 'utf8') < 10 * 1024 * 1024);
    assert.ok(html.includes('Flow Studio'));
    assert.ok(!html.includes('<!--__INLINE_JS__-->'));
    assert.ok(!html.includes('<!--__INLINE_CSS__-->'));

    // Multi-account secret isolation check
    const rawKey = 'mock_gemini_secret_key_9988';
    const saveRes = await client.callTool({
      name: 'app_save_account',
      arguments: {
        label: '测试 Gemini 主号',
        protocol: 'gemini',
        authHeaderMode: 'x-goog-api-key',
        baseUrl: 'http://127.0.0.1:9',
        apiKey: rawKey,
      },
    });
    assert.ok(!saveRes.isError);
    assert.ok(!JSON.stringify(saveRes).includes(rawKey), 'MCP response must never echo raw API key');
    const acc = saveRes.structuredContent?.account;
    assert.equal(acc?.keyHint, '••••9988');

    const stateJson = readFileSync(join(dataDir, 'flow-state.json'), 'utf8');
    assert.ok(!stateJson.includes(rawKey), 'flow-state.json must never store raw API key');

    const secretPath = join(dataDir, 'secrets', `${acc.id}.key`);
    assert.ok(existsSync(secretPath));
    const mode = statSync(secretPath).mode & 0o777;
    assert.equal(mode, 0o600, 'secret file must be 0600');

    const delRes = await client.callTool({
      name: 'app_delete_account',
      arguments: { accountId: acc.id },
    });
    assert.equal(delRes.structuredContent?.deleted, true);
    assert.ok(!existsSync(secretPath));
  });
});

test('supports Gemini native generation, @Ingredients auto-resolve, 400 fallback, multi-turn edit, brush mask inpainting, upscale, OpenAI relay, and workspace export', async () => {
  const mock = await startMockUpstream();
  const exportRoot = mkdtempSync(join(tmpdir(), 'flow-export-test-'));

  try {
    await withServer(async (client) => {
      // 1. Add Gemini account pointing to local mock upstream
      const addGem = await client.callTool({
        name: 'app_save_account',
        arguments: {
          label: '本地 Mock Gemini',
          protocol: 'gemini',
          authHeaderMode: 'x-goog-api-key',
          baseUrl: mock.baseUrl,
          defaultModel: 'gemini-3.1-flash-image-preview',
          apiKey: 'mock_gemini_key_1234',
        },
      });
      const gemAccId = addGem.structuredContent.account.id;

      // Test connection & dynamic model discovery
      const testRes = await client.callTool({
        name: 'app_test_account',
        arguments: { accountId: gemAccId },
      });
      assert.equal(testRes.structuredContent.ok, true);
      assert.ok(testRes.structuredContent.discoveredModels.includes('gemini-3.1-flash-image-preview'));

      // 2. Register a local image + add as Ingredient
      const sampleFile = join(exportRoot, 'hero_ref.png');
      writeFileSync(sampleFile, SAMPLE_PNG_BUF);
      const regRes = await client.callTool({
        name: 'register_flow_image',
        arguments: {
          localPath: sampleFile,
          prompt: '主角设定图',
          alsoAddIngredient: true,
          ingredientName: '赛博少女',
          ingredientCategory: 'character',
        },
      });
      assert.ok(!regRes.isError);
      const ingredient = regRes.structuredContent.ingredient;
      assert.equal(ingredient.slug, '赛博少女');

      // 3. Generate batch of 2 referencing @赛博少女 in prompt + trigger transparent background 400 fallback
      mock.triggerBackgroundFallbackOnce();
      const genRes = await client.callTool({
        name: 'app_generate',
        arguments: {
          prompt: '电影感雨夜长街上的 @赛博少女 侧身回眸',
          aspectRatio: '16:9',
          imageSize: '2K',
          background: 'transparent',
          batchCount: 2,
        },
      });
      assert.ok(!genRes.isError);
      const created = genRes.structuredContent.created;
      assert.equal(created.length, 2);
      assert.deepEqual(created[0].ingredientNames, ['赛博少女']);
      assert.ok(created[0].width === 1 && created[0].height === 1);
      assert.ok(genRes.structuredContent.warnings.length >= 1, 'should report graceful schema downgrade');

      const baseId = created[0].id;

      // 4. Multi-turn conversational edit
      const editRes = await client.callTool({
        name: 'app_edit_image',
        arguments: {
          imageId: baseId,
          mode: 'edit',
          instruction: '把背景换成金色夕阳云海',
        },
      });
      assert.ok(!editRes.isError);
      const editedImg = editRes.structuredContent.primaryImage;
      assert.equal(editedImg.parentImageId, baseId);
      assert.equal(editedImg.source, 'edit');

      // 5. Brush mask inpainting
      const inpaintRes = await client.callTool({
        name: 'app_edit_image',
        arguments: {
          imageId: editedImg.id,
          mode: 'inpaint',
          instruction: '给人物加上一把透明雨伞',
          maskBase64: `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
        },
      });
      assert.ok(!inpaintRes.isError);
      const inpainted = inpaintRes.structuredContent.primaryImage;
      assert.equal(inpainted.hadMask, true);
      assert.equal(inpainted.source, 'inpaint');
      assert.equal(inpainted.rootImageId, baseId);

      // 6. Upscale 4K
      const upRes = await client.callTool({
        name: 'app_edit_image',
        arguments: {
          imageId: inpainted.id,
          mode: 'upscale',
          imageSize: '4K',
        },
      });
      assert.ok(!upRes.isError);
      assert.equal(upRes.structuredContent.primaryImage.source, 'upscale');
      assert.equal(upRes.structuredContent.primaryImage.imageSize, '4K');

      // 7. Chunked asset read & thumbnails
      const thumbRes = await client.callTool({
        name: 'app_get_thumbnails',
        arguments: { kind: 'image', ids: [baseId, inpainted.id] },
      });
      assert.ok(thumbRes.structuredContent.thumbnails[baseId].startsWith('data:image/'));

      const chunkRes = await client.callTool({
        name: 'app_read_asset_chunk',
        arguments: { kind: 'image', id: baseId, offset: 0 },
      });
      assert.equal(chunkRes.structuredContent.eof, true);
      assert.equal(chunkRes.structuredContent.bytesRead, SAMPLE_PNG_BUF.length);

      // 8. Export image to folder
      const outDir = join(exportRoot, 'exported');
      mkdirSync(outDir, { recursive: true });
      const expRes = await client.callTool({
        name: 'app_export_image',
        arguments: { imageId: inpainted.id, targetDir: outDir, fileName: 'scene_01' },
      });
      assert.ok(existsSync(expRes.structuredContent.exportPath));
      assert.ok(expRes.structuredContent.exportPath.endsWith('scene_01.png'));

      // 9. Switch to OpenAI-compatible chat relay account and run model-visible flow_generate_image
      await client.callTool({
        name: 'app_save_account',
        arguments: {
          label: 'OpenAI 兼容中转站',
          protocol: 'openai-chat',
          authHeaderMode: 'bearer',
          baseUrl: `${mock.baseUrl}/v1`,
          defaultModel: 'gemini-3.1-flash-image-preview',
          apiKey: 'sk-relay-test-7777',
          activate: true,
        },
      });

      const relayRes = await client.callTool({
        name: 'flow_generate_image',
        arguments: {
          prompt: '水墨山水画卷',
          aspectRatio: '16:9',
          exportDir: outDir,
        },
      });
      assert.ok(!relayRes.isError);
      assert.equal(relayRes.structuredContent.images.length, 1);
      assert.ok(existsSync(relayRes.structuredContent.images[0].exportedPaths[0]));

      // 10. Open Flow Studio with empty `{}` (entrypoint launch contract & never leaks bridge token!)
      const openEmpty = await client.callTool({ name: 'open_flow_studio', arguments: {} });
      assert.ok(!openEmpty.isError);
      assert.ok(Array.isArray(openEmpty.structuredContent.projects));
      assert.ok(openEmpty.structuredContent.images.length >= 6);
      assert.equal(openEmpty.structuredContent.bridge.token, '', 'model-visible open_flow_studio must never expose bridge token');
    });
  } finally {
    await mock.close();
    rmSync(exportRoot, { recursive: true, force: true });
  }
});

test('local Chrome sync bridge binds Flow project URL, enforces token & origin, deduplicates synced images, and delivers queued web prompts', async () => {
  const demoProjectId = '11111111-2222-4333-8444-555555555555';
  const demoProjectUrl = `https://flow.google.com/project/${demoProjectId}`;
  await withServer(async (client, dataDir, port) => {
    // Bind a Flow web project URL via preferences
    const bindRes = await client.callTool({
      name: 'app_save_preferences',
      arguments: { boundFlowProjectUrl: demoProjectUrl },
    });
    assert.ok(!bindRes.isError);

    const cfgRes = await client.callTool({ name: 'app_get_bridge_config', arguments: {} });
    assert.ok(!cfgRes.isError);
    const bridge = cfgRes.structuredContent.bridge;
    assert.equal(bridge.running, true);
    assert.equal(bridge.port, port);
    assert.equal(bridge.boundFlowProjectId, demoProjectId);
    assert.ok(bridge.token.startsWith('flw_'));

    // Token file must be 0600
    const tokenFile = join(dataDir, 'secrets', 'bridge.token');
    assert.equal(statSync(tokenFile).mode & 0o777, 0o600);

    // Reject foreign origin
    const evilResp = await fetch(`http://127.0.0.1:${port}/status`, {
      headers: { Origin: 'https://evil.example', 'X-Flow-Bridge-Token': bridge.token },
    });
    assert.equal(evilResp.status, 403);

    // Reject missing/bad token
    const badTokResp = await fetch(`http://127.0.0.1:${port}/status`, {
      headers: { 'X-Flow-Bridge-Token': 'wrong-token' },
    });
    assert.equal(badTokResp.status, 401);

    // Heartbeat with Flow project & live credits
    const hbResp = await fetch(`http://127.0.0.1:${port}/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Flow-Bridge-Token': bridge.token },
      body: JSON.stringify({
        tabUrl: demoProjectUrl,
        flowProjectId: demoProjectId,
        flowProjectTitle: '我的影视分镜项目',
        creditsText: '980 credits',
        autoSync: true,
      }),
    });
    assert.equal(hbResp.status, 200);
    const hbJson = await hbResp.json();
    assert.equal(hbJson.heartbeat.connected, true);
    assert.equal(hbJson.heartbeat.creditsText, '980 credits');

    const beforePoll = await client.callTool({ name: 'app_poll_sync', arguments: { lastRevision: 0 } });
    const revBefore = beforePoll.structuredContent.revision;

    // Sync an artwork from Flow web project (idempotent on duplicate)
    const syncPayload = {
      externalId: 'https://storage.googleapis.com/flow-assets/item-001.png',
      flowProjectId: demoProjectId,
      flowProjectUrl: demoProjectUrl,
      prompt: '雨夜长安城飞檐特写',
      imageDataUrl: `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
    };
    const sync1 = await fetch(`http://127.0.0.1:${port}/sync-item`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Flow-Bridge-Token': bridge.token },
      body: JSON.stringify(syncPayload),
    });
    assert.equal(sync1.status, 201);
    const sync1Json = await sync1.json();
    assert.equal(sync1Json.created, true);

    // Second identical sync must deduplicate cleanly
    const sync2 = await fetch(`http://127.0.0.1:${port}/sync-item`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Flow-Bridge-Token': bridge.token },
      body: JSON.stringify(syncPayload),
    });
    assert.equal(sync2.status, 200);
    const sync2Json = await sync2.json();
    assert.equal(sync2Json.created, false);

    // App live poll detects revision bump and returns synced flow-web image
    const afterPoll = await client.callTool({ name: 'app_poll_sync', arguments: { lastRevision: revBefore } });
    assert.equal(afterPoll.structuredContent.changed, true);
    assert.equal(afterPoll.structuredContent.images.length, 1);
    assert.equal(afterPoll.structuredContent.images[0].source, 'flow-web');
    assert.equal(afterPoll.structuredContent.images[0].flowProjectId, demoProjectId);

    // Queue prompt via model-visible tool -> Chrome fetches pending -> acks submitted -> syncs result -> job auto-completes!
    const qRes = await client.callTool({
      name: 'flow_send_prompt_to_web',
      arguments: { prompt: '电影感雪夜古刹俯拍广角' },
    });
    assert.ok(!qRes.isError);
    const queuedId = qRes.structuredContent.queued.id;

    const pendResp = await fetch(`http://127.0.0.1:${port}/pending-prompts?wait=1000`, {
      headers: { 'X-Flow-Bridge-Token': bridge.token },
    });
    const pendJson = await pendResp.json();
    assert.equal(pendJson.pendingPrompts.length, 1);
    assert.equal(pendJson.pendingPrompts[0].id, queuedId);

    const ackResp = await fetch(`http://127.0.0.1:${port}/pending-prompts/${queuedId}/ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Flow-Bridge-Token': bridge.token },
      body: JSON.stringify({ status: 'submitted', note: '已触发 Flow 网页端生成' }),
    });
    assert.equal(ackResp.status, 200);

    // Simulate newly generated artwork synced back for queuedId
    const syncGenResp = await fetch(`http://127.0.0.1:${port}/sync-item`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Flow-Bridge-Token': bridge.token },
      body: JSON.stringify({
        externalId: 'https://storage.googleapis.com/flow-assets/item-002-generated.png',
        jobId: queuedId,
        flowProjectId: demoProjectId,
        flowProjectUrl: demoProjectUrl,
        prompt: '电影感雪夜古刹俯拍广角',
        imageDataUrl: `data:image/png;base64,${Buffer.concat([SAMPLE_PNG_BUF, Buffer.from('gen2')]).toString('base64')}`,
      }),
    });
    assert.equal(syncGenResp.status, 201);

    const pollDone = await client.callTool({ name: 'app_poll_sync', arguments: { lastRevision: 0 } });
    const finishedJob = pollDone.structuredContent.queuedPrompts.find((q) => q.id === queuedId);
    assert.equal(finishedJob.status, 'completed');
    assert.equal(finishedJob.resultImageIds.length, 1);

    const pendAfter = await (
      await fetch(`http://127.0.0.1:${port}/pending-prompts`, {
        headers: { 'X-Flow-Bridge-Token': bridge.token },
      })
    ).json();
    assert.equal(pendAfter.pendingPrompts.length, 0);
  });
});
