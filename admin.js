'use strict';
const $ = id => document.getElementById(id);
let csrfToken = '';
let authMode = 'login';
let platformState = {};
let pendingRiskAction = null;
const riskAcknowledgements = new Set();
const show = id => $(id).classList.remove('hidden');
const hide = id => $(id).classList.add('hidden');

async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  if (options.method && !['GET', 'HEAD'].includes(options.method.toUpperCase())) headers['X-CSRF-Token'] = csrfToken;
  const response = await fetch(url, { credentials: 'same-origin', ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Permintaan gagal (${response.status})`);
  return data;
}

function setAIFields() {
  const custom = $('aiMode').value === 'custom';
  $('aiCustomFields').classList.toggle('hidden', !custom);
  $('pollinationsInfo').classList.toggle('hidden', custom);
  $('aiEndpoint').required = custom;
  $('aiModel').required = custom;
}

function setStatus(id, message, isError = false) {
  const node = $(id);
  node.textContent = message;
  node.style.color = isError ? '#ff9aa8' : 'var(--cyan)';
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
}

function number(value) { return new Intl.NumberFormat('id-ID').format(Number(value) || 0); }

function setPill(id, label, state) {
  const pill = $(id);
  pill.textContent = label;
  pill.className = `status-pill${state ? ` ${state}` : ''}`;
}

const VALID_PLATFORMS = new Set(['tiktok', 'whatsapp', 'telegram']);
function readRequestedPlatform() {
  const requested = new URLSearchParams(location.hash.replace(/^#/, '')).get('platform');
  return VALID_PLATFORMS.has(requested) ? requested : 'tiktok';
}

function selectPlatform(platform, options = {}) {
  if (!VALID_PLATFORMS.has(platform)) return;
  document.querySelectorAll('[data-platform-nav]').forEach(button => {
    const active = button.dataset.platformNav === platform;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
  });
  document.querySelectorAll('[data-platform-panel]').forEach(panel => {
    panel.classList.toggle('hidden', panel.dataset.platformPanel !== platform);
    panel.setAttribute('aria-hidden', String(panel.dataset.platformPanel !== platform));
  });
  const panel = document.querySelector(`[data-platform-panel="${platform}"]`);
  if (options.updateHash !== false && location.hash !== `#platform=${platform}`) {
    history.replaceState(null, '', `${location.pathname}${location.search}#platform=${platform}`);
  }
  if (options.scroll !== false && panel && !$('dashboard').classList.contains('hidden')) {
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function setupBotInfoPager(panel) {
  if (panel.dataset.pagerReady === 'true') return;
  const head = panel.querySelector('.bot-info-detail-head');
  const facts = panel.querySelector('.bot-info-facts');
  const description = panel.querySelector('.bot-info-description');
  const action = panel.querySelector('.bot-info-action');
  if (!head || !facts || !description || !action) return;
  const headings = [...description.querySelectorAll('h4')];
  const capabilityHeading = headings[0];
  const installHeading = headings[1];
  const capabilityText = capabilityHeading?.nextElementSibling;
  const installList = installHeading?.nextElementSibling;
  const note = description.querySelector('.bot-info-note');
  const pageSpecs = [[head, facts], [capabilityHeading, capabilityText], [installHeading, installList], [note, action]];
  const pages = document.createElement('div');
  pages.className = 'bot-info-pages';
  pages.setAttribute('aria-live', 'polite');
  pageSpecs.forEach((nodes, index) => {
    const page = document.createElement('section');
    page.className = 'bot-info-page' + (index ? ' hidden' : ' active');
    page.dataset.botInfoPage = String(index);
    page.setAttribute('aria-label', 'Halaman ' + (index + 1) + ' dari ' + pageSpecs.length);
    nodes.forEach(node => { if (node) page.appendChild(node); });
    pages.appendChild(page);
  });
  panel.appendChild(pages);
  const controls = document.createElement('div');
  controls.className = 'bot-info-pager';
  controls.innerHTML = '<button class="bot-info-page-arrow bot-info-page-prev" type="button" aria-label="Informasi sebelumnya" disabled><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 5-7 7 7 7"/></svg></button><span class="bot-info-page-count">01 / 04</span><button class="bot-info-page-arrow bot-info-page-next" type="button" aria-label="Informasi selanjutnya"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9.5 5 7 7-7 7"/></svg></button>';
  panel.appendChild(controls);
  let current = 0;
  const pageNodes = [...pages.querySelectorAll('[data-bot-info-page]')];
  const count = controls.querySelector('.bot-info-page-count');
  const prev = controls.querySelector('.bot-info-page-prev');
  const next = controls.querySelector('.bot-info-page-next');
  const show = target => {
    current = Math.max(0, Math.min(pageNodes.length - 1, target));
    pageNodes.forEach((page, index) => {
      const active = index === current;
      page.classList.toggle('hidden', !active);
      page.classList.toggle('active', active);
      page.setAttribute('aria-hidden', String(!active));
    });
    count.textContent = String(current + 1).padStart(2, '0') + ' / ' + String(pageNodes.length).padStart(2, '0');
    prev.disabled = current === 0;
    next.disabled = current === pageNodes.length - 1;
  };
  prev.addEventListener('click', () => show(current - 1));
  next.addEventListener('click', () => show(current + 1));
  panel._showBotInfoPage = show;
  panel.dataset.pagerReady = 'true';
}

document.querySelectorAll('[data-bot-info-panel]').forEach(setupBotInfoPager);
document.querySelectorAll('[data-bot-info-nav]').forEach(button => {
  button.addEventListener('click', () => {
    const selected = button.dataset.botInfoNav;
    document.querySelectorAll('[data-bot-info-nav]').forEach(tab => {
      const active = tab === button;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    });
    document.querySelectorAll('[data-bot-info-panel]').forEach(panel => {
      const active = panel.dataset.botInfoPanel === selected;
      panel.classList.toggle('hidden', !active);
      if (active) panel._showBotInfoPage?.(0);
    });
  });
});

document.querySelectorAll('[data-open-platform]').forEach(button => {
  button.addEventListener('click', () => {
    const platform = button.dataset.openPlatform;
    selectPlatform(platform);
    $('platformHub')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
});

document.querySelectorAll('[data-platform-nav]').forEach(button => {
  button.addEventListener('click', () => selectPlatform(button.dataset.platformNav));
});
window.addEventListener('hashchange', () => {
  if (!$('dashboard').classList.contains('hidden')) selectPlatform(readRequestedPlatform(), { updateHash: false });
});

function updateRiskProgress() {
  const count = riskAcknowledgements.size;
  $('riskProgressText').textContent = `${count} dari 5 dipahami`;
  $('riskProgressBar').style.width = `${count * 20}%`;
  $('confirmRiskBtn').disabled = count !== 5;
}

function openRiskGate(platform, action) {
  pendingRiskAction = { platform, action };
  riskAcknowledgements.clear();
  document.querySelectorAll('.risk-ack').forEach(button => {
    button.disabled = false;
    button.classList.remove('acknowledged');
    button.textContent = 'Paham';
  });
  updateRiskProgress();
  $('riskIntro').textContent = `Platform yang akan disambungkan: ${platform.toUpperCase()}. Baca setiap peringatan, lalu tekan tombol Paham di bagian tersebut.`;
  show('riskBackdrop');
  $('riskDialog').scrollTop = 0;
  $('riskDialog').querySelector('.risk-ack')?.focus();
}

function closeRiskGate(runAction = false) {
  hide('riskBackdrop');
  const pending = pendingRiskAction;
  pendingRiskAction = null;
  riskAcknowledgements.clear();
  if (runAction && pending?.action) pending.action();
}

document.querySelectorAll('.risk-ack').forEach((button, index) => {
  button.addEventListener('click', () => {
    riskAcknowledgements.add(index);
    button.disabled = true;
    button.classList.add('acknowledged');
    button.textContent = '✓ Paham';
    updateRiskProgress();
  });
});
$('confirmRiskBtn').addEventListener('click', () => {
  if (riskAcknowledgements.size !== 5) return;
  closeRiskGate(true);
});
$('cancelRiskBtn').addEventListener('click', () => closeRiskGate(false));
$('cancelRiskBottomBtn').addEventListener('click', () => closeRiskGate(false));
$('riskBackdrop').addEventListener('click', event => {
  if (event.target === $('riskBackdrop')) closeRiskGate(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('riskBackdrop').classList.contains('hidden')) closeRiskGate(false);
});

async function refreshPlatformStates() {
  const data = await api('/api/admin/platforms/status');
  platformState.telegram = data.telegram || {};
  platformState.whatsapp = data.whatsapp || {};
  renderTelegramStatus(platformState.telegram);
  renderWhatsAppStatus(platformState.whatsapp);
}

function renderTelegramStatus(status) {
  if (!status) return;
  const ready = Boolean(status.connected);
  setPill('telegramStatus', ready ? 'TERHUBUNG' : (status.enabled ? 'MENUNGGU' : 'BELUM AKTIF'), ready ? 'good' : status.lastError ? 'bad' : 'wait');
  $('telegramNote').textContent = ready
    ? `Bot @${status.username || 'Telegram'} sedang menerima pesan pribadi.`
    : status.lastError || (status.tokenSet ? 'Token tersimpan. Aktifkan bot untuk mulai menerima pesan.' : 'Token belum disimpan dan bot belum terhubung.');
  $('telegramUsername').textContent = status.username ? `@${status.username}` : 'Belum terdeteksi';
  if ($('telegramEnabled') && !$('telegramEnabled').dataset.dirty) $('telegramEnabled').checked = Boolean(status.enabled);
}

function renderWhatsAppStatus(status) {
  if (!status) return;
  const label = status.connected ? 'TERHUBUNG' : status.status === 'waiting-for-link' ? 'MENUNGGU TAUTAN' : status.enabled ? 'MENYAMBUNG' : 'BELUM DITAUTKAN';
  setPill('whatsappStatus', label, status.connected ? 'good' : status.lastError ? 'bad' : 'wait');
  $('whatsappNote').textContent = status.connected
    ? 'Sesi WhatsApp aktif. Bot siap menerima pesan pribadi.'
    : status.lastError || (status.status === 'waiting-for-link' ? 'Selesaikan tautan pada aplikasi WhatsApp di ponsel.' : 'Belum ada sesi WhatsApp yang aktif.');
  $('whatsappAccount').textContent = status.displayName || status.phoneNumber || (status.connected ? 'Akun tertaut' : 'Belum terdeteksi');
  if (status.pairingCode) {
    show('whatsappPairResult');
    const rawCode = String(status.pairingCode).replace(/[^A-Z0-9]/gi, '').toUpperCase();
    $('whatsappPairCode').textContent = rawCode.length === 8 ? `${rawCode.slice(0, 4)}-${rawCode.slice(4)}` : rawCode;
    $('whatsappPairCode').dataset.rawCode = rawCode;
    $('copyWhatsAppCodeBtn').classList.remove('hidden');
    $('whatsappPairHint').textContent = 'Masukkan kode angka ini di WhatsApp → Perangkat tertaut → Tautkan perangkat → Tautkan dengan nomor telepon.';
  } else if (window.whatsappPairingRequested) {
    show('whatsappPairResult');
    $('whatsappPairCode').textContent = status.lastError ? 'Kode pairing gagal dibuat' : 'Menunggu kode pairing…';
    $('whatsappPairCode').dataset.rawCode = '';
    $('copyWhatsAppCodeBtn').classList.add('hidden');
    $('whatsappPairHint').textContent = status.lastError || 'Sedang menunggu server WhatsApp menyiapkan kode angka.';
  } else if (status.qr) {
    show('whatsappPairResult');
    $('whatsappPairCode').textContent = 'Mode QR aktif';
    $('whatsappPairCode').dataset.rawCode = '';
    $('copyWhatsAppCodeBtn').classList.add('hidden');
    $('whatsappPairHint').textContent = 'Pindai QR atau ketuk gambar untuk memperbesar.';
  } else {
    hide('whatsappPairResult');
    $('copyWhatsAppCodeBtn').classList.add('hidden');
  }
  if (status.qr) {
    $('whatsappQr').src = status.qr;
    show('whatsappQr');
  } else {
    $('whatsappQr').removeAttribute('src');
    hide('whatsappQr');
  }
}

async function loadOverview() {
  const data = await api('/api/admin/overview');
  const overview = data.adminMetrics || {};
  $('metricDatabaseStatus').textContent = data.database?.status === 'connected' ? 'TERHUBUNG' : 'TIDAK TERSEDIA';
  $('metricDatabaseNote').textContent = data.database?.note || 'Status penyimpanan belum dapat dipastikan.';
  $('metricAccounts').textContent = overview.totalAccounts == null ? '—' : number(overview.totalAccounts);
  $('metricAccountsNote').textContent = overview.totalAccounts == null ? 'Perlu akses owner server' : 'Akun terdaftar';
  $('metricToday').textContent = number(overview.activityToday);
  $('metricLogs').textContent = number(overview.totalLogs);
  $('metricPlatforms').textContent = `${number(overview.configuredPlatforms)} / 3`;
  const activityList = $('adminActivityList');
  const recentLogs = Array.isArray(data.logs) ? data.logs.slice(0, 10) : [];
  activityList.innerHTML = recentLogs.length ? recentLogs.map(item => `
    <article class="admin-activity-item"><span class="admin-activity-dot"></span><span><strong>${escapeHtml(item.type || 'Aktivitas')}</strong><small>${escapeHtml(item.message || '')}</small></span><time>${escapeHtml(new Date(item.at).toLocaleString('id-ID', { day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit' }))}</time></article>
  `).join('') : '<p class="muted">Belum ada aktivitas yang tercatat.</p>';
  const bridgePill = $('bridgeStatus');
  bridgePill.textContent = data.bridge.connected ? 'TERHUBUNG' : (data.bridge.configured ? 'BELUM SIAP' : 'BELUM DIATUR');
  bridgePill.className = `status-pill ${data.bridge.connected ? 'good' : 'bad'}`;
  $('bridgeNote').textContent = data.bridge.note;
  const s = data.settings;
  $('bridgeBaseUrl').value = s.bridgeBaseUrl || 'http://tiktok-bridge:8000';
  $('bridgeApiToken').value = '';
  $('webhookSecret').value = '';
  $('clearBridgeToken').checked = false;
  $('clearWebhookSecret').checked = false;
  $('publicBaseUrl').value = s.publicBaseUrl || '';
  $('botEnabled').checked = Boolean(s.botEnabled);
  $('aiEnabled').checked = Boolean(s.aiEnabled);
  $('aiMode').value = s.aiMode || 'pollinations';
  $('aiEndpoint').value = s.aiEndpoint || '';
  $('aiModel').value = s.aiModel || '';
  $('aiApiKey').value = '';
  $('clearAiApiKey').checked = false;
  $('pollinationsApiKey').value = '';
  $('clearPollinationsApiKey').checked = false;
  setAIFields();
  $('fallbackPrefix').value = s.fallbackPrefix || '';
  $('webhookUrl').textContent = `${location.host}${data.bot.webhookPath || '/webhooks/tiktok'}`;
  $('categoryRows').innerHTML = data.catalog.categories.map(category => `
    <article class="category-row"><strong>${escapeHtml(category.name)}</strong><span>${category.count} TOOLS</span></article>
  `).join('');
  platformState.tiktok = data.platforms?.tiktok || {};
  platformState.telegram = data.platforms?.telegram || platformState.telegram;
  platformState.whatsapp = data.platforms?.whatsapp || platformState.whatsapp;
  renderTelegramStatus(platformState.telegram);
  renderWhatsAppStatus(platformState.whatsapp);
}


let ownerChartData={bots:[0,0,0],users:[0,0,0]};
let ownerChartLabels=['TikTok','WhatsApp','Telegram'];
let ownerChartType='bar',ownerChartMode='bots';
function ownerSvg(tag,attrs={}){const node=document.createElementNS('http://www.w3.org/2000/svg',tag);Object.entries(attrs).forEach(([k,v])=>node.setAttribute(k,String(v)));return node;}
function renderOwnerChart(){
 const svg=$('ownerStatusChart'); if(!svg)return; svg.replaceChildren();
 const values=ownerChartMode==='users'?[ownerChartData.users[0]||0]:(ownerChartData.bots||[0,0,0]), labels=ownerChartMode==='users'?['Total pengguna']:ownerChartLabels, max=Math.max(1,...values);
 const colors=['#43b7ff','#4bd7a9','#8aa9ff'];
 if(ownerChartType==='donut'){
  const total=values.reduce((a,b)=>a+b,0);let angle=-Math.PI/2;
  if(values.length===1){svg.append(ownerSvg('circle',{cx:190,cy:120,r:78,fill:colors[0],opacity:.9}));}else values.forEach((v,i)=>{if(!total)return;const next=angle+v/total*Math.PI*2,r=78,cx=190,cy=120,x1=cx+r*Math.cos(angle),y1=cy+r*Math.sin(angle),x2=cx+r*Math.cos(next),y2=cy+r*Math.sin(next);const p=ownerSvg('path',{d:`M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${v/total>.5?1:0} 1 ${x2} ${y2} Z`,fill:colors[i],opacity:.9});svg.append(p);angle=next;});
  svg.append(ownerSvg('circle',{cx:190,cy:120,r:48,fill:'#0b1929'}));const t=ownerSvg('text',{x:190,y:116,'text-anchor':'middle',fill:'#eef7ff','font-size':25,'font-weight':700});t.textContent=String(total);svg.append(t);const sub=ownerSvg('text',{x:190,y:137,'text-anchor':'middle',fill:'#8aa5c0','font-size':10});sub.textContent=ownerChartMode==='bots'?'BOT AKTIF':'PENGGUNA';svg.append(sub);
 }else{
  [0,1,2,3].forEach(n=>{const y=25+n*55;svg.append(ownerSvg('line',{x1:65,y1:y,x2:610,y2:y,stroke:'#29425b','stroke-width':1,'stroke-dasharray':'3 5'}));});
  values.forEach((v,i)=>{const x=130+i*170,h=v/max*150,y=205-h;if(ownerChartType==='bar'){svg.append(ownerSvg('rect',{x,y,width:58,height:Math.max(2,h),rx:7,fill:colors[i],opacity:.88}));}else{const x0=130+i*170; if(i===0)svg.append(ownerSvg('path',{d:`M ${x0} ${y}`,fill:'none',stroke:'#43b7ff','stroke-width':3}));}const label=ownerSvg('text',{x:x+29,y:226,'text-anchor':'middle',fill:'#9bb3ca','font-size':11});label.textContent=labels[i];svg.append(label);const val=ownerSvg('text',{x:x+29,y:Math.max(16,y-9),'text-anchor':'middle',fill:'#eef7ff','font-size':12,'font-weight':700});val.textContent=String(v);svg.append(val);});
  if(ownerChartType==='line'){const pts=values.map((v,i)=>`${130+i*170},${205-v/max*150}`).join(' ');svg.append(ownerSvg('polyline',{points:pts,fill:'none',stroke:'#43b7ff','stroke-width':3,'stroke-linecap':'round','stroke-linejoin':'round'}));values.forEach((v,i)=>svg.append(ownerSvg('circle',{cx:130+i*170,cy:205-v/max*150,r:5,fill:'#43b7ff',stroke:'#0b1929','stroke-width':2})));}
 }
 const legend=$('ownerChartLegend');legend.innerHTML=labels.map((name,i)=>`<span><i style="background:${colors[i]}"></i>${escapeHtml(name)} <b>${number(values[i])}</b></span>`).join('');
 $('ownerChartCaption').textContent=ownerChartMode==='bots'?'Jumlah bot yang benar-benar terhubung pada runtime aktif.':'Jumlah akun terdaftar menurut sumber Supabase Auth.';
}
async function loadOwnerSystemStatus(){
 const data=await api('/api/owner/system-status');
 ownerChartData.bots=[data.platforms.tiktok.connected?1:0,data.platforms.whatsapp.connected?1:0,data.platforms.telegram.connected?1:0];
 ownerChartData.users=[data.totalAccounts||0,0,0];
 $('ownerHealthGrid').innerHTML=data.services.map(item=>`<article class="owner-health-item"><span><i class="${item.ok?'is-ok':'is-warn'}"></i>${escapeHtml(item.name)}</span><b>${escapeHtml(item.status)}</b><small>${escapeHtml(item.note||'')}</small></article>`).join('');
 $('ownerAnalyticsSummary').innerHTML=`<article><small>TOTAL PENGGUNA</small><strong>${number(data.totalAccounts)}</strong></article><article><small>BOT TERHUBUNG</small><strong>${number(ownerChartData.bots.reduce((a,b)=>a+b,0))} / 3</strong></article><article><small>LAYANAN SEHAT</small><strong>${number(data.services.filter(x=>x.ok).length)} / ${number(data.services.length)}</strong></article>`;
 renderOwnerChart();
}
document.querySelectorAll('[data-chart-data]').forEach(b=>b.addEventListener('click',()=>{ownerChartMode=b.dataset.chartData;document.querySelectorAll('[data-chart-data]').forEach(x=>x.classList.toggle('active',x===b));renderOwnerChart();}));
document.querySelectorAll('[data-chart-type]').forEach(b=>b.addEventListener('click',()=>{ownerChartType=b.dataset.chartType;document.querySelectorAll('[data-chart-type]').forEach(x=>x.classList.toggle('active',x===b));renderOwnerChart();}));
document.querySelectorAll('[data-owner-section]').forEach(b=>b.addEventListener('click',()=>{
 const selected=b.dataset.ownerSection;
 document.querySelectorAll('[data-owner-panel]').forEach(p=>{
   const active=p.dataset.ownerPanel===selected;
   p.classList.toggle('active',active);
   p.classList.toggle('hidden',!active);
 });
 const panel=document.querySelector('[data-owner-panel="'+selected+'"]');
 panel?.scrollIntoView({behavior:'smooth',block:'start'});
}));
document.querySelectorAll('[data-owner-back]').forEach(b=>b.addEventListener('click',()=>{
 document.querySelectorAll('[data-owner-panel]').forEach(p=>{p.classList.remove('active');p.classList.add('hidden');});
 $('ownerPanel').scrollIntoView({behavior:'smooth',block:'start'});
}));
$('ownerChartRefresh')?.addEventListener('click',()=>loadOwnerSystemStatus().catch(e=>$('ownerChartCaption').textContent=e.message));

async function loadOwnerOverview() {
  const data = await api('/api/owner/overview');
  $('ownerTotalAccounts').textContent = data.totalAccounts == null ? '—' : number(data.totalAccounts);
  $('ownerAccountNote').textContent = data.note || 'Jumlah akun terdaftar.';
  $('ownerDisplayName').textContent = data.ownerName || 'DAFZZ OWNER';
}

async function refreshState() {
  const state = await api('/api/admin/state');
  csrfToken = state.csrfToken;
  const botConfigRoute = location.pathname === '/bot/config';
  if (state.ownerAuthenticated && !botConfigRoute) {
    hide('authPanel'); hide('dashboard'); show('ownerPanel');
    await Promise.all([loadOwnerOverview(), loadOwnerAccounts(1), loadOwnerSystemStatus().catch(error=>{$('ownerChartCaption').textContent=error.message;})]);
    return;
  }
  hide('ownerPanel');
  if (botConfigRoute && state.ownerAuthenticated) {
    show('authPanel'); hide('dashboard');
    authMode = 'login';
    $('authTitle').textContent = 'Masuk untuk konfigurasi bot';
    $('authDescription').textContent = 'Pilih platform sudah dilakukan. Masuk dengan akun DAFZZ pengguna untuk mengelola bot.';
    $('authHint').textContent = 'Login akun pengguna diperlukan untuk konfigurasi bot.';
    $('authModeToggle').classList.remove('hidden');
    $('authOwnerToggle').classList.add('hidden');
    $('authSubmit').textContent = 'Masuk';
    return;
  }
  if (!state.authenticated) {
    show('authPanel'); hide('dashboard');
    authMode = 'login';
    $('authTitle').textContent = 'Masuk ke akun DAFZZ';
    $('authDescription').textContent = 'Satu akun menyimpan pengaturan dan sesi bot milikmu sendiri.';
    $('authHint').textContent = 'Masukkan username dan password akun DAFZZ.';
    $('authSubmit').textContent = 'Masuk';
    $('authModeToggle').textContent = 'Belum punya akun? Daftar';
    $('authModeToggle').classList.remove('hidden');
    $('authOwnerToggle').classList.remove('hidden');
    $('authOwnerToggle').textContent = 'Masuk sebagai Owner';
    $('adminPassword').setAttribute('autocomplete', 'current-password');
    return;
  }
  hide('authPanel'); show('dashboard');
  await loadOverview();
  await refreshPlatformStates().catch(error => console.warn('[platform-status]', error.message));
  selectPlatform(readRequestedPlatform(), { updateHash: false, scroll: false });
}

async function saveTikTokSettings(body) {
  try {
    await api('/api/admin/settings', { method: 'POST', body: JSON.stringify(body) });
    $('bridgeApiToken').value = '';
    $('webhookSecret').value = '';
    $('aiApiKey').value = '';
    $('clearAiApiKey').checked = false;
    $('pollinationsApiKey').value = '';
    $('clearPollinationsApiKey').checked = false;
    $('clearBridgeToken').checked = false;
    $('clearWebhookSecret').checked = false;
    setStatus('settingsStatus', 'Konfigurasi TikTok berhasil disimpan di server.');
    await loadOverview();
  } catch (error) { setStatus('settingsStatus', error.message, true); }
}

$('authOwnerToggle').addEventListener('click', () => {
  authMode = authMode === 'owner' ? 'login' : 'owner';
  const owner = authMode === 'owner';
  $('authTitle').textContent = owner ? 'Masuk Owner DAFZZ' : 'Masuk ke akun DAFZZ';
  $('authDescription').textContent = owner ? 'Akses khusus pemilik sistem DAFZZ.' : 'Satu akun menyimpan pengaturan dan sesi bot milikmu sendiri.';
  $('authHint').textContent = owner ? 'Masukkan username dan password Owner.' : 'Masukkan username dan password akun DAFZZ.';
  $('authSubmit').textContent = 'Masuk';
  $('authModeToggle').classList.toggle('hidden', owner);
  $('authOwnerToggle').textContent = owner ? 'Kembali ke login pengguna' : 'Masuk sebagai Owner';
  $('adminPassword').setAttribute('autocomplete', 'current-password');
  $('authStatus').textContent = '';
});

$('authModeToggle').addEventListener('click', () => {
  authMode = authMode === 'login' ? 'signup' : 'login';
  $('authTitle').textContent = authMode === 'signup' ? 'Buat akun DAFZZ' : 'Masuk ke akun DAFZZ';
  $('authDescription').textContent = authMode === 'signup'
    ? 'Buat akun sekali. Pengaturan dan koneksi bot akan disimpan terpisah.'
    : 'Masuk untuk membuka pengaturan bot milik akunmu.';
  $('authHint').textContent = authMode === 'signup'
    ? 'Buat username unik 3–24 karakter. Tidak perlu email atau verifikasi email.'
    : 'Masukkan username dan password akun DAFZZ.';
  $('authSubmit').textContent = authMode === 'signup' ? 'Daftar akun' : 'Masuk';
  $('authModeToggle').textContent = authMode === 'signup' ? 'Sudah punya akun? Masuk' : 'Belum punya akun? Daftar';
  $('adminPassword').setAttribute('autocomplete', authMode === 'signup' ? 'new-password' : 'current-password');
  $('authStatus').textContent = '';
});

$('authForm').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const state = await api('/api/admin/state');
    csrfToken = state.csrfToken;
    const body = {
      username: $('accountUsername').value.trim(),
      password: $('adminPassword').value
    };
    const route = authMode === 'signup' ? '/api/admin/signup' : authMode === 'owner' ? '/api/owner/login' : '/api/admin/login';
    const data = await api(route, { method: 'POST', body: JSON.stringify(body) });
    $('adminPassword').value = '';
    setStatus('authStatus', authMode === 'signup' ? 'Akun berhasil dibuat dan masuk.' : 'Berhasil masuk.');
    await refreshState();
  } catch (error) { setStatus('authStatus', error.message, true); }
});

$('settingsForm').addEventListener('submit', event => {
  event.preventDefault();
  const body = {
    bridgeBaseUrl: $('bridgeBaseUrl').value.trim(),
    bridgeApiToken: $('bridgeApiToken').value,
    webhookSecret: $('webhookSecret').value,
    clearBridgeToken: $('clearBridgeToken').checked,
    clearWebhookSecret: $('clearWebhookSecret').checked,
    publicBaseUrl: $('publicBaseUrl').value.trim(),
    botEnabled: $('botEnabled').checked,
    aiEnabled: $('aiEnabled').checked,
    aiMode: $('aiMode').value,
    aiEndpoint: $('aiEndpoint').value.trim(),
    aiModel: $('aiModel').value.trim(),
    aiApiKey: $('aiApiKey').value,
    clearAiApiKey: $('clearAiApiKey').checked,
    pollinationsApiKey: $('pollinationsApiKey').value,
    clearPollinationsApiKey: $('clearPollinationsApiKey').checked,
    fallbackPrefix: $('fallbackPrefix').value.trim()
  };
  const needsAcknowledgement = body.botEnabled && !platformState.tiktok?.riskAcceptedAt;
  if (needsAcknowledgement) {
    openRiskGate('TikTok', () => saveTikTokSettings({ ...body, riskAcknowledged: true }));
  } else {
    saveTikTokSettings(body);
  }
});

$('telegramEnabled').addEventListener('change', () => { $('telegramEnabled').dataset.dirty = '1'; });

$('telegramForm').addEventListener('submit', event => {
  event.preventDefault();
  const enabled = $('telegramEnabled').checked;
  const body = { token: $('telegramToken').value.trim(), enabled };
  const save = async riskAcknowledged => {
    setStatus('telegramFormStatus', enabled ? 'Menyimpan token dan mengaktifkan polling Telegram...' : 'Menyimpan pengaturan Telegram...');
    try {
      const data = await api('/api/admin/platforms/telegram/config', { method: 'POST', body: JSON.stringify({ ...body, riskAcknowledged }) });
      $('telegramToken').value = '';
      $('telegramEnabled').dataset.dirty = '';
      setStatus('telegramFormStatus', data.telegram.connected ? `Terhubung sebagai @${data.telegram.username}.` : 'Pengaturan disimpan. Memulai koneksi Telegram...');
      await refreshPlatformStates();
    } catch (error) { setStatus('telegramFormStatus', error.message, true); }
  };
  if (enabled && !platformState.telegram?.riskAcceptedAt) openRiskGate('Telegram', () => save(true));
  else save(false);
});

$('testTelegramBtn').addEventListener('click', async () => {
  setStatus('telegramFormStatus', 'Memeriksa token ke Telegram...');
  try {
    const data = await api('/api/admin/platforms/telegram/test', { method: 'POST', body: JSON.stringify({ token: $('telegramToken').value.trim() }) });
    setStatus('telegramFormStatus', `Token valid: @${data.bot.username || 'tanpa username'}. ${data.webhookActive ? 'Webhook lama terdeteksi; akan diganti ke polling saat bot diaktifkan.' : 'Polling siap digunakan.'}`);
  } catch (error) { setStatus('telegramFormStatus', error.message, true); }
});

$('pairWhatsAppBtn').addEventListener('click', () => {
  const phoneNumber = $('whatsappPhoneNumber').value.trim();
  if (!phoneNumber) {
    setStatus('whatsappFormStatus', 'Masukkan nomor WhatsApp dengan kode negara untuk meminta kode angka.', true);
    $('whatsappPhoneNumber').focus();
    return;
  }
  openRiskGate('WhatsApp', async () => {
    setStatus('whatsappFormStatus', 'Meminta kode angka WhatsApp...');
    try {
      window.whatsappPairingRequested = true;
    show('whatsappPairResult');
    $('whatsappPairCode').textContent = 'Menyiapkan kode pairing…';
    $('whatsappPairCode').dataset.rawCode = '';
    $('copyWhatsAppCodeBtn').classList.add('hidden');
    const data = await api('/api/admin/platforms/whatsapp/pair', {
        method: 'POST',
        body: JSON.stringify({ phoneNumber, riskAcknowledged: true })
      });
      renderWhatsAppStatus(data.whatsapp);
      if (!data.whatsapp.pairingCode) throw new Error('Server tidak mengirim kode pairing angka.');
      setStatus('whatsappFormStatus', 'Kode pairing berhasil dibuat. Ketuk Salin atau masukkan kode di WhatsApp.');
      await refreshPlatformStates();
    } catch (error) { setStatus('whatsappFormStatus', error.message, true); $('whatsappPairCode').textContent = 'Kode pairing gagal dibuat'; $('whatsappPairCode').dataset.rawCode = ''; $('copyWhatsAppCodeBtn').classList.add('hidden'); await refreshPlatformStates().catch(() => {}); }
  });
});

$('qrWhatsAppBtn').addEventListener('click', () => {
  openRiskGate('WhatsApp QR', async () => {
    setStatus('whatsappFormStatus', 'Menyiapkan QR WhatsApp...');
    try {
      const data = await api('/api/admin/platforms/whatsapp/qr', {
        method: 'POST',
        body: JSON.stringify({ riskAcknowledged: true })
      });
      renderWhatsAppStatus(data.whatsapp);
      setStatus('whatsappFormStatus', data.whatsapp.qr ? 'QR siap. Ketuk gambar QR untuk memperbesar.' : 'QR sedang dibuat. Tekan Perbarui status sebentar lagi.');
      await refreshPlatformStates();
    } catch (error) { setStatus('whatsappFormStatus', error.message, true); }
  });
});

async function copyWhatsAppPairingCode() {
  const code = $('whatsappPairCode').dataset.rawCode || '';
  if (!code) return;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(code);
    } else {
      const field = document.createElement('textarea');
      field.value = code;
      field.setAttribute('readonly', '');
      field.style.position = 'fixed';
      field.style.opacity = '0';
      document.body.appendChild(field);
      field.select();
      const copied = document.execCommand('copy');
      field.remove();
      if (!copied) throw new Error('Salin otomatis tidak didukung browser ini.');
    }
    setStatus('whatsappFormStatus', 'Kode tautan berhasil disalin.');
  } catch (error) { setStatus('whatsappFormStatus', error.message || 'Gagal menyalin kode.', true); }
}
$('copyWhatsAppCodeBtn').addEventListener('click', copyWhatsAppPairingCode);

