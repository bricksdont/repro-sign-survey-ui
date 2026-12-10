// ── State ──────────────────────────────────────────────────────────────────

let record = null; // null = new record
let urlChips = [];
let contactDates = []; // ["YYYY-MM-DD", ...] — kept sorted chronologically, see renderContactDateChips()
let assignees = []; // [email] — self-assign only, see toggleAssignMe()
let signedLanguages = []; // [iso6393 code, ...] — see initLanguageAutocomplete()
let spokenLanguages = []; // [iso6393 code, ...]
let isReadOnly = false;
let heartbeatInterval = null;
let isDirty = false; // true once a field has changed since load/last save — drives the leave-page guard

// ?q=/?assigned=/?available=/?on_modal=/?correspondence=/?followup=/?orphan=/?final=
// from the URL — mirrors datasets-index.html's filter bar, carried through
// to the Back link so returning there restores the same filtered view, and
// used below to recompute the ◀ ▶ navigation subset.
const NAV_FILTER_PARAMS = ['assigned', 'available', 'on_modal', 'correspondence', 'followup', 'orphan', 'final'];
let navQuery = '';
let navFilters = {};
let navOrder = []; // dataset IDs matching navQuery/navFilters, in datasets-index.html's order

// See datasets-overview.js's own copy of this constant/function for why —
// duplicated here for the same reason the FILTERS array below is: this
// file mirrors datasets-overview.js's filtering logic rather than sharing
// it directly.
const FOLLOWUP_THRESHOLD_DAYS = 14;

function followupStatus(d) {
  const dates = Array.isArray(d.contact_dates) ? d.contact_dates : [];
  if (dates.length === 0) return 'never';
  const mostRecentMs = Math.max(...dates.map(ds => new Date(ds).getTime()));
  const daysSinceLast = (Date.now() - mostRecentMs) / (1000 * 60 * 60 * 24);
  if (daysSinceLast < FOLLOWUP_THRESHOLD_DAYS) return 'waiting';
  return dates.length === 1 ? 'reminder_due' : 'unavailable_due';
}

// Mirrors datasets-overview.js's FILTERS array/predicates exactly, so
// navOrder reproduces the same filtered subset the dataset was opened from
// — computed from live data rather than a frozen ID list, same approach as
// paper.html's computeNavOrder() (issue #75).
const FILTERS = [
  {
    param: 'assigned', default: 'all',
    match: (d, v) => {
      if (v === 'all') return true;
      if (v === 'mine') return !!getEmail() && Array.isArray(d.assignees) && d.assignees.includes(getEmail());
      if (v === 'anyone') return Array.isArray(d.assignees) && d.assignees.length > 0;
      if (v === 'nobody') return !Array.isArray(d.assignees) || d.assignees.length === 0;
      return true;
    },
  },
  {
    param: 'available', default: 'all',
    match: (d, v) => v === 'all' || (v === 'unanswered' ? !d.available : d.available === v),
  },
  {
    param: 'on_modal', default: 'all',
    match: (d, v) => v === 'all' || (v === 'unanswered' ? !d.on_modal : d.on_modal === v),
  },
  {
    param: 'correspondence', default: 'all',
    match: (d, v) => {
      if (v === 'all') return true;
      if (v === 'not_contacted') return !d.correspondence;
      const backendValue = { got_reply: 'contacted_got_reply', waiting: 'contacted_waiting' }[v];
      return d.correspondence === backendValue;
    },
  },
  {
    param: 'followup', default: 'all',
    match: (d, v) => v === 'all' || followupStatus(d) === v,
  },
  {
    param: 'orphan', default: 'all',
    match: (d, v) => v === 'all' || (v === 'only' ? d.paperCount === 0 : d.paperCount > 0),
  },
  {
    param: 'final', default: 'all',
    match: (d, v) => v === 'all' || d.hasFinalPaper,
  },
];

