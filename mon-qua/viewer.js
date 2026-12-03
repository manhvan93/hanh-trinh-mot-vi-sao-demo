'use strict';

const nonceLength = 12;
const tagLength = 16;
const release = '9507e34c03cacc2932ccd1efc14a7b1a2f9f0abe6682cf482b42cf4c98884afd';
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
  message.textContent = 'Món quà sẽ mở vào 00:00 ngày 07/12, giờ Việt Nam.';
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

async function readPayload(response) {
  const length = Number(response.headers.get('Content-Length'));
  const encoding = response.headers.get('Content-Encoding');
  if (!response.body || !Number.isSafeInteger(length) || length <= 0 || (encoding && encoding !== 'identity')) {
    return new Uint8Array(await response.arrayBuffer());
  }

  const payload = new Uint8Array(length);
  const reader = response.body.getReader();
  let offset = 0;
  let reported = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      payload.set(value, offset);
      offset += value.byteLength;
      const percent = Math.floor(offset * 100 / length);
      if (percent >= reported + 10 && percent < 100) {
        message.textContent = `Đang tải món quà… ${percent}%`;
        reported = percent;
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (offset !== length) throw new Error('Incomplete payload');
  return payload;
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
  const parts = [];
  for (let index = 0; index < 5; index++) {
    const filename = index === 0 ? 'payload.bin' : 'payload-' + (index + 1) + '.bin';
    const response = await fetch('./' + filename + '?v=' + release, {
      credentials: 'omit', redirect: 'error', cache: 'force-cache'
    });
    if (!response.ok) throw new Error('Payload unavailable');
    parts.push(await readPayload(response));
  }
  const payload = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let position = 0;
  for (const part of parts) { payload.set(part, position); position += part.length; }
  const compressed = packetMagic.every((byte, index) => payload[index] === byte);
  const offset = compressed ? packetMagic.length : 0;
  if (payload.byteLength <= offset + nonceLength + tagLength) throw new Error('Invalid payload');
  if (compressed && typeof DecompressionStream !== 'function') return 'unsupportedCompression';
  message.textContent = messages.preparing;
  const decrypted = await crypto.subtle.decrypt({
    name: 'AES-GCM',
    iv: payload.subarray(offset, offset + nonceLength),
    additionalData: compressed ? gzipContext : legacyContext
  }, key, payload.subarray(offset + nonceLength));
  const plain = compressed
    ? await new Response(new Blob([decrypted]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    : decrypted;

  const documentText = new TextDecoder('utf-8', { fatal: true }).decode(plain);
  const head = /^\s*<!doctype html>\s*<html(?:\s+[^>]*?)?>\s*<head(?:\s+[^>]*?)?>/i;
  if (!head.test(documentText)) throw new Error('Invalid document');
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
