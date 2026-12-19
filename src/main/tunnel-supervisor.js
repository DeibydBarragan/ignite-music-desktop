'use strict';

const { spawn, execSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');

const CF_URL_REGEX = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

class TunnelSupervisor extends EventEmitter {
    constructor(spawnProcess = spawn) {
        super();
        this.spawnProcess = spawnProcess;
        this.child = null;
        this.url = null;
        this.state = 'stopped';
        this.retrySeconds = null;
        this.port = null;
        this.error = null;
        this.cancelStart = null;
        this.generation = 0;
        this.reconnectTimer = null;
    }

    getStatus() {
        return {
            state: this.state,
            url: this.url,
            port: this.port,
            error: this.error,
            retrySeconds: this.retrySeconds,
        };
    }

    setState(newState) {
        if (newState !== 'retrying') this.retrySeconds = null;
        if (this.state === newState) return;
        this.state = newState;
        this.emit('status-changed', this.getStatus());
    }

    /**
     * Resolves the cloudflared executable path.
     * Prioritizes production paths (outside app.asar) via process.resourcesPath.
     */
    resolveBinary() {
        const binName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
        const candidates = [
            // 1. Packaged Electron extraResources: <installDir>/resources/bin/
            process.resourcesPath ? path.join(process.resourcesPath, 'bin', binName) : null,
            process.resourcesPath ? path.join(process.resourcesPath, binName) : null,
            // 2. Development paths (local workspace)
            path.join(__dirname, '../../resources/bin', binName),
            path.resolve(__dirname, '../../../ignite-music/bin', binName),
            // 3. System installed binary paths (Windows)
            'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
            'C:\\Program Files\\cloudflared\\cloudflared.exe',
        ].filter(Boolean);

        for (const candidate of candidates) {
            if (fs.existsSync(candidate)) return candidate;
        }
        return 'cloudflared';
    }

    async start(port = 3001, timeoutMs = 30_000) {
        if (this.child && !this.child.killed && this.url) {
            return { success: true, url: this.url };
        }

        const stopping = this.stop();
        const generation = this.generation;
        await stopping;
        if (generation !== this.generation) return { success: false, error: 'CANCELLED' };

        this.port = port;
        this.url = null;
        this.error = null;
        this.setState('connecting');

        const binary = this.resolveBinary();

        return new Promise((resolve) => {
            let settled = false;
            let output = '';

            const timer = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    this.cancelStart = null;
                    this.error = 'TIMEOUT_WAITING_FOR_TUNNEL_URL';
                    const child = this.child;
                    this.child = null;
                    child?.kill();
                    this.setState('error');
                    resolve({ success: false, error: 'TIMEOUT_WAITING_FOR_TUNNEL_URL' });
                }
            }, timeoutMs);
            timer.unref?.();
            this.cancelStart = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                this.cancelStart = null;
                resolve({ success: false, error: 'CANCELLED' });
            };

            try {
                this.child = this.spawnProcess(binary, ['tunnel', '--protocol', 'http2', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'], {
                    stdio: ['ignore', 'pipe', 'pipe'],
                    windowsHide: true,
                });

                const onData = (chunk) => {
                    if (settled) return;
                    const text = chunk.toString();
                    output = (output + text).slice(-8192);
                    const match = output.match(CF_URL_REGEX);
                    if (match && /registered tunnel connection/i.test(output) && !settled) {
                        settled = true;
                        clearTimeout(timer);
                        this.cancelStart = null;
                        this.url = match[0];
                        this.setState('connected');
                        this.emit('url-ready', this.url);
                        resolve({ success: true, url: this.url });
                    }
                };

                this.child.stdout?.on('data', onData);
                this.child.stderr?.on('data', onData);

                this.child.on('error', (err) => {
                    if (!settled) {
                        settled = true;
                        clearTimeout(timer);
                        this.cancelStart = null;
                        this.error = err.message;
                        this.setState('error');
                        resolve({ success: false, error: err.message });
                    }
                });

                const child = this.child;
                child.on('exit', (code) => {
                    if (this.child !== child) return;
                    this.child = null;
                    this.url = null;
                    if (!settled) {
                        settled = true;
                        clearTimeout(timer);
                        this.cancelStart = null;
                        this.error = /(?:status\s*429|\b429\b)/i.test(output) ? 'RATE_LIMITED' : `CLOUDFLARED_EXIT_${code ?? 'UNKNOWN'}`;
                        this.setState('error');
                        resolve({ success: false, error: this.error });
                    } else if (this.state === 'connected') {
                        this.error = 'TUNNEL_DISCONNECTED';
                        this.setState('error');
                        if (generation === this.generation) this.scheduleReconnect(0);
                    }
                });
            } catch (err) {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    this.cancelStart = null;
                    this.error = err.message;
                    this.setState('error');
                    resolve({ success: false, error: err.message });
                }
            }
        });
    }

    // Only recover a previously connected tunnel. Initial startup retries
    // belong to the launcher, and an explicit stop cancels both timers and I/O.
    scheduleReconnect(attempt) {
        const delay = Math.min(60, 5 * 2 ** attempt);
        const generation = this.generation;
        this.reconnectTimer = setTimeout(async () => {
            this.reconnectTimer = null;
            if (generation !== this.generation) return;
            const pending = this.start(this.port);
            const retryGeneration = this.generation;
            const result = await pending;
            if (retryGeneration === this.generation && !result.success && result.error !== 'CANCELLED') {
                this.scheduleReconnect(attempt + 1);
            }
        }, delay * 1000);
        this.reconnectTimer.unref?.();
        this.retrySeconds = delay;
        this.setState('retrying');
    }

    async stop() {
        this.generation += 1;
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        this.cancelStart?.();
        this.error = null;
        if (!this.child || this.child.killed) {
            this.url = null;
            this.setState('stopped');
            return { success: true };
        }

        const child = this.child;
        const pid = child.pid;
        this.child = null;
        this.url = null;
        this.setState('stopped');

        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                try {
                    if (process.platform === 'win32' && pid) {
                        try {
                            execSync(`taskkill /pid ${pid} /T /F`, { stdio: 'ignore' });
                        } catch { /* ignore */ }
                    } else {
                        child.kill('SIGKILL');
                    }
                } catch { /* ignore */ }
                resolve({ success: true });
            }, 2000);
            timer.unref?.();

            child.once('exit', () => {
                clearTimeout(timer);
                resolve({ success: true });
            });

            try {
                child.kill('SIGTERM');
            } catch {
                try { child.kill('SIGKILL'); } catch { /* ignore */ }
            }
        });
    }
}

module.exports = {
    TunnelSupervisor,
    CF_URL_REGEX,
};