// ── Languages ──────────────────────────────────────────────────────────────

// ISO_639_3 ([code, name] pairs, ~7900 entries) comes from js/datasets/
// iso639-3.js, loaded before this file. Split once into a small "signed"
// pool (name contains "Sign Language" — the ISO 639-3 name text already
// tags these, no manual curation needed) and everything else for "spoken".
// Each field is hard-scoped to its own pool — both the dropdown suggestions
// and an exact code/name match typed + Enter/Add — so e.g. a spoken
// language like Mongo can't be added under Signed languages just because
// its exact name was typed.
const ISO_639_3_NAME_BY_CODE = new Map(ISO_639_3);
// Sign languages whose ISO 639-3 name doesn't contain "Sign Language".
const SIGNED_CODES_WITHOUT_SIGN_LANGUAGE_NAME = new Set(['ils', 'sfb']); // International Sign, Langue des signes de Belgique Francophone
const isSignedLanguage = ([code, name]) => /sign language/i.test(name) || SIGNED_CODES_WITHOUT_SIGN_LANGUAGE_NAME.has(code);
const SIGNED_LANGUAGES_POOL = ISO_639_3.filter(isSignedLanguage);
const SPOKEN_LANGUAGES_POOL = ISO_639_3.filter(l => !isSignedLanguage(l));

// Matches the bare code ("sqk"), the bare name ("Albanian Sign Language"),
// or the exact "Name (code)" string the dropdown/chips actually display
// ("Albanian Sign Language (sqk)") — a user who types out what they saw
// rendered, rather than just the code or just the name, should still match.
function findLanguageMatch(pool, rawValue) {
  const v = rawValue.trim().toLowerCase();
  if (!v) return null;
  return pool.find(([code, name]) =>
    code.toLowerCase() === v ||
    name.toLowerCase() === v ||
    `${name} (${code})`.toLowerCase() === v
  ) || null;
}

function renderLanguageChips(containerId, list) {
  const container = document.getElementById(containerId);
  container.innerHTML = '';
  list.forEach((code, i) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = `${ISO_639_3_NAME_BY_CODE.get(code) || code} (${code})`;
    const rm = document.createElement('button');
    rm.className = 'chip-remove'; rm.innerHTML = '&times;'; rm.title = 'Remove';
    rm.addEventListener('click', () => {
      if (isReadOnly) return;
      list.splice(i, 1);
      renderLanguageChips(containerId, list);
      markDirty();
    });
    chip.appendChild(rm);
    container.appendChild(chip);
  });
}

function addLanguageChip(list, containerId, code) {
  if (!code || list.includes(code)) return;
  list.push(code);
  renderLanguageChips(containerId, list);
  markDirty();
}

