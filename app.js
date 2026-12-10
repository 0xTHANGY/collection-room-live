import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const SUPABASE_CDN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
const QR_CDN = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/+esm';
const BUCKET = 'collection-photos';
const DEMO_USER = 'collection-room:v1:user';
const DEMO_ITEM = 'collection-room:v1:item:';
const DEMO_EMAIL = 'collection-room:v1:email:';
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const MiB = 1024 * 1024;
const demo = !SUPABASE_URL.trim() || !SUPABASE_ANON_KEY.trim();
const $ = (id) => document.getElementById(id);
const views = ['room', 'upload', 'share', 'mine', 'missing'];
const dates = new Intl.DateTimeFormat('en', { year: 'numeric', month: 'short', day: 'numeric' });
const dateTimes = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeStyle: 'short' });

let supabase;
let bucket;
let ready = false;
let user = null;
let items = [];
let hasLoaded = false;
let loadFailed = false;
let route;
let live = demo;
let refreshRequested = false;
let refreshing = false;
let detailId;
let shownItems;
let qrRequest = 0;
let previewUrl;
let pendingItem;
let publishing = false;
let publishedDestination;

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // getRandomValues also works when a phone opens a LAN HTTP address.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function readRoute(hash = location.hash) {
  if (!hash || hash === '#/') return { view: 'room', mode: 'public' };
  if (hash === '#/mine') return { view: 'mine' };
  if (hash === '#/upload') return { view: 'upload' };

  const [, page, rawOwner, extra, ...rest] = hash.split('/');
  if (!hash.startsWith('#/') || !UUID.test(rawOwner || '') || rest.length) return { view: 'missing' };
  const owner = rawOwner.toLowerCase();
  if (page === 'room' && (!extra || extra === 'contributions')) {
    return { view: 'room', owner, mode: extra ? 'collection' : 'personal' };
  }
  if (!extra && page === 'share') return { view: 'share', owner };
  if (!extra && page === 'qr') return { view: 'upload', owner };
  return { view: 'missing' };
}

const personalRoute = (owner) => '#/room/' + owner;
const collectionRoute = (owner) => personalRoute(owner) + '/contributions';
const shareRoute = (owner) => '#/share/' + owner;
const qrRoute = (owner) => '#/qr/' + owner;
const authorLabel = (id) => 'Collector \u00B7 ' + id.slice(0, 8);

function pageUrl(hash) {
  return new URL('index.html' + hash, location.href);
}

function feedback(id, message = '', error = false) {
  const node = $(id);
  node.textContent = message;
  node.dataset.error = String(error);
  node.hidden = !message;
}

function current(id, active) {
  if (active) $(id).setAttribute('aria-current', 'page');
  else $(id).removeAttribute('aria-current');
}

function readDemoUser() {
  return JSON.parse(localStorage.getItem(DEMO_USER) || 'null');
}

function renderNavigation() {
  current('nav-public', route.mode === 'public');
  current('nav-mine', route.view === 'mine' || (Boolean(user) && route.owner === user.id));
  $('nav-mine').href = user ? personalRoute(user.id) : '#/mine';
}

function renderIdentity() {
  $('sign-in').hidden = !ready || Boolean(user);
  $('sign-out').hidden = !ready || !user;
  $('auth-status').textContent = user
    ? 'Signed in \u00B7 ' + (user.email || 'Guest ' + user.id.slice(0, 8))
    : 'Signed out';
  $('auth-status').title = $('auth-status').textContent;
  if (!route) return;
  if (route.view === 'mine' || route.view === 'room') renderRoute();
  else {
    renderNavigation();
    if (route.view === 'upload') renderUpload();
  }
  if (user && $('auth-dialog').open) $('auth-dialog').close();
}

function renderRoute() {
  route = readRoute();
  if (route.view === 'mine' && user) {
    history.replaceState(null, '', personalRoute(user.id));
    route = readRoute();
  }

  for (const view of views) $(view + '-view').hidden = view !== route.view;
  renderNavigation();

  if (route.view === 'room') renderRoom();
  if (route.view === 'upload') renderUpload();
  if (route.view === 'share') renderShare();
}

