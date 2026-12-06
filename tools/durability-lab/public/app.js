/* global document, localStorage, fetch, AbortSignal, URLSearchParams, setTimeout, clearTimeout */
const STORAGE_KEY = 'ibanking_durability_token';
const BARRIER_TARGETS = [
  { target: 'journal_entries', dbLabel: 'ledger_db' },
  { target: 'fund_reservations', dbLabel: 'account_db' },
  { target: 'university_inbox', dbLabel: 'payment_db' },
  { target: 'confirmation_operations', dbLabel: 'tuition_db' },
];

let barrierExpiryTimer = null;

const state = {
  token: null,
  tokenInput: '',
  showSecret: false,
  unlocking: false,
  error: '',
  actionStatus: '',
  scenarios: [],
  datasets: [],
  datasetLabels: {},
  selectedScenarioId: 'F01',
  modalScenario: null,
  showLockModal: false,
  showAllDatasets: false,
  paymentIdFilter: '',
  knownPaymentIds: [],
  activeDataset: 'payments',
  loadingQuery: false,
  result: null,
  barrier: { active: false, target: null, expiresAt: null },
  barrierBusy: false,
  race: {
    studentId: 'DEMO001',
    payer1: { username: 'demo', password: '', paymentId: '', otp: '', email: '' },
    payer2: { username: '', password: '', paymentId: '', otp: '', email: '' },
    busy: false,
  },
};

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'className') {
      node.className = v;
    } else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (k === 'checked') {
      node.checked = Boolean(v);
    } else if (k === 'value') {
      node.value = v;
    } else {
      node.setAttribute(k, String(v));
    }
  }
  const items = Array.isArray(children) ? children : [children];
  for (const child of items) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

async function apiRequest(url, token, options = {}) {
  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers: {
        authorization: `Bearer ${token}`,
        ...(options.body ? { 'content-type': 'application/json' } : {}),
        ...(options.headers ?? {}),
      },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new Error('Durability Lab server is unreachable.');
  }

  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body?.error?.message ?? `HTTP ${response.status}`;
    const err = new Error(message);
    err.status = response.status;
    throw err;
  }
  return body;
}

function clearBarrierExpiryTimer() {
  if (barrierExpiryTimer !== null) {
    clearTimeout(barrierExpiryTimer);
    barrierExpiryTimer = null;
  }
}

function scheduleBarrierExpirySync(barrier) {
  clearBarrierExpiryTimer();
  if (!barrier?.active || !barrier?.expiresAt) {
    return;
  }
  const expiresMs = new Date(barrier.expiresAt).getTime();
  const delayMs = Number.isFinite(expiresMs) ? Math.max(0, expiresMs - Date.now()) + 200 : 20200;
  barrierExpiryTimer = setTimeout(async () => {
    barrierExpiryTimer = null;
    if (!state.token) {
      state.barrier = { active: false, target: null, expiresAt: null };
      render();
      return;
    }
    try {
      const latest = await apiRequest('/api/durability/barrier', state.token);
      state.barrier = latest;
      if (!latest.active) {
        state.actionStatus = 'Table lock timeout expired and was automatically released.';
      } else {
        scheduleBarrierExpirySync(latest);
      }
    } catch {
      state.barrier = { active: false, target: null, expiresAt: null };
    }
    render();
  }, delayMs);
}

function handleApiError(err, whileUnlocked) {
  if (whileUnlocked && (err.status === 401 || err.status === 403)) {
    clearBarrierExpiryTimer();
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    state.token = null;
    state.showLockModal = false;
    state.result = null;
    state.actionStatus = '';
  }
  state.error = err instanceof Error ? err.message : 'Request failed.';
}

async function loadMetadataAndInitial(token) {
  const meta = await apiRequest('/api/durability/scenarios', token);
  state.scenarios = meta.scenarios ?? [];
  state.datasets = meta.datasets ?? [];
  state.datasetLabels = meta.datasetLabels ?? {};
  state.barrier = await apiRequest('/api/durability/barrier', token);
  scheduleBarrierExpirySync(state.barrier);
  await runInspection(token, state.activeDataset, state.paymentIdFilter);
}

