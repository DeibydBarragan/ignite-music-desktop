'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const os = require('node:os');
const http = require('node:http');
const path = require('node:path');

const run = promisify(execFile);
const windowsQuery = [
    '$ErrorActionPreference="Stop"',
    'Get-CimInstance -Query "SELECT ProcessId,ParentProcessId,Name,WorkingSetSize,KernelModeTime,UserModeTime,CreationDate FROM Win32_Process" | ForEach-Object {',
    '  "{0} {1} {2} {3} {4} {5}" -f $_.ProcessId,$_.ParentProcessId,$_.WorkingSetSize,([uint64]$_.KernelModeTime+[uint64]$_.UserModeTime),$_.CreationDate.Ticks,$_.Name',
    '}',
].join('\n');

async function processes() {
    const windows = process.platform === 'win32';
    const cmd = windows ? path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe') : 'ps';
    const args = windows ? ['-NoProfile', '-NonInteractive', '-Command', windowsQuery]
        : ['-eo', 'pid=,ppid=,rss=,times=,comm='];
    const { stdout } = await run(cmd, args, { windowsHide: true, timeout: 4200, maxBuffer: 2 ** 20 });
    return stdout.trim().split(/\r?\n/).map(line => {
        const parts = line.trim().split(/\s+/);
        return {
            pid: Number(parts[0]), parent: Number(parts[1]), bytes: Number(parts[2]) * (windows ? 1 : 1024),
            cpuMs: Number(parts[3]) * (windows ? 0.0001 : 1000),
            stamp: windows ? parts[4] : parts[0], name: parts.slice(windows ? 5 : 4).join(' '),
        };
    });
}

function tree(rows, root) {
    const children = new Map();
    for (const row of rows) {
        if (!children.has(row.parent)) children.set(row.parent, []);
        children.get(row.parent).push(row);
    }
    const group = new Map();
    const main = rows.find(row => row.pid === root);
    if (!main) return group;
    group.set(root, main);
    for (const parent of group.values()) {
        for (const row of children.get(parent.pid) || []) {
            if (Number(row.stamp) > 1e12 && Number(row.stamp) < Number(parent.stamp)) continue;
            group.set(row.pid, row);
        }
    }
    return group;
}

function sample(rows, root, previous, now, cores = os.cpus().length) {
    const group = tree(rows, root);
    if (!group.size) return null;
    let memory = 0, ffmpeg = 0, ytdlp = 0, used = 0;
    for (const item of group.values()) {
        memory += item.bytes;
        if (/^ffmpeg(?:\.exe)?$/i.test(item.name)) ffmpeg++;
        if (/^yt-dlp(?:\.exe)?$/i.test(item.name)) ytdlp++;
        const before = previous?.group.get(item.pid);
        if (before?.stamp === item.stamp) used += Math.max(0, item.cpuMs - before.cpuMs);
    }
    const elapsed = now - previous?.at;
    const cpu = elapsed > 0 && previous.group.get(root)?.stamp === group.get(root).stamp
        ? Math.min(100, Math.round(1000 * used / (elapsed * Math.max(cores, 1))) / 10) : null;
    return { group, at: now, values: { cpu, memory: Math.round(memory / 1048576), ffmpeg, ytdlp } };
}

function ping(port) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) return Promise.resolve(null);
    const start = performance.now();
    return new Promise(resolve => {
        const req = http.get({host:'127.0.0.1', port, path:'/api/v1/health', signal:AbortSignal.timeout(1600)}, res => {
            res.resume();
            res.on('error', () => resolve(null));
            res.on('end', () => resolve(res.statusCode === 200 ? Math.round(performance.now() - start) : null));
        });
        req.on('error', () => resolve(null));
    });
}

module.exports = { processes, sample, ping };