function renderRoom() {
  const { owner, mode } = route;
  const mine = owner && owner === user?.id;
  $('room-context').textContent = owner ? authorLabel(owner) : 'Shared Collection';
  $('room-title').textContent = mode === 'public' ? 'Public Room' :
    mode === 'collection' ? 'Room Exhibit' : mine ? 'My Room' : 'Personal Room';
  const descriptions = {
    public: 'Browse items people have shared. Open one to read its story.',
    personal: 'See the items uploaded by the room owner.',
    collection: 'See all items added to this room, including contributions guests made via the QR code.',
  };
  $('room-description').textContent = descriptions[mode];
  $('room-upload').href = owner && !mine ? qrRoute(owner) : '#/upload';
  $('room-share').href = owner || user ? shareRoute(owner || user.id) : '#/mine';
  $('room-tabs').hidden = !owner;
  if (owner) {
    $('personal-tab').href = personalRoute(owner);
    $('collection-tab').href = collectionRoute(owner);
    current('personal-tab', mode === 'personal');
    current('collection-tab', mode === 'collection');
  }
  renderItems();
}

function photoUrl(path) {
  return demo ? path : bucket.getPublicUrl(path).data.publicUrl;
}

function setTime(node, value, formatter) {
  node.dateTime = value;
  node.textContent = formatter.format(new Date(value));
}

function renderItems() {
  if (route?.view !== 'room') return;
  const { mode, owner } = route;
  const visible = items.filter((item) => mode === 'public' ||
    (mode === 'personal' ? item.user_id : item.room_owner_id) === owner);
  const count = visible.length;
  $('item-count').textContent = hasLoaded ? count + (count === 1 ? ' item' : ' items') : '';
  $('room-empty').hidden = visible.length > 0;
  $('empty-title').textContent = loadFailed ? 'Unable to load items right now' : hasLoaded ? 'No items here yet' : 'Loading items';
  $('empty-text').textContent = loadFailed ? 'We’ll retry automatically when the connection returns.' :
    hasLoaded ? 'Add an item and leave a story in the room.' : '';

  const fingerprint = JSON.stringify(visible.map(({ id, name, story, user_id, room_owner_id, created_at }) =>
    [id, name, story, user_id, room_owner_id, created_at]));
  if (fingerprint === shownItems) return;
  shownItems = fingerprint;
  const cards = visible.map((item) => {
    const card = $('card-template').content.firstElementChild.cloneNode(true);
    card.querySelector('img').src = photoUrl(item.image_path);
    card.querySelector('strong').textContent = item.name;
    card.querySelector('.card-meta span').textContent = authorLabel(item.user_id);
    setTime(card.querySelector('time'), item.created_at, dates);
    card.addEventListener('click', () => openDetail(item.id));
    return card;
  });
  $('item-grid').replaceChildren(...cards);
  if (detailId && $('detail-dialog').open) openDetail(detailId);
}

function openDetail(id) {
  const item = items.find((entry) => entry.id === id);
  if (!item) {
    if ($('detail-dialog').open) $('detail-dialog').close();
    return;
  }
  detailId = id;
  $('detail-title').textContent = item.name;
  $('detail-story').textContent = item.story;
  $('detail-photo').src = photoUrl(item.image_path);
  $('detail-photo').alt = item.name;
  $('detail-author').href = personalRoute(item.user_id);
  $('detail-author').title = item.user_id;
  $('detail-author').textContent = authorLabel(item.user_id);
  setTime($('detail-time'), item.created_at, dateTimes);
  $('detail-room-row').hidden = item.room_owner_id === item.user_id;
  $('detail-room').href = collectionRoute(item.room_owner_id);
  $('detail-room').textContent = authorLabel(item.room_owner_id) + '’s Room';
  if (!$('detail-dialog').open) $('detail-dialog').showModal();
}

function renderSync() {
  $('sync-state').dataset.live = String(live && !loadFailed);
  $('sync-state').textContent = demo ? (loadFailed ? 'Local storage unavailable' : 'Live sync across tabs') :
    live && !loadFailed ? 'Live updates' : 'Waiting to sync';
}

function localItems() {
  const records = [];
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(DEMO_ITEM)) continue;
    const item = JSON.parse(localStorage.getItem(key));
    if (item) records.push(item);
  }
  return records.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
}

async function fetchItems() {
  if (demo) return localItems();
  const results = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase.from('items').select('*')
      .order('created_at', { ascending: false }).order('id', { ascending: false })
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    results.push(...data);
    if (data.length < pageSize) return results;
  }
}

