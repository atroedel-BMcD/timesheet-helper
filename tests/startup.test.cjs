const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const script = readFileSync(path.join(__dirname, '..', 'Timesheet Helper.user.js'), 'utf8');
const accountKey = 'timesheet-helper.v1.account.example';
const employeeKey = 'timesheet-helper.v1.90701';

function element() {
  return {
    children: [],
    attributes: {},
    addEventListener() {},
    append(...children) { this.children.push(...children); },
    prepend(child) { this.children.unshift(child); },
    cloneNode() { return { ...this }; },
    setAttribute(name, value) { this.attributes[name] = value; },
    attachShadow() { return this.shadowRoot = element(); }
  };
}

function load({ route = 'edit', heading, store = new Map(), account = 'Example A. User (example)' }) {
  const body = element();
  const footer = { textContent: `Licensed and logged in as ${account}`, getAttribute: () => null };
  const document = {
    body,
    createElement: element,
    getElementById: id => id === 'page-title' ? { textContent: heading } : null,
    querySelectorAll: selector => selector === '#page-footer a' ? [footer] : []
  };
  runInNewContext(script, {
    document,
    location: new URL(`https://tsheet.burnsmcd.com/action/time/${route}?timesheetkey=21`),
    URL,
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