function openWhatsAppQr() {
  const src = $('whatsappQr').src;
  if (!src) return;
  $('whatsappQrLarge').src = src;
  show('whatsappQrLightbox');
}
$('whatsappQr').addEventListener('click', openWhatsAppQr);
$('whatsappQr').addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openWhatsAppQr(); }
});
$('closeWhatsAppQr').addEventListener('click', () => hide('whatsappQrLightbox'));
$('whatsappQrLightbox').addEventListener('click', event => {
  if (event.target === $('whatsappQrLightbox')) hide('whatsappQrLightbox');
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('whatsappQrLightbox').classList.contains('hidden')) hide('whatsappQrLightbox');
});

$('refreshWhatsAppBtn').addEventListener('click', async () => {
  setStatus('whatsappFormStatus', 'Memeriksa status WhatsApp...');
  try { await refreshPlatformStates(); setStatus('whatsappFormStatus', 'Status WhatsApp diperbarui.'); }
  catch (error) { setStatus('whatsappFormStatus', error.message, true); }
});

$('logoutWhatsAppBtn').addEventListener('click', async () => {
  if (!confirm('Hapus sesi WhatsApp yang tersimpan dan putuskan tautan dari server?')) return;
  setStatus('whatsappFormStatus', 'Menghapus sesi WhatsApp...');
  try {
    await api('/api/admin/platforms/whatsapp/logout', { method: 'POST', body: '{}' });
    await refreshPlatformStates();
    setStatus('whatsappFormStatus', 'Sesi WhatsApp sudah dihapus.');
  } catch (error) { setStatus('whatsappFormStatus', error.message, true); }
});