async function runInspection(token, dataset, paymentId = state.paymentIdFilter) {
  state.loadingQuery = true;
  state.error = '';
  state.activeDataset = dataset;
  render();
  try {
    const params = new URLSearchParams({ dataset });
    if (paymentId && paymentId.trim()) params.set('paymentId', paymentId.trim());
    const data = await apiRequest(`/api/durability/inspect?${params.toString()}`, token);
    state.result = data;
    if (dataset === 'payments' && !paymentId?.trim()) {
      state.knownPaymentIds = data.rows
        .map((r) => r.payment_id)
        .filter((v) => typeof v === 'string');
    }
  } catch (err) {
    handleApiError(err, true);
  } finally {
    state.loadingQuery = false;
    render();
  }
}

async function handleUnlock(e) {
  e.preventDefault();
  const candidate = state.tokenInput.trim();
  if (!candidate) {
    state.error = 'Enter ADMIN_API_TOKEN.';
    render();
    return;
  }
  state.unlocking = true;
  state.error = '';
  render();
  try {
    await loadMetadataAndInitial(candidate);
    state.token = candidate;
    state.tokenInput = '';
    try {
      localStorage.setItem(STORAGE_KEY, candidate);
    } catch {
      // ignore
    }
  } catch (err) {
    handleApiError(err, false);
  } finally {
    state.unlocking = false;
    render();
  }
}

function handleLock() {
  clearBarrierExpiryTimer();
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  state.token = null;
  state.showLockModal = false;
  state.barrier = { active: false, target: null, expiresAt: null };
  state.result = null;
  state.actionStatus = '';
  state.error = '';
  render();
}

async function triggerHoldBarrier(target) {
  state.error = '';
  state.barrierBusy = true;
  state.actionStatus = `Acquiring lock on ${target}...`;
  render();
  try {
    state.barrier = await apiRequest('/api/durability/barrier', state.token, {
      method: 'POST',
      body: JSON.stringify({ action: 'hold', target, durationSeconds: 20 }),
    });
    scheduleBarrierExpirySync(state.barrier);
    state.actionStatus = `Held SHARE lock on ${target} until ${state.barrier.expiresAt}`;
  } catch (err) {
    handleApiError(err, true);
  } finally {
    state.barrierBusy = false;
  }
  render();
}

async function triggerReleaseBarrier() {
  const releasedTarget = state.barrier.target;
  clearBarrierExpiryTimer();
  state.error = '';
  state.barrierBusy = true;
  render();
  try {
    state.barrier = await apiRequest('/api/durability/barrier', state.token, {
      method: 'POST',
      body: JSON.stringify({ action: 'release' }),
    });
    state.actionStatus = releasedTarget
      ? `Released ${releasedTarget} lock.`
      : 'Table lock released.';
  } catch (err) {
    handleApiError(err, true);
  } finally {
    state.barrierBusy = false;
  }
  render();
}

async function triggerReplay(mode) {
  const id = state.paymentIdFilter.trim();
  if (!id) {
    state.error = 'Enter or select a Payment ID first.';
    render();
    return;
  }
  state.error = '';
  state.actionStatus = `Replaying ${mode} callback for ${id}...`;
  render();
  try {
    const res = await apiRequest('/api/durability/replay-callback', state.token, {
      method: 'POST',
      body: JSON.stringify({ paymentId: id, mode }),
    });
    state.actionStatus = `Callback replay (${res.mode}) returned HTTP ${res.httpStatus} (eventId ${res.eventId})`;
    await runInspection(state.token, state.activeDataset);
  } catch (err) {
    handleApiError(err, true);
    render();
  }
}

