'use strict';

/**
 * Supabase Announcer
 * Publishes the bot's public API URL (trycloudflare.com or custom)
 * to Supabase bot_status table so web dashboards discover it dynamically.
 */
class SupabaseAnnouncer {
    constructor(request = globalThis.fetch) {
        this.request = request;
        this.pending = Promise.resolve();
        this.timer = null;
        this.lastUrl = null;
        this.config = null;
    }

    setConfig(config) {
        this.config = config;
    }

    announce(url, customConfig) {
        const cfg = customConfig || this.config;
        if (!cfg?.supabaseUrl || !cfg?.supabaseKey) return Promise.resolve(false);

        const targetUrl = url !== undefined ? url : this.lastUrl;
        const previous = this.lastUrl;
        if (!targetUrl && !previous) return this.pending;
        this.lastUrl = targetUrl;

        // Finish writes in order so an old heartbeat cannot undo a reconnect.
        this.pending = this.pending.then(() => this.write(cfg, targetUrl, previous));
        return this.pending;
    }

    async write(cfg, targetUrl, previous) {
        try {
            let endpoint = `${cfg.supabaseUrl.replace(/\/+$/, '')}/rest/v1/bot_status`;
            // Never clear the address of a different launcher.
            if (!targetUrl) endpoint += `?id=eq.music&api_url=eq.${encodeURIComponent(previous)}`;
            const payload = {
                id: 'music',
                api_url: targetUrl || '',
                updated_at: targetUrl ? new Date().toISOString() : new Date(0).toISOString(),
            };

            const res = await this.request(endpoint, {
                method: targetUrl ? 'POST' : 'PATCH',
                signal: AbortSignal.timeout(8000),
                headers: {
                    apikey: cfg.supabaseKey,
                    Authorization: `Bearer ${cfg.supabaseKey}`,
                    'Content-Type': 'application/json',
                    Prefer: targetUrl ? 'resolution=merge-duplicates' : 'return=minimal',
                },
                body: JSON.stringify(payload),
            });

            return res.ok;
        } catch {
            return false;
        }
    }

    startHeartbeat(getUrlFn, intervalMs = 45_000) {
        this.stopHeartbeat();
        const tick = async () => {
            const url = typeof getUrlFn === 'function' ? getUrlFn() : this.lastUrl;
            if (url) {
                await this.announce(url);
            }
        };
        this.timer = setInterval(tick, intervalMs);
        this.timer.unref?.();
    }

    stopHeartbeat() {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    clear() {
        this.stopHeartbeat();
        const pending = this.announce('');
        this.lastUrl = null;
        return pending;
    }
}

module.exports = { SupabaseAnnouncer };
