const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const script = readFileSync(path.join(__dirname, '..', 'Timesheet Helper.user.js'), 'utf8');
const scriptVersion = script.match(/^\/\/ @version\s+(\S+)$/m)[1];
const accountKey = 'timesheet-helper.v1.account.example';
const employeeKey = 'timesheet-helper.v1.90701';

test('Tampermonkey checks and downloads from the Raw main branch URL', () => {
  const expected = 'https://raw.githubusercontent.com/atroedel-BMcD/timesheet-helper/refs/heads/main/Timesheet%20Helper.user.js';
  for (const field of ['updateURL', 'downloadURL']) {
    assert.equal(script.match(new RegExp(`^// @${field}\\s+(\\S+)$`, 'm'))?.[1], expected);
  }
});

function element(tag = 'div') {
  const listeners = new Map();
  return {
    tagName: tag.toUpperCase(),
    children: [],
    attributes: {},
    dataset: {},
    validity: { badInput: false },
    isConnected: true,
    textContent: '',
    value: '',
    addEventListener(type, callback) { listeners.set(type, callback); },
    dispatchEvent(event) { return listeners.get(event.type)?.(event); },
    click() { if (!this.disabled) return this.dispatchEvent(new Event('click')); },
    focus() {},
    blur() {},
    append(...children) {
      for (const child of children) {
        if (child.parentNode) child.parentNode.children.splice(child.parentNode.children.indexOf(child), 1);
        this.children.push(child);
        child.parentNode = this;
      }
    },
    prepend(child) { this.children.unshift(child); },
    replaceChildren(...children) { this.children = children; },
    before(child) {
      this.parentNode.children.splice(this.parentNode.children.indexOf(this), 0, child);
      child.parentNode = this.parentNode;
    },
    cloneNode() { return { ...this }; },
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return this.attributes[name] ?? null; },
    attachShadow() { return this.shadowRoot = element(); },
    closest(selector) {
      for (let candidate = this; candidate; candidate = candidate.parentNode) {
        if (selector === 'form#time' && candidate.tagName === 'FORM' && candidate.id === 'time') return candidate;
        if (selector === 'tr, li' && ['TR', 'LI'].includes(candidate.tagName)) return candidate;
      }
      return null;
    },
    querySelectorAll(selector) {
      const predicates = {
        button: child => child.tagName === 'BUTTON',
        select: child => child.tagName === 'SELECT',
        '.pick': child => child.className === 'pick',
        'input.hours': child => child.tagName === 'INPUT' && child.className === 'hours',
        'input[type="search"]': child => child.type === 'search',
        '[aria-pressed="true"]': child => child.attributes['aria-pressed'] === 'true',
        '[data-section="Split"]': child => child.dataset.section === 'Split',
        'tr[id^="r"]': child => child.tagName === 'TR' && child.id?.startsWith('r'),
        'th[id^="_t_date_"]': child => child.tagName === 'TH' && child.id?.startsWith('_t_date_')
      };
      return descendants(this, predicates[selector] ?? (child => selector.split(', ').some(part => {
        if (part === 'a[href]') return child.tagName === 'A' && child.getAttribute('href') !== null;
        const [tag, className] = part.split('.');
        return child.tagName.toLowerCase() === tag && (!className || child.className === className);
      })));
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
    contains(child) { return descendants(this, candidate => candidate === child).length > 0; },
    getClientRects() { return [{ width: 40, height: 20 }]; }
  };
}

function descendants(root, predicate) {
  return root.children.flatMap(child => [...(predicate(child) ? [child] : []), ...descendants(child, predicate)]);
}

function load({ route = 'edit', url = `/action/time/${route}?timesheetkey=21`, heading, store = new Map(), account = 'Example A. User (example)', grid, page, pageEvents = new EventTarget(), menu = new Map(), historyTable, request, documents, watch = new Map() }) {
  const body = element();
  if (grid?.form) body.append(grid.form);
  const footer = { textContent: `Licensed and logged in as ${account}`, getAttribute: () => null };
  const document = {
    body,
    createElement: element,
    getElementById: id => id === 'page-title' ? { textContent: heading } : grid?.fields.get(id),
    querySelector: selector => {
      if (selector === 'form#time table#timesheet') return grid?.table;
      if (selector === 'table.timesheet') return historyTable;
      return null;
    },
    querySelectorAll: selector => selector === '#page-footer a' && account ? [footer] : []
  };
  runInNewContext(script, {
    document,
    window: pageEvents,
    location: new URL(url, 'https://tsheet.burnsmcd.com'),
    URL,
    AbortSignal,
    fetch: request,
    DOMParser: class { parseFromString(html) { return documents?.get(html); } },
    Event,
    setTimeout,
    clearTimeout,
    unsafeWindow: page,
    Option: function (textContent, value) { return Object.assign(element('option'), { textContent, value }); },
    GM_registerMenuCommand: (label, handler) => { menu.set(label, handler); },
    GM_getValue: (key, fallback) => structuredClone(store.get(key) ?? fallback),
    GM_setValue: (key, data) => {
      store.set(key, structuredClone(data));
      watch.get(key)?.();
    },
    GM_addValueChangeListener: (key, change) => watch.set(key, change)
  });
  return body.children.find(child => child.id === 'burnsmcd-timesheet-helper');
}

