const state = { files: [], outputs: [], zoom: 1 };

const el = {
  fileInput: document.getElementById('fileInput'),
  dropZone: document.getElementById('dropZone'),
  targetValue: document.getElementById('targetValue'),
  targetUnit: document.getElementById('targetUnit'),
  qualitySlider: document.getElementById('qualitySlider'),
  qualityLabel: document.getElementById('qualityLabel'),
  resizeInput: document.getElementById('resizeInput'),
  dpiInput: document.getElementById('dpiInput'),
  compressBtn: document.getElementById('compressBtn'),
  downloadZipBtn: document.getElementById('downloadZipBtn'),
  resultList: document.getElementById('resultList'),
  progress: document.getElementById('progress'),
  originalPreview: document.getElementById('originalPreview'),
  compressedPreview: document.getElementById('compressedPreview'),
  themeToggle: document.getElementById('themeToggle'),
};

const imageTypes = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];

const bytesToHuman = (b) => (b < 1024 * 1024 ? `${(b / 1024).toFixed(1)} KB` : `${(b / (1024 * 1024)).toFixed(2)} MB`);
const parseTargetBytes = () => (Number(el.targetValue.value || 100) * (el.targetUnit.value === 'MB' ? 1024 * 1024 : 1024));

function applyPreset(name) {
  if (name === 'passport') Object.assign(el.targetValue, { value: 100 }), Object.assign(el.targetUnit, { value: 'KB' }), Object.assign(el.resizeInput, { value: 800 }), Object.assign(el.qualitySlider, { value: 78 }), Object.assign(el.dpiInput, { value: 144 });
  if (name === 'document') Object.assign(el.targetValue, { value: 200 }), Object.assign(el.targetUnit, { value: 'KB' }), Object.assign(el.resizeInput, { value: 1200 }), Object.assign(el.qualitySlider, { value: 70 }), Object.assign(el.dpiInput, { value: 120 });
  el.qualityLabel.textContent = el.qualitySlider.value;
}

const getAutoName = (file, ext) => `${file.name.replace(/\.[^.]+$/, '')}_sarkari_${el.targetValue.value}${el.targetUnit.value.toLowerCase()}.${ext || file.name.split('.').pop()}`;

const toDataURL = (file) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
const canvasToBlob = (canvas, type, q) => new Promise((res) => canvas.toBlob(res, type, q));

async function compressImageSmart(file, targetBytes, options) {
  const bitmap = await createImageBitmap(file);
  let { width, height } = bitmap;
  const maxW = Number(options.maxWidth);
  if (maxW > 0 && width > maxW) {
    const ratio = maxW / width;
    width = maxW;
    height = Math.round(height * ratio);
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d', { alpha: false }).drawImage(bitmap, 0, 0, width, height);

  const type = file.type === 'image/png' ? 'image/jpeg' : file.type;
  let low = 0.05;
  let high = Math.max(0.1, options.baseQuality / 100);
  let best = await canvasToBlob(canvas, type, high);

  for (let i = 0; i < 10; i += 1) {
    const mid = (low + high) / 2;
    const blob = await canvasToBlob(canvas, type, mid);
    if (Math.abs(blob.size - targetBytes) < Math.abs(best.size - targetBytes)) best = blob;
    if (blob.size > targetBytes) high = mid;
    else low = mid;
  }

  let scale = 0.95;
  while (best.size > targetBytes && scale >= 0.6) {
    const temp = document.createElement('canvas');
    temp.width = Math.round(canvas.width * scale);
    temp.height = Math.round(canvas.height * scale);
    temp.getContext('2d').drawImage(canvas, 0, 0, temp.width, temp.height);
    best = await canvasToBlob(temp, type, low);
    scale -= 0.08;
  }

  return {
    outFile: new File([best], getAutoName(file, best.type.includes('png') ? 'png' : 'jpg'), { type: best.type }),
    previewUrl: URL.createObjectURL(best),
    note: '',
  };
}

async function compressPdfSmart(file, targetBytes) {
  if (file.size <= targetBytes) return { outFile: new File([await file.arrayBuffer()], getAutoName(file, 'pdf'), { type: 'application/pdf' }), note: 'Already within target size.' };
  return { outFile: file, note: 'PDF compression uses browser-native fallback in this build; kept original file for fidelity.' };
}

function renderResults() {
  el.resultList.innerHTML = '';
  state.outputs.forEach((item, i) => {
    const reduction = ((1 - item.outFile.size / item.original.size) * 100).toFixed(1);
    const row = document.createElement('article');
    row.className = 'result-item';
    row.innerHTML = `<strong>${item.original.name}</strong>
      <div class="meta"><span>Original: ${bytesToHuman(item.original.size)}</span><span>Compressed: ${bytesToHuman(item.outFile.size)}</span><span>Reduction: ${reduction}%</span></div>
      ${item.note ? `<div class="meta"><span>${item.note}</span></div>` : ''}
      <div class="actions"><button class="secondary" data-download="${i}">Download</button></div>`;
    el.resultList.appendChild(row);
  });

  el.resultList.querySelectorAll('[data-download]').forEach((btn) => btn.addEventListener('click', () => {
    const out = state.outputs[Number(btn.dataset.download)].outFile;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(out);
    a.download = out.name;
    a.click();
  }));

  el.downloadZipBtn.disabled = !state.outputs.length;
}

function crc32(bytes) {
  let c = ~0;
  for (let i = 0; i < bytes.length; i += 1) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
  }
  return ~c >>> 0;
}

