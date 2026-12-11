'use strict';
// Regression tests for _fbCalEntries() and _fbOpenGroupPlans() in index.html.
// Verifies that open group plans (active polls, no confirmed date) are NOT
// filtered out of the calendar data layer.

const fs   = require('fs');
const path = require('path');
const vm   = require('vm');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf-8');

function extractFn(html, signature) {
  const needle = '\n' + signature;
  const idx = html.indexOf(needle);
  if (idx < 0) throw new Error(`Function not found in index.html: "${signature}"`);
  const start = idx + 1;
  let depth = 0, i = start, started = false;
  while (i < html.length) {
    const ch = html[i];
    if (ch === '{') { depth++; started = true; }
    else if (ch === '}') { if (--depth === 0 && started) return html.slice(start, i + 1); }
    i++;
  }
  throw new Error(`Unclosed function: "${signature}"`);
}

function makeCtx(userData) {
  return vm.createContext({
    _userData:  userData,
    _parseTime: (t) => {
      if (!t) return 0;
      const [h, m] = String(t).split(':').map(Number);
      return (h || 0) + (m || 0) / 60;
    },
  });
}

const calEntriesSrc = extractFn(HTML, 'function _fbCalEntries(');
const openPollsSrc  = extractFn(HTML, 'function _fbOpenGroupPlans(');

describe('_fbCalEntries()', () => {
  test('returns empty array when _userData is null', () => {
    const ctx = makeCtx(null);
    vm.runInContext(calEntriesSrc, ctx);
    expect(ctx._fbCalEntries()).toEqual([]);
  });

  test('excludes events without ev.date (open group plan)', () => {
    const ctx = makeCtx({
      events:     { e1: { title: 'Dinner', poll: { active: true } } },
      userEvents: { e1: 'created' },
    });
    vm.runInContext(calEntriesSrc, ctx);
    expect(ctx._fbCalEntries()).toHaveLength(0);
  });

  test('includes events with ev.date', () => {
    const ctx = makeCtx({
      events:     { e1: { title: 'Dinner', date: '2027-03-15' } },
      userEvents: { e1: 'dabei' },
    });
    vm.runInContext(calEntriesSrc, ctx);
    expect(ctx._fbCalEntries()).toHaveLength(1);
    expect(ctx._fbCalEntries()[0].id).toBe('e1');
  });

  test('excludes cancelled events', () => {
    const ctx = makeCtx({
      events:     { e1: { title: 'Dinner', date: '2027-03-15', cancelled: true } },
      userEvents: { e1: 'dabei' },
    });
    vm.runInContext(calEntriesSrc, ctx);
    expect(ctx._fbCalEntries()).toHaveLength(0);
  });
});

