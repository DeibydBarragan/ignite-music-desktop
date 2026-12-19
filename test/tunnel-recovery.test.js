'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate: flush } = require('node:timers/promises');
const { TunnelSupervisor } = require('../src/main/tunnel-supervisor');
const { SupabaseAnnouncer } = require('../src/main/supabase-announcer');

function simulate(t) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const children = [];
    const tunnel = new TunnelSupervisor((_binary, args) => {
        assert.ok(args.includes('http://127.0.0.1:4321'));
        const child = new EventEmitter();
        child.stderr = new EventEmitter();
        child.kill = () => { child.killed = true; child.emit('exit', 0); };
        children.push(child);
        return child;
    });
    const connect = name => children.at(-1).stderr.emit('data',
        Buffer.from('https://' + name + '.trycloudflare.com\nRegistered tunnel connection'));
    return { tunnel, children, connect };
}

test('reabre solo el túnel tras una caída y publica la nueva dirección', async (t) => {
    const { tunnel, children, connect } = simulate(t);
    const urls = [];
    tunnel.on('url-ready', url => urls.push(url));
    const start = tunnel.start(4321);
    await flush();
    connect('first');
    await start;
    children[0].emit('exit', 1);
    assert.equal(tunnel.getStatus().state, 'retrying');
    assert.equal(tunnel.url, null);
    t.mock.timers.tick(5000);
    await flush();
    children[1].emit('exit', 1);
    await flush();
    assert.equal(tunnel.getStatus().retrySeconds, 10);
    t.mock.timers.tick(10000);
    await flush();
    connect('second');
    await flush();
    assert.deepEqual(urls, ['https://first.trycloudflare.com', 'https://second.trycloudflare.com']);
    children[2].emit('exit', 1);
    await tunnel.stop();
    t.mock.timers.tick(90000);
    await flush();
    assert.equal(children.length, 3);
    assert.equal(tunnel.state, 'stopped');
});

test('detener inmediatamente no deja un túnel en segundo plano', async (t) => {
    const { tunnel, children } = simulate(t);
    const start = tunnel.start(4321);
    await tunnel.stop();
    assert.equal((await start).error, 'CANCELLED');
    assert.equal(children.length, 0);
});

test('una publicación lenta no sobrescribe la dirección nueva ni borra otro bot', async () => {
    const calls = [];
    let release;
    const first = new Promise(resolve => { release = resolve; });
    const announcer = new SupabaseAnnouncer(async (url, options) => {
        calls.push({ url, method: options.method, address: JSON.parse(options.body).api_url });
        if (calls.length === 1) await first;
        return { ok: true };
    });
    announcer.setConfig({ supabaseUrl: 'https://test.invalid', supabaseKey: 'dummy' });
    await announcer.clear();
    assert.equal(calls.length, 0);
    const old = announcer.announce('https://old.invalid');
    const clear = announcer.clear();
    const next = announcer.announce('https://new.invalid');
    await flush();
    assert.equal(calls.length, 1);
    release();
    await Promise.all([old, clear, next]);
    assert.deepEqual(calls.map(c => c.address), ['https://old.invalid', '', 'https://new.invalid']);
    assert.equal(calls[1].method, 'PATCH');
    assert.equal(new URL(calls[1].url).searchParams.get('api_url'), 'eq.https://old.invalid');
    assert.equal(announcer.lastUrl, 'https://new.invalid');
});
