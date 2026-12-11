'use strict';
const $ = id => document.getElementById(id);
// Appearance is a per-browser preference; a phone follows its own system, not the host PC.
// Storage can be blocked in private browsers. Keep sharing and the current choice working then.
const systemAppearance = window.matchMedia('(prefers-color-scheme: dark)');
const appearanceModes = ['System', 'Light', 'Dark'];
let appearanceMode = 'System';
try { const saved = localStorage.getItem('lantoss.appearance'); if (appearanceModes.includes(saved)) appearanceMode = saved; } catch { }
function applyAppearance() {
  document.documentElement.dataset.theme = appearanceMode === 'System' ? (systemAppearance.matches ? 'dark' : 'light') : appearanceMode.toLowerCase();
  for (const mode of appearanceModes) $('appearance-' + mode).setAttribute('aria-pressed', String(mode === appearanceMode));
}
for (const mode of appearanceModes) $('appearance-' + mode).addEventListener('click', () => {
  appearanceMode = mode;
  try { localStorage.setItem('lantoss.appearance', appearanceMode); } catch { }
  applyAppearance();
});
systemAppearance.addEventListener('change', () => { if (appearanceMode === 'System') applyAppearance(); });
applyAppearance();
// Tabs follow the design: Send, Get, Text & links and Folders. Arrow keys move between them.
const tabNames = ['send', 'get',
];
function showTab(name) {
  for (const tab of tabNames) { const on = tab === name; $('tab-' + tab).className = on ? 'tab on' : 'tab'; $('tab-' + tab).setAttribute('aria-selected', String(on)); $('tab-' + tab).tabIndex = on ? 0 : -1; $('panel-' + tab).hidden = !on; }
}
tabNames.forEach((tab, index) => {
  $('tab-' + tab).addEventListener('click', () => showTab(tab));
  $('tab-' + tab).addEventListener('keydown', event => { const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0; if (!step) return; event.preventDefault(); const next = tabNames[(index + step + tabNames.length) % tabNames.length]; showTab(next); $('tab-' + next).focus(); });
});
showTab('send');
function toggleProfile(open = $('profile').hidden) { $('profile').hidden = !open; $('profile-button').setAttribute('aria-expanded', String(open)); if (open) $('profile-name').focus(); }
$('profile-button').addEventListener('click', () => toggleProfile());
$('profile').addEventListener('keydown', event => { if (event.key === 'Escape') { toggleProfile(false); $('profile-button').focus(); } });
document.addEventListener('click', event => { if (!$('profile').hidden && !$('profile').contains(event.target) && !$('profile-button').contains(event.target)) toggleProfile(false); });
const showHost = name => { for (const id of ['device', 'chip-host', 'host-name', 'strip-name', 'profile-host', 'folders-host']) if ($(id)) $(id).textContent = name; };
const photo = name => /\.(jpe?g|png|gif|webp|heic|heif|bmp|avif|tiff?)$/i.test(name);
const fileKind = name => photo(name) ? 'Photo' : name.includes('.') ? name.split('.').pop().toUpperCase().slice(0, 6) : 'File';
$('host-address').textContent = (location.hostname ? location.hostname + ' · ' : '') + 'Home Wi-Fi';