async function triggerRedrive(kind, targetId) {
  state.error = '';
  state.actionStatus = `Recording a recovery request for ${kind} ${targetId}…`;
  render();
  try {
    await apiRequest('/api/durability/redrive', state.token, {
      method: 'POST',
      body: JSON.stringify({ kind, targetId }),
    });
    state.actionStatus = `Recovery request recorded for ${kind} ${targetId}. The work schedule is unchanged.`;
    await runInspection(state.token, state.activeDataset);
  } catch (err) {
    handleApiError(err, true);
    render();
  }
}

async function triggerRaceInitiate() {
  const { studentId, payer1, payer2 } = state.race;
  if (
    !payer1.username.trim() ||
    !payer1.password ||
    !payer2.username.trim() ||
    !payer2.password
  ) {
    state.error = 'Enter username and password for both Payer 1 and Payer 2.';
    render();
    return;
  }
  state.error = '';
  state.race.busy = true;
  state.actionStatus = `Initiating two PENDING_OTP payments for ${studentId || 'DEMO001'}...`;
  render();
  try {
    const res = await apiRequest('/api/durability/race/initiate', state.token, {
      method: 'POST',
      body: JSON.stringify({
        studentId: studentId.trim() || 'DEMO001',
        payer1: { username: payer1.username.trim(), password: payer1.password },
        payer2: { username: payer2.username.trim(), password: payer2.password },
      }),
    });
    state.race.payer1.paymentId = res.payer1.paymentId;
    state.race.payer1.email = res.payer1.email ?? '';
    state.race.payer2.paymentId = res.payer2.paymentId;
    state.race.payer2.email = res.payer2.email ?? '';
    state.actionStatus = `Initiated P1 (${res.payer1.username}: ${res.payer1.paymentId}${res.payer1.email ? `, OTP -> ${res.payer1.email}` : ''}) & P2 (${res.payer2.username}: ${res.payer2.paymentId}${res.payer2.email ? `, OTP -> ${res.payer2.email}` : ''}). Read OTPs in Mailpit (:8025).`;
    await runInspection(state.token, 'payments');
  } catch (err) {
    handleApiError(err, true);
  } finally {
    state.race.busy = false;
    render();
  }
}

async function triggerRaceFire() {
  const { payer1, payer2 } = state.race;
  if (
    !payer1.username.trim() ||
    !payer1.password ||
    !payer1.paymentId.trim() ||
    !payer1.otp.trim() ||
    !payer2.username.trim() ||
    !payer2.password ||
    !payer2.paymentId.trim() ||
    !payer2.otp.trim()
  ) {
    state.error = 'Both payers require username, password, paymentId, and 6-digit OTP.';
    render();
    return;
  }
  state.error = '';
  state.race.busy = true;
  state.actionStatus = 'Firing concurrent otp/verify requests (Promise.all)...';
  render();
  try {
    const res = await apiRequest('/api/durability/race/fire', state.token, {
      method: 'POST',
      body: JSON.stringify({
        payer1: {
          username: payer1.username.trim(),
          password: payer1.password,
          paymentId: payer1.paymentId.trim(),
          otp: payer1.otp.trim(),
        },
        payer2: {
          username: payer2.username.trim(),
          password: payer2.password,
          paymentId: payer2.paymentId.trim(),
          otp: payer2.otp.trim(),
        },
      }),
    });
    const describe = (p) => {
      const tag = p.body?.error?.code ?? p.body?.status ?? '';
      return `${p.username} (${p.paymentId.slice(0, 8)}): HTTP ${p.httpStatus}${tag ? ` [${tag}]` : ''}`;
    };
    state.actionStatus = `Race result -> ${describe(res.payer1)} | ${describe(res.payer2)}`;
    await runInspection(state.token, state.activeDataset);
  } catch (err) {
    handleApiError(err, true);
  } finally {
    state.race.busy = false;
    render();
  }
}

function getRowRedriveTarget(dataset, row) {
  if (dataset === 'work' && row.status === 'STALLED' && typeof row.saga_id === 'string') {
    return { kind: 'saga', targetId: row.saga_id };
  }
  return null;
}