$('testBridgeBtn').addEventListener('click', async () => {
  setStatus('settingsStatus', 'Menguji koneksi bridge...');
  try {
    const data = await api('/api/admin/test-bridge', { method: 'POST', body: '{}' });
    setStatus('settingsStatus', `Bridge siap. ${JSON.stringify(data.status).slice(0, 240)}`);
    await loadOverview();
  } catch (error) { setStatus('settingsStatus', error.message, true); }
});

$('testAiBtn').addEventListener('click', async () => {
  setStatus('settingsStatus', 'Menguji AI utama dan tiga layanan cadangan...');
  try {
    const data = await api('/api/admin/test-ai', { method: 'POST', body: '{}' });
    setStatus('settingsStatus', `${data.note} ${data.answer}`, !data.ok);
  } catch (error) { setStatus('settingsStatus', error.message, true); }
});

let ownerAccountsPage = 1;
let ownerAccountsHasNext = false;

async function loadOwnerAccounts(page = ownerAccountsPage) {
  const data = await api('/api/owner/accounts?page=' + page);
  ownerAccountsPage = data.page || page;
  ownerAccountsHasNext = (data.users || []).length === 50;
  $('ownerAccountsPage').textContent = 'Halaman ' + ownerAccountsPage;
  $('ownerAccountsPrev').disabled = ownerAccountsPage <= 1;
  $('ownerAccountsNext').disabled = !ownerAccountsHasNext;
  $('ownerAccountsList').innerHTML = (data.users || []).length
    ? data.users.map(user => {
        const created = user.createdAt ? new Date(user.createdAt).toLocaleDateString('id-ID') : '—';
        return '<article class="owner-account-row"><div class="owner-account-details"><strong>' + escapeHtml(user.username) + '</strong><small>Dibuat: ' + escapeHtml(created) + '</small></div><button class="btn owner-delete-btn" type="button" data-delete-user="' + escapeHtml(user.id) + '" data-delete-name="' + escapeHtml(user.username) + '">Hapus akun</button></article>';
      }).join('')
    : '<p class="muted">Belum ada akun pada halaman ini.</p>';
}

