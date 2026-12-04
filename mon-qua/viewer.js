'use strict';

const nonceLength = 12;
const tagLength = 16;
const release = '286232bc75433200e63b3b3c6506df3d59c5a5aa4f5392d9e8fbdc4d0bc75b64';
const encoder = new TextEncoder();
const packetMagic = encoder.encode('BDAYGZ2\0');
const legacyContext = encoder.encode('hanh-trinh-mot-vi-sao/html/v1');
const gzipContext = encoder.encode('hanh-trinh-mot-vi-sao/html-gzip/v2');
const framePolicy = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data: blob:",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ');

const messages = {
  missing: 'Hãy mở liên kết đầy đủ từ mã QR để xem món quà.',
  unsupported: 'Hãy mở liên kết bằng trình duyệt hỗ trợ HTTPS.',
  unsupportedCompression: 'Hãy cập nhật trình duyệt để mở món quà.',
  loading: 'Đang tải món quà…',
  preparing: 'Đang chuẩn bị phát…',
  failed: 'Chưa mở được món quà. Hãy quét lại mã QR hoặc kiểm tra kết nối.'
};

const message = document.getElementById('message');
const birthdayAt = Date.parse('2026-12-07T00:00:00+07:00');
let opening = false;

async function waitForBirthday() {
  if (new URLSearchParams(location.search).get('birthday') !== '1' || Date.now() >= birthdayAt) return;
  const countdown = document.getElementById('countdown');
  countdown.hidden = false;
  message.textContent = 'Món quà sẽ mở vào 00:00 ngày 07/12.';
  await new Promise(resolve => {
    const update = () => {
      const remaining = Math.max(0, Math.ceil((birthdayAt - Date.now()) / 1000));
      const values = [Math.floor(remaining / 86400), Math.floor(remaining / 3600) % 24,
        Math.floor(remaining / 60) % 60, remaining % 60];
      ['days', 'hours', 'minutes', 'seconds'].forEach((id, index) => {
        document.getElementById(id).textContent = String(values[index]).padStart(2, '0');
      });
      if (remaining === 0) { clearInterval(timer); resolve(); }
    };
    const timer = setInterval(update, 1000);
    update();
  });
  countdown.hidden = true;
}

async function readPayload(response, onProgress = () => {}) {
  const length = Number(response.headers.get('Content-Length'));
  const encoding = response.headers.get('Content-Encoding');
  if (!response.body || !Number.isSafeInteger(length) || length <= 0 || (encoding && encoding !== 'identity')) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    onProgress(bytes.length, bytes.length);
    return bytes;
  }

  const payload = new Uint8Array(length);
  const reader = response.body.getReader();
  let offset = 0;
  onProgress(0, length);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      payload.set(value, offset);
      offset += value.byteLength;
      onProgress(offset, length);
    }
  } finally {
    reader.releaseLock();
  }
  if (offset !== length) throw new Error('Incomplete payload');
  return payload;
}

async function loadPayload() {
  const partCount = 5;
  const parts = new Array(partCount);
  const loaded = new Array(partCount).fill(0);
  const lengths = new Array(partCount).fill(0);
  const controller = new AbortController();
  let cache = null;
  try { cache = await caches.open('birthday-gift-payload-v1'); } catch {}
  let next = 0;
  const updateProgress = (index, bytes, length) => {
    if (controller.signal.aborted) return;
    loaded[index] = bytes;
    lengths[index] = length;
    const received = loaded.reduce((sum, value) => sum + value, 0);
    const total = lengths.every(value => value > 0)
      ? lengths.reduce((sum, value) => sum + value, 0) : 0;
    message.textContent = total
      ? `Đang tải món quà… ${Math.floor(received * 100 / total)}%`
      : `Đang tải món quà… ${(received / 1048576).toFixed(1)} MB`;
  };
  const worker = async () => {
    while (!controller.signal.aborted && next < partCount) {
      const index = next++;
      const filename = index === 0 ? 'payload.bin' : 'payload-' + (index + 1) + '.bin';
      const url = './' + filename + '?v=' + release;
      let response = null;
      try { response = await cache?.match(url); } catch {}
      const cached = Boolean(response?.ok);
      if (!cached) {
        response = await fetch(url, {
          credentials: 'omit', redirect: 'error', cache: 'force-cache',
          signal: controller.signal
        });
      }
      if (!response.ok) throw new Error('Payload unavailable');
      const bytes = await readPayload(response, (count, length) => updateProgress(index, count, length));
      parts[index] = bytes;
      if (cache && !cached) {
        try {
          await cache.put(url, new Response(bytes, {
            headers: { 'Content-Length': String(bytes.length) }
          }));
        } catch {}
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(3, partCount) }, worker));
  } catch (error) {
    controller.abort();
    throw error;
  }
  const payload = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let position = 0;
  for (const part of parts) { payload.set(part, position); position += part.length; }
  return { payload, cache };
}