// Coalesce notifications and repeat if a change arrived during a fetch.
async function refresh() {
  if (!demo && !supabase) return;
  refreshRequested = true;
  if (refreshing) return;
  refreshing = true;
  try {
    while (refreshRequested) {
      refreshRequested = false;
      try {
        items = await fetchItems();
        hasLoaded = true;
        loadFailed = false;
      } catch {
        loadFailed = true;
      }
      renderSync();
      renderItems();
    }
  } finally {
    refreshing = false;
  }
}

function subscribe() {
  // DELETE cannot be reliably filtered by room. Always load an authoritative snapshot.
  supabase.channel('collection-room')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'items' }, refresh)
    .subscribe((status) => {
      live = status === 'SUBSCRIBED';
      renderSync();
      if (live || ['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(status)) refresh();
    });

  window.addEventListener('online', refresh);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });
  setInterval(() => {
    if ((!live || loadFailed) && !document.hidden) refresh();
  }, 5000);
}

function showLogin() {
  if (!ready || user || $('auth-dialog').open) return;
  feedback('login-status');
  $('auth-dialog').showModal();
}

function saveDemoUser(email = '') {
  const emailKey = DEMO_EMAIL + email.toLowerCase();
  const id = (email && localStorage.getItem(emailKey)) || uuid();
  if (email) localStorage.setItem(emailKey, id);
  user = { id, email, is_anonymous: !email };
  localStorage.setItem(DEMO_USER, JSON.stringify(user));
  renderIdentity();
}

async function signIn(email) {
  const buttons = [$('anonymous-login'), $('email-login')];
  buttons.forEach((button) => { button.disabled = true; });
  feedback('login-status', email && !demo ? 'Sending sign-in link…' : 'Signing in…');
  try {
    if (demo) {
      saveDemoUser(email);
    } else if (email) {
      const redirect = pageUrl('');
      if (location.hash && location.hash !== '#/') redirect.searchParams.set('returnTo', location.hash);
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: redirect.href },
      });
      if (error) throw error;
      feedback('login-status', 'Sign-in link sent. Check your email.');
    } else {
      const { error } = await supabase.auth.signInAnonymously();
      if (error) throw error;
    }
  } catch (error) {
    feedback('login-status', 'Sign-in failed. ' + error.message, true);
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
  }
}

async function signOut() {
  $('sign-out').disabled = true;
  feedback('notice');
  try {
    if (demo) {
      localStorage.removeItem(DEMO_USER);
      user = null;
      renderIdentity();
    } else {
      const { error } = await supabase.auth.signOut({ scope: 'local' });
      if (error) throw error;
    }
  } catch (error) {
    feedback('notice', 'Sign-out failed. ' + error.message, true);
  } finally {
    $('sign-out').disabled = false;
  }
}

function renderUpload() {
  const invited = Boolean(route.owner);
  const destination = route.owner || user?.id;
  $('upload-context').textContent = invited ? 'QR Code Contribution' : 'Publish Item';
  $('upload-destination').textContent = invited
    ? 'Contributing to ' + authorLabel(destination)
    : 'Your item will appear in your room and in the Public Room.';
  $('upload-back').href = invited ? collectionRoute(destination) : '#/';
  $('upload-back').textContent = invited ? 'Back to Room Exhibit' : 'Back to Public Room';
  $('upload-form').hidden = !user;
  $('upload-gate').hidden = Boolean(user);
  $('upload-login').disabled = !ready;
}

function resetPreview() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = undefined;
  $('photo-preview').hidden = true;
  $('photo-preview').removeAttribute('src');
  $('photo-placeholder').hidden = false;
  $('photo-name').textContent = '';
}

function updatePreview() {
  resetPreview();
  const file = $('photo').files[0];
  if (!file) return;
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 24 * MiB) {
    $('photo').value = '';
    feedback('upload-status', 'Choose a JPG, PNG, or WebP photo up to 24 MiB.', true);
    return;
  }
  feedback('upload-status');
  previewUrl = URL.createObjectURL(file);
  $('photo-preview').src = previewUrl;
  $('photo-preview').hidden = false;
  $('photo-placeholder').hidden = true;
  $('photo-name').textContent = file.name;
}

