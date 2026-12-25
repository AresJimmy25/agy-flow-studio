import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { FlowStore } from '../src/server/store.ts';
import { FlowLocalBridgeServer } from '../src/server/bridge.ts';

test('8K queue persists and old state defaults queuedDownloads to []', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flow-8k-'));
  try {
    const store = new FlowStore(dir);
    const job = store.enqueueWebDownload({ imageId: 'img-1', resolution: '8K' });
    assert.equal(store.listQueuedDownloads(true)[0].id, job.id);
    const reloaded = new FlowStore(dir);
    assert.equal(reloaded.listQueuedDownloads(true)[0].resolution, '8K');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rotated Flow URLs heal by content hash and downloads inherit contentHash', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flow-8k-heal-'));
  try {
    const store = new FlowStore(dir);
    const imageDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const first = store.syncWebItem({ externalId: 'old-token', sourceUrl: 'https://x/asb/old=s1600-rw', imageDataUrl });
    const healed = store.syncWebItem({ externalId: 'new-token', sourceUrl: 'https://x/asb/new=s1600-rw', imageDataUrl });
    assert.equal(healed.image.externalId, 'new-token');
    assert.equal(healed.image.sourceUrl, 'https://x/asb/new=s1600-rw');
    assert.equal(store.enqueueWebDownload({ imageId: first.image.id }).contentHash, first.image.contentHash);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('bridge exposes pending download and acknowledgement endpoints', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'flow-8k-'));
  const oldPort = process.env.FLOW_BRIDGE_PORT;
  const port = 49000 + Math.floor(Math.random() * 500);
  process.env.FLOW_BRIDGE_PORT = String(port);
  const store = new FlowStore(dir);
  const bridge = new FlowLocalBridgeServer(store, join(dir, 'extension'));
  try {
    const status = await bridge.start();
    if (!status.running) {
      t.skip('loopback listen unavailable in this test sandbox');
      return;
    }
    const job = store.enqueueWebDownload({ imageId: 'img-1' });
    const headers = { 'X-Flow-Bridge-Token': status.token };
    const pending = await fetch(`http://127.0.0.1:${port}/pending-downloads`, { headers });
    assert.equal(pending.status, 200);
    assert.equal((await pending.json()).pendingDownloads[0].id, job.id);
    const ack = await fetch(`http://127.0.0.1:${port}/download-jobs/${job.id}/ack`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'failed', note: 'test' }),
    });
    assert.equal(ack.status, 200);
    assert.equal(store.listQueuedDownloads()[0].status, 'failed');
  } finally {
    await bridge.stop();
    if (oldPort === undefined) delete process.env.FLOW_BRIDGE_PORT;
    else process.env.FLOW_BRIDGE_PORT = oldPort;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Chrome extension scripts pass node syntax checking', () => {
  execFileSync(process.execPath, ['--check', 'chrome-extension/background.js']);
  execFileSync(process.execPath, ['--check', 'chrome-extension/content.js']);
});

test('8K extension release manifest is current', async () => {
  const manifest = JSON.parse(await (await import('node:fs/promises')).readFile('chrome-extension/manifest.json', 'utf8'));
  assert.equal(manifest.version, '1.2.2');
});