// Generic dropdown wired to a fixed vocabulary (pool) rather than a
// PocketBase collection (datasets/metrics) or free text (area_of_slp) — no
// "add as new" option, since ISO 639-3 is a closed, externally-defined list.
// getList() reads the live module-level array (not a captured snapshot) so
// it stays correct across populateForm() reassigning signedLanguages/
// spokenLanguages on load.
function initLanguageAutocomplete({ inputId, dropdownId, containerId, addBtnId, pool, getList, showAllOnEmpty, maxResults = pool.length }) {
  const input = document.getElementById(inputId);
  const dropdown = document.getElementById(dropdownId);

  function refresh() {
    const q = input.value.trim().toLowerCase();
    const list = getList();
    dropdown.innerHTML = '';

    // Rather than just hiding the dropdown for an untyped query on a huge
    // pool (Spoken languages) — indistinguishable from the field being
    // broken — show a non-interactive hint explaining why nothing's listed
    // yet, so there's still visible feedback that the field is working.
    if (q === '' && !showAllOnEmpty) {
      const hint = document.createElement('div');
      hint.className = 'suggestion-hint';
      hint.textContent = `Type to search ${pool.length.toLocaleString()} languages…`;
      dropdown.appendChild(hint);
      dropdown.classList.remove('hidden');
      return;
    }

    // Matches the code, the name, or the combined "Name (code)" string —
    // the same three forms findLanguageMatch() accepts for a typed exact
    // add. Without the combined form here, typing exactly what a chip/
    // suggestion displays (e.g. "English (eng)") showed zero suggestions
    // — Add still secretly worked via findLanguageMatch(), but with no
    // dropdown feedback it read as the field not recognizing the value.
    const matches = (q === '' ? pool : pool.filter(([code, name]) =>
      code.toLowerCase().includes(q) ||
      name.toLowerCase().includes(q) ||
      `${name} (${code})`.toLowerCase().includes(q)
    )).filter(([code]) => !list.includes(code)).slice(0, maxResults);

    matches.forEach(([code, name]) => {
      const item = document.createElement('div');
      item.className = 'suggestion-item';
      item.textContent = `${name} (${code})`;
      item.addEventListener('mousedown', e => {
        e.preventDefault();
        addLanguageChip(list, containerId, code);
        input.value = '';
        refresh();
      });
      dropdown.appendChild(item);
    });

    dropdown.classList.toggle('hidden', dropdown.children.length === 0);
  }

  input.addEventListener('focus', refresh);
  input.addEventListener('input', refresh);
  input.addEventListener('blur', () => setTimeout(() => dropdown.classList.add('hidden'), 150));

  document.getElementById(addBtnId).addEventListener('click', () => {
    const match = findLanguageMatch(pool, input.value);
    if (match) { addLanguageChip(getList(), containerId, match[0]); input.value = ''; refresh(); }
  });
  input.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    const match = findLanguageMatch(pool, input.value);
    if (match) { addLanguageChip(getList(), containerId, match[0]); input.value = ''; refresh(); }
  });
}

// ── Bootstrap ─────────────────────────────────────────────────────────────

async function init() {
  requireAuth();
  wireAccountMenu();

  const urlParams = new URLSearchParams(window.location.search);
  navQuery = urlParams.get('q') || '';
  navFilters = {};
  NAV_FILTER_PARAMS.forEach(p => { navFilters[p] = urlParams.get(p) || 'all'; });
  updateBackLink();
  computeNavOrder(); // not awaited — fills in ◀ ▶ / the counter once loaded, doesn't block the rest of the page

  const id = urlParams.get('id');
  if (id) {
    record = await pbGet(`/api/collections/datasets/records/${id}`);
    if (!record) return;
    populateForm(record);
    await acquireLock();
    renderUsedInPapers(record.id); // not awaited — fills in once loaded, doesn't block the rest of the page
  } else {
    document.getElementById('breadcrumb-name').textContent = 'New Dataset';
  }
  updateDatasetNav();
  updateAssignMeButton(); // no-op for a new record (assignees starts empty), but keeps behavior consistent
  wireEvents();
}

// Recomputes navOrder from navQuery/navFilters using the exact same
// predicate datasets-index.html's applyFilters() uses. Needs its own
// pbGetAll('papers') to recompute paperCount/hasFinalPaper per dataset for
// the Orphans/Final-paper filters — same cross-referencing approach as
// datasets-overview.js and dataset.html's own "Used in Papers" section.
async function computeNavOrder() {
  const [datasets, papers] = await Promise.all([pbGetAll('datasets'), pbGetAll('papers')]);
  const withCrossRefs = datasets.map(d => {
    const usedBy = papers.filter(p => Array.isArray(p.datasets) && p.datasets.includes(d.id));
    return { ...d, paperCount: usedBy.length, hasFinalPaper: usedBy.some(p => p.status === 'final') };
  });

  const ql = navQuery.toLowerCase();
  navOrder = withCrossRefs.filter(d => {
    const matchesSearch = !ql || d.name.toLowerCase().includes(ql);
    const matchesFilters = FILTERS.every(f => f.match(d, navFilters[f.param]));
    return matchesSearch && matchesFilters;
  }).map(d => d.id);

  updateDatasetNav();
}