async function removeCachedPayloads(cache, matchesVersion) {
  if (!cache) return;
  try {
    const directory = new URL('./', location.href);
    const requests = await cache.keys();
    await Promise.all(requests.filter(request => {
      const url = new URL(request.url);
      return url.origin === directory.origin && url.pathname.startsWith(directory.pathname)
        && /\/payload(?:-\d+)?\.bin$/.test(url.pathname)
        && matchesVersion(url.searchParams.get('v'));
    }).map(request => cache.delete(request)));
  } catch {}
}

async function openGift() {
  const fragment = location.hash;
  const storageKey = 'birthday-gift-key:' + location.pathname;
  let savedKey = '';
  try { savedKey = localStorage.getItem(storageKey) || ''; } catch {}
  const match = (fragment || '#k=' + savedKey).match(/^#k=([A-Za-z0-9_-]{43})$/);
  if (!match) return 'missing';
  if (!window.isSecureContext || !crypto.subtle) return 'unsupported';
  try { localStorage.setItem(storageKey, match[1]); } catch {}
  await waitForBirthday();

  message.textContent = messages.loading;
  const base64 = match[1].replace(/-/g, '+').replace(/_/g, '/');
  const rawKey = Uint8Array.from(atob(base64 + '='), character => character.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['decrypt']);
  rawKey.fill(0);
  const { payload, cache } = await loadPayload();
  const compressed = packetMagic.every((byte, index) => payload[index] === byte);
  const offset = compressed ? packetMagic.length : 0;
  if (payload.byteLength <= offset + nonceLength + tagLength) throw new Error('Invalid payload');
  if (compressed && typeof DecompressionStream !== 'function') return 'unsupportedCompression';
  message.textContent = messages.preparing;
  let decrypted;
  try {
    decrypted = await crypto.subtle.decrypt({
      name: 'AES-GCM',
      iv: payload.subarray(offset, offset + nonceLength),
      additionalData: compressed ? gzipContext : legacyContext
    }, key, payload.subarray(offset + nonceLength));
  } catch (error) {
    await removeCachedPayloads(cache, version => version === release);
    throw error;
  }
  const plain = compressed
    ? await new Response(new Blob([decrypted]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    : decrypted;

  const documentText = new TextDecoder('utf-8', { fatal: true }).decode(plain);
  const head = /^\s*<!doctype html>\s*<html(?:\s+[^>]*?)?>\s*<head(?:\s+[^>]*?)?>/i;
  if (!head.test(documentText)) throw new Error('Invalid document');
  await removeCachedPayloads(cache, version => version !== release);
  try { localStorage.setItem(storageKey, match[1]); } catch {}
  const frame = document.createElement('iframe');
  frame.title = 'Hành trình của một vì sao';
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('allow', 'autoplay *; screen-wake-lock *');
  frame.setAttribute('allowfullscreen', '');
  frame.referrerPolicy = 'no-referrer';
  frame.srcdoc = documentText.replace(head, opener =>
    opener + `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${framePolicy}">`);
  document.body.replaceChildren(frame);
  return null;
}

function showGift() {
  if (!message.isConnected || opening) return;
  opening = true;
  openGift().then(result => {
    if (result) message.textContent = messages[result];
  }).catch(() => {
    message.textContent = messages.failed;
  }).finally(() => {
    opening = false;
  });
}

window.addEventListener('hashchange', showGift);
showGift();