function renderUnlockCard() {
  return el('section', { className: 'card admin-unlock-card', 'aria-label': 'Unlock durability lab' }, [
    el('h2', { className: 'card-title' }, 'Unlock Durability Lab'),
    el(
      'p',
      { className: 'card-subtitle' },
      'Enter ADMIN_API_TOKEN to access failure scenarios, cross-service read tables, and fault injection controls.',
    ),
    el('form', { onSubmit: handleUnlock }, [
      el('label', { className: 'field' }, [
        el('span', { className: 'field-label' }, 'Admin API token'),
        el('div', { style: 'display:flex;gap:0.4rem' }, [
          el('input', {
            className: 'input mono',
            type: state.showSecret ? 'text' : 'password',
            value: state.tokenInput,
            placeholder: 'dev_admin_api_token_for_local_compose_only',
            onInput: (e) => {
              state.tokenInput = e.target.value;
            },
          }),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn--secondary',
              onClick: () => {
                state.showSecret = !state.showSecret;
                render();
              },
            },
            state.showSecret ? 'Hide' : 'Show',
          ),
        ]),
      ]),
      state.error ? el('p', { className: 'alert alert--danger', role: 'alert' }, state.error) : null,
      el(
        'button',
        { type: 'submit', className: 'btn btn--primary', disabled: state.unlocking },
        state.unlocking ? 'Unlocking...' : 'Unlock',
      ),
    ]),
  ]);
}