test('launcher mounts on the live edit heading format with no employee number', () => {
  const mount = load({ heading: 'Time – Timesheet for User, Example A. (11/27/2026 - 12/4/2026)' });
  const launcher = mount?.shadowRoot.children.find(child => child.className === 'launch');
  assert.equal(launcher?.textContent, 'Timesheet Helper');
});

test('own read-only timesheet imports v0.1.0 history without losing current data', () => {
  const charge = { project: 'Project A', task: 'Task A' };
  const store = new Map([
    [employeeKey, { favorites: { a: charge }, usage: { a: { charge, sheets: { '19': 1, '20': 2 } } }, increment: '25' }],
    [accountKey, { favorites: {}, usage: { a: { charge, sheets: { '20': 3, '21': 4 } } }, increment: '10' }]
  ]);
  const heading = 'Time – Timesheet for Example A. User (90701) (11/20/2026 - 11/27/2026) - Salaried';
  assert.ok(load({ route: 'view/review', heading, store }));
  assert.deepEqual(store.get(accountKey).usage.a.sheets, { '19': 1, '20': 3, '21': 4 });
  assert.deepEqual(store.get(accountKey).favorites.a, charge);
  assert.equal(store.get(accountKey).increment, '10');
  delete store.get(accountKey).favorites.a;
  load({ route: 'view/review', heading, store });
  assert.equal(store.get(accountKey).favorites.a, undefined);
});

test('other employees’ history does not migrate to the signed-in account', () => {
  const store = new Map([[employeeKey, { favorites: {}, usage: {}, increment: '25' }]]);
  const heading = 'Time – Timesheet for Another Person (90701) (11/20/2026 - 11/27/2026)';
  assert.ok(load({ route: 'view/review', heading, store }));
  assert.equal(store.has(accountKey), false);
});

test('launcher stays scoped to signed-in Unanet pages', () => {
  assert.equal(load({ url: '/action/home', heading: 'Unanet – Sign in', account: null }), undefined);
  assert.equal(load({ url: 'https://example.com/action/home', heading: 'Dashboard' }), undefined);
});

test('dashboard and project-save pages both register the launcher without a timesheet ID', () => {
  assert.match(script, /^\/\/ @match\s+https:\/\/tsheet\.burnsmcd\.com\/action\/\*$/m);
  for (const url of ['/action/home', '/action/projects/projects/save']) {
    const store = new Map();
    const menu = new Map();
    const root = load({ url, heading: 'Unanet', store, menu }).shadowRoot;
    menu.get(`Open Timesheet Helper (v${scriptVersion})`)();
    const link = descendants(root, child => child.tagName === 'A')[0];
    assert.equal(link.textContent, 'Open current timesheet');
    assert.equal(link.href, '/action/time/current');
    assert.equal(store.size, 0);
  }
});

const editHeading = 'Time – Timesheet for User, Example A. (11/27/2026 - 12/4/2026)';
const priorHeading = 'Time – Timesheet for Example A. User (90701) (11/20/2026 - 11/27/2026)';
const nextHeading = 'Time – Timesheet for User, Example A. (12/4/2026 - 12/11/2026)';
const priorPeriod = ['11/20/2026', '11/27/2026'];
const priorKey = accountKey + '.period.' + Date.UTC(2026, 10, 20);
const currentKey = accountKey + '.period.' + Date.UTC(2026, 10, 27);
const currentEditKey = currentKey + '.edit';

function referenceGrid() {
  const form = Object.assign(element('form'), { id: 'time' });
  const table = element('table');
  form.append(table);
  return { form, table, fields: new Map() };
}

