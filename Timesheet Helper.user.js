// ==UserScript==
// @name         Timesheet Helper
// @namespace    burnsmcd.timesheet-helper
// @version      0.1.7
// @description  Find and reuse Unanet charges and preview daily hour splits.
// @updateURL    https://raw.githubusercontent.com/atroedel-BMcD/timesheet-helper/refs/heads/main/Timesheet%20Helper.user.js
// @downloadURL  https://raw.githubusercontent.com/atroedel-BMcD/timesheet-helper/refs/heads/main/Timesheet%20Helper.user.js
// @match        https://tsheet.burnsmcd.com/action/*
// @run-at       document-idle
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// ==/UserScript==

(() => {
  'use strict';

  const VERSION = '0.1.7';
  const QUARTER_HOUR = 25;
  const { origin, pathname, searchParams } = new URL(location.href);
  if (origin !== 'https://tsheet.burnsmcd.com' || !pathname.startsWith('/action/')) return;

  const clean = value => String(value ?? '').trim().replace(/\s+/gu, ' ');
  const folded = value => clean(value).toLocaleLowerCase('en-US');
  const nameKey = value => (folded(value).normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? []).sort().join(' ');
  const editRoute = pathname === '/action/time/edit';
  const viewPaths = ['/action/time/view', '/action/time/view/review'];
  const viewRoute = viewPaths.includes(pathname);
  const listPath = '/action/time/list';
  const dayLength = 86_400_000;
  const weekLength = 7 * dayLength;
  const sheetHeading = editRoute || viewRoute ? readHeading(document) : null;
  const sheet = searchParams.get('timesheetkey');
  const account = [...document.querySelectorAll('#page-footer a')]
    .flatMap(link => [link.textContent, link.title, link.getAttribute('aria-label')])
    .map(value => clean(value).match(/\bLogged in as\s+(.+?)\s+\(([^()\s]+)\)/i))
    .find(Boolean);
  const employeeNumber = sheetHeading?.employeeNumber;
  const ownSheet = sheetHeading && account && nameKey(sheetHeading.employee) === nameKey(account[1]);
  const owner = ownSheet ? `account.${folded(account[2])}` : employeeNumber;
  const hasSheet = Boolean(owner && sheetHeading && /^\d+$/.test(sheet ?? ''));
  const edit = editRoute && hasSheet;
  const view = viewRoute && hasSheet;
  if (!hasSheet && !account && !document.getElementById('my-account')) return;

  const storeKey = `timesheet-helper.v1.${owner}`;
  const blankState = { favorites: {}, usage: {} };
  const active = new Map();
  const draft = new Map();
  const rangeStart = sheetHeading?.dates[0];
  const rangeEnd = sheetHeading?.dates[1];
  const ownWeek = ownSheet && rangeEnd - rangeStart === weekLength;
  const dateLabel = new Intl.DateTimeFormat('en-US', {
    weekday: 'short', month: 'numeric', day: 'numeric', timeZone: 'UTC'
  });

  function readDates(value) {
    return [...value.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g)]
      .map(([, month, day, year]) => Date.UTC(+year, +month - 1, +day));
  }

  function readHeading(source) {
    const title = clean(source.getElementById('page-title')?.textContent);
    // Edit headings put the surname first and omit the employee number shown on read-only sheets.
    const match = title.match(/\bTimesheet for\s+(.+?)\s+(?:\((\d+)\)\s+)?\(\d{1,2}\/\d{1,2}\/\d{4}\b/i);
    const dates = readDates(title);
    return match && dates.length === 2 ? { employee: match[1], employeeNumber: match[2], dates } : null;
  }

  const chargeKey = ({ project, task }) => JSON.stringify([folded(project), folded(task)]);
  const chargeLabel = ({ project, task }) => `${project} · ${task}`;
  const selectionLabel = charge => chargeLabel(charge) + (charge.rowNumber ? ` (row ${charge.rowNumber})` : '');
  const hasKey = value => Boolean(clean(value)) && value !== '0' && value !== '-1';
  const grid = () => document.querySelector('form#time table#timesheet');
  const nativeField = (kind, row) => document.getElementById(`${kind}_${row}`);
  const nativeRowDetails = id => ['paycode_name', 'loc_name'].map(kind => clean(nativeField(kind, id)?.value));

  function state() {
    return { ...blankState, ...GM_getValue(storeKey, {}) };
  }

  function migrateLegacyStorage() {
    if (!hasSheet || !ownSheet || !employeeNumber) return;
    const saved = state();
    if (saved.migratedEmployee === employeeNumber) return;
    const legacy = GM_getValue(`timesheet-helper.v1.${employeeNumber}`, null);
    if (!legacy) return;

    saved.favorites = { ...legacy.favorites, ...saved.favorites };
    for (const [key, oldEntry] of Object.entries(legacy.usage ?? {})) {
      const entry = saved.usage[key];
      saved.usage[key] = {
        charge: { ...oldEntry.charge, ...entry?.charge },
        sheets: { ...oldEntry.sheets, ...entry?.sheets }
      };
    }
    saved.migratedEmployee = employeeNumber;
    GM_setValue(storeKey, saved);
  }

  function remember(charges, timestamp) {
    const saved = state();
    for (const charge of charges) {
      const key = chargeKey(charge);
      const entry = saved.usage[key] ?? { charge, sheets: {} };
      entry.charge = { ...entry.charge, ...charge };
      entry.sheets[sheet] = Math.max(entry.sheets[sheet] ?? 0, timestamp);
      saved.usage[key] = entry;
    }
    GM_setValue(storeKey, saved);
  }

  function* historyLines(table) {
    let project = '';
    for (const row of table?.rows ?? []) {
      const rowProject = clean(row.querySelector('td.project')?.textContent);
      if (rowProject) project = rowProject;
      const taskCell = row.querySelector('td.task');
      if (project && taskCell) yield { row, project, task: clean(taskCell.textContent) };
    }
  }

  function readHistory(table) {
    const charges = new Map();
    for (const { row, project, task } of historyLines(table)) {
      if (!task) continue;
      const hourCells = [...row.querySelectorAll('td.weekday, td.weekend, td.hours, td.total')];
      if (!hourCells.length && row.cells.length > 5) hourCells.push(row.cells[row.cells.length - 1]);
      const charged = hourCells.some(cell => {
        const text = clean(cell.textContent);
        return /^-?\d+(?:\.\d+)?$/.test(text) && Number(text) !== 0;
      });
      if (charged) {
        const charge = { project, task };
        charges.set(chargeKey(charge), charge);
      }
    }
    return [...charges.values()];
  }

  const snapshotKey = start => storeKey + '.period.' + start;
  const editSnapshotKey = start => snapshotKey(start) + '.edit';
  const sumHours = hours => hours.reduce((sum, amount) => sum + amount, 0);

  function cacheWeek(key, value) {
    try {
      if (JSON.stringify(GM_getValue(key, null)) !== JSON.stringify(value)) GM_setValue(key, value);
      return true;
    } catch {
      return false;
    }
  }

  function recordedHours(value) {
    const text = clean(value).replace(/^−/u, '-');
    if (['', '-', '–', '—'].includes(text)) return 0;
    return /^-?(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(text) ? Math.round(Number(text) * 100) : NaN;
  }

  function periodDayLabel(date, index, dayCount) {
    const halfFriday = date.getUTCDay() === 5 && dayCount > 1;
    const suffix = halfFriday && index === 0 ? ' PM' : halfFriday && index === dayCount - 1 ? ' AM' : '';
    return dateLabel.format(date) + suffix;
  }

  function readWeeklyHours(table) {
    const dayCount = weekLength / dayLength + 1;
    const lines = [...historyLines(table)];
    const rows = [];
    for (const { row, project, task } of lines) {
      const cells = [...row.cells];
      const total = row.querySelector('td.total') ?? cells.at(-1);
      const marked = [...row.querySelectorAll('td.weekday, td.weekend, td.hours')].filter(cell => cell !== total);
      const totalIndex = cells.indexOf(total);
      const taskIndex = cells.indexOf(row.querySelector('td.task'));
      const daily = marked.length === dayCount ? marked : cells.slice(Math.max(taskIndex + 1, totalIndex - dayCount), totalIndex);
      const hours = daily.map(cell => recordedHours(cell.textContent));
      if (!total || hours.length !== dayCount || !hours.every(Number.isSafeInteger) ||
        sumHours(hours) !== recordedHours(total.textContent)) return null;
      if (!hours.some(amount => amount !== 0)) continue;
      const details = ['td.paycode, td.pay_code', 'td.location, td.loc']
        .map(selector => clean(row.querySelector(selector)?.textContent)).filter(Boolean);
      rows.push({ project, task, details, hours });
    }
    if (lines.length) return rows;

    const emptyTotal = [...table?.rows ?? []].some(row => {
      const [label, ...cells] = row.cells;
      return /^totals?$/i.test(clean(label?.textContent)) && cells.length === dayCount + 1 &&
        cells.every(cell => recordedHours(cell.textContent) === 0);
    });
    return emptyTotal ? [] : null;
  }

  function isPeriod(dates, start, end) {
    return dates.length === 2 && dates[0] === start && dates[1] === end;
  }

  async function readUnanetPage(url) {
    try {
      const response = await fetch(url, {
        credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(6000)
      });
      if (!response.ok) return null;
      const final = new URL(response.url);
      if (final.origin !== origin || final.pathname !== url.pathname ||
        final.searchParams.get('timesheetkey') !== url.searchParams.get('timesheetkey')) return null;
      return new DOMParser().parseFromString(await response.text(), 'text/html');
    } catch {
      return null;
    }
  }

  async function loadPreviousWeek(start, end) {
    const listUrl = new URL(listPath, origin);
    const list = await readUnanetPage(listUrl);
    const candidates = new Map();
    for (const link of list?.querySelectorAll('a[href]') ?? []) {
      const row = link.closest('tr, li');
      const label = row?.cells ? [...row.cells].map(cell => clean(cell.textContent)).join(' ') : clean(row?.textContent || link.textContent);
      if (!isPeriod(readDates(label), start, end)) continue;
      const href = link.getAttribute('href');
      if (!URL.canParse(href, listUrl)) continue;
      const url = new URL(href, listUrl);
      const key = url.searchParams.get('timesheetkey');
      if (url.origin === origin && viewPaths.includes(url.pathname) && /^\d+$/.test(key ?? '') && key !== sheet) {
        candidates.set(url.href, url);
      }
    }
    for (const url of candidates.values()) {
      const previous = await readUnanetPage(url);
      const previousHeading = previous && readHeading(previous);
      if (!previousHeading || !isPeriod(previousHeading.dates, start, end) ||
        nameKey(previousHeading.employee) !== nameKey(account[1])) continue;
      const rows = readWeeklyHours(previous.querySelector('table.timesheet'));
      if (rows) return { rows, url: url.href };
    }
    return null;
  }

  function readRows() {
    return [...grid()?.querySelectorAll('tr[id^="r"]') ?? []].flatMap(element => {
      const id = element.id;
      const projectField = nativeField('project_name', id);
      const taskField = nativeField('task_name', id);
      const projectKey = nativeField('project', id);
      const taskKey = nativeField('task', id);
      if (!/^r\d+$/.test(id) || !projectField || !taskField || !projectKey || !taskKey) return [];
      const project = clean(projectField.value);
      const task = clean(taskField.value);
      const projectId = projectKey.value;
      const taskId = taskKey.value;
      return [{ element, id, projectField, taskField, projectKey, taskKey, project, task, projectId, taskId }];
    });
  }

  function currentTaskRows() {
    return readRows().flatMap((row, index) => {
      const { id, element, project, task, projectId, taskId } = row;
      if (!project || !task || !hasKey(projectId) || !hasKey(taskId)) return [];
      const rowNumber = index + 1;
      const rowDetails = nativeRowDetails(id);
      return [{ key: chargeKey(row), project, task, projectId, taskId, targetRow: element, rowNumber, rowDetails }];
    });
  }

  function readDays() {
    const headers = [...grid()?.querySelectorAll('th[id^="_t_date_"]') ?? []];
    if (headers.length !== (rangeEnd - rangeStart) / dayLength + 1) return [];
    const days = headers.flatMap(header => {
      const index = Number(header.id.slice('_t_date_'.length));
      const nativeDay = clean(header.textContent).match(/(\d+)(?:\s+[AP]M)?$/i)?.[1];
      const date = new Date(rangeStart + index * dayLength);
      if (!Number.isInteger(index) || index < 0 || index >= headers.length || +nativeDay !== date.getUTCDate()) return [];
      return [{ index, label: periodDayLabel(date, index, headers.length) }];
    });
    return new Set(days.map(day => day.index)).size === headers.length ? days : [];
  }

  function readEditedWeek() {
    const days = readDays();
    if (!days.length) return null;
    const charges = [];
    let foundHours = false;
    for (const row of readRows()) {
      const hours = Array(days.length).fill(0);
      for (const { index } of days) {
        const field = document.getElementById('d_' + row.id + '_' + index);
        if (!field || !row.element.contains(field)) continue;
        foundHours = true;
        hours[index] = field.validity?.badInput ? NaN : recordedHours(field.value);
      }
      if (!hours.every(Number.isSafeInteger)) return null;
      if (!hours.some(amount => amount !== 0)) continue;
      if (!row.project || !hasKey(row.projectId) || Boolean(row.task) !== hasKey(row.taskId)) return null;
      charges.push({ project: row.project, task: row.task, details: nativeRowDetails(row.id).filter(Boolean), hours });
    }
    return foundHours ? charges : null;
  }

  function watchEditedWeek(form) {
    const key = editSnapshotKey(rangeStart);
    const opening = readEditedWeek();
    let lastCapture = JSON.stringify(opening);
    let pending;
    if (opening && !GM_getValue(key, null)) cacheWeek(key, opening);

    function capture(force = false) {
      clearTimeout(pending);
      if (busy) return;
      const rows = readEditedWeek();
      const signature = JSON.stringify(rows);
      if (rows && (force || signature !== lastCapture) && cacheWeek(key, rows)) lastCapture = signature;
    }

    function schedule() {
      clearTimeout(pending);
      pending = setTimeout(capture, 200);
    }

    form.addEventListener('input', schedule, true);
    form.addEventListener('change', schedule, true);
    form.addEventListener('submit', () => capture(true), true);
    window.addEventListener('pagehide', () => capture());
    return capture;
  }

  function hoursUnits(value) {
    const normalized = clean(value);
    return /^(?:\d{1,2}(?:\.\d{0,2})?|\.\d{1,2})$/.test(normalized)
      ? Math.round(Number(normalized) * 100) : NaN;
  }

  function splitHours(dayEntries, chargeCount) {
    if (!chargeCount) throw new Error('Select at least one project and task.');
    let rotation = 0;
    return dayEntries.flatMap(day => {
      if (!clean(day.hours)) return [];
      const units = hoursUnits(day.hours);
      if (!Number.isInteger(units) || units > 2400 || units % QUARTER_HOUR !== 0) {
        throw new Error(`${day.label} needs hours from 0 to 24 in 0.25-hour steps.`);
      }
      if (!units) return [];
      const increments = units / QUARTER_HOUR;
      const base = Math.floor(increments / chargeCount);
      const remainder = increments % chargeCount;
      const allocations = Array.from({ length: chargeCount }, (_, index) => {
        const extra = (index - rotation + chargeCount) % chargeCount < remainder;
        return (base + Number(extra)) * QUARTER_HOUR;
      });
      rotation = (rotation + remainder) % chargeCount;
      return [{ ...day, units, allocations }];
    });
  }

  const nativePage = () => typeof unsafeWindow === 'undefined' ? undefined : unsafeWindow;

  function widget(input) {
    const $page = nativePage()?.jQuery;
    if (!$page || !input?.isConnected || input.disabled || input.readOnly) return null;
    const picker = $page(input);
    if (typeof picker.autocomplete !== 'function') return null;
    const instance = picker.autocomplete('instance');
    return instance && !instance.options.disabled && typeof instance.source === 'function' ? instance : null;
  }

  function lookUp(input, term) {
    const instance = widget(input);
    if (!instance) throw new Error('The native Unanet picker is unavailable for this row.');
    return new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('The Unanet picker did not respond. Try again.')), 6000);
      try {
        instance.source({ term }, results => {
          clearTimeout(deadline);
          resolve(Array.isArray(results) ? results : []);
        });
      } catch (error) {
        clearTimeout(deadline);
        reject(error);
      }
    });
  }

  const optionTexts = option => typeof option === 'string'
    ? [clean(option)] : [clean(option?.name), clean(option?.label), clean(option?.value)].filter(Boolean);

  function codeOf(label) {
    const code = clean(label).split(' ')[0];
    return /^[\p{L}\d._/\-]+$/u.test(code) && /\d/.test(code) ? code : '';
  }

  function matchesName(left, right) {
    if (folded(left) === folded(right)) return true;
    const code = codeOf(left);
    return Boolean(code) && folded(code) === folded(codeOf(right));
  }

  async function findOption(input, label, expectedId) {
    const code = codeOf(label);
    for (const term of new Set([label, code || label])) {
      const items = await lookUp(input, term);
      if (hasKey(expectedId)) {
        const keyed = items.find(option => clean(option?.key) === expectedId);
        if (keyed) return keyed;
        continue;
      }
      const exact = items.filter(option => optionTexts(option).some(text => folded(text) === folded(label)));
      if (exact.length === 1) return exact[0];
      const coded = items.filter(option => optionTexts(option).some(text => matchesName(text, label)));
      if (!exact.length && coded.length === 1) return coded[0];
    }
    throw new Error(`Unanet did not return one unambiguous match for “${label}” in this period.`);
  }

  async function chooseNative(input, idField, label, expectedId) {
    const initial = [input.value, idField.value];
    const raw = await findOption(input, label, expectedId);
    const item = typeof raw === 'string' ? { label: raw, value: raw } : raw;
    const instance = widget(input);
    if (!instance || initial[0] !== input.value || initial[1] !== idField.value || !idField.isConnected) {
      throw new Error('A project or task field changed during Apply. Preview the split again.');
    }
    input.focus({ preventScroll: true });
    const event = nativePage().jQuery.Event('menuselect');
    if (instance._trigger('select', event, { item }) && item.value != null) instance._value(item.value);
    instance.term = instance._value();
    instance.selectedItem = item;
    instance.close(event);
    input.blur();
    if (!hasKey(idField.value) || (hasKey(expectedId) && idField.value !== expectedId) ||
      ![label, ...optionTexts(item)].some(text => matchesName(input.value, text))) {
      throw new Error(`Unanet did not select “${label}”. Review the native picker before trying again.`);
    }
  }

  function rowHasHours(row) {
    return [...row.element.querySelectorAll('input.hours')].some(field => occupied(field.value));
  }

  function occupied(value) {
    return Boolean(clean(value)) && hoursUnits(value) !== 0;
  }

  function samePart(rowLabel, rowId, label, expectedId) {
    if (!hasKey(rowId)) return false;
    if (hasKey(expectedId)) return rowId === expectedId;
    return matchesName(rowLabel, label);
  }

  function existingRow(rows, charge) {
    const matching = rows.filter(row => samePart(row.project, row.projectId, charge.project, charge.projectId) &&
      samePart(row.task, row.taskId, charge.task, charge.taskId));
    const selected = matching.find(row => row.element === charge.targetRow);
    if (selected) return selected;
    if (matching.length > 1 && charge.rowDetails) {
      const equivalent = matching.filter(row => nativeRowDetails(row.id).every((value, index) => value === charge.rowDetails[index]));
      if (equivalent.length === 1) return equivalent[0];
    }
    if (matching.length > 1) throw new Error(`Multiple rows match ${chargeLabel(charge)}. Select a specific row in Current tasks.`);
    return matching[0];
  }

  function plannedCells(row, charge, entries) {
    return entries.map(({ day, units }) => {
      const field = document.getElementById(`d_${row.id}_${day.index}`);
      if (!field || !row.element.contains(field) || field.disabled || field.readOnly || field.type !== 'text' || !field.getClientRects().length) {
        throw new Error(`${day.label} is unavailable for ${chargeLabel(charge)}.`);
      }
      if (occupied(field.value)) throw new Error(`${day.label} already has hours for ${chargeLabel(charge)}. Existing hours are protected.`);
      return { field, before: field.value, units };
    });
  }

  function addNativeRow() {
    const page = nativePage();
    const count = document.getElementById('addRowNum');
    if (!count || typeof page?.addTimeRow !== 'function') throw new Error('Unanet’s Add a row control is unavailable on this timesheet.');
    const before = new Set(readRows().map(row => row.element));
    const previousCount = count.value;
    count.value = '1';
    try {
      page.addTimeRow(count);
    } finally {
      count.value = previousCount;
    }
    const added = readRows().filter(row => !before.has(row.element));
    if (added.length !== 1) throw new Error('Unanet did not create the expected blank row.');
    return added[0];
  }

  function prepare(charges, days) {
    const rows = readRows();
    const reserved = new Set();
    return charges.flatMap((charge, chargeIndex) => {
      const entries = days.flatMap(day => day.allocations[chargeIndex] > 0 ? [{ day, units: day.allocations[chargeIndex] }] : []);
      if (!entries.length) return [];
      const existing = existingRow(rows, charge);
      if (existing && reserved.has(existing.id)) {
        throw new Error(`More than one selection points to the same row for ${selectionLabel(charge)}. Review the selected tasks.`);
      }
      const staged = existing ? undefined : rows.find(row => !reserved.has(row.id) &&
        samePart(row.project, row.projectId, charge.project, charge.projectId) && !row.task &&
        !hasKey(row.taskId) && !rowHasHours(row) && widget(row.taskField));
      const empty = existing || staged ? undefined : rows.find(row => !reserved.has(row.id) && !row.project && !row.task &&
        !hasKey(row.projectId) && !hasKey(row.taskId) && !rowHasHours(row) && widget(row.projectField));
      const row = existing ?? staged ?? empty;
      if (row) reserved.add(row.id);
      const cells = existing ? plannedCells(existing, charge, entries) : [];
      return [{ row, charge, entries, cells, selectProject: !existing && !staged, selectTask: !existing }];
    });
  }

  function verifyRows(assignments) {
    for (const { row, projectId, taskId, projectName, taskName, cells } of assignments) {
      if (!row.element.isConnected || row.projectKey.value !== projectId || row.taskKey.value !== taskId ||
        row.projectField.value !== projectName || row.taskField.value !== taskName) {
        throw new Error('A charge row changed. Preview again before entering hours.');
      }
      for (const cell of cells) verifyWritable(cell);
    }
  }

  function verifyWritable({ field, before }) {
    if (!field.isConnected || field.disabled || field.readOnly || field.value !== before) {
      throw new Error('An hour cell changed. Preview again to protect the existing entries.');
    }
  }

  function setHours(field, value) {
    field.focus({ preventScroll: true });
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    field.blur();
  }

  async function fill(assignments) {
    const touched = [];
    let selecting = false;
    try {
      for (const assignment of assignments) {
        const { charge, selectProject, selectTask, entries } = assignment;
        if (!assignment.row) {
          selecting = true;
          assignment.row = addNativeRow();
        }
        const { row } = assignment;
        if (!row.element.isConnected || row.projectId !== row.projectKey.value || row.taskId !== row.taskKey.value ||
          row.project !== clean(row.projectField.value) || row.task !== clean(row.taskField.value)) {
          throw new Error('A project or task changed. Preview the split again.');
        }
        if (selectProject) {
          selecting = true;
          await chooseNative(row.projectField, row.projectKey, charge.project, charge.projectId);
        }
        assignment.projectId = row.projectKey.value;
        assignment.projectName = row.projectField.value;
        if (selectTask) {
          selecting = true;
          await chooseNative(row.taskField, row.taskKey, charge.task, charge.taskId);
          assignment.cells = plannedCells(row, charge, entries);
        }
        assignment.taskId = row.taskKey.value;
        assignment.taskName = row.taskField.value;
      }
      verifyRows(assignments);
      for (const { cells } of assignments) {
        for (const cell of cells) {
          verifyWritable(cell);
          const entered = (cell.units / 100).toFixed(2);
          touched.push(cell);
          setHours(cell.field, entered);
          if (hoursUnits(cell.field.value) !== cell.units || !cell.field.isConnected) {
            throw new Error('Unanet changed or rejected an hour entry. Check the corresponding row in Unanet.');
          }
        }
      }
    } catch (error) {
      let restored = true;
      for (const { field, before } of touched.reverse()) {
        try {
          if (field.isConnected && !field.disabled && !field.readOnly) setHours(field, before);
          if (!field.isConnected || field.value !== before) restored = false;
        } catch {
          restored = false;
        }
      }
      const hours = touched.length
        ? (restored ? 'Hour values were restored.' : 'Review the hour cells. Some entries could not be restored.') : 'No hours were entered.';
      throw new Error(`${error.message} ${hours}${selecting ? ' Review any project and task selections left in the form.' : ''}`);
    }
    return assignments.map(({ row }) => ({
      project: clean(row.projectField.value), task: clean(row.taskField.value),
      projectId: row.projectKey.value, taskId: row.taskKey.value
    }));
  }

  const pursuitColors = `
      --midnight:#002D59; --electric:#0066FF; --sapphire:#004ACC; --safety-neon:#E6F001;
      --basic-black:#0A0817; --steel:#4D5E66; --cloud:#E3E8E8; --smoke:#A1AFB3;
      --amber:#FFBF33; --lime:#9EDE24; --flame:#FF8D00; --burnt:#C96100; --azure:#1280FF;
  `;
  const styles = `
    :host {
      ${pursuitColors}
      --helper-bottom:max(64px, calc(var(--unanet-footer-height, 0px) + 16px));
      all:initial; position:fixed; right:16px; bottom:var(--helper-bottom); z-index:9999;
      color:var(--basic-black); font:14px/1.45 system-ui, sans-serif;
    }
    *,*::before,*::after {box-sizing:border-box}
    [hidden] {display:none!important}
    button,input,select {font:inherit}
    button {cursor:pointer; border:1px solid var(--smoke); border-radius:6px; background:white; color:var(--midnight); padding:6px 10px; min-height:32px}
    button:hover:not(:disabled) {border-color:var(--sapphire); color:var(--sapphire)}
    button:focus-visible,input:focus-visible,select:focus-visible,a:focus-visible {outline:2px solid var(--sapphire); outline-offset:2px}
    button:disabled {opacity:.58; cursor:default}
    .primary {background:var(--electric); border-color:var(--electric); color:white; font-weight:650}
    .primary:hover:not(:disabled) {background:var(--sapphire); color:white}
    a.primary {display:inline-block; border-radius:6px; padding:6px 10px; text-decoration:none}
    .launch {display:flex; align-items:center; gap:9px; background:var(--midnight); color:white; border-color:var(--midnight); box-shadow:0 4px 18px #002D5933; padding:9px 12px}
    .launch:hover:not(:disabled) {background:var(--sapphire); color:white}
    .mark {display:inline-flex; color:var(--safety-neon)} .mark svg {height:18px; width:18px}
    .panel {display:flex; flex-direction:column; width:min(960px,calc(100vw - 32px)); max-height:calc(100dvh - var(--helper-bottom) - 16px); margin:0; background:white; border:1px solid var(--smoke); border-radius:12px; overflow:hidden; box-shadow:0 10px 36px #002D5940}
    .top {display:flex; align-items:center; gap:10px; background:var(--midnight); color:white; padding:12px 14px}
    h2 {margin:0; font-size:17px; font-weight:700; flex:1}
    h3 {font-size:14px; margin:12px 0 6px}
    .version {font-size:11px; color:var(--cloud)}
    .close {color:white; background:transparent; border-color:var(--smoke); line-height:1; font-size:19px; padding:2px 8px}
    .close:hover:not(:disabled) {background:var(--sapphire); color:white}
    nav {display:flex; gap:4px; overflow:auto; padding:8px 9px; background:var(--cloud); border-bottom:1px solid var(--smoke)}
    nav button {white-space:nowrap; padding-inline:8px; font-size:13px; border-color:transparent; background:transparent}
    nav button[aria-pressed=true] {background:var(--midnight); color:white; font-weight:650}
    .body {overflow:auto; padding:0 14px 14px; min-height:100px}
    .feedback {margin:0; padding:8px 14px; border-top:1px solid var(--cloud); border-left:4px solid var(--azure); font-size:13px; overflow-wrap:anywhere}
    .feedback[data-type=error] {border-left-color:var(--burnt)}
    .feedback[data-type=warning] {border-left-color:var(--flame)}
    .feedback[data-type=busy] {border-left-color:var(--amber)}
    .feedback[data-type=success] {border-left-color:var(--lime)}
    .feedback:empty {display:none}
    .muted,small {color:var(--steel)}
    .muted {margin:8px 0}
    .label {display:block; font-weight:650; margin:10px 0 4px}
    input,select {color:inherit; background:white; padding:6px 8px; border:1px solid var(--smoke); border-radius:5px; max-width:100%; min-width:0; min-height:32px}
    .wide {width:100%}
    .row {display:flex; align-items:center; gap:6px; flex-wrap:wrap}
    .row select {flex:1; width:0}
    .charges {list-style:none; margin:8px 0 0; padding:0}
    .charges li {display:flex; align-items:center; gap:6px; border-bottom:1px solid var(--cloud); padding:7px 0}
    .details {flex:1; min-width:0; overflow-wrap:anywhere}
    .details strong, .details small {display:block}
    .pin[aria-pressed=true] {background:var(--safety-neon); border-color:var(--midnight)}
    .dates {display:grid; margin:8px 0; grid-template-columns:repeat(auto-fit,minmax(100px,1fr)); gap:7px}
    .dates label {display:grid; gap:3px}
    .dates input {width:100%}
    .actions {display:flex; flex-wrap:wrap; gap:8px; margin-top:12px}
    .matrix {width:100%; overflow:auto; margin-top:10px}
    table {border-collapse:collapse; width:100%; font-variant-numeric:tabular-nums}
    .matrix th:first-child {width:23%; min-width:7rem; overflow-wrap:anywhere}
    .matrix th {white-space:normal}
    th,td {border-bottom:1px solid var(--cloud); padding:5px 7px; text-align:right; white-space:nowrap}
    th:first-child,td:first-child {text-align:left}
    thead,tfoot {background:var(--cloud); color:var(--midnight); font-weight:650}
    fieldset {border:0; margin:0; padding:0; min-width:0}
  `;

  const brandMark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="97.9 0 43.5 46" fill="currentColor" aria-hidden="true">
    <g><rect x="113.4" y="-0.2" transform="matrix(0.7071 -0.7071 0.7071 0.7071 27.6524 85.5423)" width="7.3" height="19.3" />
    <polygon points="141.4,46 131.1,46 99,13.9 104.1,8.7" /><polygon points="97.9,30.3 113.7,46 124,46 103.1,25.1" /></g></svg>`;

  function node(tag, text = '', className = '') {
    const element = document.createElement(tag);
    element.textContent = text;
    element.className = className;
    return element;
  }

  function button(text, onClick, className) {
    const control = node('button', text, className);
    control.type = 'button';
    control.addEventListener('click', onClick);
    return control;
  }

  function controlLabel(text, control, className = 'label') {
    const label = node('label', text, className);
    if (!control.id) control.id = `helper-${text.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    label.htmlFor = control.id;
    return label;
  }

  const mount = node('div');
  mount.id = 'burnsmcd-timesheet-helper';
  const root = mount.attachShadow({ mode: 'open' });
  const panel = node('section', '', 'panel');
  panel.id = 'timesheet-helper-panel';
  panel.setAttribute('aria-labelledby', 'timesheet-helper-title');
  panel.hidden = true;
  const mark = node('span', '', 'mark');
  mark.innerHTML = brandMark;
  const launcher = button('Timesheet Helper', () => showPanel(true), 'launch');
  launcher.prepend(mark.cloneNode(true));
  launcher.setAttribute('aria-controls', panel.id);
  launcher.setAttribute('aria-expanded', 'false');
  const heading = node('h2', 'Timesheet Helper');
  heading.id = 'timesheet-helper-title';
  const close = button('×', () => showPanel(false), 'close');
  close.setAttribute('aria-label', 'Close Timesheet Helper');
  const top = node('header', '', 'top');
  top.append(mark, heading, node('span', `v${VERSION}`, 'version'), close);
  const navigation = node('nav');
  navigation.setAttribute('aria-label', 'Timesheet Helper sections');
  const body = node('div', '', 'body');
  const feedback = node('p', '', 'feedback');
  feedback.setAttribute('role', 'status');
  panel.append(top, navigation, body, feedback);
  root.append(node('style', styles), launcher, panel);
  document.body.append(mount);
  const nativeFooter = document.getElementById('page-footer');
  if (nativeFooter && typeof ResizeObserver === 'function') {
    const clearFooter = () => mount.style.setProperty('--unanet-footer-height', Math.ceil(nativeFooter.getBoundingClientRect().height) + 'px');
    clearFooter();
    new ResizeObserver(clearFooter).observe(nativeFooter);
  }
  try {
    migrateLegacyStorage();
  } catch (error) {
    console.warn('Timesheet Helper could not migrate legacy charge history.', error);
  }

  let tab = edit ? 'Current tasks' : 'History';
  let query = '';
  let projectScope = '';
  let nativeResults = [];
  let searchRun = 0;
  let busy = false;
  let captureEditedWeek;

  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand(`Open Timesheet Helper (v${VERSION})`, () => showPanel(true));
  }

  function message(text = '', type = '') {
    feedback.textContent = text;
    feedback.dataset.type = type;
  }

  function showPanel(open) {
    panel.hidden = !open;
    launcher.hidden = open;
    launcher.setAttribute('aria-expanded', String(open));
    if (open) {
      if (!busy) render();
      (body.querySelector('input[type="search"]') ?? close).focus();
    } else {
      if (!busy) searchRun++;
      launcher.focus();
    }
  }

  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) {
      event.stopPropagation();
      showPanel(false);
    }
  });

  function navigate(name) {
    if (busy) return;
    searchRun++;
    tab = name;
    message();
    render();
    navigation.querySelector('[aria-pressed="true"]')?.focus();
  }

  function recordList() {
    const saved = state();
    const combined = new Map();
    const current = new Map();
    const add = (charge, extras = {}) => {
      const key = chargeKey(charge);
      combined.set(key, { key, ...combined.get(key), ...charge, ...extras });
    };
    for (const entry of Object.values(saved.usage)) {
      const dates = Object.values(entry.sheets);
      add(entry.charge, { count: dates.length, recent: Math.max(0, ...dates) });
    }
    for (const favorite of Object.values(saved.favorites)) add(favorite, { pinned: true });
    for (const row of currentTaskRows()) {
      const { key, project, task, projectId, taskId } = row;
      add({ project, task, projectId, taskId });
      if (!current.has(key)) current.set(key, []);
      current.get(key).push(row);
    }
    for (const charge of nativeResults) add(charge);
    return [...combined.values()].map(record => {
      const rows = current.get(record.key) ?? [];
      if (rows.length === 1) return { ...record, ...rows[0] };
      return { ...record, chooseRow: rows.length > 1 };
    });
  }

  function chargeList(container, records, refresh, limit = 60) {
    const list = node('ul', '', 'charges');
    for (const record of records.slice(0, limit)) {
      const { key, project, task, projectId, taskId, pinned, count, targetRow, rowNumber, rowDetails, chooseRow } = record;
      const charge = { project, task, projectId, taskId };
      const selectedCharge = { ...charge, targetRow, rowNumber, rowDetails };
      const selectionKey = targetRow ? `row:${targetRow.id}:${key}` : key;
      const selected = active.has(selectionKey);
      const details = node('div', '', 'details');
      details.append(node('strong', task), node('small', project + (count ? ` · ${count} ${count === 1 ? 'timesheet' : 'timesheets'}` : '')));
      if (rowNumber) details.append(node('small', [`Row ${rowNumber}`, ...rowDetails.filter(Boolean)].join(' · ')));
      const pin = button(pinned ? '★' : '☆', () => {
        const saved = state();
        if (saved.favorites[key]) delete saved.favorites[key];
        else saved.favorites[key] = charge;
        GM_setValue(storeKey, saved);
        refresh();
        container.querySelectorAll('.pin')[records.indexOf(record)]?.focus();
      }, 'pin');
      pin.title = pinned ? 'Remove favorite' : 'Add favorite';
      pin.setAttribute('aria-pressed', String(Boolean(pinned)));
      pin.setAttribute('aria-label', `${pin.title} ${chargeLabel(charge)}`);
      const select = button(chooseRow ? 'Choose row' : selected ? 'Selected' : 'Select', () => {
        if (chooseRow) {
          navigate('Current tasks');
          return;
        }
        if (selected) active.delete(selectionKey);
        else {
          if (targetRow) active.delete(key);
          active.set(selectionKey, selectedCharge);
        }
        refresh();
        container.querySelectorAll('.pick')[records.indexOf(record)]?.focus();
      }, 'pick');
      if (!chooseRow) select.setAttribute('aria-pressed', String(selected));
      const verb = chooseRow ? 'Choose a row for' : selected ? 'Deselect' : 'Select';
      select.setAttribute('aria-label', `${verb} ${selectionLabel(selectedCharge)} for split`);
      const item = node('li');
      item.append(details, pin, select);
      list.append(item);
    }
    container.replaceChildren(list);
    if (records.length > limit) container.append(node('p', `Showing ${limit} results. Refine your search to narrow the list.`, 'muted'));
  }

  function renderCurrentTasks() {
    const results = node('div');
    const next = button('Split selected tasks', () => navigate('Split'), 'primary');
    const show = () => {
      const favorites = state().favorites;
      const rows = currentTaskRows().map(row => ({ ...row, pinned: Boolean(favorites[row.key]) }));
      chargeList(results, rows, show, rows.length);
      if (!rows.length) results.append(node('p', 'Select a project and task in Unanet, then refresh the rows.', 'muted'));
      next.disabled = !active.size;
      updateSplitCount();
    };
    const actions = node('div', '', 'actions');
    actions.append(next, button('Refresh rows', show));
    body.append(actions, results);
    show();
  }

  async function searchCatalog(term) {
    let projects = nativePage()?.projects;
    if (!Array.isArray(projects)) {
      const field = readRows().map(row => row.projectField).find(input => widget(input));
      if (!field) throw new Error('Unanet’s project catalog is unavailable on this timesheet.');
      const byName = await lookUp(field, term);
      const firstPage = await lookUp(field, '%');
      projects = [...new Map([...byName, ...firstPage].map(project => [project?.key, project])).values()];
    }
    const words = folded(term).split(' ');
    return projects.flatMap(project => {
      const projectId = clean(project?.key);
      if (!project?.istimeallowed || !hasKey(projectId) || !Array.isArray(project.tasks)) return [];
      return project.tasks.flatMap(task => {
        const taskId = clean(task?.key);
        const name = folded(`${project.name} ${task?.name}`);
        return task?.istimeallowed && hasKey(taskId) && words.every(word => name.includes(word))
          ? [{ project: clean(project.name), task: clean(task.name), projectId, taskId }] : [];
      });
    });
  }

  function renderSearch() {
    const search = node('input', '', 'wide');
    search.type = 'search';
    search.value = query;
    search.placeholder = 'Project number, task code, or name';
    const scope = node('select');
    const scopes = new Map();
    const first = new Option('All saved and current charges', '');
    scope.append(first);
    for (const row of readRows()) {
      if (row.project && hasKey(row.projectId) && !scopes.has(row.projectId)) {
        scopes.set(row.projectId, row);
        scope.append(new Option(row.project, row.projectId));
      }
    }
    scope.value = scopes.has(projectScope) ? projectScope : '';
    projectScope = scope.value;
    const results = node('div');
    const hint = node('p', 'Search Unanet to find tasks you can charge to, including tasks that have no row yet.', 'muted');
    const show = () => {
      const words = folded(query).split(' ').filter(Boolean);
      const scoped = scopes.get(projectScope);
      const nativeMatches = new Set(nativeResults.map(chargeKey));
      const records = recordList().filter(record => {
        const match = words.every(word => folded(`${record.project} ${record.task}`).includes(word));
        return (!scoped || matchesName(record.project, scoped.project)) && (nativeMatches.has(record.key) || match);
      }).sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
        (b.count ?? 0) - (a.count ?? 0) || (b.recent ?? 0) - (a.recent ?? 0) || a.task.localeCompare(b.task));
      chargeList(results, records, show);
      if (!records.length) results.append(node('p', 'No matching charges.', 'muted'));
      updateSplitCount();
    };
    const searchNative = async () => {
      const row = scopes.get(projectScope);
      const term = clean(query);
      if (!term) return;
      const requested = ++searchRun;
      find.disabled = true;
      message('Searching Unanet…', 'busy');
      try {
        let charges;
        if (row) {
          const items = await lookUp(row.taskField, term);
          if (!row.element.isConnected || row.projectKey.value !== row.projectId) {
            throw new Error('The project changed in Unanet. Refresh the project list and search again.');
          }
          charges = items.flatMap(item => {
            const [task] = optionTexts(item);
            const taskId = clean(item?.key);
            return task && hasKey(taskId) ? [{ project: row.project, task, projectId: row.projectId, taskId }] : [];
          });
        } else {
          charges = await searchCatalog(term);
        }
        if (requested !== searchRun) return;
        nativeResults = charges;
        show();
        message(nativeResults.length ? '' : 'Unanet returned no tasks for that search. Try a shorter code or name.');
      } catch (error) {
        if (requested === searchRun) message(error.message, 'error');
      } finally {
        if (requested === searchRun) find.disabled = !clean(query);
      }
    };
    const find = button('Search Unanet', searchNative);
    find.disabled = !clean(query);
    const refresh = button('Refresh projects', () => {
      searchRun++;
      nativeResults = [];
      message();
      render();
      body.querySelector('select')?.focus();
    });
    const reset = () => {
      searchRun++;
      nativeResults = [];
      find.disabled = !clean(query);
      message();
      show();
    };
    search.addEventListener('input', () => { query = search.value; reset(); });
    search.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      if (!find.disabled) searchNative();
    });
    scope.addEventListener('change', () => { projectScope = scope.value; reset(); });
    const filters = node('div', '', 'row');
    filters.append(scope, find, refresh);
    body.append(controlLabel('Search charges', search), search, controlLabel('Project scope', scope), filters, hint, results);
    show();
  }

  function renderSaved() {
    const results = node('div');
    const instructions = {
      Favorites: 'Star charges in Search, Recent, or Most Used to keep them here.',
      Recent: 'Most recently applied or imported charges. Import from a completed timesheet to get started.',
      'Most Used': 'Ranked by distinct timesheets where a charge was applied or imported.'
    };
    const show = () => {
      const records = recordList().filter(record => tab === 'Favorites' ? record.pinned : record.count);
      records.sort((a, b) => {
        if (tab === 'Favorites') return a.project.localeCompare(b.project) || a.task.localeCompare(b.task);
        return (tab === 'Most Used' ? b.count - a.count : 0) || b.recent - a.recent || a.task.localeCompare(b.task);
      });
      chargeList(results, records, show);
      if (!records.length) results.append(node('p', 'No charges here yet.', 'muted'));
      updateSplitCount();
    };
    body.append(node('p', instructions[tab], 'muted'), results);
    show();
  }

  function renderHistory() {
    const table = document.querySelector('table.timesheet');
    const charges = readHistory(table);
    const weeklyHours = ownWeek ? readWeeklyHours(table) : null;
    const description = ownWeek
      ? 'Import charges into Recent and Most Used and save daily hours for Previous Week in this browser.'
      : 'Import project and task names with recorded hours into Recent and Most Used.';
    body.append(node('p', description, 'muted'));
    const importButton = button('Import charges', () => {
      try {
        remember(charges, rangeEnd);
        if (weeklyHours && !cacheWeek(snapshotKey(rangeStart), { rows: weeklyHours })) throw new Error('Weekly cache unavailable');
      } catch {
        message('The browser could not finish saving the import. Try Import charges again.', 'warning');
        return;
      }
      const result = `Imported ${charges.length} ${charges.length === 1 ? 'charge' : 'charges'}.`;
      if (ownWeek && !weeklyHours) {
        message(result + ' The daily hours could not be verified for Previous Week.', 'warning');
      } else {
        message(weeklyHours ? result + ' Daily hours saved for Previous Week.' : result, 'success');
      }
    }, 'primary');
    importButton.disabled = !charges.length && !weeklyHours;
    body.append(importButton);
    if (!charges.length) body.append(node('p', 'No project/task rows with recorded hours were found on this page.', 'muted'));
  }

  function renderTimesheetLink() {
    const current = node('a', 'Open current timesheet', 'primary');
    current.href = '/action/time/current';
    body.append(node('p', 'Open your timesheet in Edit mode to select tasks and split hours.', 'muted'), current);
  }

  const formatHours = units => (units / 100).toFixed(2);

  function renderWeeklyHours(output, start, charges) {
    if (!charges.length) {
      output.replaceChildren(node('p', 'No hours were recorded for this period.', 'note'));
      return;
    }
    const table = node('table');
    table.setAttribute('aria-label', 'Previous week charge hours');
    const header = node('thead');
    const labels = node('tr');
    labels.append(node('th', 'Project / task'));
    const dayCount = weekLength / dayLength + 1;
    const totals = Array(dayCount).fill(0);
    for (const index of totals.keys()) {
      const date = new Date(start + index * dayLength);
      const day = node('th', periodDayLabel(date, index, dayCount));
      day.scope = 'col';
      labels.append(day);
    }
    labels.append(node('th', 'Total'));
    header.append(labels);

    const rows = node('tbody');
    for (const { project, task, details, hours } of charges) {
      const row = node('tr');
      const label = node('th');
      label.scope = 'row';
      label.append(node('strong', project));
      if (task) label.append(node('span', task));
      if (details.length) label.append(node('small', details.join(' · ')));
      row.append(label);
      for (const [index, amount] of hours.entries()) {
        totals[index] += amount;
        row.append(node('td', amount ? formatHours(amount) : '–'));
      }
      row.append(node('td', formatHours(sumHours(hours))));
      rows.append(row);
    }
    const footer = node('tfoot');
    const total = node('tr');
    const totalLabel = node('th', 'Total hours');
    totalLabel.scope = 'row';
    total.append(totalLabel, ...totals.map(amount => node('td', formatHours(amount))),
      node('td', formatHours(sumHours(totals))));
    footer.append(total);
    table.append(header, rows, footer);
    const scroller = node('div', '', 'scroll');
    scroller.tabIndex = 0;
    scroller.setAttribute('role', 'region');
    scroller.setAttribute('aria-label', 'Previous week hours table');
    scroller.append(table);
    output.replaceChildren(scroller);
  }

  function mountPreviousWeek(form) {
    const start = rangeStart - weekLength;
    const end = rangeEnd - weekLength;
    const key = snapshotKey(start);
    const editKey = editSnapshotKey(start);
    const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });

    const layout = node('div');
    layout.id = 'burnsmcd-week-layout';
    const layoutStyle = node('style', [
      '#burnsmcd-week-layout {display:flex; flex-wrap:wrap; align-items:flex-start; gap:16px; min-width:0}',
      '#burnsmcd-week-layout > form {flex:3 1 58rem; min-width:min(100%, 58rem); max-width:100%}',
      '#burnsmcd-week-layout > .week-reference {flex:1 1 25rem; min-width:min(100%, 25rem); max-width:100%}'
    ].join('\n'));
    const aside = node('aside', '', 'week-reference');
    aside.setAttribute('aria-label', 'Previous Week');
    const reference = aside.attachShadow({ mode: 'open' });
    const referenceStyle = node('style', [
      ':host {', pursuitColors,
      '  display:block; overflow:hidden; border:1px solid var(--smoke); border-radius:8px; background:white;',
      '  color:var(--basic-black); font:13px/1.4 system-ui,sans-serif}',
      'header {padding:9px 12px; background:var(--midnight); color:white}',
      'h2,p {margin:0} h2 {font-size:16px} header p {color:var(--cloud)}',
      '.scroll {overflow:auto} table {border-collapse:collapse; width:100%; font-variant-numeric:tabular-nums}',
      'th,td {padding:5px 4px; border-bottom:1px solid var(--cloud); text-align:right; vertical-align:top}',
      'th:first-child {min-width:9rem; text-align:left; overflow-wrap:anywhere}',
      'th span,th strong,th small {display:block} th span,th small {color:var(--steel); font-weight:400}',
      'thead,tfoot {background:var(--cloud); color:var(--midnight)} thead th {vertical-align:bottom}',
      'footer,.note {padding:8px 12px; color:var(--steel)}',
      'a,button {color:var(--electric); font:inherit} a:hover,button:hover {color:var(--sapphire)}',
      'button {margin-left:8px; background:white;',
      '  border:1px solid var(--smoke); border-radius:4px; cursor:pointer; padding:2px 6px}',
      ':focus-visible {outline:2px solid var(--sapphire); outline-offset:-2px}'
    ].join('\n'));
    const header = node('header');
    header.append(node('h2', 'Previous Week'), node('p', date.formatRange(start, end)));
    const output = node('div');
    const footer = node('footer');
    const status = node('p');
    status.setAttribute('role', 'status');
    const link = node('a', 'Open timesheet list');
    link.href = listPath;
    link.target = '_blank';
    link.rel = 'noopener';
    const retry = button('Retry lookup', refresh);
    footer.append(status, link, retry);
    reference.append(referenceStyle, header, output, footer);
    form.before(layout);
    layout.append(layoutStyle, form, aside);

    let live = null;
    let loading = false;
    function renderReference() {
      const saved = live ? null : GM_getValue(key, null);
      const imported = Array.isArray(saved);
      const confirmed = imported ? saved : saved?.rows;
      const cachedEdit = live || confirmed ? null : GM_getValue(editKey, null);
      const rows = live?.rows ?? confirmed ?? cachedEdit;
      if (rows) renderWeeklyHours(output, start, rows);
      else output.replaceChildren();
      status.textContent = live ? 'From Unanet' : loading ? 'Checking Unanet…' :
        imported ? 'Showing imported charges from this browser.' :
        confirmed ? 'Showing cached hours from Unanet.' :
        cachedEdit ? 'Showing hours cached from the edit form. They may include unsaved changes.' :
          'Could not load this period. Open last week’s timesheet and select Import charges in Timesheet Helper.';
      link.href = live?.url ?? listPath;
      link.textContent = live ? 'Open prior timesheet' : 'Open timesheet list';
      retry.hidden = Boolean(live) || loading;
    }

    async function refresh() {
      if (loading) return;
      loading = true;
      renderReference();
      try {
        live = await loadPreviousWeek(start, end);
        if (live) cacheWeek(key, { rows: live.rows });
      } catch {
        live = null;
      } finally {
        loading = false;
        renderReference();
      }
    }

    if (typeof GM_addValueChangeListener === 'function') {
      GM_addValueChangeListener(key, renderReference);
      GM_addValueChangeListener(editKey, renderReference);
    }
    void refresh();
  }

  function renderMatrix(output, charges, plan) {
    const table = node('table');
    table.setAttribute('aria-label', 'Daily hour split preview');
    const header = node('thead');
    const labels = node('tr');
    labels.append(node('th', 'Charge'));
    for (const day of plan) labels.append(node('th', day.label));
    labels.append(node('th', 'Total'));
    header.append(labels);
    const rows = node('tbody');
    charges.forEach((charge, index) => {
      const row = node('tr');
      const name = node('th', selectionLabel(charge));
      name.scope = 'row';
      row.append(name);
      const amounts = plan.map(day => day.allocations[index]);
      for (const units of amounts) row.append(node('td', units ? formatHours(units) : '—'));
      row.append(node('td', formatHours(amounts.reduce((sum, units) => sum + units, 0))));
      rows.append(row);
    });
    const footer = node('tfoot');
    const totals = node('tr');
    totals.append(node('th', 'Hours to add'));
    for (const day of plan) totals.append(node('td', formatHours(day.units)));
    totals.append(node('td', formatHours(plan.reduce((sum, day) => sum + day.units, 0))));
    footer.append(totals);
    table.append(header, rows, footer);
    output.replaceChildren(table);
  }

  function renderSplit() {
    const days = readDays();
    const fields = node('fieldset');
    const selected = node('ul', '', 'charges');
    const charges = [...active.values()];
    const matrix = node('div', '', 'matrix');
    let plan = [];
    const clearPreview = () => {
      plan = [];
      matrix.replaceChildren();
      apply.disabled = true;
      message();
    };
    for (const [key, charge] of active) {
      const item = node('li');
      const remove = button('Remove', () => {
        active.delete(key);
        message();
        render();
        body.querySelector('button')?.focus();
      });
      remove.setAttribute('aria-label', `Remove ${selectionLabel(charge)} from split`);
      item.append(node('span', selectionLabel(charge), 'details'), remove);
      selected.append(item);
    }
    const dates = node('div', '', 'dates');
    const hourFields = [];
    for (const day of days) {
      const input = node('input');
      input.type = 'number';
      input.inputMode = 'decimal';
      input.min = '0';
      input.max = '24';
      input.step = String(QUARTER_HOUR / 100);
      input.value = draft.get(day.index) ?? '';
      const label = controlLabel(day.label, input, '');
      label.append(input);
      input.addEventListener('input', () => { draft.set(day.index, input.value); clearPreview(); });
      dates.append(label);
      hourFields.push(input);
    }
    const preview = button('Preview split', () => {
      clearPreview();
      try {
        if (!days.length) throw new Error('The native date columns could not be verified.');
        const invalid = hourFields.findIndex(field => field.validity.badInput);
        if (invalid >= 0) throw new Error(`Enter a number for ${days[invalid].label}.`);
        const proposed = splitHours(days.map(day => ({ ...day, hours: draft.get(day.index) })), charges.length);
        if (!proposed.length) throw new Error('Enter hours for at least one day.');
        renderMatrix(matrix, charges, proposed);
        const missing = prepare(charges, proposed).filter(assignment => assignment.selectTask).length;
        plan = proposed;
        apply.disabled = false;
        message(missing
          ? `Apply will add ${missing} missing ${missing === 1 ? 'charge' : 'charges'} and fill hours for review.`
          : 'Preview ready. Apply fills the open form for your review.');
      } catch (error) {
        message(error.message, 'warning');
      }
    });
    const apply = button('Apply to form', async () => {
      if (!plan.length || busy) return;
      busy = true;
      fields.disabled = true;
      for (const tabButton of navigation.querySelectorAll('button')) tabButton.disabled = true;
      message('Verifying charges and filling hours…', 'busy');
      try {
        const verified = readDays();
        if (days.length !== verified.length || days.some((day, index) => day.index !== verified[index].index || day.label !== verified[index].label)) {
          throw new Error('The date columns changed. Reopen the Split panel and preview again.');
        }
        const applied = await fill(prepare(charges, plan));
        try {
          remember(applied, Date.now());
          message('Hours are in the open form. Review your totals, then use Unanet to save or submit.', 'success');
        } catch {
          message('Hours are in the open form. The browser could not store the charge history.', 'warning');
        }
      } catch (error) {
        message(error.message, 'error');
      } finally {
        plan = [];
        apply.disabled = true;
        fields.disabled = false;
        for (const tabButton of navigation.querySelectorAll('button')) tabButton.disabled = false;
        busy = false;
        captureEditedWeek?.();
        if (!panel.hidden) preview.focus();
      }
    }, 'primary');
    apply.disabled = true;
    const actions = node('div', '', 'actions');
    actions.append(preview, apply);
    fields.append(node('h3', 'Selected charges'), selected);
    if (!charges.length) fields.append(node('p', 'Choose tasks from Current tasks or Search to start a split.', 'muted'));
    fields.append(node('h3', 'Hours to allocate by day'),
      node('p', 'Enter hours in 0.25-hour steps, such as 0.50, 0.75, or 1.00. Leave unused days blank.', 'muted'), dates, actions, matrix);
    body.append(fields);
  }

  function updateSplitCount() {
    const split = navigation.querySelector('[data-section="Split"]');
    if (split) split.textContent = active.size ? `Split (${active.size})` : 'Split';
  }

  function render() {
    navigation.replaceChildren();
    body.replaceChildren();
    navigation.hidden = !edit;
    if (!edit && !view) {
      renderTimesheetLink();
      return;
    }
    if (edit) {
      for (const name of ['Current tasks', 'Search', 'Favorites', 'Recent', 'Most Used', 'Split']) {
        const control = button(name, () => navigate(name));
        control.setAttribute('aria-pressed', String(tab === name));
        control.dataset.section = name;
        navigation.append(control);
      }
    }
    updateSplitCount();
    if (tab === 'Current tasks') renderCurrentTasks();
    else if (tab === 'Search') renderSearch();
    else if (tab === 'Split') renderSplit();
    else if (tab === 'History') renderHistory();
    else renderSaved();
  }

  if (edit && ownWeek) {
    const form = grid()?.closest('form#time');
    if (form) {
      captureEditedWeek = watchEditedWeek(form);
      mountPreviousWeek(form);
    }
  } else if (view && ownWeek) {
    const rows = readWeeklyHours(document.querySelector('table.timesheet'));
    if (rows) cacheWeek(snapshotKey(rangeStart), { rows });
  }
})();