$('ownerCreateAccountForm').addEventListener('submit', async event => {
  event.preventDefault();
  const username = $('ownerNewUsername').value.trim();
  const password = $('ownerNewPassword').value;
  const button = $('ownerCreateAccountBtn');
  button.disabled = true;
  try {
    const result = await api('/api/owner/accounts', { method: 'POST', body: JSON.stringify({ username, password }) });
    $('ownerCreateAccountForm').reset();
    $('ownerAccountsStatus').textContent = 'Akun ' + result.user.username + ' berhasil dibuat.';
    ownerAccountsPage = 1;
    await Promise.all([loadOwnerAccounts(1), loadOwnerOverview()]);
  } catch (error) {
    $('ownerAccountsStatus').textContent = error.message;
  } finally { button.disabled = false; }
});

$('ownerAccountsList').addEventListener('click', async event => {
  const button = event.target.closest('[data-delete-user]');
  if (!button) return;
  const username = button.dataset.deleteName || 'akun ini';
  if (!confirm('Hapus akun ' + username + '? Akun tidak dapat dipulihkan melalui dashboard.')) return;
  button.disabled = true;
  try {
    const result = await api('/api/owner/accounts/' + encodeURIComponent(button.dataset.deleteUser), { method: 'DELETE' });
    $('ownerAccountsStatus').textContent = result.note || 'Akun berhasil dihapus.';
    await Promise.all([loadOwnerAccounts(ownerAccountsPage), loadOwnerOverview()]);
  } catch (error) {
    $('ownerAccountsStatus').textContent = error.message;
    button.disabled = false;
  }
});