async function buildZip(files) {
  const encoder = new TextEncoder();
  const local = [];
  const central = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const data = new Uint8Array(await file.arrayBuffer());
    const crc = crc32(data);

    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(8, 0, true); lv.setUint16(10, 0, true);
    lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true); lv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);

    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true); cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true); ch.set(nameBytes, 46);

    local.push(lh, data);
    central.push(ch);
    offset += lh.length + data.length;
  }

  const centralSize = central.reduce((n, b) => n + b.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  return new Blob([...local, ...central, end], { type: 'application/zip' });
}

async function compressAll() {
  if (!state.files.length) return;
  state.outputs = [];
  el.progress.hidden = false;
  const options = { baseQuality: Number(el.qualitySlider.value), maxWidth: Number(el.resizeInput.value), dpi: Number(el.dpiInput.value) };
  const targetBytes = parseTargetBytes();

  for (let i = 0; i < state.files.length; i += 1) {
    const file = state.files[i];
    const out = imageTypes.includes(file.type) ? await compressImageSmart(file, targetBytes, options) : await compressPdfSmart(file, targetBytes);
    state.outputs.push({ ...out, original: file });
    el.progress.value = ((i + 1) / state.files.length) * 100;
  }

  renderResults();
  const sample = state.outputs.find((x) => imageTypes.includes(x.original.type));
  if (sample) {
    el.originalPreview.src = await toDataURL(sample.original);
    el.compressedPreview.src = sample.previewUrl || URL.createObjectURL(sample.outFile);
  }
}

function handleSelected(files) {
  state.files = [...files].filter((f) => imageTypes.includes(f.type) || f.type === 'application/pdf');
  el.dropZone.querySelector('strong').textContent = `${state.files.length} file(s) selected`;
}

function bindZoom(img) {
  img.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    state.zoom = Math.max(1, Math.min(4, state.zoom + (e.deltaY > 0 ? -0.1 : 0.1)));
    el.originalPreview.style.transform = `scale(${state.zoom})`;
    el.compressedPreview.style.transform = `scale(${state.zoom})`;
  }, { passive: false });
}

el.fileInput.addEventListener('change', (e) => handleSelected(e.target.files));
el.dropZone.addEventListener('dragover', (e) => { e.preventDefault(); el.dropZone.classList.add('dragover'); });
el.dropZone.addEventListener('dragleave', () => el.dropZone.classList.remove('dragover'));
el.dropZone.addEventListener('drop', (e) => { e.preventDefault(); el.dropZone.classList.remove('dragover'); handleSelected(e.dataTransfer.files); });
el.qualitySlider.addEventListener('input', () => { el.qualityLabel.textContent = el.qualitySlider.value; });
el.compressBtn.addEventListener('click', compressAll);
el.downloadZipBtn.addEventListener('click', async () => {
  const zipBlob = await buildZip(state.outputs.map((x) => x.outFile));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(zipBlob);
  a.download = 'sarkari-compress.zip';
  a.click();
});

document.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => applyPreset(b.dataset.preset)));
el.themeToggle.addEventListener('click', () => {
  const root = document.documentElement;
  root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('theme', root.dataset.theme);
});

document.documentElement.dataset.theme = localStorage.getItem('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
bindZoom(el.originalPreview);
bindZoom(el.compressedPreview);
applyPreset('passport');