function renderWorkspace() {
  const selectedScenario =
    state.scenarios.find((s) => s.id === state.selectedScenarioId) ?? state.scenarios[0];
  const visibleDatasets = state.showAllDatasets
    ? state.datasets
    : (selectedScenario?.datasets ?? state.datasets);

  const showRedriveCol =
    state.activeDataset === 'work' ||
    state.activeDataset === 'outbox_events' ||
    state.activeDataset === 'notifications';

  return el('div', { className: 'durability-workspace' }, [
    // 1. Scenarios Guidance Table
    el('section', { className: 'card durability-card', 'aria-label': 'Failure testing scenarios' }, [
      el('div', { className: 'durability-section-bar' }, [
        el('h2', { className: 'durability-section-title' }, 'Durability & Failure Test Cases'),
        el('span', { className: 'durability-meta' }, 'Select a row to filter queries or open procedure guide'),
      ]),
      el('div', { className: 'durability-table-wrap' }, [
        el('table', { className: 'durability-table' }, [
          el('thead', {}, [
            el('tr', {}, [
              el('th', {}, 'ID'),
              el('th', {}, 'Scenario'),
              el('th', {}, 'Target Container'),
              el('th', {}, 'Guide'),
            ]),
          ]),
          el(
            'tbody',
            {},
            state.scenarios.map((scenario) =>
              el(
                'tr',
                {
                  className: scenario.id === state.selectedScenarioId ? 'durability-row--active' : '',
                  onClick: () => {
                    state.selectedScenarioId = scenario.id;
                    if (!state.showAllDatasets && !scenario.datasets.includes(state.activeDataset)) {
                      void runInspection(state.token, scenario.datasets[0]);
                    } else {
                      render();
                    }
                  },
                },
                [
                  el('td', { className: 'mono' }, scenario.id),
                  el('td', {}, el('strong', {}, scenario.name)),
                  el('td', { className: 'mono' }, scenario.container),
                  el('td', {}, [
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'btn btn--secondary btn--xs',
                        onClick: (e) => {
                          e.stopPropagation();
                          state.selectedScenarioId = scenario.id;
                          state.modalScenario = scenario;
                          render();
                        },
                      },
                      'Procedure',
                    ),
                  ]),
                ],
              ),
            ),
          ),
        ]),
      ]),
    ]),

    // 2. Inspection Controls & Query Results
    el('section', { className: 'card durability-card', 'aria-label': 'Database inspection' }, [
      el('div', { className: 'durability-controls' }, [
        el('div', { className: 'durability-filter-row' }, [
          el('label', { className: 'durability-filter-label' }, [
            el('span', {}, 'Payment ID'),
            el('input', {
              className: 'input input--compact mono',
              placeholder: 'All recent (or paste UUID)',
              value: state.paymentIdFilter,
              onInput: (e) => {
                state.paymentIdFilter = e.target.value;
              },
            }),
          ]),
          state.knownPaymentIds.length > 0
            ? el(
                'select',
                {
                  className: 'input input--compact mono durability-select',
                  'aria-label': 'Recent payment IDs',
                  value: state.paymentIdFilter,
                  onChange: (e) => {
                    state.paymentIdFilter = e.target.value;
                    void runInspection(state.token, state.activeDataset, state.paymentIdFilter);
                  },
                },
                [
                  el('option', { value: '' }, 'All recent payments'),
                  ...state.knownPaymentIds.map((id) => el('option', { value: id }, id)),
                ],
              )
            : null,
          state.paymentIdFilter
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn--ghost btn--xs',
                  onClick: () => {
                    state.paymentIdFilter = '';
                    void runInspection(state.token, state.activeDataset, '');
                  },
                },
                'Clear',
              )
            : null,
          el('label', { className: 'durability-checkbox' }, [
            el('input', {
              type: 'checkbox',
              checked: state.showAllDatasets,
              onChange: (e) => {
                state.showAllDatasets = e.target.checked;
                render();
              },
            }),
            el('span', {}, 'Show all datasets'),
          ]),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn--secondary btn--xs',
              disabled: state.loadingQuery,
              onClick: () => void runInspection(state.token, state.activeDataset),
            },
            state.loadingQuery ? 'Loading...' : 'Refresh',
          ),
          el(
            'button',
            {
              type: 'button',
              className: `btn btn--xs ${state.barrier.active ? 'btn--danger' : 'btn--secondary'}`,
              onClick: () => {
                state.showLockModal = true;
                render();
              },
            },
            state.barrier.active ? `Table Locks (${state.barrier.target})` : 'Table Locks',
          ),
        ]),

        el(
          'div',
          { className: 'durability-dataset-bar', role: 'group', 'aria-label': 'Inspection queries' },
          visibleDatasets.map((dataset) =>
            el(
              'button',
              {
                type: 'button',
                className: `btn btn--xs ${
                  state.activeDataset === dataset ? 'btn--primary' : 'btn--secondary'
                }`,
                disabled: state.loadingQuery,
                onClick: () => void runInspection(state.token, dataset),
              },
              state.datasetLabels[dataset] ?? dataset,
            ),
          ),
        ),

        selectedScenario?.supportsCallbackReplay || selectedScenario?.supportsConcurrentRace
          ? el('div', { className: 'durability-auxiliary-bar' }, [
              selectedScenario?.supportsCallbackReplay
                ? el('div', { style: 'display:flex;gap:0.35rem;flex-wrap:wrap' }, [
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'btn btn--secondary btn--xs',
                        onClick: () => void triggerReplay('duplicate'),
                      },
                      'Replay Duplicate Callback',
                    ),
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'btn btn--secondary btn--xs',
                        onClick: () => void triggerReplay('tampered'),
                      },
                      'Replay Tampered Callback',
                    ),
                  ])
                : null,
              selectedScenario?.supportsConcurrentRace
                ? el('div', { className: 'durability-race-box' }, [
                    el('div', { className: 'durability-race-row' }, [
                      el('span', { className: 'durability-filter-label' }, 'Student'),
                      el('input', {
                        className: 'input input--compact mono durability-input--xs',
                        placeholder: 'DEMO001',
                        value: state.race.studentId,
                        onInput: (e) => {
                          state.race.studentId = e.target.value;
                        },
                      }),
                      el(
                        'button',
                        {
                          type: 'button',
                          className: 'btn btn--secondary btn--xs',
                          disabled: state.race.busy,
                          onClick: () => void triggerRaceInitiate(),
                        },
                        '1. Initiate Both Payments',
                      ),
                      el(
                        'button',
                        {
                          type: 'button',
                          className: 'btn btn--primary btn--xs',
                          disabled: state.race.busy,
                          onClick: () => void triggerRaceFire(),
                        },
                        '2. Fire Concurrent Verify-OTP',
                      ),
                    ]),
                    ...[
                      { label: 'Payer 1', data: state.race.payer1 },
                      { label: 'Payer 2', data: state.race.payer2 },
                    ].map(({ label, data }) =>
                      el('div', { className: 'durability-race-row' }, [
                        el('span', { className: 'durability-filter-label' }, label),
                        el('input', {
                          className: 'input input--compact mono durability-input--sm',
                          placeholder: 'username',
                          value: data.username,
                          onInput: (e) => {
                            data.username = e.target.value;
                          },
                        }),
                        el('input', {
                          className: 'input input--compact mono durability-input--sm',
                          type: 'password',
                          placeholder: 'password',
                          value: data.password,
                          onInput: (e) => {
                            data.password = e.target.value;
                          },
                        }),
                        el('input', {
                          className: 'input input--compact mono durability-input--uuid',
                          placeholder: 'paymentId (auto after step 1)',
                          value: data.paymentId,
                          onInput: (e) => {
                            data.paymentId = e.target.value;
                          },
                        }),
                        el('input', {
                          className: 'input input--compact mono durability-input--xs',
                          placeholder: '6-digit OTP',
                          maxlength: '6',
                          value: data.otp,
                          onInput: (e) => {
                            data.otp = e.target.value;
                          },
                        }),
                      ]),
                    ),
                  ])
                : null,
            ])
          : null,
      ]),

      state.error ? el('p', { className: 'alert alert--danger durability-alert', role: 'alert' }, state.error) : null,
      state.actionStatus ? el('div', { className: 'durability-status-line mono' }, state.actionStatus) : null,

      state.result
        ? el('div', { className: 'durability-results' }, [
            el('div', { className: 'durability-results__meta mono' }, [
              el('span', {}, `dataset: ${state.result.dataset}`),
              el('span', {}, `rows: ${state.result.rows.length}`),
              el('span', {}, `queried_at: ${state.result.queriedAt}`),
            ]),
            el('div', { className: 'durability-table-wrap' }, [
              el('table', { className: 'durability-table durability-table--results mono' }, [
                el('thead', {}, [
                  el('tr', {}, [
                    ...state.result.columns.map((col) => el('th', {}, col)),
                    showRedriveCol ? el('th', {}, 'action') : null,
                  ]),
                ]),
                el(
                  'tbody',
                  {},
                  state.result.rows.length === 0
                    ? [
                        el('tr', {}, [
                          el(
                            'td',
                            {
                              colspan: state.result.columns.length + (showRedriveCol ? 1 : 0),
                              className: 'durability-empty',
                            },
                            '0 rows',
                          ),
                        ]),
                      ]
                    : state.result.rows.map((row) => {
                        const redriveTarget = getRowRedriveTarget(state.activeDataset, row);
                        return el('tr', {}, [
                          ...state.result.columns.map((col) => {
                            const val = row[col];
                            const text =
                              val === null || val === undefined ? 'NULL' : String(val);
                            return el(
                              'td',
                              { className: val === null ? 'durability-null' : '' },
                              text,
                            );
                          }),
                          showRedriveCol
                            ? el('td', {}, [
                                redriveTarget
                                  ? el(
                                      'button',
                                      {
                                        type: 'button',
                                        className: 'btn btn--primary btn--xs',
                                        onClick: () =>
                                          void triggerRedrive(
                                            redriveTarget.kind,
                                            redriveTarget.targetId,
                                          ),
                                      },
                                      'Record Recovery Request',
                                    )
                                  : el('span', { className: 'durability-null' }, '—'),
                              ])
                            : null,
                        ]);
                      }),
                ),
              ]),
            ]),
          ])
        : null,
    ]),
  ]);
}