let csrf = '', maxFiles = 100, selected = [], busy = false, activeUploads = new Set(), offerAbort = null, offerId = '', cancelled = false;
let activeSpace = null, activeFolder = '', transferPolling = false, spaceLoad = 0;
const bytes = size => { const units = ['B','KB','MB','GB']; let at = 0; while (size >= 1024 && at < 3) { size /= 1024; at++; } return `${size.toFixed(at ? 1 : 0)} ${units[at]}`; };
function notice(message, error = false) { $('notice').textContent = message; $('notice').className = error ? 'error' : ''; }
const rateText = speed => speed > 0 ? `${bytes(speed)}/s` : 'Measuring…';
const timeText = seconds => seconds < 60 ? `${Math.max(1, Math.ceil(seconds))}s` : `${Math.floor(seconds / 60)}m ${Math.ceil(seconds % 60)}s`;
// Names are shown without hidden formatting characters, so a right-to-left override cannot disguise "gpj.exe" as ".jpg" or flip a message.
const shown = name => name.replace(/(?![‌‍])[\p{Cc}\p{Cf}]/gu, '');
// The PC refuses these names, so they are flagged as soon as they are chosen instead of failing the whole send.
function problem(file) {
  const name = file.name;
  if (name.length > 180) return 'Name is too long (over 180 characters). Rename it first.';
  if (/[\p{Cc}<>:"/\\|?*]|(?![‌‍])\p{Cf}/u.test(name)) return 'Name has hidden or reserved characters. Rename it first.';
  if (name !== name.trim() || name.endsWith('.') || name.toLowerCase().startsWith('.flowshare-')) return 'Name ends with a dot or space. Rename it first.';
  if (/^(con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(name.split('.')[0].trimEnd())) return 'Windows reserves this name. Rename it first.';
  if (file.size > 2147483648) return 'Larger than 2 GiB.';
  return '';
}
const validSelection = () => selected.length > 0 && selected.length <= maxFiles && selected.every(file => !problem(file)) && selected.reduce((sum, file) => sum + file.size, 0) <= 10737418240;
function updateTarget() {
  const readOnly = activeSpace && !activeSpace.canUpload;
  $('files').disabled = busy || !!readOnly;
  $('selection-clear').disabled = busy;
  for (const row of $('selection').children) row.children[row.children.length - 1].disabled = busy;
  $('send').disabled = busy || !!readOnly || !validSelection();
  $('send-title').textContent = activeSpace ? `Upload to ${activeSpace.name}` : 'Send to your PC'; $('send-title').hidden = !activeSpace;
  $('upload-hint').textContent = readOnly ? 'This space is read only. Use PC inbox instead to send files.' : activeSpace ? `Destination: ${activeFolder || 'space root'}. Approve the batch on the PC.` : 'Pick files or photos. Approve the request on your PC.';
}
async function request(path, options = {}) {
  const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...options, headers: { 'X-Lantoss-CSRF': csrf, ...options.headers } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if ((response.status === 401 || (response.status === 403 && body.waiting)) && path !== '/api/session' && path !== '/api/login') { $('sharing').hidden = true; void connect(); }
    throw new Error(body.error || (response.status === 429 ? 'Too many requests. Wait one minute and try again.' : 'This request could not finish. Check hopo on your PC.'));
  }
  return body;
}
let profile = { name: '', picture: '' };
try { const saved = JSON.parse(localStorage.getItem('lantoss.profile') || '{}'); profile = { name: typeof saved.name === 'string' ? saved.name.slice(0, 40) : '', picture: typeof saved.picture === 'string' && saved.picture.startsWith('data:image/jpeg;base64,') ? saved.picture : '' }; } catch { }
function showProfile() {
  $('profile-name').value = profile.name;
  for (const id of ['me-avatar', 'profile-avatar']) {
    const avatar = $(id); avatar.replaceChildren(); avatar.textContent = '';
    if (profile.picture) { const image = document.createElement('img'); image.src = profile.picture; image.alt = ''; avatar.append(image); }
    else avatar.textContent = profile.name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(word => [...word][0]).join('').toUpperCase() || '?';
  }
}
showProfile();
function sendProfile() { return request('/api/profile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: profile.name, picture: profile.picture || null }) }); }
// Pictures are cropped and re-encoded here so only a small JPEG leaves the phone.
function resizePicture(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file); const image = new Image();
    image.onload = () => { const side = Math.min(image.naturalWidth, image.naturalHeight); const canvas = document.createElement('canvas'); canvas.width = canvas.height = 128; canvas.getContext('2d').drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, 128, 128); URL.revokeObjectURL(url); resolve(canvas.toDataURL('image/jpeg', 0.82)); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That picture could not be opened.')); };
    image.src = url;
  });
}
$('profile-picture').addEventListener('change', async () => { const file = $('profile-picture').files[0]; $('profile-picture').value = ''; if (!file) return; try { profile.picture = await resizePicture(file); showProfile(); notice('Press Save to show this picture on the PC.'); } catch (error) { notice(error.message, true); } });
$('profile-clear').addEventListener('click', () => { profile.picture = ''; showProfile(); notice('Press Save to remove your picture from the PC.'); });
$('profile-form').addEventListener('submit', async event => {
  event.preventDefault(); profile.name = $('profile-name').value.trim().slice(0, 40); $('profile-save').disabled = true;
  try { await sendProfile(); try { localStorage.setItem('lantoss.profile', JSON.stringify(profile)); } catch { } showProfile(); toggleProfile(false); notice('Saved. The PC now shows your name' + (profile.picture ? ' and picture.' : '.')); }
  catch (error) { notice(error.message, true); }
  finally { $('profile-save').disabled = false; }
});
let waitTimer = 0, knownPersonal = new Set();
async function connect() {
  try {
    const session = await request('/api/session');
    showHost(session.name);
    maxFiles = session.maxFiles || 100; if (!/blink/.test($('picker-icon').className)) $('picker-detail').textContent = pickerDetail();
    $('login').hidden = session.connected || session.waiting || !session.requiresCode;
    $('waiting').hidden = !session.waiting;
    $('sharing').hidden = !session.connected; $('connected-chip').hidden = !session.connected;
    $('security').textContent = session.encrypted ? 'Encrypted (HTTPS)' + (session.certificate ? ' · certificate ' + session.certificate : '') : 'Not encrypted · use only on trusted Wi-Fi';
    $('pc-chip').className = session.encrypted ? 'chip safe' : 'chip safe open';
    if (!session.connected) $('connection-label').textContent = $('strip-status').textContent = session.waiting ? 'Waiting for Allow on the PC' : session.requiresCode ? 'Access code needed' : 'Not connected';
    if (session.waiting) {
      csrf = session.csrf; $('waiting-host').textContent = session.name;
      if (profile.name || profile.picture) { try { await sendProfile(); } catch { } }
      clearTimeout(waitTimer); waitTimer = setTimeout(() => void connect(), 3000);
      return;
    }
    if (session.connected) {
      csrf = session.csrf;
      $('connection-label').textContent = $('strip-status').textContent = (session.encrypted ? 'Encrypted · ' : 'Not encrypted · ') + (session.requiresCode ? 'code protection on' : 'approved by the PC');
      $('host-picture').hidden = !session.hasPicture;
      if (session.hasPicture) $('host-picture').src = '/api/picture?' + Date.now();
      showProfile();
      if (profile.name || profile.picture) { try { await sendProfile(); } catch { } }
      await refreshFiles();
      await refreshBrowserDevices();
      startTransferPolling();
    }
  } catch (error) { notice(error.message, true); }
}
$('login-form').addEventListener('submit', async event => {
  event.preventDefault(); $('connect').disabled = true;
  try {
    const login = await request('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: $('code').value }) });
    csrf = login.csrf; $('code').value = ''; notice(''); await connect();
  } catch (error) { notice(error.message, true); }
  finally { $('connect').disabled = false; }
});
async function refreshFiles() {
  const files = await request('/api/files');
  const fresh = files.filter(file => file.personal && !knownPersonal.has(file.id));
  if (fresh.length) notice(`${$('device').textContent} sent you ${fresh.length} ${fresh.length === 1 ? 'file' : 'files'}. Find ${fresh.length === 1 ? 'it' : 'them'} under Get from PC.`);
  for (const file of fresh) knownPersonal.add(file.id);
  $('downloads').replaceChildren();
  if (!files.length) {
    const empty = document.createElement('div'); empty.className = 'empty big';
    const title = document.createElement('strong'); title.textContent = 'Nothing shared yet';
    const text = document.createElement('span'); text.textContent = 'On your PC, open Phone & browser and pick files. They’ll show up here to download.';
    empty.append(title, text); $('downloads').append(empty);
  }
  for (const file of files) {
    const row = document.createElement('div'); row.className = photo(file.name) ? 'file-row photo' : 'file-row';
    const details = document.createElement('div');
    const name = document.createElement('div'); name.className = 'file-name'; name.textContent = file.name;
    const meta = document.createElement('div'); meta.className = 'file-meta'; meta.textContent = `${fileKind(file.name)} · ${bytes(file.size)}` + (file.personal ? ' · sent to you' : '');
    details.append(name, meta);
    const download = document.createElement('a'); download.className = 'b p sm'; download.href = '/api/download/' + encodeURIComponent(file.id); download.textContent = 'Download';
    row.append(details, download); $('downloads').append(row);
  }
}
$('refresh').addEventListener('click', () => refreshFiles().catch(error => notice(error.message, true)));
async function pollFiles() { try { if (!$('sharing').hidden && !document.hidden && !busy) await refreshFiles(); } catch { } finally { setTimeout(pollFiles, 8000); } }
setTimeout(pollFiles, 8000);
async function refreshBrowserDevices() {
  const devices = await request('/api/devices');
  $('browser-devices').replaceChildren();
  for (const device of devices) {
    try {
      const url = new URL(device.url);
      if (url.protocol !== 'http:' || (url.port && url.port !== '80') || !/^share-wollvo-[a-f0-9]{16}(?:-\d{1,2})?\.local$/i.test(url.hostname) || url.username || url.password) continue;
      const link = document.createElement('a'); link.className = 'space-card'; link.href = url.href; link.textContent = device.name; $('browser-devices').append(link);
    } catch { }
  }
  $('devices-card').hidden = $('browser-devices').children.length === 0;
}
async function pollBrowserDevices() { try { if (!$('sharing').hidden && !document.hidden) await refreshBrowserDevices(); } catch { } finally { setTimeout(pollBrowserDevices, 15000); } }
setTimeout(pollBrowserDevices, 15000);
async function refreshTransfers() {
  const transfers = await request('/api/transfers');
  $('live-transfers').replaceChildren();
  if (!transfers.length) { const empty = document.createElement('div'); empty.className = 'empty'; empty.textContent = 'Progress, speed and time left appear here while files move.'; $('live-transfers').append(empty); }
  for (const transfer of transfers) {
    const row = document.createElement('div'); row.className = 'transfer-row';
    const title = document.createElement('strong'); title.textContent = `${transfer.direction === 'Sent' ? 'Download' : 'Upload'} · ${transfer.title}`;
    const detail = document.createElement('p'); detail.textContent = `${transfer.state} · ${bytes(transfer.bytes)} / ${bytes(transfer.total)}`;
    const speed = document.createElement('p'); speed.className = 'speed'; speed.textContent = `${transfer.average ? 'Average' : 'Current'}: ${rateText(transfer.bytesPerSecond)}${transfer.remainingSeconds !== null ? ' · ~' + timeText(transfer.remainingSeconds) + ' left' : ''}`;
    const progress = document.createElement('progress'); progress.max = 100; progress.value = transfer.total ? Math.min(100, transfer.bytes * 100 / transfer.total) : transfer.state === 'Completed' ? 100 : 0;
    row.append(title, detail, speed, progress); $('live-transfers').append(row);
  }
}
function startTransferPolling() {
  if (transferPolling) return; transferPolling = true;
  async function tick() { try { if (!$('sharing').hidden) await refreshTransfers(); } catch { } finally { setTimeout(tick, 1000); } }
  void tick();
}
// After Done, iPhone Safari converts every picked video to a full-quality movie, one at a time, and hands the page nothing until the last one is ready (iCloud items download first).
// So wait as long as it takes, with a running clock, and only give up after 30 minutes.
let preparingTimer = 0, preparingClock = 0;
const appleTouch = /iPhone|iPad|iPod/.test(globalThis.navigator?.userAgent || '') || (globalThis.navigator?.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const pickerDetail = () => `Up to ${maxFiles} files · 2 GB each`;
function preparing(on) {
  clearTimeout(preparingTimer); clearInterval(preparingClock);
  $('picker-icon').className = on ? 'picker-icon blink' : 'picker-icon';
  $('picker-title').textContent = on ? 'Getting your files ready…' : 'Choose files or photos';
  $('picker-detail').textContent = on ? 'Big videos take a moment. Tap here to choose again.' : pickerDetail();
  if (!on) return;
  const started = Date.now();
  const tick = () => { const waited = (Date.now() - started) / 1000; $('upload-hint').textContent = `Getting your files ready… ${waited >= 1 ? timeText(waited) + ' so far. ' : ''}` + (appleTouch ? 'iPhone prepares each video, one at a time, before this page can list anything. Long videos take a few minutes; picking fewer at a time starts sending sooner. Keep this page open.' : 'Big videos take a moment. Keep this page open.'); };
  tick(); preparingClock = setInterval(tick, 1000);
  preparingTimer = setTimeout(() => { preparing(false); updateTarget(); }, 1800000);
}
$('files').addEventListener('click', () => { if (!busy) preparing(true); });
$('files').addEventListener('cancel', () => { preparing(false); updateTarget(); });
$('files').addEventListener('change', () => {
  preparing(false);
  if (busy) return;
  // Add more adds to the list; the same file picked again is not added twice.
  const same = (a, b) => a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
  for (const file of Array.from($('files').files)) if (!selected.some(chosen => same(chosen, file))) selected.push(file);
  $('files').value = '';
  selectionChanged();
});
function selectionChanged() {
  showSelection();
  const refused = selected.filter(file => problem(file));
  const invalid = selected.length > maxFiles || selected.reduce((sum, file) => sum + file.size, 0) > 10737418240;
  updateTarget();
  notice(refused.length ? `${refused.length === 1 ? '1 file can' : refused.length + ' files can'}'t be sent: ${shown(refused[0].name).slice(0, 60)}${shown(refused[0].name).length > 60 ? '…' : ''}. ${problem(refused[0])} Remove it with ×.` : invalid ? `Choose up to ${maxFiles} files and 10 GiB total. Remove ${selected.length > maxFiles ? selected.length - maxFiles + ' files' : 'some files'} with ×.` : '', refused.length > 0 || invalid);
}
// Chosen files replace the picker with a list, its total, Add more and Clear. Each row has × to remove that file.
function showSelection() {
  $('selection').replaceChildren();
  selected.forEach((file, index) => {
    const issue = problem(file);
    const row = document.createElement('li'); row.className = (photo(file.name) ? 'file-row photo' : 'file-row') + (issue ? ' refused' : '');
    const details = document.createElement('div');
    const name = document.createElement('div'); name.className = 'file-name'; name.textContent = name.title = shown(file.name);
    const meta = document.createElement('div'); meta.className = 'file-meta'; meta.textContent = issue ? `Can't send · ${issue}` : `${fileKind(file.name)} · ${bytes(file.size)}`;
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'b q sm remove'; remove.textContent = '×'; remove.disabled = busy; remove.setAttribute('aria-label', 'Remove ' + file.name);
    remove.addEventListener('click', () => { if (busy) return; selected.splice(index, 1); selectionChanged(); });
    details.append(name, meta); row.append(details, remove); $('selection').append(row);
  });
  $('picker').hidden = selected.length > 0; $('selection-head').hidden = !selected.length;
  $('selection-summary').textContent = `${selected.length} ${selected.length === 1 ? 'file' : 'files'} · ${bytes(selected.reduce((sum, file) => sum + file.size, 0))}`;
}
$('selection-clear').addEventListener('click', () => { if (busy) return; selected = []; $('files').value = ''; selectionChanged(); });
// Two files go up at the same time (the PC accepts two per batch), so a round trip and the PC's save step don't stall each photo.
const parallelUploads = 2;
function upload(file, index, progress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest(); activeUploads.add(xhr);
    xhr.open('PUT', `/api/uploads/${encodeURIComponent(offerId)}/${index}`);
    xhr.setRequestHeader('X-Lantoss-CSRF', csrf);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = event => progress(index, event.loaded);
    xhr.onloadend = () => activeUploads.delete(xhr);
    xhr.onload = () => { let result = {}; try { result = JSON.parse(xhr.responseText); } catch {} if (xhr.status >= 200 && xhr.status < 300) resolve(result); else reject(new Error(result.error || 'The upload stopped. Check your PC and try again.')); };
    // A file that was moved, deleted or never downloaded (an iCloud photo) fails before any byte is sent; that is not a Wi-Fi problem.
    xhr.onerror = () => file.slice(0, 1).arrayBuffer().then(() => reject(new Error('Connection lost. Keep both devices on the same Wi-Fi.')), () => reject(new Error(`${shown(file.name)} could not be read on this device. If it is in iCloud or was moved, open it once, then choose it again.`)));
    xhr.onabort = () => reject(new Error('Upload cancelled. Files already saved on the PC are kept.'));
    xhr.send(file);
  });
}
$('send').addEventListener('click', async () => {
  if (busy || !validSelection() || (activeSpace && !activeSpace.canUpload)) return;
  busy = true; cancelled = false; offerId = ''; $('send').disabled = true; $('files').disabled = true; $('cancel').hidden = false; $('transfer').hidden = false; $('progress').value = 0; notice('');
  $('transfer-label').textContent = 'Waiting for approval on your PC…';
  try {
    offerAbort = new AbortController();
    const offer = await request('/api/upload-offers', { method: 'POST', signal: offerAbort.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files: selected.map(file => ({ name: file.name, size: file.size })), spaceId: activeSpace ? activeSpace.id : '', folder: activeFolder }) });
    offerAbort = null;
    offerId = offer.id;
    if (cancelled) throw new Error('Upload cancelled.');
    const total = selected.reduce((sum, file) => sum + file.size, 0); const startedAt = performance.now(), loaded = selected.map(() => 0);
    let sampledAt = startedAt, sampledBytes = 0, speed = 0, next = 0;
    const progress = (index, sent) => {
      loaded[index] = sent;
      const amount = loaded.reduce((sum, part) => sum + part, 0), now = performance.now(), elapsed = (now - sampledAt) / 1000;
      if (elapsed >= .25) { speed = Math.max(0, amount - sampledBytes) / elapsed; sampledAt = now; sampledBytes = amount; }
      $('progress').value = total ? amount * 100 / total : 100;
      $('transfer-label').textContent = `${selected[index].name} · ${bytes(amount)} of ${bytes(total)}`;
      $('transfer-speed').textContent = `${rateText(speed)}${speed > 0 && amount < total ? ' · ~' + timeText((total - amount) / speed) + ' left' : amount >= total ? ' · waiting for the PC to finish saving' : ''}`;
    };
    const worker = async () => {
      while (next < selected.length) {
        if (cancelled) throw new Error('Upload cancelled.');
        const index = next++;
        await upload(selected[index], index, progress); loaded[index] = selected[index].size;
      }
    };
    const workers = Array.from({ length: Math.min(parallelUploads, selected.length) }, worker);
    // One failed file stops the other one too, and the error shown is the first one.
    try { await Promise.all(workers); } catch (error) { for (const xhr of activeUploads) xhr.abort(); await Promise.allSettled(workers); throw error; }
    $('progress').value = 100; $('transfer-label').textContent = `${selected.length} ${selected.length === 1 ? 'file saved' : 'files saved'} on your PC.`;
    $('transfer-speed').textContent = `Average upload: ${rateText(total / Math.max(.001, (performance.now() - startedAt) / 1000))}`;
    notice('Done. Your files are saved on the PC.'); selected = []; $('files').value = ''; showSelection(); offerId = '';
  } catch (error) {
    notice(error.message, true); $('transfer-label').textContent = 'Transfer stopped. You can choose files and try again.';
    if (offerId) await request(`/api/uploads/${encodeURIComponent(offerId)}/cancel`, { method: 'POST' }).catch(() => {});
  } finally { busy = false; activeUploads.clear(); offerAbort = null; $('cancel').hidden = true; updateTarget(); void refreshTransfers().catch(() => {}); if (activeSpace) void openSpace(activeSpace, activeFolder).catch(() => {}); }
});
$('cancel').addEventListener('click', () => { cancelled = true; for (const xhr of activeUploads) xhr.abort(); if (offerAbort) offerAbort.abort(); $('transfer-label').textContent = 'Cancelling…'; });
connect();