function updateDatasetNav() {
  const pos = record ? navOrder.indexOf(record.id) : -1;
  document.getElementById('dataset-counter').textContent =
    pos >= 0 ? `${pos + 1} / ${navOrder.length}` : '—';
  document.getElementById('prev-dataset').disabled = pos <= 0;
  document.getElementById('next-dataset').disabled = pos < 0 || pos >= navOrder.length - 1;
}

// Builds the ?id=&q=&available=&on_modal=&correspondence=&orphan=&final=
// URL for a given dataset, carrying the current nav filter along (same
// omit-at-default convention as buildFilterQuery() elsewhere).
function buildDatasetUrl(id) {
  const params = new URLSearchParams();
  params.set('id', id);
  if (navQuery) params.set('q', navQuery);
  NAV_FILTER_PARAMS.forEach(p => {
    if (navFilters[p] && navFilters[p] !== 'all') params.set(p, navFilters[p]);
  });
  return `dataset.html?${params.toString()}`;
}

// Unlike paper.html (which swaps records in-place, no full navigation),
// dataset.html loads exactly one record per page — including its own edit
// lock — so ◀ ▶ do a real navigation, reusing the existing lock-acquire/
// release machinery rather than needing a parallel in-place-swap path.
// Since that means no automatic beforeunload prompt fires until the
// navigation actually happens, unsaved changes are handled explicitly here
// first: a plain confirm() offers to save before continuing, matching how
// the rest of this page has no custom dialog UI beyond native browser
// prompts. Cancelling (or a save that fails) keeps the user on the page
// rather than risking a silent discard.
async function goToAdjacentDataset(offset) {
  if (!record) return;
  const pos = navOrder.indexOf(record.id);
  const targetPos = pos + offset;
  if (targetPos < 0 || targetPos >= navOrder.length) return;

  if (isDirty) {
    const shouldSave = confirm('You have unsaved changes. Save them before continuing?');
    if (!shouldSave) return;
    await save();
    if (isDirty) return; // save failed (e.g. empty name, network error) — stay put
  }

  window.location.href = buildDatasetUrl(navOrder[targetPos]);
}

// Updates every link back to datasets-index.html — not just the explicit
// "← Back" link, but also the "Datasets" breadcrumb crumb, which is a
// second, separate <a href="datasets-index.html"> pointing at the same
// place and would otherwise silently drop the filters.
function updateBackLink() {
  const params = new URLSearchParams();
  if (navQuery) params.set('q', navQuery);
  NAV_FILTER_PARAMS.forEach(p => {
    if (navFilters[p] && navFilters[p] !== 'all') params.set(p, navFilters[p]);
  });
  const qs = params.toString();
  const href = `datasets-index.html${qs ? '?' + qs : ''}`;
  document.querySelector('.back-link').href = href;
  document.getElementById('breadcrumb-datasets-link').href = href;
}

// ── Used in Papers ─────────────────────────────────────────────────────────

async function renderUsedInPapers(datasetId) {
  const section = document.getElementById('used-in-papers-section');
  const list = document.getElementById('used-in-papers-list');
  section.classList.remove('hidden');

  const allPapers = await pbGetAll('papers');
  const matches = allPapers.filter(p => Array.isArray(p.datasets) && p.datasets.includes(datasetId));

  list.innerHTML = '';
  if (matches.length === 0) {
    list.innerHTML = '<div class="used-in-papers-empty">No papers reference this dataset yet.</div>';
    return;
  }

  matches.forEach(p => {
    const status = p.status || 'needs_review';
    const badgeClass = status === 'final'    ? 'status-final'
      : status === 'flagged'  ? 'status-flagged'
      : status === 'rejected' ? 'status-rejected'
      : 'status-needs-review';
    const badgeText = status === 'final'    ? '✓ Final'
      : status === 'flagged'  ? '⚑ Flagged'
      : status === 'rejected' ? '✕ Rejected'
      : '● Needs Review';

    const row = document.createElement('div');
    row.className = 'used-in-papers-row';

    const link = document.createElement('a');
    link.href = `paper.html?id=${p.paper_id}`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'used-in-papers-title';
    link.title = p.title || p.paper_id;
    link.textContent = p.title || p.paper_id;

    const badge = document.createElement('span');
    badge.className = `status-badge ${badgeClass}`;
    badge.textContent = badgeText;

    row.appendChild(link);
    row.appendChild(badge);
    list.appendChild(row);
  });
}

