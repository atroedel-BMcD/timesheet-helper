const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const script = readFileSync(path.join(__dirname, '..', 'Timesheet Helper.user.js'), 'utf8');
const accountKey = 'timesheet-helper.v1.account.example';
const employeeKey = 'timesheet-helper.v1.90701';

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
    append(...children) { this.children.push(...children); },
    prepend(child) { this.children.unshift(child); },
    replaceChildren(...children) { this.children = children; },
    cloneNode() { return { ...this }; },
    setAttribute(name, value) { this.attributes[name] = value; },
    attachShadow() { return this.shadowRoot = element(); },
    querySelectorAll(selector) {
      const predicates = {
        button: child => child.tagName === 'BUTTON',
        '.pick': child => child.className === 'pick',
        'input[type="search"]': child => child.type === 'search',
        '[aria-pressed="true"]': child => child.attributes['aria-pressed'] === 'true',
        'tr[id^="r"]': child => child.tagName === 'TR' && child.id?.startsWith('r'),
        'th[id^="_t_date_"]': child => child.tagName === 'TH' && child.id?.startsWith('_t_date_')
      };
      return descendants(this, predicates[selector] ?? (() => false));
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
    contains(child) { return descendants(this, candidate => candidate === child).length > 0; },
    getClientRects() { return [{ width: 40, height: 20 }]; }
  };
}

function descendants(root, predicate) {
  return root.children.flatMap(child => [...(predicate(child) ? [child] : []), ...descendants(child, predicate)]);
}

function load({ route = 'edit', url = `/action/time/${route}?timesheetkey=21`, heading, store = new Map(), account = 'Example A. User (example)', grid }) {
  const body = element();
  const footer = { textContent: `Licensed and logged in as ${account}`, getAttribute: () => null };
  const document = {
    body,
    createElement: element,
    getElementById: id => id === 'page-title' ? { textContent: heading } : grid?.fields.get(id),
    querySelector: selector => selector === 'form#time table#timesheet' ? grid?.table : null,
    querySelectorAll: selector => selector === '#page-footer a' ? [footer] : []
  };
  runInNewContext(script, {
    document,
    location: new URL(url, 'https://tsheet.burnsmcd.com'),
    URL,
    Event,
    unsafeWindow: {},
    GM_getValue: (key, fallback) => structuredClone(store.get(key) ?? fallback),
    GM_setValue: (key, data) => { store.set(key, structuredClone(data)); }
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

test('launcher skips pages without a timesheet heading', () => {
  assert.equal(load({ heading: 'Unanet – Dashboard' }), undefined);
});

test('dashboard loads without a timesheet ID and links to the native current timesheet', () => {
  assert.match(script, /^\/\/ @match\s+https:\/\/tsheet\.burnsmcd\.com\/action\/home\*$/m);
  const store = new Map();
  const root = load({ url: '/action/home', heading: 'Unanet – Dashboard', store }).shadowRoot;
  root.querySelectorAll('button').find(button => button.textContent === 'Timesheet Helper').click();
  const link = descendants(root, child => child.tagName === 'A')[0];
  assert.equal(link.textContent, 'Open current timesheet');
  assert.equal(link.href, '/action/time/current');
  assert.equal(store.size, 0);
  assert.equal(load({ url: '/action/home', heading: 'Unanet – Sign in' }), undefined);
});

function loadEditGrid() {
  const table = element('table');
  const fields = new Map();
  const changes = [];
  const dates = ['FRI 27', 'SAT 28', 'SUN 29', 'MON 30', 'TUE 1', 'WED 2', 'THU 3', 'FRI 4'];
  for (const [index, textContent] of dates.entries()) {
    table.append(Object.assign(element('th'), { id: `_t_date_${index}`, textContent }));
  }
  for (const [index, location] of ['Office A', 'Office B', 'Office C', ''].entries()) {
    const id = `r${index}`;
    const row = Object.assign(element('tr'), { id });
    const put = (fieldId, value, type = 'text') => {
      const input = Object.assign(element('input'), { id: fieldId, type, value });
      row.append(input);
      fields.set(fieldId, input);
      return input;
    };
    put(`project_name_${id}`, location ? '111 Project A' : '');
    put(`project_${id}`, location ? '111' : '', 'hidden');
    put(`task_name_${id}`, location ? '1.01 - Task A' : '');
    put(`task_${id}`, location ? '901' : '', 'hidden');
    put(`loc_name_${id}`, location);
    put(`paycode_name_${id}`, location ? 'R' : '');
    for (const day of dates.keys()) {
      const input = put(`d_${id}_${day}`, '');
      input.addEventListener('change', () => changes.push(input.id));
    }
    table.append(row);
  }
  const mount = load({ heading: 'Time – Timesheet for User, Example A. (11/27/2026 - 12/4/2026)', grid: { table, fields } });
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
  return { button, picks, setDay, message, hour, changes, fields };
}

test('selected current rows receive a balanced quarter-hour split without a native picker', async () => {
  const { button, picks, setDay, message, hour, changes } = loadEditGrid();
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

test('Apply stops if the selected row changes after preview', async () => {
  const { button, picks, setDay, message, fields, changes } = loadEditGrid();
  picks()[1].click();
  button('Split selected tasks').click();
  setDay(0, '.50');
  button('Preview split').click();
  assert.equal(button('Apply to form').disabled, false);
  fields.get('loc_name_r1').value = 'Another office';
  await button('Apply to form').click();
  assert.match(message(), /changed in Unanet/);
  assert.deepEqual(changes, []);
});