$('ownerAccountsRefresh').addEventListener('click', async () => {
  try { await loadOwnerAccounts(1); $('ownerAccountsStatus').textContent = 'Daftar akun diperbarui.'; }
  catch (error) { $('ownerAccountsStatus').textContent = error.message; }
});
$('ownerAccountsPrev').addEventListener('click', async () => {
  if (ownerAccountsPage > 1) await loadOwnerAccounts(ownerAccountsPage - 1).catch(error => $('ownerAccountsStatus').textContent = error.message);
});
$('ownerAccountsNext').addEventListener('click', async () => {
  if (ownerAccountsHasNext) await loadOwnerAccounts(ownerAccountsPage + 1).catch(error => $('ownerAccountsStatus').textContent = error.message);
});

$('ownerRefreshBtn').addEventListener('click', async () => {
  try { await Promise.all([loadOwnerOverview(),loadOwnerAccounts(ownerAccountsPage),loadOwnerSystemStatus()]); $('ownerStatus').textContent = 'Data berhasil diperbarui.'; }
  catch (error) { $('ownerStatus').textContent = error.message; }
});
$('ownerLogoutBtn').addEventListener('click', async () => {
  try { await api('/api/owner/logout', { method: 'POST', body: '{}' }); }
  finally { await refreshState(); }
});