function renderModal() {
  if (!state.modalScenario) return null;
  const s = state.modalScenario;
  return el(
    'div',
    {
      className: 'durability-modal-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      onClick: () => {
        state.modalScenario = null;
        render();
      },
    },
    [
      el(
        'div',
        {
          className: 'durability-modal',
          onClick: (e) => e.stopPropagation(),
        },
        [
          el('div', { className: 'durability-modal__head' }, [
            el('div', {}, [
              el('h3', { className: 'durability-modal__title' }, `${s.id}: ${s.name}`),
              el('div', { className: 'durability-modal__sub mono' }, `Target: ${s.container}`),
            ]),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn--ghost btn--xs',
                onClick: () => {
                  state.modalScenario = null;
                  render();
                },
              },
              'Close',
            ),
          ]),
          el(
            'ol',
            { className: 'durability-modal__steps' },
            s.steps.map((step) => el('li', {}, step)),
          ),
        ],
      ),
    ],
  );
}

function renderLockModal() {
  if (!state.showLockModal) return null;
  return el(
    'div',
    {
      className: 'durability-modal-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      onClick: () => {
        state.showLockModal = false;
        render();
      },
    },
    [
      el(
        'div',
        {
          className: 'durability-modal',
          onClick: (e) => e.stopPropagation(),
        },
        [
          el('div', { className: 'durability-modal__head' }, [
            el('div', {}, [
              el('h3', { className: 'durability-modal__title' }, 'Table Locks (20s)'),
              el(
                'div',
                { className: 'durability-modal__sub mono' },
                state.barrier.active
                  ? `Active: ${state.barrier.target} until ${state.barrier.expiresAt}`
                  : 'No active SHARE lock',
              ),
            ]),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn--ghost btn--xs',
                onClick: () => {
                  state.showLockModal = false;
                  render();
                },
              },
              'Close',
            ),
          ]),
          el(
            'div',
            { className: 'durability-lock-grid' },
            BARRIER_TARGETS.map(({ target, dbLabel }) => {
              const isThisActive = Boolean(state.barrier.active && state.barrier.target === target);
              const isOtherActive = Boolean(
                state.barrier.active && state.barrier.target !== target,
              );
              return el('div', { className: 'durability-lock-item' }, [
                el(
                  'button',
                  {
                    type: 'button',
                    className: `btn btn--xs ${isThisActive ? 'btn--danger' : 'btn--secondary'}`,
                    disabled: state.barrierBusy || isOtherActive,
                    onClick: () =>
                      void (isThisActive ? triggerReleaseBarrier() : triggerHoldBarrier(target)),
                  },
                  isThisActive ? `Release ${target}` : `Lock ${target} (20s)`,
                ),
                el('span', { className: 'durability-lock-item__meta mono' }, dbLabel),
              ]);
            }),
          ),
        ],
      ),
    ],
  );
}

