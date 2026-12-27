import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('./src/services/admin-dashboard/dashboardTransport.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const transport = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

class MemoryStorage {
  values = new Map();

  getItem(key) {
    return this.values.get(key) ?? null;
  }

  setItem(key, value) {
    this.values.set(key, String(value));
  }

  removeItem(key) {
    this.values.delete(key);
  }
}

function setWindow(localStorage, sessionStorage) {
  globalThis.window = { localStorage, sessionStorage };
}

test('writes session tokens only to tab-scoped session storage and removes legacy durable copies', () => {
  const localStorage = new MemoryStorage();
  const sessionStorage = new MemoryStorage();
  localStorage.setItem('customer-session', 'legacy-token');
  setWindow(localStorage, sessionStorage);

  transport.writeSessionCache('customer-session', { token: 'current-token', exp: null });

  assert.equal(localStorage.getItem('customer-session'), null);
  assert.deepEqual(JSON.parse(sessionStorage.getItem('customer-session')), {
    token: 'current-token', exp: null,
  });
});

test('reads session-scoped tokens and clears old localStorage tokens without migration', () => {
  const localStorage = new MemoryStorage();
  const sessionStorage = new MemoryStorage();
  localStorage.setItem('customer-session', JSON.stringify({ token: 'legacy-token', exp: null }));
  sessionStorage.setItem('customer-session', JSON.stringify({ token: 'current-token' }));
  setWindow(localStorage, sessionStorage);

  assert.deepEqual(transport.readSessionCache('customer-session'), {
    token: 'current-token', exp: null,
  });
  assert.equal(localStorage.getItem('customer-session'), null);
  assert.equal(sessionStorage.getItem('customer-session')?.includes('legacy-token'), false);
});

test('does not fall back to durable storage when sessionStorage is unavailable', () => {
  const localStorage = new MemoryStorage();
  setWindow(localStorage, null);

  transport.writeSessionCache('customer-session', { token: 'current-token', exp: null });

  assert.equal(localStorage.getItem('customer-session'), null);
  assert.equal(transport.readSessionCache('customer-session'), null);
});