function readOnlyTable({ invalidTotal = false } = {}) {
  const cell = (textContent, className) => Object.assign(element('td'), { textContent, className });
  const table = element('table');
  for (const [project, location, first, last, total] of [
    ['111 Project A', 'Office', '1.25', '2.75', invalidTotal ? '5.00' : '4.00'],
    ['', 'Field', '', '-0.50', '-0.50']
  ]) {
    const row = element('tr');
    if (project) row.append(cell(project, 'project'));
    row.append(cell('1.01 Task A', 'task'), cell(location, 'location'),
      cell(first, 'weekday'), ...Array.from({ length: 6 }, (_, day) => cell('', day < 2 ? 'weekend' : 'weekday')),
      cell(last, 'weekday'), cell(total, 'total'));
    row.cells = row.children;
    table.append(row);
  }
  table.rows = table.children;
  return table;
}

function timesheetList(entries) {
  const list = element();
  for (const [href, dates] of entries) {
    const row = element('tr');
    const controls = element('td');
    const link = element('a');
    link.setAttribute('href', href);
    controls.append(link);
    row.append(controls, ...dates.map(textContent => Object.assign(element('td'), { textContent })));
    row.cells = row.children;
    list.append(row);
  }
  return list;
}

const reference = grid => grid.form.parentNode.children.find(child => child.tagName === 'ASIDE').shadowRoot;
const tableValues = root => descendants(root, child => child.tagName === 'TD').map(child => child.textContent);
const statusText = root => descendants(root, child => child.attributes.role === 'status')[0].textContent;
const settleLookup = () => new Promise(resolve => setImmediate(resolve));

test('Previous Week automatically loads the exact Unanet period as a read-only table', async () => {
  const grid = referenceGrid();
  const calls = [];
  const href = '/action/time/view?timesheetkey=17';
  const list = timesheetList([
    ['/action/time/edit?timesheetkey=17', priorPeriod],
    ['https://example.com/action/time/view?timesheetkey=17', priorPeriod],
    ['/action/time/view?timesheetkey=21', priorPeriod],
    ['/action/time/view?timesheetkey=18', ['11/13/2026', '11/20/2026']],
    [href, priorPeriod]
  ]);
  const prior = { getElementById: () => ({ textContent: priorHeading }), querySelector: () => readOnlyTable() };
  const documents = new Map([['/action/time/list', list], [href, prior]]);
  const request = async (url, options) => {
    assert.equal(options.credentials, 'same-origin');
    const route = url.pathname + url.search;
    calls.push(route);
    return { ok: true, url: url.href, text: async () => route };
  };
  const store = new Map([[priorKey, [{ project: 'From import', task: 'Task', details: [], hours: [500, 0, 0, 0, 0, 0, 0, 0] }]]]);
  load({ heading: editHeading, grid, request, documents, store });
  await settleLookup();

  const root = reference(grid);
  assert.deepEqual(calls, ['/action/time/list', href]);
  assert.equal(grid.table.parentNode, grid.form);
  assert.equal(statusText(root), 'From Unanet');
  assert.equal(tableValues(root).at(-1), '3.50');
  assert.deepEqual(tableValues(root).filter(value => value !== '–' && value !== '0.00'),
    ['1.25', '2.75', '4.00', '-0.50', '-0.50', '1.25', '2.25', '3.50']);
  assert.deepEqual(descendants(root, child => child.tagName === 'TH').slice(0, 10).map(child => child.textContent),
    ['Project / task', 'Fri, 11/20 PM', 'Sat, 11/21', 'Sun, 11/22', 'Mon, 11/23', 'Tue, 11/24', 'Wed, 11/25', 'Thu, 11/26', 'Fri, 11/27 AM', 'Total']);
  assert.equal(descendants(root, child => child.tagName === 'INPUT').length, 0);
  assert.equal(descendants(root, child => child.tagName === 'A')[0].href, 'https://tsheet.burnsmcd.com' + href);
  assert.equal(store.get(priorKey).rows[0].project, '111 Project A');
});