async function compressPhoto(file) {
  const image = await createImageBitmap(file).catch(() => {
    throw new Error('Unable to read this photo. Try another JPG, PNG, or WebP photo.');
  });
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { alpha: false });
  const limit = demo ? 160 * 1024 : 5 * MiB;
  try {
    for (const edge of [1200, 960, 720, 480]) {
      const scale = Math.min(1, edge / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      for (const quality of [.84, .65, .45]) {
        let blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
        if (blob?.type !== 'image/webp') {
          blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
        }
        if (blob && blob.size <= limit) return blob;
      }
    }
    throw new Error('The photo is still too large after compression. Choose one with smaller dimensions.');
  } finally {
    image.close();
  }
}

function asDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function saveItem(draft) {
  const { blob, attempted: retry, id, user_id, room_owner_id, name, story, image_path } = draft;
  const record = { id, user_id, room_owner_id, name, story, image_path };
  if (demo) {
    record.image_path = await asDataUrl(blob);
    record.created_at = new Date().toISOString();
    localStorage.setItem(DEMO_ITEM + record.id, JSON.stringify(record));
    return;
  }

  if (retry) {
    const { data, error } = await supabase.from('items').select('id').eq('id', draft.id).maybeSingle();
    if (error) throw error;
    if (data) return;
  }
  draft.attempted = true;
  const upload = await bucket.upload(record.image_path, blob, { contentType: blob.type, upsert: false });
  const duplicate = ['409', 'Duplicate', 'ResourceAlreadyExists'].includes(String(upload.error?.statusCode))
    || ['Duplicate', 'ResourceAlreadyExists'].includes(upload.error?.error);
  if (upload.error && !(retry && duplicate)) throw upload.error;
  const { error } = await supabase.from('items').insert(record);
  if (error) throw error;
}

async function publish(event) {
  event.preventDefault();
  if (!user || publishing) return;
  const owner = route.owner || user.id;
  const author = user.id;
  const name = $('item-name').value.trim();
  const story = $('item-story').value.trim();
  const file = $('photo').files[0];
  const initialHash = location.hash;
  if (!name || !story || !file) {
    feedback('upload-status', 'Enter an item name and story, and choose a photo.', true);
    return;
  }
  publishing = true;
  const controls = Array.from($('upload-form').elements);
  controls.forEach((control) => { control.disabled = true; });
  feedback('upload-status', 'Compressing photo and publishing…');
  try {
    if (!pendingItem || pendingItem.file !== file || pendingItem.name !== name || pendingItem.story !== story ||
        pendingItem.user_id !== author || pendingItem.room_owner_id !== owner) {
      const id = uuid();
      const blob = await compressPhoto(file);
      const extension = blob.type === 'image/webp' ? 'webp' : 'jpg';
      pendingItem = {
        id, user_id: author, room_owner_id: owner, name, story,
        image_path: author + '/' + id + '.' + extension,
        blob, file, attempted: false,
      };
    }
    if (user?.id !== author) throw new Error('Your sign-in status changed. Sign in again to publish.');
    await saveItem(pendingItem);
    pendingItem = undefined;
    $('upload-form').reset();
    resetPreview();
    feedback('upload-status');
    refresh();
    if (location.hash === initialHash) {
      publishedDestination = route.owner ? collectionRoute(owner) : '#/';
      location.hash = publishedDestination;
    } else {
      feedback('notice', 'Item published.');
    }
  } catch (error) {
    const message = error.name === 'QuotaExceededError'
      ? 'Browser storage is full. Clear this site’s demo data to continue uploading.'
      : 'Publishing failed. ' + error.message;
    feedback('upload-status', message, true);
  } finally {
    publishing = false;
    controls.forEach((control) => { control.disabled = false; });
  }
}