describe('_fbOpenGroupPlans()', () => {
  test('returns empty array when _userData is null', () => {
    const ctx = makeCtx(null);
    vm.runInContext(openPollsSrc, ctx);
    expect(ctx._fbOpenGroupPlans()).toEqual([]);
  });

  test('returns active poll with no date', () => {
    const ctx = makeCtx({
      events:     { e1: { title: 'Dinner', emoji: '🍽', poll: { active: true } } },
      userEvents: { e1: 'created' },
    });
    vm.runInContext(openPollsSrc, ctx);
    const result = ctx._fbOpenGroupPlans();
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('e1');
    expect(result[0]._openPoll).toBe(true);
  });

  test('excludes event with ev.date already set (finalized)', () => {
    const ctx = makeCtx({
      events:     { e1: { title: 'Dinner', date: '2027-03-15', poll: { active: true } } },
      userEvents: { e1: 'created' },
    });
    vm.runInContext(openPollsSrc, ctx);
    expect(ctx._fbOpenGroupPlans()).toHaveLength(0);
  });

  test('excludes poll with active = false (finalized poll)', () => {
    const ctx = makeCtx({
      events:     { e1: { title: 'Dinner', poll: { active: false, confirmedOption: 'opt1' } } },
      userEvents: { e1: 'created' },
    });
    vm.runInContext(openPollsSrc, ctx);
    expect(ctx._fbOpenGroupPlans()).toHaveLength(0);
  });

  test('excludes cancelled event', () => {
    const ctx = makeCtx({
      events:     { e1: { title: 'Dinner', cancelled: true, poll: { active: true } } },
      userEvents: { e1: 'created' },
    });
    vm.runInContext(openPollsSrc, ctx);
    expect(ctx._fbOpenGroupPlans()).toHaveLength(0);
  });

  test('excludes event with no poll field', () => {
    const ctx = makeCtx({
      events:     { e1: { title: 'Dinner' } },
      userEvents: { e1: 'created' },
    });
    vm.runInContext(openPollsSrc, ctx);
    expect(ctx._fbOpenGroupPlans()).toHaveLength(0);
  });

  test('includes open poll for participant (nicht nur creator)', () => {
    const ctx = makeCtx({
      events:     { e1: { title: 'Dinner', poll: { active: true } } },
      userEvents: { e1: 'dabei' },
    });
    vm.runInContext(openPollsSrc, ctx);
    const result = ctx._fbOpenGroupPlans();
    expect(result).toHaveLength(1);
    expect(result[0]._fbStatus).toBe('dabei');
  });

  test('assigns owner from spaceEvents mapping', () => {
    const ctx = makeCtx({
      events:      { e1: { title: 'Dinner', poll: { active: true } } },
      userEvents:  { e1: 'created' },
      spaces:      { s1: { name: 'Freunde' } },
      spaceEvents: { s1: { e1: true } },
    });
    vm.runInContext(openPollsSrc, ctx);
    const result = ctx._fbOpenGroupPlans();
    expect(result[0].owner).toBe('Freunde');
  });

  test('falls back to Privat when no space mapping', () => {
    const ctx = makeCtx({
      events:     { e1: { title: 'Dinner', poll: { active: true } } },
      userEvents: { e1: 'created' },
    });
    vm.runInContext(openPollsSrc, ctx);
    expect(ctx._fbOpenGroupPlans()[0].owner).toBe('Privat');
  });
});

// ── formatHour ──────────────────────────────────────────────────────────────
function extractFormatHour(html) {
  const start = html.indexOf('function formatHour(n)');
  if (start < 0) throw new Error('formatHour not found in index.html');
  let depth = 0, i = start, started = false;
  while (i < html.length) {
    const ch = html[i];
    if (ch === '{') { depth++; started = true; }
    else if (ch === '}') { if (--depth === 0 && started) return html.slice(start, i + 1); }
    i++;
  }
  throw new Error('formatHour: unclosed brace');
}

describe('formatHour()', () => {
  let fmtCtx;
  beforeAll(() => {
    fmtCtx = vm.createContext({});
    vm.runInContext(extractFormatHour(HTML), fmtCtx);
  });

  const fmt = n => fmtCtx.formatHour(n);
  const parseTime = t => { const [h, m] = t.split(':').map(Number); return h + (m || 0) / 60; };

  test('whole hour gives :00', () => { expect(fmt(18)).toBe('18:00'); });
  test('half hour gives :30', () => { expect(fmt(18.5)).toBe('18:30'); });
  test('18:37 — was rounded to 18:30 before fix', () => {
    expect(fmt(parseTime('18:37'))).toBe('18:37');
  });
  test('18:09 — was rounded to 18:30 before fix', () => {
    expect(fmt(parseTime('18:09'))).toBe('18:09');
  });
  test('07:05', () => { expect(fmt(parseTime('07:05'))).toBe('07:05'); });
  test('23:59', () => { expect(fmt(parseTime('23:59'))).toBe('23:59'); });
  test('zero-pads minutes below 10', () => { expect(fmt(parseTime('09:03'))).toBe('09:03'); });
  test('zero-pads hour below 10', () => { expect(fmt(parseTime('08:00'))).toBe('08:00'); });
});
