'use strict';
// Regression tests for saveCustom() in index.html.
//
// Tracks the regression introduced in commit a4923ac where the Space
// validation guard was broadened to block ALL group plan types.
// Product rule (binding): Space is OPTIONAL for group plans (polls and
// fixed-date). Space is only REQUIRED for ideas.
//
// Strategy: extract saveCustom from index.html and run in a vm sandbox.
// Mirrors the pattern used in tests/frontend-rsvp.test.js.

const fs   = require('fs');
const path = require('path');
const vm   = require('vm');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf-8');

// Extract a function by its opening token anywhere in the file (not just at
// column 0). Counts braces to find the matching closing brace.
function extractFnAnywhere(html, signature) {
  const idx = html.indexOf(signature);
  if (idx < 0) throw new Error(`Function not found in index.html: "${signature}"`);
  let depth = 0, i = idx, started = false;
  while (i < html.length) {
    const ch = html[i];
    if (ch === '{') { depth++; started = true; }
    else if (ch === '}') { if (--depth === 0 && started) return html.slice(idx, i + 1); }
    i++;
  }
  throw new Error(`Unclosed function: "${signature}"`);
}

// Build a fresh vm sandbox with the globals saveCustom() references.
function makeContext(dOverrides = {}) {
  const mocks = {
    alert:            jest.fn(),
    set:              jest.fn(),
    commitCustom:     jest.fn(),
    render:           jest.fn(),
    renderPollOptions: jest.fn(),
  };

  const D = {
    id: null,
    kind: 'group',
    title: 'Dinner',
    description: '',
    location: '',
    date: '2026-12-20',
    start: '18:00',
    end: '20:00',
    spaces: [],
    _spaceIds: [],
    method: 'quick',
    options: [],
    step: 'form',
    sourceIdea: null,
    ...dOverrides,
  };

  const S = { ideas: [] };

  const ctx = {
    D,
    S,
    _pollOptions: [],
    alert:            mocks.alert,
    set:              mocks.set,
    commitCustom:     mocks.commitCustom,
    render:           mocks.render,
    renderPollOptions: mocks.renderPollOptions,
    setTimeout:       (fn) => fn(),
    console,
    String,
    Promise,
  };

  // $ reads from ctx.D at call time, so mutations after makeContext() are visible
  ctx.$ = jest.fn(id => {
    const map = {
      'd-title':    { value: ctx.D.title || '' },
      'd-desc':     { value: ctx.D.description || '' },
      'd-location': { value: ctx.D.location || '' },
      'd-date':     { value: ctx.D.date || '' },
      'd-start':    { value: ctx.D.start || '' },
      'd-end':      { value: ctx.D.end || '' },
    };
    return map[id] || null;
  });

  vm.createContext(ctx);
  return { ctx, mocks };
}

const SAVE_CUSTOM_CODE = extractFnAnywhere(HTML, 'function saveCustom()');

function defineSaveCustom(ctx) {
  vm.runInContext(SAVE_CUSTOM_CODE, ctx);
}

// ── Regression: group plan Space is optional ──────────────────────────────────

describe('saveCustom() — Space is optional for group plans (regression a4923ac)', () => {

  // EC-R1: group poll, no spaces → must NOT block
  test('EC-R1: group plan with poll method and no Space does NOT alert', () => {
    const { ctx, mocks } = makeContext({ kind: 'group', method: 'poll', spaces: [] });
    defineSaveCustom(ctx);
    vm.runInContext('saveCustom()', ctx);
    expect(mocks.alert).not.toHaveBeenCalledWith('Choose at least one Space.');
  });

  // EC-R2: group quick, no spaces → must NOT block
  test('EC-R2: group plan with quick method and no Space does NOT alert', () => {
    const { ctx, mocks } = makeContext({ kind: 'group', method: 'quick', spaces: [] });
    defineSaveCustom(ctx);
    vm.runInContext('saveCustom()', ctx);
    expect(mocks.alert).not.toHaveBeenCalledWith('Choose at least one Space.');
  });

  // EC-R3: group quick, no spaces → must call commitCustom
  test('EC-R3: group plan with no Space proceeds to commitCustom (quick method)', () => {
    const { ctx, mocks } = makeContext({ kind: 'group', method: 'quick', spaces: [] });
    defineSaveCustom(ctx);
    vm.runInContext('saveCustom()', ctx);
    expect(mocks.commitCustom).toHaveBeenCalledTimes(1);
  });

  // EC-R4: group poll, no spaces → advances to poll step (not blocked)
  test('EC-R4: group plan with poll method and no Space advances to poll step', () => {
    const { ctx, mocks } = makeContext({ kind: 'group', method: 'poll', spaces: [], step: 'form' });
    defineSaveCustom(ctx);
    vm.runInContext('saveCustom()', ctx);
    expect(mocks.alert).not.toHaveBeenCalledWith('Choose at least one Space.');
    expect(ctx.D.step).toBe('poll');
  });

});

// ── Invariants: validations that MUST remain in place ────────────────────────

describe('saveCustom() — required validations still apply', () => {

  // EC-I1: idea with no spaces → must still block (Space required for ideas)
  test('EC-I1: idea with no Space DOES alert (Space required for ideas)', () => {
    const { ctx, mocks } = makeContext({ kind: 'idea', spaces: [] });
    defineSaveCustom(ctx);
    vm.runInContext('saveCustom()', ctx);
    expect(mocks.alert).toHaveBeenCalledWith('Choose at least one Space.');
    expect(mocks.set).not.toHaveBeenCalled();
  });

  // EC-I2: missing title → must block regardless of kind
  test('EC-I2: missing title alerts and blocks commitCustom', () => {
    const { ctx, mocks } = makeContext({ kind: 'group', title: '' });
    defineSaveCustom(ctx);
    vm.runInContext('saveCustom()', ctx);
    expect(mocks.alert).toHaveBeenCalledWith('Please add a title.');
    expect(mocks.commitCustom).not.toHaveBeenCalled();
  });

  // EC-I3: invalid time range → must block
  test('EC-I3: end time before start time alerts and blocks commitCustom', () => {
    const { ctx, mocks } = makeContext({ kind: 'group', method: 'quick', spaces: [], start: '20:00', end: '18:00' });
    defineSaveCustom(ctx);
    vm.runInContext('saveCustom()', ctx);
    expect(mocks.alert).toHaveBeenCalledWith('Please choose a valid date and end time after the start.');
    expect(mocks.commitCustom).not.toHaveBeenCalled();
  });

});