test('Opening a read-only timesheet caches the exact prior period in an open edit tab when lookup fails', async () => {
  const grid = referenceGrid();
  const store = new Map([[accountKey + '.period.' + Date.UTC(2026, 10, 13), []]]);
  const watch = new Map();
  load({ heading: editHeading, grid, store, watch, request: async () => { throw new Error('offline'); } });
  await settleLookup();
  const root = reference(grid);
  assert.match(statusText(root), /select Import charges/);

  const launcher = load({ route: 'view', heading: priorHeading, historyTable: readOnlyTable(), store, watch });
  assert.match(statusText(root), /Showing cached hours from Unanet/);
  assert.equal(tableValues(root).at(-1), '3.50');
  assert.deepEqual(store.get(priorKey).rows.map(charge => charge.details), [['Office'], ['Field']]);
  launcher.shadowRoot.querySelectorAll('button').find(control => control.textContent === 'Timesheet Helper').click();
  launcher.shadowRoot.querySelectorAll('button').find(control => control.textContent === 'Import charges').click();
  assert.equal(Object.keys(store.get(accountKey).usage).length, 1);
});

test('Previous Week ignores owner-mismatched responses and preserves history import if totals fail verification', async () => {
  const grid = referenceGrid();
  const href = '/action/time/view?timesheetkey=17';
  const otherEmployee = priorHeading.replace('Example A. User', 'Another Person');
  const wrongOwner = { getElementById: () => ({ textContent: otherEmployee }), querySelector: () => readOnlyTable() };
  const documents = new Map([['/action/time/list', timesheetList([[href, priorPeriod]])], [href, wrongOwner]]);
  const request = async url => ({ ok: true, url: url.href, text: async () => url.pathname + url.search });
  const store = new Map();
  load({ heading: editHeading, grid, request, documents, store });
  await settleLookup();
  assert.match(statusText(reference(grid)), /Could not load this period/);
  assert.equal(tableValues(reference(grid)).length, 0);

  const launcher = load({ route: 'view', heading: priorHeading, historyTable: readOnlyTable({ invalidTotal: true }), store });
  launcher.shadowRoot.querySelectorAll('button').find(control => control.textContent === 'Timesheet Helper').click();
  launcher.shadowRoot.querySelectorAll('button').find(control => control.textContent === 'Import charges').click();
  assert.match(statusText(launcher.shadowRoot), /Daily hours could not be verified/i);
  assert.equal(store.has(priorKey), false);
  assert.equal(Object.keys(store.get(accountKey).usage).length, 1);
});