// ── Form ───────────────────────────────────────────────────────────────────

function populateForm(r) {
  document.getElementById('breadcrumb-name').textContent = r.name || 'Dataset';
  document.title = `REPRO-SIGN Survey Tool — ${r.name || 'Dataset'}`;
  document.getElementById('field-name').value     = r.name     || '';
  document.getElementById('field-license').value  = r.license  || '';
  document.getElementById('field-comments').value = r.comments || '';
  urlChips = Array.isArray(r.url) ? [...r.url] : (r.url ? [r.url] : []);
  renderUrlChips();
  document.querySelectorAll('input[name="available"]').forEach(radio => {
    radio.checked = radio.value === (r.available || '');
  });
  document.querySelectorAll('input[name="on_modal"]').forEach(radio => {
    radio.checked = radio.value === (r.on_modal || '');
  });
  document.querySelectorAll('input[name="correspondence"]').forEach(radio => {
    radio.checked = radio.value === (r.correspondence || '');
  });
  contactDates = Array.isArray(r.contact_dates) ? [...r.contact_dates].sort() : [];
  renderContactDateChips();
  document.querySelectorAll('input[name="permission_to_reproduce"]').forEach(radio => {
    radio.checked = radio.value === (r.permission_to_reproduce || '');
  });
  document.querySelectorAll('input[name="permission_model_weights"]').forEach(radio => {
    radio.checked = radio.value === (r.permission_model_weights || '');
  });
  assignees = Array.isArray(r.assignees) ? [...r.assignees] : [];
  renderAssigneeChips();
  updateAssignMeButton();
  signedLanguages = Array.isArray(r.signed_languages) ? [...r.signed_languages] : [];
  spokenLanguages = Array.isArray(r.spoken_languages) ? [...r.spoken_languages] : [];
  renderLanguageChips('signed-languages-chips', signedLanguages);
  renderLanguageChips('spoken-languages-chips', spokenLanguages);
}

// ── Assignees ──────────────────────────────────────────────────────────────

// Self-assign only (issue #108): no picker of other users, since a normal
// reviewer token can't list the users collection (see CLAUDE.md). Chips are
// plain display — the only way to change membership is the toggle button
// below, and only for the current user's own email.
function renderAssigneeChips() {
  const container = document.getElementById('assignees-chips');
  container.innerHTML = '';
  assignees.forEach(email => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = email;
    container.appendChild(chip);
  });
}

function updateAssignMeButton() {
  const btn = document.getElementById('assign-me-btn');
  const email = getEmail();
  const amAssigned = !!email && assignees.includes(email);
  btn.setAttribute('aria-pressed', String(amAssigned));
  btn.textContent = amAssigned ? 'Remove myself' : 'Assign myself';
  btn.disabled = !email;
  btn.title = email ? '' : 'Could not determine your email — try logging in again.';
}

function toggleAssignMe() {
  const email = getEmail();
  if (!email) return;
  if (assignees.includes(email)) {
    assignees = assignees.filter(e => e !== email);
  } else {
    assignees.push(email);
  }
  renderAssigneeChips();
  updateAssignMeButton();
  markDirty();
}