$('logoutBtn').addEventListener('click', async () => {
  try { await api('/api/admin/logout', { method: 'POST', body: '{}' }); }
  finally { await refreshState(); }
});

$('switchOwnerBtn')?.addEventListener('click', async () => {
  const button = $('switchOwnerBtn');
  button.disabled = true;
  button.textContent = 'Membuka login Owner…';
  try {
    await api('/api/admin/logout', { method: 'POST', body: '{}' });
    await refreshState();
    $('authOwnerToggle').click();
    $('accountUsername').focus();
  } catch (error) {
    button.disabled = false;
    button.textContent = 'Beralih ke Login Owner';
    $('ownerStatus').textContent = error.message;
  }
});

$('aiMode').addEventListener('change', setAIFields);


const categoryToggle = $('categoryToggle');
categoryToggle?.addEventListener('click', () => {
  const rows = $('categoryRows');
  const expanded = categoryToggle.getAttribute('aria-expanded') === 'true';
  categoryToggle.setAttribute('aria-expanded', String(!expanded));
  rows.classList.toggle('hidden', expanded);
  categoryToggle.textContent = expanded ? 'Tampilkan kategori' : 'Sembunyikan kategori';
});

refreshState().catch(error => {
  show('authPanel');
  $('authTitle').textContent = 'Panel belum siap';
  $('authDescription').textContent = error.message;
});

// Keep QR and pairing status current while the administrator is looking at the panel.
setInterval(() => {
  if (document.visibilityState === 'visible' && !$('dashboard').classList.contains('hidden')) refreshPlatformStates().catch(() => {});
}, 15000);
