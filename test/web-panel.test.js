'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PRODUCTION_PANEL_URL, resolvePanelUrl } = require('../src/main/web-panel');

test('web panel allows localhost for development and HTTPS for production', () => {
    assert.equal(resolvePanelUrl('http://localhost:3000').origin, 'http://localhost:3000');
    assert.equal(resolvePanelUrl('http://127.0.0.1:3000').origin, 'http://127.0.0.1:3000');
    assert.equal(resolvePanelUrl('https://ignite.example.com').protocol, 'https:');
    assert.equal(resolvePanelUrl(PRODUCTION_PANEL_URL).hostname, 'ignite-frontend-wine.vercel.app');
});

test('web panel rejects insecure remote URLs and embedded credentials', () => {
    assert.throws(() => resolvePanelUrl('http://ignite.example.com'), /HTTPS/);
    assert.throws(() => resolvePanelUrl('https://user:pass@ignite.example.com'), /credenciales/);
    assert.throws(() => resolvePanelUrl('not a url'), /URL válida/);
});