async function renderShare() {
  const request = ++qrRequest;
  const { owner } = route;
  const target = pageUrl(qrRoute(owner)).href;
  $('share-context').textContent = authorLabel(owner);
  $('share-back').href = personalRoute(owner);
  $('room-url').value = pageUrl(personalRoute(owner)).href;
  $('collection-url').value = pageUrl(collectionRoute(owner)).href;
  $('qr-url').value = target;
  $('qr-entry').href = target;
  $('qr-note').textContent = demo ? 'Demo data is saved in this browser. Adding items from other devices requires Supabase.' :
    'Guests can open the upload page, sign in, and add an item.';
  $('qr-image').hidden = true;
  feedback('qr-status', 'Generating QR code…');
  feedback('copy-status');
  feedback('qr-copy-status');
  try {
    const { default: qrcode } = await import(QR_CDN);
    const code = qrcode(0, 'M');
    code.addData(target);
    code.make();
    if (request !== qrRequest || route.view !== 'share') return;
    $('qr-image').src = code.createDataURL(5);
    $('qr-image').hidden = false;
    feedback('qr-status');
  } catch {
    if (request === qrRequest && route.view === 'share') {
      feedback('qr-status', 'Unable to load the QR code. You can still copy the upload link.', true);
    }
  }
}

async function copyLink(id) {
  const field = $(id);
  const status = id === 'qr-url' ? 'qr-copy-status' : 'copy-status';
  try {
    if (!navigator.clipboard) throw new Error('Clipboard unavailable');
    await navigator.clipboard.writeText(field.value);
    feedback(status, 'Link copied.');
  } catch {
    field.focus();
    field.select();
    const copied = document.execCommand('copy');
    feedback(status, copied ? 'Link copied.' : 'Link selected. Copy it manually.');
  }
}

async function initialize() {
  $('demo-banner').hidden = !demo;
  $('auth-demo-note').hidden = !demo;
  renderRoute();
  renderSync();

  try {
    if (demo) {
      user = readDemoUser();
      window.addEventListener('storage', (event) => {
        if (!event.key || event.key === DEMO_USER) {
          user = readDemoUser();
          renderIdentity();
        }
        if (!event.key || event.key.startsWith(DEMO_ITEM)) refresh();
      });
    } else {
      const query = new URLSearchParams(location.search);
      const callbackHash = new URLSearchParams(location.hash.slice(1));
      const returnTo = query.get('returnTo');
      const callbackError = callbackHash.get('error_description') || query.get('error_description');
      const { createClient } = await import(SUPABASE_CDN);
      supabase = createClient(SUPABASE_URL.trim(), SUPABASE_ANON_KEY.trim(), {
        auth: { flowType: 'implicit', detectSessionInUrl: true },
      });
      bucket = supabase.storage.from(BUCKET);
      const { data, error } = await supabase.auth.getSession();
      user = data?.session?.user || null;
      if (returnTo || callbackHash.has('access_token') || callbackError) {
        query.delete('returnTo');
        query.delete('error');
        query.delete('error_code');
        query.delete('error_description');
        const search = query.size ? '?' + query.toString() : '';
        const destination = returnTo?.startsWith('#/') && readRoute(returnTo).view !== 'missing' ? returnTo : '#/';
        history.replaceState(null, '', location.pathname + search + destination);
        renderRoute();
      }
      if (error || callbackError) feedback('notice', 'Unable to restore your session. ' + (callbackError || error.message), true);
      supabase.auth.onAuthStateChange((_event, session) => {
        user = session?.user || null;
        renderIdentity();
      });
      subscribe();
    }
    ready = true;
    renderIdentity();
    refresh();
  } catch (error) {
    $('auth-status').textContent = 'Sign-in temporarily unavailable';
    feedback('notice', 'Startup failed. ' + error.message, true);
    loadFailed = true;
    renderItems();
    renderSync();
  }
}

for (const id of ['sign-in', 'upload-login', 'mine-login']) $(id).addEventListener('click', showLogin);
$('anonymous-login').addEventListener('click', () => signIn());
$('email-form').addEventListener('submit', (event) => {
  event.preventDefault();
  signIn($('email').value.trim());
});
$('sign-out').addEventListener('click', signOut);
$('photo').addEventListener('change', updatePreview);
$('photo-preview').addEventListener('error', () => {
  resetPreview();
  $('photo').value = '';
  feedback('upload-status', 'Unable to preview this photo. Choose another one.', true);
});
$('upload-form').addEventListener('submit', publish);
for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', () => copyLink(button.dataset.copy));
}
for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}
window.addEventListener('hashchange', () => {
  feedback('notice', location.hash === publishedDestination ? 'Item published.' : '');
  publishedDestination = undefined;
  if ($('detail-dialog').open) $('detail-dialog').close();
  renderRoute();
  window.scrollTo(0, 0);
});

initialize();