function renderUrlChips() {
  const container = document.getElementById('url-chips');
  container.innerHTML = '';
  urlChips.forEach((url, i) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    const link = document.createElement('a');
    link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer';
    link.textContent = url; link.className = 'chip-link';
    chip.appendChild(link);
    const rm = document.createElement('button');
    rm.className = 'chip-remove'; rm.innerHTML = '&times;'; rm.title = 'Remove';
    rm.addEventListener('click', () => {
      if (isReadOnly) return;
      urlChips.splice(i, 1); renderUrlChips();
      markDirty();
    });
    chip.appendChild(rm);
    container.appendChild(chip);
  });
}

function addUrlChip() {
  if (isReadOnly) return;
  const input = document.getElementById('url-input');
  const val = input.value.trim();
  if (val && !urlChips.includes(val)) { urlChips.push(val); renderUrlChips(); markDirty(); }
  input.value = '';
  input.focus();
}

// "YYYY-MM-DD" (the stored/wire format, and what <input type="date"> both
// reads and writes) -> "DD.MM.YYYY" for chip display. Plain string
// reordering rather than a Date object, so there's no timezone conversion
// to worry about for a value that's just a calendar date.
function formatContactDate(iso) {
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

// contactDates is kept sorted chronologically at all times (ISO strings sort
// correctly as plain text) rather than in add order, so the chip list always
// reads oldest → newest regardless of the order dates were entered in.
function renderContactDateChips() {
  const container = document.getElementById('contact-dates-chips');
  container.innerHTML = '';
  contactDates.forEach((iso, i) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    const label = document.createElement('span');
    label.textContent = formatContactDate(iso);
    chip.appendChild(label);
    const rm = document.createElement('button');
    rm.className = 'chip-remove'; rm.innerHTML = '&times;'; rm.title = 'Remove';
    rm.addEventListener('click', () => {
      if (isReadOnly) return;
      contactDates.splice(i, 1); renderContactDateChips();
      markDirty();
    });
    chip.appendChild(rm);
    container.appendChild(chip);
  });
}

function addContactDateChip() {
  if (isReadOnly) return;
  const input = document.getElementById('contact-date-input');
  const val = input.value; // "" if nothing selected — <input type="date"> has no free text to trim
  if (val && !contactDates.includes(val)) {
    contactDates.push(val);
    contactDates.sort();
    renderContactDateChips();
    markDirty();
  }
  input.value = '';
}

// ── Unsaved-changes guard ────────────────────────────────────────────────

function markDirty() {
  isDirty = true;
}

// ── Save ───────────────────────────────────────────────────────────────────