function loadEditGrid({ native = false, blank = true, distinct = false, store, watch, pageEvents } = {}) {
  const table = element('table');
  const fields = new Map();
  const changes = [];
  const selectionCalls = [];
  const addCalls = [];
  const pickers = new Map();
  const taskA = { key: 901, name: '1.01 - Task A', istimeallowed: true };
  const taskB = { key: 902, name: '1.02 - Task B', istimeallowed: true };
  const projectA = { key: 111, name: '111 Project A', istimeallowed: true, tasks: [taskA, taskB] };
  const projectB = { key: 222, name: '222 Project B', istimeallowed: true, tasks: [
    { key: 921, name: '2.01 - Field Review', istimeallowed: true },
    { key: 922, name: '2.02 - Field Inspection', istimeallowed: true },
    { key: 923, name: '2.03 - Field Closed', istimeallowed: false }
  ] };
  const projects = [projectA, projectB];
  const dates = ['FRI 27', 'SAT 28', 'SUN 29', 'MON 30', 'TUE 1', 'WED 2', 'THU 3', 'FRI 4'];
  for (const [index, textContent] of dates.entries()) {
    table.append(Object.assign(element('th'), { id: `_t_date_${index}`, textContent }));
  }
  let nextRow = 0;
  function addRow(location = '', task = taskA) {
    const id = `r${nextRow++}`;
    const row = Object.assign(element('tr'), { id });
    const put = (fieldId, value, type = 'text') => {
      const input = Object.assign(element('input'), { id: fieldId, type, value });
      row.append(input);
      fields.set(fieldId, input);
      return input;
    };
    const projectName = put(`project_name_${id}`, location ? projectA.name : '');
    const projectKey = put(`project_${id}`, location ? String(projectA.key) : '', 'hidden');
    const taskName = put(`task_name_${id}`, location ? task.name : '');
    const taskKey = put(`task_${id}`, location ? String(task.key) : '', 'hidden');
    put(`loc_name_${id}`, location);
    put(`paycode_name_${id}`, location ? 'R' : '');
    for (const day of dates.keys()) {
      const input = put(`d_${id}_${day}`, '');
      input.className = 'hours';
      input.addEventListener('change', () => changes.push(input.id));
    }
    const registerPicker = (input, hidden, getOptions) => {
      pickers.set(input, {
        options: {},
        source({ term }, response) {
          response(getOptions().filter(item => item.istimeallowed &&
            (term === '%' || item.name.toLowerCase().includes(term.toLowerCase()))));
        },
        _trigger(type, event, { item }) {
          assert.equal(type, 'select');
          assert.equal(typeof item.name, 'string');
          assert.equal(typeof item.key, 'number');
          hidden.value = String(item.key);
          input.value = item.name;
          selectionCalls.push([input.id, item.key]);
          return false;
        },
        _value() { return input.value; },
        close() {}
      });
    };
    registerPicker(projectName, projectKey, () => projects);
    registerPicker(taskName, taskKey, () => projects.find(project => String(project.key) === projectKey.value)?.tasks ?? []);
    table.append(row);
  }
  addRow('Office A');
  addRow('Office B');
  addRow('Office C', distinct ? taskB : taskA);
  if (blank) addRow();
  fields.set('addRowNum', { value: '4' });
  const jQuery = input => ({ autocomplete: () => pickers.get(input) });
  jQuery.Event = type => new Event(type);
  const page = native ? { projects, jQuery, addTimeRow(count) { addCalls.push(count.value); addRow(); } } : undefined;
  const form = store ? Object.assign(element('form'), { id: 'time' }) : undefined;
  form?.append(table);
  const mount = load({ heading: editHeading, grid: { table, fields, form }, page, pageEvents, store, watch });
  const root = mount.shadowRoot;
  const button = text => root.querySelectorAll('button').find(child => child.textContent === text);
  button('Timesheet Helper').click();
  const picks = () => root.querySelectorAll('.pick');
  const setDay = (index, value) => {
    const input = descendants(root, child => child.type === 'number')[index];
    assert.equal(input.step, '0.25');
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const message = () => descendants(root, child => child.className === 'feedback')[0].textContent;
  const hour = (row, day) => fields.get(`d_r${row}_${day}`);
  const search = async term => {
    button('Search').click();
    const input = root.querySelector('input[type="search"]');
    input.value = term;
    input.dispatchEvent(new Event('input'));
    await button('Search Unanet').click();
  };
  const removeRow = id => { table.children = table.children.filter(child => child.id !== id); };
  return { button, picks, setDay, message, hour, changes, fields, search, addCalls, selectionCalls, removeRow, projects, form };
}

test('Previous Week uses automatically cached edits when offline and prefers verified Unanet hours when available', async () => {
  const store = new Map();
  const watch = new Map();
  const pageEvents = new EventTarget();
  const { form, hour } = loadEditGrid({ store, watch, pageEvents });
  assert.deepEqual(store.get(currentEditKey), []);

  hour(0, 3).value = '2.25';
  form.dispatchEvent(new Event('input'));
  await new Promise(resolve => setTimeout(resolve, 220));
  assert.equal(store.get(currentEditKey)[0].hours[3], 225);

  hour(0, 3).value = '4.50';
  const submit = new Event('submit', { cancelable: true });
  form.dispatchEvent(submit);
  assert.equal(submit.defaultPrevented, false);
  assert.equal(store.get(currentEditKey)[0].hours[3], 450);

  hour(0, 3).value = '5.00';
  pageEvents.dispatchEvent(new Event('pagehide'));
  assert.equal(store.get(currentEditKey)[0].hours[3], 500);

  const nextGrid = referenceGrid();
  load({ heading: nextHeading, grid: nextGrid, store, watch });
  await settleLookup();
  const root = reference(nextGrid);
  assert.match(statusText(root), /may include unsaved changes/);
  assert.equal(tableValues(root).at(-1), '5.00');
  assert.deepEqual(descendants(root, child => child.tagName === 'TH').slice(6, 10).map(child => child.textContent),
    ['Wed, 12/2', 'Thu, 12/3', 'Fri, 12/4 AM', 'Total']);

  const savedHeading = 'Time – Timesheet for Example A. User (90701) (11/27/2026 - 12/4/2026)';
  load({ route: 'view', heading: savedHeading, historyTable: readOnlyTable(), store, watch });
  assert.match(statusText(root), /cached hours from Unanet/);
  assert.equal(tableValues(root).at(-1), '3.50');
});

test('selected current rows receive a balanced quarter-hour split without a native picker', async () => {
  const store = new Map();
  const { button, picks, setDay, message, hour, changes } = loadEditGrid({ store });
  assert.equal(picks().length, 3);
  picks()[1].click();
  picks()[2].click();
  button('Split selected tasks').click();
  setDay(0, '0.10');
  button('Preview split').click();
  assert.equal(button('Apply to form').disabled, true);
  assert.match(message(), /0\.25-hour steps/);
  setDay(0, '0.75');
  setDay(1, '0.75');
  setDay(2, '1');
  button('Preview split').click();
  assert.deepEqual(changes, []);
  assert.equal(button('Apply to form').disabled, false);
  await button('Apply to form').click();
  assert.match(message(), /Hours are in the open form/);
  assert.deepEqual(changes, ['d_r1_0', 'd_r1_1', 'd_r1_2', 'd_r2_0', 'd_r2_1', 'd_r2_2']);
  assert.deepEqual([0, 1, 2].map(day => hour(1, day).value), ['0.50', '0.25', '0.50']);
  assert.deepEqual([0, 1, 2].map(day => hour(2, day).value), ['0.25', '0.50', '0.50']);
  assert.equal(hour(0, 0).value, '');
  assert.deepEqual(store.get(currentEditKey).map(charge => charge.hours.slice(0, 3)), [[50, 25, 50], [25, 50, 50]]);
});

test('an occupied cell blocks Apply for the selected current row', () => {
  const { button, picks, setDay, message, hour, changes } = loadEditGrid();
  picks()[1].click();
  button('Split selected tasks').click();
  setDay(0, '.25');
  hour(1, 0).value = '1.00';
  button('Preview split').click();
  assert.match(message(), /already has hours/);
  assert.equal(button('Apply to form').disabled, true);
  assert.equal(hour(1, 0).value, '1.00');
  assert.deepEqual(changes, []);
});

test('Apply still fills a selected charge when the same row changes location', async () => {
  const { button, picks, setDay, message, fields, hour } = loadEditGrid();
  picks()[1].click();
  button('Split selected tasks').click();
  setDay(0, '.50');
  button('Preview split').click();
  assert.equal(button('Apply to form').disabled, false);
  fields.get('loc_name_r1').value = 'Another office';
  await button('Apply to form').click();
  assert.match(message(), /Hours are in the open form/);
  assert.equal(hour(1, 0).value, '0.50');
});

test('a task removed after preview is restored to an inserted native row before hours are filled', async () => {
  const { button, picks, setDay, message, fields, hour, addCalls, selectionCalls, removeRow } =
    loadEditGrid({ native: true, blank: false, distinct: true });
  picks()[2].click();
  button('Split selected tasks').click();
  setDay(0, '.75');
  button('Preview split').click();
  removeRow('r2');
  await button('Apply to form').click();
  assert.match(message(), /Hours are in the open form/);
  assert.deepEqual(addCalls, ['1']);
  assert.equal(fields.get('addRowNum').value, '4');
  assert.deepEqual(selectionCalls, [['project_name_r3', 111], ['task_name_r3', 902]]);
  assert.equal(hour(3, 0).value, '0.75');
  assert.equal(hour(0, 0).value, '');
});

test('search finds tasks on an absent project and Apply reuses a blank row before inserting another', async () => {
  const { button, picks, setDay, message, hour, changes, search, addCalls, selectionCalls } = loadEditGrid({ native: true });
  await search('222 field');
  assert.equal(picks().length, 2);
  picks()[0].click();
  picks()[1].click();
  button('Split (2)').click();
  setDay(0, '1.75');
  button('Preview split').click();
  assert.match(message(), /add 2 missing charges/);
  assert.deepEqual([...changes, ...addCalls, ...selectionCalls], []);
  await button('Apply to form').click();
  assert.match(message(), /Hours are in the open form/);
  assert.deepEqual(addCalls, ['1']);
  assert.deepEqual(selectionCalls.map(([, key]) => key), [222, 921, 222, 922]);
  assert.equal(hour(3, 0).value, '1.00');
  assert.equal(hour(4, 0).value, '0.75');
  assert.equal(hour(0, 0).value, '');
});

test('Apply validates missing tasks before entering any hours on existing rows', async () => {
  const { button, picks, setDay, message, hour, changes, search, projects } = loadEditGrid({ native: true });
  picks()[0].click();
  await search('222 field review');
  picks()[0].click();
  button('Split (2)').click();
  setDay(0, '1');
  button('Preview split').click();
  projects[1].tasks[0].istimeallowed = false;
  await button('Apply to form').click();
  assert.match(message(), /No hours were entered/);
  assert.deepEqual(changes, []);
  assert.equal(hour(0, 0).value, '');
});
