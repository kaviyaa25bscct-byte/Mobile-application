(() => {
  'use strict';

  const STORAGE_KEY = 'cabsplit_settlement_records_v1';

  const CURRENCIES = {
    INR: { symbol: '₹', code: 'INR' },
    USD: { symbol: '$', code: 'USD' },
    EUR: { symbol: '€', code: 'EUR' },
    GBP: { symbol: '£', code: 'GBP' },
  };

  let nextId = 1;
  function uid(prefix = 'p') {
    return `${prefix}_${Date.now().toString(36)}_${nextId++}`;
  }

  function todayISO() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // Application State
  const state = {
    tripName: '',
    pickupPoint: '',
    tripDate: todayISO(),
    currency: 'INR',
    totalFare: 0,
    baseFee: 0,
    method: 'proportional', // 'proportional' | 'segment'
    payerMode: 'single', // passenger id or 'multiple'
    passengers: [],
    paidTransfers: {}, // { `${fromId}->${toId}`: true }
    lastResult: null,
    history: loadHistory(),
  };

  // DOM References
  const el = {
    currency: document.getElementById('currency'),
    tripName: document.getElementById('tripName'),
    tripDate: document.getElementById('tripDate'),
    pickupPoint: document.getElementById('pickupPoint'),
    totalFare: document.getElementById('totalFare'),
    baseFee: document.getElementById('baseFee'),
    payerSelect: document.getElementById('payerSelect'),
    segButtons: Array.from(document.querySelectorAll('.seg-btn')),
    methodDesc: document.getElementById('methodDesc'),
    methodBadge: document.getElementById('methodBadge'),
    passengerList: document.getElementById('passengerList'),
    btnAddPassenger: document.getElementById('btnAddPassenger'),
    btnCalculate: document.getElementById('btnCalculate'),
    btnSample: document.getElementById('btnSample'),
    btnReset: document.getElementById('btnReset'),
    btnPrint: document.getElementById('btnPrint'),
    btnSaveRecord: document.getElementById('btnSaveRecord'),
    btnCopySummary: document.getElementById('btnCopySummary'),
    btnClearHistory: document.getElementById('btnClearHistory'),
    validationAlert: document.getElementById('validationAlert'),
    paymentMismatchAlert: document.getElementById('paymentMismatchAlert'),
    resultsSection: document.getElementById('resultsSection'),
    kpiTotalFare: document.getElementById('kpiTotalFare'),
    kpiDistanceLabel: document.getElementById('kpiDistanceLabel'),
    kpiDistance: document.getElementById('kpiDistance'),
    kpiPassengers: document.getElementById('kpiPassengers'),
    kpiPending: document.getElementById('kpiPending'),
    routeTrack: document.getElementById('routeTrack'),
    rateBadge: document.getElementById('rateBadge'),
    breakdownBody: document.getElementById('breakdownBody'),
    breakdownFoot: document.getElementById('breakdownFoot'),
    settlementList: document.getElementById('settlementList'),
    settlementStatusBadge: document.getElementById('settlementStatusBadge'),
    historyList: document.getElementById('historyList'),
    recordCount: document.getElementById('recordCount'),
    printTripTitle: document.getElementById('printTripTitle'),
    printTripMeta: document.getElementById('printTripMeta'),
    toast: document.getElementById('toast'),
  };

  // Utilities
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function currSymbol(code = state.currency) {
    return (CURRENCIES[code] || CURRENCIES.INR).symbol;
  }

  function formatMoney(cents, code = state.currency) {
    const sym = currSymbol(code);
    const abs = (Math.abs(cents) / 100).toFixed(2);
    return cents < 0 ? `-${sym}${abs}` : `${sym}${abs}`;
  }

  function formatKm(km) {
    if (!Number.isFinite(km)) return '0 km';
    return Number.isInteger(km) ? `${km} km` : `${km.toFixed(1)} km`;
  }

  function toCents(val) {
    const num = parseFloat(val);
    if (!Number.isFinite(num)) return 0;
    return Math.round(num * 100);
  }

  let toastTimer = null;
  function showToast(message) {
    el.toast.textContent = message;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.classList.remove('show');
    }, 2400);
  }

  // LocalStorage persistence
  function loadHistory() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveHistory() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.history));
    } catch {
      showToast('Could not save to browser storage.');
    }
  }

  // Allocate integer cents proportionally using the largest-remainder method
  function allocateCentsByWeights(totalCents, weights) {
    const n = weights.length;
    if (n === 0) return [];
    const sumWeights = weights.reduce((acc, w) => acc + w, 0);
    if (sumWeights <= 0) {
      return allocateCentsByWeights(totalCents, weights.map(() => 1));
    }

    const raw = weights.map((w, idx) => {
      const exact = (totalCents * w) / sumWeights;
      const floored = Math.floor(exact);
      return { idx, floored, remainder: exact - floored };
    });

    const flooredSum = raw.reduce((acc, r) => acc + r.floored, 0);
    let leftover = totalCents - flooredSum;

    const sorted = [...raw].sort((a, b) => b.remainder - a.remainder || a.idx - b.idx);
    const result = raw.map((r) => r.floored);
    for (let i = 0; i < leftover; i++) {
      result[sorted[i % n].idx] += 1;
    }
    return result;
  }

  // Core Fare Calculation
  function computeSplit() {
    const totalFareCents = toCents(state.totalFare);
    const baseFeeCents = toCents(state.baseFee);
    const passengers = state.passengers.map((p, idx) => ({
      id: p.id,
      name: (p.name || '').trim() || `Passenger ${idx + 1}`,
      dropPoint: (p.dropPoint || '').trim() || '—',
      distance: parseFloat(p.distance) || 0,
      rawPaidCents: toCents(p.paid),
    }));

    const errors = [];
    if (passengers.length === 0) {
      errors.push('Add at least one passenger to calculate the fare.');
    }
    if (totalFareCents <= 0) {
      errors.push('Enter a total cab fare greater than 0.');
    }
    if (baseFeeCents < 0) {
      errors.push('Fixed / base fee cannot be negative.');
    }
    if (baseFeeCents > totalFareCents && totalFareCents > 0) {
      errors.push('Fixed / base fee cannot exceed the total cab fare.');
    }
    if (passengers.some((p) => p.distance < 0)) {
      errors.push('Distances cannot be negative.');
    }

    const totalPassengerKm = passengers.reduce((acc, p) => acc + p.distance, 0);
    const maxRouteKm = passengers.reduce((acc, p) => Math.max(acc, p.distance), 0);

    if (passengers.length > 0 && totalPassengerKm <= 0) {
      errors.push('Enter a distance greater than 0 for at least one passenger.');
    }

    if (errors.length > 0) {
      return { valid: false, errors, warning: null };
    }

    const n = passengers.length;
    const variableCents = totalFareCents - baseFeeCents;
    const baseShares = allocateCentsByWeights(baseFeeCents, passengers.map(() => 1));

    let variableShares;
    let ratePerKmCents = 0;

    if (state.method === 'proportional') {
      variableShares = allocateCentsByWeights(
        variableCents,
        passengers.map((p) => p.distance)
      );
      ratePerKmCents = totalPassengerKm > 0 ? variableCents / totalPassengerKm : 0;
    } else {
      // Shared-route segments: everyone starts at 0 km and gets dropped at their distance.
      // Each segment [prev, cur] is split equally among passengers still in the cab.
      const order = passengers
        .map((p, idx) => ({ idx, distance: p.distance }))
        .sort((a, b) => a.distance - b.distance);

      const exactShares = new Array(n).fill(0);
      let prevDist = 0;
      const unitRate = maxRouteKm > 0 ? variableCents / maxRouteKm : 0;
      ratePerKmCents = unitRate;

      for (let i = 0; i < order.length; i++) {
        const curDist = order[i].distance;
        const delta = curDist - prevDist;
        if (delta > 0) {
          const ridersLeft = order.length - i;
          const segCost = (delta * unitRate) / ridersLeft;
          for (let j = i; j < order.length; j++) {
            exactShares[order[j].idx] += segCost;
          }
          prevDist = curDist;
        }
      }

      // Largest remainder rounding so exact shares sum strictly to variableCents
      const floored = exactShares.map((val, idx) => ({
        idx,
        val: Math.floor(val),
        rem: val - Math.floor(val),
      }));
      let leftover = variableCents - floored.reduce((acc, item) => acc + item.val, 0);
      const byRem = [...floored].sort((a, b) => b.rem - a.rem || a.idx - b.idx);
      variableShares = floored.map((item) => item.val);
      for (let i = 0; i < leftover; i++) {
        variableShares[byRem[i % n].idx] += 1;
      }
    }

    // Paid amounts
    const paidAmounts = passengers.map((p) => {
      if (state.payerMode === 'multiple') {
        return p.rawPaidCents;
      }
      return p.id === state.payerMode ? totalFareCents : 0;
    });

    const totalPaidCents = paidAmounts.reduce((acc, a) => acc + a, 0);
    let warning = null;
    if (state.payerMode === 'multiple' && totalPaidCents !== totalFareCents) {
      const diff = totalFareCents - totalPaidCents;
      if (diff > 0) {
        warning = `Amounts paid (${formatMoney(totalPaidCents)}) are ${formatMoney(diff)} less than total fare (${formatMoney(totalFareCents)}).`;
      } else {
        warning = `Amounts paid (${formatMoney(totalPaidCents)}) exceed total fare (${formatMoney(totalFareCents)}) by ${formatMoney(Math.abs(diff))}.`;
      }
    }

    const breakdown = passengers.map((p, idx) => {
      const shareCents = baseShares[idx] + variableShares[idx];
      const paidCents = paidAmounts[idx];
      const balanceCents = paidCents - shareCents; // positive = should receive, negative = owes
      const distancePct = totalPassengerKm > 0 ? (p.distance / totalPassengerKm) * 100 : 0;
      const farePct = totalFareCents > 0 ? (shareCents / totalFareCents) * 100 : 0;
      return {
        ...p,
        baseShareCents: baseShares[idx],
        variableShareCents: variableShares[idx],
        shareCents,
        paidCents,
        balanceCents,
        distancePct,
        farePct,
      };
    });

    // Minimum-transfer greedy settlement (only runs cleanly on integer cents)
    const debtors = [];
    const creditors = [];
    breakdown.forEach((p) => {
      if (p.balanceCents < 0) {
        debtors.push({ id: p.id, name: p.name, amount: -p.balanceCents });
      } else if (p.balanceCents > 0) {
        creditors.push({ id: p.id, name: p.name, amount: p.balanceCents });
      }
    });

    debtors.sort((a, b) => b.amount - a.amount);
    creditors.sort((a, b) => b.amount - a.amount);

    const transfers = [];
    let di = 0;
    let ci = 0;
    while (di < debtors.length && ci < creditors.length) {
      const pay = Math.min(debtors[di].amount, creditors[ci].amount);
      if (pay > 0) {
        const key = `${debtors[di].id}->${creditors[ci].id}`;
        transfers.push({
          key,
          fromId: debtors[di].id,
          fromName: debtors[di].name,
          toId: creditors[ci].id,
          toName: creditors[ci].name,
          amountCents: pay,
          paid: Boolean(state.paidTransfers[key]),
        });
      }
      debtors[di].amount -= pay;
      creditors[ci].amount -= pay;
      if (debtors[di].amount === 0) di++;
      if (creditors[ci].amount === 0) ci++;
    }

    return {
      valid: true,
      errors: [],
      warning,
      totalFareCents,
      baseFeeCents,
      variableCents,
      totalPaidCents,
      totalPassengerKm,
      maxRouteKm,
      ratePerKmCents,
      method: state.method,
      breakdown,
      transfers,
    };
  }

  // Rendering
  function updateCurrencySymbols() {
    const sym = currSymbol();
    document.querySelectorAll('.curr-symbol').forEach((node) => {
      node.textContent = sym;
    });
  }

  function renderPayerSelect() {
    // Ensure payerMode points to an existing passenger or 'multiple'
    const ids = state.passengers.map((p) => p.id);
    if (state.payerMode !== 'multiple' && !ids.includes(state.payerMode)) {
      state.payerMode = ids[0] || 'multiple';
    }

    const opts = state.passengers.map((p, idx) => {
      const label = (p.name || '').trim() || `Passenger ${idx + 1}`;
      const sel = state.payerMode === p.id ? 'selected' : '';
      return `<option value="${escapeHtml(p.id)}" ${sel}>${escapeHtml(label)} paid full fare</option>`;
    });
    const multiSel = state.payerMode === 'multiple' ? 'selected' : '';
    opts.push(`<option value="multiple" ${multiSel}>Multiple payers (enter individually)</option>`);

    el.payerSelect.innerHTML = opts.join('');
  }

  function renderPassengerRows() {
    const isMultiple = state.payerMode === 'multiple';
    if (state.passengers.length === 0) {
      el.passengerList.innerHTML = `<p class="empty-inline">No passengers yet. Click <strong>+ Add Passenger</strong> to begin.</p>`;
      return;
    }

    el.passengerList.innerHTML = state.passengers
      .map((p, idx) => {
        const isSinglePayer = !isMultiple && state.payerMode === p.id;
        return `
          <div class="passenger-row" data-id="${escapeHtml(p.id)}">
            <div class="passenger-row-top">
              <span class="passenger-index" aria-hidden="true">${idx + 1}</span>
              <div class="passenger-fields">
                <div class="mini-field">
                  <label for="name-${escapeHtml(p.id)}">Name</label>
                  <input id="name-${escapeHtml(p.id)}" type="text" data-field="name" value="${escapeHtml(p.name)}" placeholder="Passenger ${idx + 1}">
                </div>
                <div class="mini-field">
                  <label for="drop-${escapeHtml(p.id)}">Drop Point</label>
                  <input id="drop-${escapeHtml(p.id)}" type="text" data-field="dropPoint" value="${escapeHtml(p.dropPoint)}" placeholder="e.g., MG Road">
                </div>
                <div class="mini-field">
                  <label for="dist-${escapeHtml(p.id)}">Distance (km)</label>
                  <input id="dist-${escapeHtml(p.id)}" type="number" data-field="distance" min="0" step="0.1" inputmode="decimal" value="${escapeHtml(p.distance)}" placeholder="0">
                </div>
              </div>
              <button type="button" class="icon-btn no-print" data-action="remove" title="Remove passenger" aria-label="Remove passenger ${idx + 1}">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18"/>
                  <line x1="6" y1="6" x2="18" y2="18"/>
                </svg>
              </button>
            </div>
            ${
              isMultiple
                ? `
              <div class="passenger-paid-row">
                <label for="paid-${escapeHtml(p.id)}">Amount Paid (${escapeHtml(currSymbol())})</label>
                <input id="paid-${escapeHtml(p.id)}" type="number" data-field="paid" min="0" step="0.01" inputmode="decimal" value="${escapeHtml(p.paid)}" placeholder="0.00">
              </div>
            `
                : isSinglePayer
                ? `
              <div class="passenger-paid-row">
                <span class="payer-tag">Paid full fare (${escapeHtml(formatMoney(toCents(state.totalFare)))})</span>
              </div>
            `
                : ''
            }
          </div>
        `;
      })
      .join('');
  }

  function updateMethodUI() {
    el.segButtons.forEach((btn) => {
      const active = btn.dataset.method === state.method;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });

    if (state.method === 'proportional') {
      el.methodDesc.textContent =
        "Splits the variable fare strictly in proportion to each passenger's distance travelled.";
      el.methodBadge.textContent = 'Proportional';
      el.kpiDistanceLabel.textContent = 'Total Passenger km';
    } else {
      el.methodDesc.textContent =
        'Assumes everyone boards at Pickup. Each route segment is split equally among passengers still in the cab.';
      el.methodBadge.textContent = 'Shared Segments';
      el.kpiDistanceLabel.textContent = 'Route Distance';
    }
  }

  function renderResults() {
    const result = computeSplit();
    state.lastResult = result;

    // Validation & warnings
    if (!result.valid) {
      el.validationAlert.classList.remove('hidden');
      el.validationAlert.textContent = result.errors.join(' ');
      el.paymentMismatchAlert.classList.add('hidden');
      el.kpiTotalFare.textContent = formatMoney(toCents(state.totalFare));
      el.kpiDistance.textContent = '0 km';
      el.kpiPassengers.textContent = String(state.passengers.length);
      el.kpiPending.textContent = formatMoney(0);
      el.rateBadge.textContent = '—';
      el.routeTrack.innerHTML = `<p class="empty-inline">Add valid fare and distances to visualize drops.</p>`;
      el.breakdownBody.innerHTML = `<tr><td colspan="6" class="empty-cell">Complete the trip details on the left to calculate shares.</td></tr>`;
      el.breakdownFoot.innerHTML = '';
      el.settlementList.innerHTML = `<p class="empty-inline">No transfers to show yet.</p>`;
      el.settlementStatusBadge.textContent = '—';
      el.settlementStatusBadge.className = 'badge badge-neutral';
      return;
    }

    el.validationAlert.classList.add('hidden');
    if (result.warning) {
      el.paymentMismatchAlert.classList.remove('hidden');
      el.paymentMismatchAlert.textContent = result.warning;
    } else {
      el.paymentMismatchAlert.classList.add('hidden');
    }

    // KPIs
    const shownDistance = state.method === 'proportional' ? result.totalPassengerKm : result.maxRouteKm;
    const pendingCents = result.transfers
      .filter((t) => !t.paid)
      .reduce((acc, t) => acc + t.amountCents, 0);

    el.kpiTotalFare.textContent = formatMoney(result.totalFareCents);
    el.kpiDistance.textContent = formatKm(shownDistance);
    el.kpiPassengers.textContent = String(result.breakdown.length);
    el.kpiPending.textContent = formatMoney(pendingCents);

    // Print metadata
    el.printTripTitle.textContent = state.tripName.trim() || 'Cab Fare Receipt';
    const metaParts = [
      state.tripDate ? `Date: ${state.tripDate}` : '',
      state.pickupPoint.trim() ? `Pickup: ${state.pickupPoint.trim()}` : '',
      `Method: ${state.method === 'proportional' ? 'Proportional by Distance' : 'Shared-Route Segments'}`,
    ].filter(Boolean);
    el.printTripMeta.textContent = metaParts.join('  •  ');

    // Rate badge
    const rateLabel = `${formatMoney(Math.round(result.ratePerKmCents))}/km`;
    el.rateBadge.textContent = state.method === 'proportional' ? `~${rateLabel} per p-km` : `~${rateLabel} route rate`;

    // Route Visualization
    const sortedStops = [...result.breakdown].sort((a, b) => a.distance - b.distance);
    const maxD = result.maxRouteKm || 1;
    const dotsHtml = sortedStops
      .map((s) => {
        const pct = Math.min(100, Math.max(0, (s.distance / maxD) * 100));
        return `<span class="route-dot" style="left:${pct}%" title="${escapeHtml(s.name)} — ${escapeHtml(s.dropPoint)} (${formatKm(s.distance)})"></span>`;
      })
      .join('');

    const pickupText = state.pickupPoint.trim() || 'Pickup';
    const chipsHtml = [
      `<span class="stop-chip is-pickup"><strong>${escapeHtml(pickupText)}</strong><span class="stop-dist">0 km</span></span>`,
      ...sortedStops.map(
        (s) =>
          `<span class="stop-chip"><strong>${escapeHtml(s.name)}</strong><span class="stop-dist">${escapeHtml(s.dropPoint !== '—' ? s.dropPoint + ' · ' : '')}${formatKm(s.distance)}</span></span>`
      ),
    ].join('');

    el.routeTrack.innerHTML = `
      <div class="route-bar-wrap" aria-hidden="true">
        <div class="route-bar-fill"></div>
        <span class="route-dot pickup" style="left:0%"></span>
        ${dotsHtml}
      </div>
      <div class="route-stops">${chipsHtml}</div>
    `;

    // Breakdown Table
    el.breakdownBody.innerHTML = result.breakdown
      .map((row) => {
        let statusHtml = `<span class="balance-zero">Settled</span>`;
        if (row.balanceCents > 0) {
          statusHtml = `<span class="balance-pos">Receives ${formatMoney(row.balanceCents)}</span>`;
        } else if (row.balanceCents < 0) {
          statusHtml = `<span class="balance-neg">Owes ${formatMoney(-row.balanceCents)}</span>`;
        }
        const subShare =
          result.baseFeeCents > 0
            ? `<span class="cell-sub">${formatMoney(row.baseShareCents)} base + ${formatMoney(row.variableShareCents)} dist</span>`
            : `<span class="cell-sub">${row.farePct.toFixed(1)}% of fare</span>`;

        return `
          <tr>
            <td><strong>${escapeHtml(row.name)}</strong></td>
            <td>${escapeHtml(row.dropPoint)}</td>
            <td class="num">${formatKm(row.distance)}<span class="cell-sub">${row.distancePct.toFixed(1)}%</span></td>
            <td class="num"><strong>${formatMoney(row.shareCents)}</strong>${subShare}</td>
            <td class="num">${formatMoney(row.paidCents)}</td>
            <td class="num">${statusHtml}</td>
          </tr>
        `;
      })
      .join('');

    el.breakdownFoot.innerHTML = `
      <tr>
        <td colspan="2">Total</td>
        <td class="num">${formatKm(result.totalPassengerKm)}</td>
        <td class="num">${formatMoney(result.totalFareCents)}</td>
        <td class="num">${formatMoney(result.totalPaidCents)}</td>
        <td class="num">${pendingCents === 0 ? 'All clear' : `${formatMoney(pendingCents)} left`}</td>
      </tr>
    `;

    // Settlement Transfers
    if (result.transfers.length === 0) {
      el.settlementList.innerHTML = `<p class="empty-inline">Everyone is already settled — no transfers needed.</p>`;
      el.settlementStatusBadge.textContent = 'All settled';
      el.settlementStatusBadge.className = 'badge badge-emerald';
    } else {
      const paidCount = result.transfers.filter((t) => t.paid).length;
      if (paidCount === result.transfers.length) {
        el.settlementStatusBadge.textContent = 'All settled';
        el.settlementStatusBadge.className = 'badge badge-emerald';
      } else {
        el.settlementStatusBadge.textContent = `${result.transfers.length - paidCount} pending`;
        el.settlementStatusBadge.className = 'badge badge-coral';
      }

      el.settlementList.innerHTML = result.transfers
        .map(
          (t) => `
          <div class="transfer-card ${t.paid ? 'is-paid' : ''}">
            <div class="transfer-info">
              <span class="transfer-text">
                <span class="transfer-name">${escapeHtml(t.fromName)}</span>
                <span class="transfer-arrow"> pays → </span>
                <span class="transfer-name">${escapeHtml(t.toName)}</span>
              </span>
              ${t.paid ? `<span class="badge badge-emerald">Paid</span>` : ''}
            </div>
            <div class="transfer-right">
              <span class="transfer-amount">${formatMoney(t.amountCents)}</span>
              <button type="button" class="btn btn-settle ${t.paid ? 'is-paid' : ''} no-print" data-transfer-key="${escapeHtml(t.key)}">
                ${t.paid ? '✓ Paid' : 'Mark paid'}
              </button>
            </div>
          </div>
        `
        )
        .join('');
    }
  }

  function renderHistory() {
    const count = state.history.length;
    el.recordCount.textContent = `${count} saved`;

    if (count === 0) {
      el.historyList.innerHTML = `
        <div class="empty-state">
          <p>No saved trips yet.</p>
          <span>Calculate a trip above and click <strong>Save to Settlement Record</strong> to track who paid and who owes.</span>
        </div>
      `;
      el.btnClearHistory.classList.add('hidden');
      return;
    }

    el.btnClearHistory.classList.remove('hidden');
    el.historyList.innerHTML = state.history
      .map((rec) => {
        const pending = rec.transfers.filter((t) => !t.paid).length;
        const statusBadge =
          rec.transfers.length === 0 || pending === 0
            ? `<span class="badge badge-emerald">Settled</span>`
            : `<span class="badge badge-coral">${pending} pending</span>`;

        const payers = rec.breakdown
          .filter((b) => b.paidCents > 0)
          .map((b) => `${b.name} (${formatMoney(b.paidCents, rec.currency)})`)
          .join(', ');

        const transfersHtml =
          rec.transfers.length === 0
            ? `<p class="empty-inline" style="padding:4px 0;text-align:left;">No transfers required.</p>`
            : `
          <div class="record-transfers">
            ${rec.transfers
              .map(
                (t) => `
              <div class="record-transfer-item ${t.paid ? 'is-paid' : ''}">
                <span class="rt-label"><strong>${escapeHtml(t.fromName)}</strong> → ${escapeHtml(t.toName)} · <strong>${formatMoney(t.amountCents, rec.currency)}</strong></span>
                <button type="button" class="btn btn-settle ${t.paid ? 'is-paid' : ''} no-print" data-rec-id="${escapeHtml(rec.id)}" data-rec-transfer="${escapeHtml(t.key)}">
                  ${t.paid ? '✓ Paid' : 'Mark paid'}
                </button>
              </div>
            `
              )
              .join('')}
          </div>
        `;

        return `
          <article class="record-card" data-record-id="${escapeHtml(rec.id)}">
            <div class="record-summary">
              <div class="record-title-wrap">
                <span class="record-title">${escapeHtml(rec.tripName)}</span>
                <span class="record-meta">${escapeHtml(rec.tripDate)} · Pickup: ${escapeHtml(rec.pickupPoint)} · ${rec.breakdown.length} passengers · ${rec.method === 'proportional' ? 'Proportional' : 'Shared Segments'}</span>
              </div>
              <div class="record-stats">
                <span class="record-fare">${formatMoney(rec.totalFareCents, rec.currency)}</span>
                ${statusBadge}
              </div>
            </div>
            <div class="record-body">
              <div class="record-meta"><strong>Paid by:</strong> ${escapeHtml(payers || '—')}</div>
              ${transfersHtml}
              <div class="record-actions no-print">
                <button type="button" class="btn btn-secondary btn-sm" data-rec-action="load" data-rec-id="${escapeHtml(rec.id)}">Load into calculator</button>
                <button type="button" class="btn btn-secondary btn-sm" data-rec-action="copy" data-rec-id="${escapeHtml(rec.id)}">Copy</button>
                <button type="button" class="btn btn-ghost btn-sm" data-rec-action="delete" data-rec-id="${escapeHtml(rec.id)}">Delete</button>
              </div>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function buildSummaryText(data) {
    const title = data.tripName || 'Cab Fare Split';
    const lines = [
      `Cab Fare Summary: ${title}`,
      `Date: ${data.tripDate || '—'} | Pickup: ${data.pickupPoint || '—'}`,
      `Total Fare: ${formatMoney(data.totalFareCents, data.currency)} (${data.method === 'proportional' ? 'Proportional by distance' : 'Shared-route segments'})`,
      '',
      'Fare Breakdown:',
      ...data.breakdown.map(
        (b) =>
          `- ${b.name} (${b.dropPoint}, ${formatKm(b.distance)}): Share ${formatMoney(b.shareCents, data.currency)}, Paid ${formatMoney(b.paidCents, data.currency)}`
      ),
      '',
      'Settlement:',
    ];
    if (data.transfers.length === 0) {
      lines.push('- All settled!');
    } else {
      data.transfers.forEach((t) => {
        lines.push(
          `- ${t.fromName} pays ${t.toName}: ${formatMoney(t.amountCents, data.currency)} [${t.paid ? 'PAID' : 'PENDING'}]`
        );
      });
    }
    return lines.join('\n');
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Summary copied to clipboard.');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        showToast('Summary copied to clipboard.');
      } catch {
        showToast('Unable to copy automatically.');
      }
      document.body.removeChild(ta);
    }
  }

  // Sync form inputs from state
  function syncFormInputs() {
    el.currency.value = state.currency;
    el.tripName.value = state.tripName;
    el.tripDate.value = state.tripDate;
    el.pickupPoint.value = state.pickupPoint;
    el.totalFare.value = state.totalFare === 0 ? '' : String(state.totalFare);
    el.baseFee.value = state.baseFee === 0 ? '' : String(state.baseFee);
    updateCurrencySymbols();
    updateMethodUI();
    renderPayerSelect();
    renderPassengerRows();
    renderResults();
  }

  // Sample Trip
  function loadSampleTrip() {
    const p1 = { id: uid(), name: 'Asha', dropPoint: 'Green Park', distance: '4', paid: '0' };
    const p2 = { id: uid(), name: 'Rohan', dropPoint: 'City Center', distance: '8', paid: '0' };
    const p3 = { id: uid(), name: 'Meera', dropPoint: 'Airport Road', distance: '12', paid: '600' };
    state.tripName = 'Office to Airport Road';
    state.pickupPoint = 'Tech Park Gate 2';
    state.tripDate = todayISO();
    state.currency = 'INR';
    state.totalFare = 600;
    state.baseFee = 0;
    state.method = 'proportional';
    state.passengers = [p1, p2, p3];
    state.payerMode = p3.id;
    state.paidTransfers = {};
    syncFormInputs();
  }

  function resetTrip() {
    const p1 = { id: uid(), name: '', dropPoint: '', distance: '', paid: '' };
    const p2 = { id: uid(), name: '', dropPoint: '', distance: '', paid: '' };
    state.tripName = '';
    state.pickupPoint = '';
    state.tripDate = todayISO();
    state.totalFare = 0;
    state.baseFee = 0;
    state.passengers = [p1, p2];
    state.payerMode = p1.id;
    state.paidTransfers = {};
    syncFormInputs();
    el.tripName.focus();
  }

  // Event Listeners
  el.currency.addEventListener('change', (e) => {
    state.currency = e.target.value;
    updateCurrencySymbols();
    renderPassengerRows();
    renderResults();
  });

  el.tripName.addEventListener('input', (e) => {
    state.tripName = e.target.value;
  });

  el.tripDate.addEventListener('change', (e) => {
    state.tripDate = e.target.value;
  });

  el.pickupPoint.addEventListener('input', (e) => {
    state.pickupPoint = e.target.value;
    renderResults();
  });

  el.totalFare.addEventListener('input', (e) => {
    state.totalFare = parseFloat(e.target.value) || 0;
    if (state.payerMode !== 'multiple') {
      const badge = el.passengerList.querySelector('.payer-tag');
      if (badge) {
        badge.textContent = `Paid full fare (${formatMoney(toCents(state.totalFare))})`;
      }
    }
    renderResults();
  });

  el.baseFee.addEventListener('input', (e) => {
    state.baseFee = parseFloat(e.target.value) || 0;
    renderResults();
  });

  el.payerSelect.addEventListener('change', (e) => {
    state.payerMode = e.target.value;
    if (state.payerMode === 'multiple') {
      const anyPaid = state.passengers.some((p) => (parseFloat(p.paid) || 0) > 0);
      if (!anyPaid && state.passengers.length > 0 && state.totalFare > 0) {
        state.passengers[0].paid = String(state.totalFare);
      }
    }
    renderPassengerRows();
    renderResults();
  });

  el.segButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.method = btn.dataset.method;
      updateMethodUI();
      renderResults();
    });
  });

  el.btnAddPassenger.addEventListener('click', () => {
    const newP = { id: uid(), name: '', dropPoint: '', distance: '', paid: '' };
    state.passengers.push(newP);
    if (state.passengers.length === 1) {
      state.payerMode = newP.id;
    }
    renderPayerSelect();
    renderPassengerRows();
    renderResults();
    const input = document.getElementById(`name-${newP.id}`);
    if (input) input.focus();
  });

  el.passengerList.addEventListener('input', (e) => {
    const row = e.target.closest('.passenger-row');
    if (!row) return;
    const id = row.dataset.id;
    const field = e.target.dataset.field;
    if (!field) return;
    const passenger = state.passengers.find((p) => p.id === id);
    if (!passenger) return;
    passenger[field] = e.target.value;
    if (field === 'name') {
      renderPayerSelect();
    }
    renderResults();
  });

  el.passengerList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action="remove"]');
    if (!btn) return;
    const row = btn.closest('.passenger-row');
    if (!row) return;
    if (state.passengers.length <= 1) {
      showToast('Keep at least one passenger.');
      return;
    }
    const id = row.dataset.id;
    state.passengers = state.passengers.filter((p) => p.id !== id);
    renderPayerSelect();
    renderPassengerRows();
    renderResults();
  });

  el.btnCalculate.addEventListener('click', () => {
    renderResults();
    if (state.lastResult && state.lastResult.valid) {
      el.resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const cards = el.resultsSection.querySelectorAll('.card');
      cards.forEach((c) => {
        c.classList.remove('pulse');
        void c.offsetWidth;
        c.classList.add('pulse');
      });
      showToast('Fare split updated.');
    }
  });

  el.settlementList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-transfer-key]');
    if (!btn) return;
    const key = btn.dataset.transferKey;
    state.paidTransfers[key] = !state.paidTransfers[key];
    renderResults();
  });

  el.btnSaveRecord.addEventListener('click', () => {
    const res = computeSplit();
    if (!res.valid) {
      showToast('Fix trip details before saving.');
      return;
    }
    const record = {
      id: uid('rec'),
      savedAt: new Date().toISOString(),
      tripName: state.tripName.trim() || `${state.pickupPoint.trim() || 'Cab Trip'} (${res.breakdown.length} pax)`,
      pickupPoint: state.pickupPoint.trim() || 'Pickup',
      tripDate: state.tripDate || todayISO(),
      currency: state.currency,
      method: state.method,
      totalFareCents: res.totalFareCents,
      baseFeeCents: res.baseFeeCents,
      breakdown: res.breakdown.map((b) => ({
        id: b.id,
        name: b.name,
        dropPoint: b.dropPoint,
        distance: b.distance,
        shareCents: b.shareCents,
        paidCents: b.paidCents,
        balanceCents: b.balanceCents,
      })),
      transfers: res.transfers.map((t) => ({ ...t })),
    };

    state.history.unshift(record);
    saveHistory();
    renderHistory();
    showToast('Saved to Settlement Record.');
    el.historyList.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });

  el.btnCopySummary.addEventListener('click', () => {
    const res = computeSplit();
    if (!res.valid) {
      showToast('Calculate a valid trip first.');
      return;
    }
    copyText(
      buildSummaryText({
        tripName: state.tripName.trim() || 'Cab Trip',
        tripDate: state.tripDate,
        pickupPoint: state.pickupPoint.trim() || 'Pickup',
        currency: state.currency,
        method: res.method,
        totalFareCents: res.totalFareCents,
        breakdown: res.breakdown,
        transfers: res.transfers,
      })
    );
  });

  el.historyList.addEventListener('click', (e) => {
    const toggleBtn = e.target.closest('[data-rec-transfer]');
    if (toggleBtn) {
      const recId = toggleBtn.dataset.recId;
      const key = toggleBtn.dataset.recTransfer;
      const rec = state.history.find((r) => r.id === recId);
      if (!rec) return;
      const transfer = rec.transfers.find((t) => t.key === key);
      if (!transfer) return;
      transfer.paid = !transfer.paid;
      saveHistory();
      renderHistory();
      return;
    }

    const actionBtn = e.target.closest('[data-rec-action]');
    if (!actionBtn) return;
    const recId = actionBtn.dataset.recId;
    const action = actionBtn.dataset.recAction;
    const rec = state.history.find((r) => r.id === recId);
    if (!rec) return;

    if (action === 'delete') {
      state.history = state.history.filter((r) => r.id !== recId);
      saveHistory();
      renderHistory();
      showToast('Record deleted.');
    } else if (action === 'copy') {
      copyText(buildSummaryText(rec));
    } else if (action === 'load') {
      state.tripName = rec.tripName;
      state.pickupPoint = rec.pickupPoint;
      state.tripDate = rec.tripDate;
      state.currency = rec.currency || 'INR';
      state.method = rec.method || 'proportional';
      state.totalFare = rec.totalFareCents / 100;
      state.baseFee = (rec.baseFeeCents || 0) / 100;
      state.passengers = rec.breakdown.map((b) => ({
        id: b.id || uid(),
        name: b.name,
        dropPoint: b.dropPoint === '—' ? '' : b.dropPoint,
        distance: String(b.distance),
        paid: String(b.paidCents / 100),
      }));
      const payers = rec.breakdown.filter((b) => b.paidCents > 0);
      if (payers.length === 1 && payers[0].paidCents === rec.totalFareCents) {
        state.payerMode = state.passengers.find((p) => p.name === payers[0].name)?.id || 'multiple';
      } else {
        state.payerMode = 'multiple';
      }
      state.paidTransfers = {};
      rec.transfers.forEach((t) => {
        if (t.paid) state.paidTransfers[t.key] = true;
      });
      syncFormInputs();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      showToast('Trip loaded into calculator.');
    }
  });

  el.btnClearHistory.addEventListener('click', () => {
    if (state.history.length === 0) return;
    state.history = [];
    saveHistory();
    renderHistory();
    showToast('All saved records cleared.');
  });

  el.btnSample.addEventListener('click', () => {
    loadSampleTrip();
    showToast('Sample trip loaded.');
  });

  el.btnReset.addEventListener('click', () => {
    resetTrip();
    showToast('Ready for a new trip.');
  });

  el.btnPrint.addEventListener('click', () => {
    window.print();
  });

  // Boot
  loadSampleTrip();
  renderHistory();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./service-worker.js').catch(() => {});
    });
  }
})();