function render() {
  const root = document.getElementById('root');
  if (!root) return;
  root.replaceChildren(
    el('div', { className: 'app-shell' }, [
      el('header', { className: 'app-header' }, [
        el('div', { className: 'app-header__inner durability-header' }, [
          el('div', { className: 'app-brand' }, [
            el('span', { className: 'app-brand__mark' }, 'DL'),
            el('div', {}, [
              el('h1', { className: 'app-brand__title' }, 'iBanking Durability Lab'),
              el(
                'p',
                { className: 'app-brand__subtitle' },
                'Separated Fault-Testing & Cross-DB Inspector',
              ),
            ]),
          ]),
          el('div', { className: 'admin-header-actions' }, [
            el('span', { className: 'app-trust-chip' }, 'Isolated Port :8082'),
            state.token
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn--ghost btn--xs admin-lock-btn',
                    onClick: handleLock,
                  },
                  'Lock',
                )
              : null,
          ]),
        ]),
      ]),
      el(
        'main',
        { className: 'durability-main' },
        state.token ? renderWorkspace() : renderUnlockCard(),
      ),
      renderModal(),
      renderLockModal(),
    ]),
  );
}

async function init() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      state.unlocking = true;
      render();
      await loadMetadataAndInitial(saved);
      state.token = saved;
    }
  } catch {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  } finally {
    state.unlocking = false;
    render();
  }
}

void init();
