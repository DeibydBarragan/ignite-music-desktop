'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { sample, ping } = require('../src/main/resource-sampler');
const { Monitor, installDiagnostics } = require('../src/main/diagnostics');
const { createAlerts, defaults } = require('../src/main/desktop-alerts');

function temp(t) {
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'diagnostic-test-'));
    t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
    return dir;
}

test('process tree includes workers, never unrelated FFmpeg or recycled PIDs', async () => {
    const row = (pid,parent,name,cpuMs,stamp = pid) => ({pid,parent,name,cpuMs,bytes:1048576,stamp});
    const rows = [row(1,0,'node',100), row(2,1,'node',50), row(3,2,'ffmpeg.exe',120),
        row(4,2,'yt-dlp.exe',20), row(5,0,'ffmpeg.exe',4000)];
    const first = sample(rows,1,null,1000,2);
    assert.deepEqual(first.values, {cpu:null, memory:4, ffmpeg:1,ytdlp:1});
    const next = rows.map(item => ({...item,cpuMs:item.cpuMs+100}));
    next[3].stamp = 42;
    assert.equal(sample(next,1,first,2000,2).values.cpu, 15);
    assert.equal(sample(rows,99,null,1100),null);
    assert.equal(await ping('https://invalid'), null);
});

test('monitor limits history, reports sustained load, expires lost shards and rejects raw fields', () => {
    let time = 0;
    const notices = [];
    const monitor = new Monitor(key => notices.push(key), () => time);
    const event = igniteMonitor => monitor.accept({shard:1,igniteMonitor});
    event({type:'gateway',connected:true,ping:54});
    event({type:'failure',source:'private URL'});
    event({type:'playing',source:'youtube',firstMs:222,leveling:true,title:'private title',rms:999});
    event({type:'cut',attempting:true});
    event({type:'playing',recovered:true,ffmpegMs:-25});
    for (let i=0; i<20; i++) {
        monitor.sample({cpu:85},9);
        time += 5000;
    }
    assert.equal(monitor.history.length,13);
    assert.equal(monitor.history.at(-1).discord,null);
    event({type:'gateway',connected:true,ping:36});
    assert.deepEqual(notices,['error','recovered','resources','disconnect','recovered']);
    assert.equal(monitor.audio.ffmpegMs,null);
    assert.deepEqual(monitor.totals,{cuts:1,attempts:1,recoveries:1,errors:{other:1}});
    assert.ok(!JSON.stringify(monitor).includes('private'));
    monitor.reset();
    assert.deepEqual(monitor.history,[]);
    assert.equal(monitor.audio,null);
});

test('all seven settings persist, serialize, deduplicate and reject arbitrary keys', async t => {
    const dir = temp(t);
    let time = 0;
    const sent = [];
    const alerts = createAlerts(dir,text => sent.push(text), () => time);
    assert.equal(Object.keys(defaults).length,7);
    await Promise.all(Object.keys(defaults).map(key => alerts.change(key,false)));
    for (const key of Object.keys(defaults)) alerts.notify(key);
    assert.equal(sent.length,0);
    assert.ok(Object.values(createAlerts(dir,()=>{}).settings).every(v => !v));
    assert.throws(() => alerts.change('__proto__',true));
    assert.throws(() => alerts.change('error','true'));
    await alerts.change('error',true);
    alerts.notify('error');
    alerts.notify('error');
    time += 60001;
    alerts.notify('error');
    assert.equal(sent.length,2);
});

test('service and tunnel events do not confuse a manual stop with a crash', t => {
    const mainWindow = new EventEmitter(), supervisor = new EventEmitter(), tunnel = new EventEmitter();
    const sent = [], handlers = {};
    supervisor.getStatus = () => ({state:'stopped'});
    const offers = installDiagnostics({mainWindow, supervisor,tunnel, directory:temp(t), app:{},
        safeSend:(_channel,data) => sent.push(data), ipcMain:{handle:(key,fn) => { handlers[key]=fn; }}});
    supervisor.emit('status-changed',{state:'starting'});
    supervisor.emit('diagnostic',{shard:0,igniteMonitor:{type:'failure',source:'spotify'}});
    assert.equal(sent.at(-1).totals.errors.spotify,1);
    supervisor.emit('status-changed',{state:'stopping'});
    supervisor.emit('status-changed',{state:'stopped'});
    supervisor.emit('diagnostic',{shard:0,igniteMonitor:{type:'failure',source:'spotify'}});
    assert.equal(handlers['diagnostics:get']().totals.errors.spotify,1);
    tunnel.emit('status-changed',{state:'retrying'});
    tunnel.emit('status-changed',{state:'connected'});
    offers({service:{version:'1.1.0'}});
    supervisor.emit('status-changed',{state:'starting'});
    assert.deepEqual(sent.at(-1).totals.errors,{});
    mainWindow.emit('closed');
});