async function save() {
  if (isReadOnly) return;
  const name = document.getElementById('field-name').value.trim();
  if (!name) { document.getElementById('field-name').focus(); return; }

  const payload = {
    name,
    license:                   document.getElementById('field-license').value.trim(),
    url:                       [...urlChips],
    available:                 document.querySelector('input[name="available"]:checked')?.value || '',
    on_modal:                  document.querySelector('input[name="on_modal"]:checked')?.value || '',
    correspondence:            document.querySelector('input[name="correspondence"]:checked')?.value || '',
    contact_dates:             [...contactDates],
    permission_to_reproduce:   document.querySelector('input[name="permission_to_reproduce"]:checked')?.value || '',
    permission_model_weights:  document.querySelector('input[name="permission_model_weights"]:checked')?.value || '',
    assignees:                 [...assignees],
    signed_languages:          [...signedLanguages],
    spoken_languages:          [...spokenLanguages],
    comments:                  document.getElementById('field-comments').value.trim(),
  };

  const saveBtn = document.getElementById('save-btn');
  saveBtn.disabled = true;

  let ok;
  if (record) {
    const result = await pbPatch(`/api/collections/datasets/records/${record.id}`, payload);
    ok = result.ok;
    if (ok) record = { ...record, ...payload };
  } else {
    const res = await fetch(`${PB_URL}/api/collections/datasets/records`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    ok = res.ok;
    if (ok) {
      record = await res.json();
      history.replaceState(null, '', `?id=${record.id}`);
      await acquireLock();
    }
  }

  saveBtn.disabled = false;
  if (ok) {
    isDirty = false;
    document.getElementById('breadcrumb-name').textContent = name;
    document.title = `REPRO-SIGN Survey Tool — ${name}`;
    const confirm = document.getElementById('save-confirm');
    confirm.classList.remove('hidden');
    setTimeout(() => confirm.classList.add('hidden'), 2000);
  }
}

// ── Edit locking ───────────────────────────────────────────────────────────

function isLockExpired(r) {
  if (!r.locked_at) return true;
  return (Date.now() - new Date(r.locked_at).getTime()) > 30 * 60 * 1000;
}

async function acquireLock() {
  if (!record) return;
  const ours    = record.locked_by === getUserId();
  const expired = isLockExpired(record);
  if (record.locked_by && !ours && !expired) { setReadOnly(true); return; }

  const { ok } = await pbPatch(
    `/api/collections/datasets/records/${record.id}`,
    { locked_by: getUserId(), locked_at: new Date().toISOString() }
  );
  if (!ok) setReadOnly(true);
  else startHeartbeat();
}

async function releaseLock() {
  stopHeartbeat();
  if (!record || isReadOnly) return;
  await pbPatch(`/api/collections/datasets/records/${record.id}`,
    { locked_by: '', locked_at: null });
}

function startHeartbeat() {
  stopHeartbeat();
  heartbeatInterval = setInterval(() => {
    if (record) pbPatch(`/api/collections/datasets/records/${record.id}`,
      { locked_at: new Date().toISOString() });
  }, 60_000);
}

function stopHeartbeat() {
  if (heartbeatInterval) { clearInterval(heartbeatInterval); heartbeatInterval = null; }
}

function setReadOnly(ro) {
  isReadOnly = ro;
  document.getElementById('locked-notice').classList.toggle('hidden', !ro);
  ['field-name', 'field-license', 'url-input', 'field-comments'].forEach(id => {
    document.getElementById(id).disabled = ro;
  });
  document.querySelectorAll('input[name="available"]').forEach(r => r.disabled = ro);
  document.querySelectorAll('input[name="on_modal"]').forEach(r => r.disabled = ro);
  document.querySelectorAll('input[name="correspondence"]').forEach(r => r.disabled = ro);
  document.querySelectorAll('input[name="permission_to_reproduce"]').forEach(r => r.disabled = ro);
  document.querySelectorAll('input[name="permission_model_weights"]').forEach(r => r.disabled = ro);
  document.getElementById('add-url-btn').disabled = ro;
  document.getElementById('contact-date-input').disabled = ro;
  document.getElementById('add-contact-date-btn').disabled = ro;
  document.getElementById('signed-language-input').disabled = ro;
  document.getElementById('add-signed-language-btn').disabled = ro;
  document.getElementById('spoken-language-input').disabled = ro;
  document.getElementById('add-spoken-language-btn').disabled = ro;
  document.getElementById('save-btn').disabled    = ro;
  // Only re-enable if it was actually assignable (getEmail() present) —
  // updateAssignMeButton() already handles that disabled state otherwise.
  if (ro) document.getElementById('assign-me-btn').disabled = true;
  else updateAssignMeButton();
}

// ── Account menu ───────────────────────────────────────────────────────────

function wireAccountMenu() {
  document.getElementById('account-email').textContent =
    getEmail() || getUserId() || 'Unknown user';
  document.getElementById('account-btn').addEventListener('click', e => {
    e.stopPropagation();
    document.getElementById('account-dropdown').classList.toggle('hidden');
  });
  document.getElementById('logout-btn').addEventListener('click', () => {
    logout(); window.location.href = 'login.html';
  });
  document.addEventListener('click', () => {
    document.getElementById('account-dropdown').classList.add('hidden');
  });
}

// ── Events ─────────────────────────────────────────────────────────────────

function wireEvents() {
  document.getElementById('save-btn').addEventListener('click', save);
  document.getElementById('prev-dataset').addEventListener('click', () => goToAdjacentDataset(-1));
  document.getElementById('next-dataset').addEventListener('click', () => goToAdjacentDataset(1));
  document.getElementById('add-url-btn').addEventListener('click', addUrlChip);
  document.getElementById('add-contact-date-btn').addEventListener('click', addContactDateChip);
  document.getElementById('assign-me-btn').addEventListener('click', toggleAssignMe);
  document.getElementById('url-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') addUrlChip();
  });
  document.getElementById('contact-date-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') addContactDateChip();
  });
  document.getElementById('field-name').addEventListener('keydown', e => {
    if (e.key === 'Enter') save();
  });

  ['field-name', 'field-license', 'field-comments'].forEach(id => {
    document.getElementById(id).addEventListener('input', markDirty);
  });
  document.querySelectorAll('input[name="available"]').forEach(radio => {
    radio.addEventListener('change', markDirty);
  });
  document.querySelectorAll('input[name="on_modal"]').forEach(radio => {
    radio.addEventListener('change', markDirty);
  });
  document.querySelectorAll('input[name="correspondence"]').forEach(radio => {
    radio.addEventListener('change', markDirty);
  });
  document.querySelectorAll('input[name="permission_to_reproduce"]').forEach(radio => {
    radio.addEventListener('change', markDirty);
  });
  document.querySelectorAll('input[name="permission_model_weights"]').forEach(radio => {
    radio.addEventListener('change', markDirty);
  });

  // Signed languages' pool is small (~140 entries, every ISO 639-3 name
  // containing "Sign Language") so it shows all of them on focus, uncapped
  // (maxResults defaults to pool.length) — the dropdown's own 180px
  // max-height + scroll handles display, same as Area of SLP's 12-entry
  // list just with more to scroll through. Spoken languages' pool is nearly
  // the full ISO 639-3 list (~7700), far too many to dump on focus, so it
  // shows a "type to search" hint until a query narrows it — and a typed
  // search there still caps at 40 results, since an unbounded match count
  // against ~7700 entries would be its own scroll-forever problem.
  initLanguageAutocomplete({
    inputId: 'signed-language-input',
    dropdownId: 'signed-language-suggestions',
    containerId: 'signed-languages-chips',
    addBtnId: 'add-signed-language-btn',
    pool: SIGNED_LANGUAGES_POOL,
    getList: () => signedLanguages,
    showAllOnEmpty: true,
  });
  initLanguageAutocomplete({
    inputId: 'spoken-language-input',
    dropdownId: 'spoken-language-suggestions',
    containerId: 'spoken-languages-chips',
    addBtnId: 'add-spoken-language-btn',
    pool: SPOKEN_LANGUAGES_POOL,
    getList: () => spokenLanguages,
    showAllOnEmpty: false,
    maxResults: 40,
  });
}

window.addEventListener('beforeunload', e => {
  if (isDirty && !isReadOnly) {
    e.preventDefault();
    e.returnValue = '';
  }

  // Don't release the lock (or stop the heartbeat that keeps it alive) while
  // there are unsaved changes — the user may cancel the prompt above and
  // keep editing. If they leave anyway, the lock is left to expire via the
  // existing 30-minute inactivity rule rather than being released early.
  if (!record || isReadOnly || isDirty) return;
  stopHeartbeat();
  fetch(`${PB_URL}/api/collections/datasets/records/${record.id}`, {
    method: 'PATCH', keepalive: true,
    headers: { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ locked_by: '', locked_at: null }),
  });
});

// ── Start ──────────────────────────────────────────────────────────────────

init();
