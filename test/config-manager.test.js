'use strict';

require('./offline-electron');

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const {
    ConfigManager,
    validateConfig,
    generateApiSecret,
} = require('../src/main/config-manager');

describe('Fase 2: ConfigManager & Credentials Security Tests', () => {
    let tmpDir;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ignite-config-test-'));
    });

    afterEach(() => {
        if (tmpDir && fs.existsSync(tmpDir)) {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test('generateApiSecret generates a 64-character hex string with sufficient entropy', () => {
        const secret1 = generateApiSecret();
        const secret2 = generateApiSecret();

        assert.equal(typeof secret1, 'string');
        assert.equal(secret1.length, 64);
        assert.match(secret1, /^[0-9a-f]{64}$/);
        assert.notEqual(secret1, secret2);
    });

    test('validateConfig catches missing or malformed fields', () => {
        // Missing fields
        const invalid = validateConfig({});
        assert.equal(invalid.valid, false);
        assert.ok(invalid.errors.length >= 4);

        // Invalid snowflakes
        const badSnowflake = validateConfig({
            discordToken: 'MTAyOTM4NDc1NjQ3MzgxOTI4Mw.G_abcd.1234567890abcdef',
            clientId: 'not-a-number',
            clientSecret: 'secret12345678',
            guildId: '123', // too short
            apiSecret: '12345678901234567890123456789012',
            port: 3001,
        });
        assert.equal(badSnowflake.valid, false);
        assert.ok(badSnowflake.errors.some((e) => e.includes('Client ID')));
        assert.ok(badSnowflake.errors.some((e) => e.includes('Guild ID')));

        // Valid payload
        const valid = validateConfig({
            discordToken: 'MTAyOTM4NDc1NjQ3MzgxOTI4Mw.G_abcd.1234567890abcdef',
            clientId: '102938475647381928',
            clientSecret: 'abcdef1234567890',
            guildId: '987654321098765432',
            apiSecret: '12345678901234567890123456789012',
            port: 3001,
        });
        assert.equal(valid.valid, true);
        assert.equal(valid.errors.length, 0);
    });

    test('Sound requires secure storage and is scoped to voice on the configured bot and guild', () => {
        const manager = new ConfigManager(tmpDir);
        const { parseConfigFile } = require('../src/main/config-parser');
        const base = {
            discordToken: 'dummy-discord-token-not-for-use', clientId: '102938475647381928',
            clientSecret: 'test-only-client-secret', guildId: '987654321098765432',
            apiSecret: 'x'.repeat(32), port: 3001, voiceEnabled: true, groqApiKey: 'test-key',
        };
        const key = 'sound-only-dummy';
        const parsed = parseConfigFile('IGNITE_SOUND_API_SECRET=' + key, '.env');
        assert.equal(parsed.config.soundApiSecret, key);
        assert.equal(parseConfigFile('IGNITE_SOUND_API_URL=https://other.example\nIGNITE_SOUND_API_SECRET=' + key, '.env').success, false);
        const imported = { ...base, soundApiSecret: parsed.config.soundApiSecret };
        assert.equal(manager.saveConfig(imported).success, false);
        const encrypt = manager.encryptField.bind(manager);
        const decrypt = manager.decryptField.bind(manager);
        manager.encryptField = value => value === key ? 'enc:safe:mock' : encrypt(value);
        manager.decryptField = value => value === 'enc:safe:mock' ? key : decrypt(value);
        assert.ok(manager.saveConfig(imported).success);
        assert.ok(!fs.readFileSync(manager.configFile, 'utf8').includes(key));
        assert.ok(!manager.formatEnvContent(imported).includes(key));
        assert.equal(manager.loadConfig().soundApiSecret, undefined);
        assert.ok(manager.saveConfig(base).success);
        assert.deepEqual(manager.soundEnvironment(base), { IGNITE_SOUND_API_SECRET: key });
        assert.deepEqual(manager.soundEnvironment({ ...base, voiceEnabled: false }), {});
        assert.deepEqual(manager.soundEnvironment({ ...base, guildId: '123456789012345678' }), {});
        assert.ok(manager.saveConfig({ ...base, soundApiSecret: '' }).success);
        assert.deepEqual(manager.soundEnvironment(base), {});
    });

    test('normalization defaults on and preserves explicit opt-out through partial updates and .env regeneration', () => {
        const manager = new ConfigManager(tmpDir);
        const base = {
            discordToken: 'dummy-discord-token-not-for-use',
            clientId: '102938475647381928',
            clientSecret: 'test-only-client-secret',
            guildId: '987654321098765432',
            apiSecret: 'x'.repeat(32),
            port: 3001,
        };
        assert.equal(manager.loadConfig().playbackLeveling, true);
        assert.ok(manager.saveConfig(base).success);
        const legacy = JSON.parse(fs.readFileSync(manager.configFile));
        delete legacy.playbackLeveling;
        fs.writeFileSync(manager.configFile, JSON.stringify(legacy));
        assert.equal(manager.loadConfig().playbackLeveling, true);
        assert.equal(manager.saveConfig({ ...base, playbackLeveling: 'false' }).success, false);
        for (const enabled of [false, true]) {
            assert.ok(manager.saveConfig({ ...base, playbackLeveling: enabled }).success);
            assert.ok(manager.saveConfig(base).success);
            const cfg = manager.loadConfig();
            assert.equal(cfg.playbackLeveling, enabled);
            assert.equal(cfg.discordToken, base.discordToken);
            assert.ok(manager.formatEnvContent(cfg).split(/\r?\n/).includes('PLAYBACK_LEVELING=' + enabled));
        }
    });

    test('ConfigManager encrypts sensitive tokens and decrypts cleanly on load', () => {
        const manager = new ConfigManager(tmpDir);

        const testConfig = {
            discordToken: 'MTAyOTM4NDc1NjQ3MzgxOTI4Mw.G_abcd.1234567890abcdef',
            clientId: '102938475647381928',
            clientSecret: 'my-super-secret-oauth2-key',
            guildId: '987654321098765432',
            apiSecret: 'f87a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8',
            port: 3001,
        };

        const saveRes = manager.saveConfig(testConfig);
        assert.equal(saveRes.success, true);

        // Inspect raw file on disk to ensure sensitive fields are encrypted
        const rawContent = fs.readFileSync(manager.configFile, 'utf8');
        const parsedDisk = JSON.parse(rawContent);

        assert.ok(parsedDisk.discordToken.startsWith('enc:'));
        assert.notEqual(parsedDisk.discordToken, testConfig.discordToken);
        assert.ok(parsedDisk.clientSecret.startsWith('enc:'));
        assert.notEqual(parsedDisk.clientSecret, testConfig.clientSecret);
        assert.ok(parsedDisk.apiSecret.startsWith('enc:'));
        assert.notEqual(parsedDisk.apiSecret, testConfig.apiSecret);

        // Load config through manager
        const loaded = manager.loadConfig();
        assert.equal(loaded.isConfigured, true);
        assert.equal(loaded.discordToken, testConfig.discordToken);
        assert.equal(loaded.clientId, testConfig.clientId);
        assert.equal(loaded.clientSecret, testConfig.clientSecret);
        assert.equal(loaded.guildId, testConfig.guildId);
        assert.equal(loaded.apiSecret, testConfig.apiSecret);
        assert.equal(loaded.port, 3001);
        assert.equal(loaded.minimizeToTray, false);

        // Test explicit minimizeToTray: true
        manager.saveConfig({ ...testConfig, minimizeToTray: true });
        const loadedTrue = manager.loadConfig();
        assert.equal(loadedTrue.minimizeToTray, true);
    });

    test('ConfigManager generates and atomically writes valid .env file for ignite-music', () => {
        const manager = new ConfigManager(tmpDir);

        const testConfig = {
            discordToken: 'MTAyOTM4NDc1NjQ3MzgxOTI4Mw.G_abcd.1234567890abcdef',
            clientId: '102938475647381928',
            clientSecret: 'my-super-secret-oauth2-key',
            guildId: '987654321098765432',
            apiSecret: 'f87a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8',
            port: 3001,
        };

        manager.saveConfig(testConfig);

        const targetServiceDir = path.join(tmpDir, 'service');
        fs.mkdirSync(targetServiceDir, { recursive: true });

        const wrote = manager.writeEnvFile(targetServiceDir);
        assert.equal(wrote, true);

        const envFile = path.join(targetServiceDir, '.env');
        assert.ok(fs.existsSync(envFile), '.env file should exist');

        const envContent = fs.readFileSync(envFile, 'utf8');
        assert.ok(envContent.includes('TOKEN=MTAyOTM4NDc1NjQ3MzgxOTI4Mw.G_abcd.1234567890abcdef'));
        assert.ok(envContent.includes('CLIENT_ID=102938475647381928'));
        assert.ok(envContent.includes('CLIENT_SECRET=my-super-secret-oauth2-key'));
        assert.ok(envContent.includes('GUILD_ID=987654321098765432'));
        assert.ok(envContent.includes('PORT=3001'));
        assert.ok(envContent.includes('AUTO_TUNNEL=true'));
    });

    test('ConfigManager manages independent cookies.txt lifecycle', () => {
        const manager = new ConfigManager(tmpDir);

        // Initially no cookies
        const initialStatus = manager.getCookiesStatus();
        assert.equal(initialStatus.configured, false);

        // Save by content
        const cookieContent = '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1750000000\tSID\tsample';
        const res = manager.saveCookiesFile(cookieContent, true);
        assert.equal(res.success, true);
        assert.ok(fs.existsSync(res.filePath));

        // Verify status
        const status = manager.getCookiesStatus();
        assert.equal(status.configured, true);
        assert.equal(status.path, res.filePath);
        assert.ok(status.size > 0);

        // Verify config updated
        const cfg = manager.loadConfig();
        assert.equal(cfg.cookiesFile, res.filePath);

        // Remove cookies
        const rmRes = manager.removeCookiesFile();
        assert.equal(rmRes.success, true);
        assert.equal(fs.existsSync(res.filePath), false);

        const finalStatus = manager.getCookiesStatus();
        assert.equal(finalStatus.configured, false);
    });

    test('ConfigManager validates, encrypts and formats voiceEnabled and groqApiKey', () => {
        // Validation: required groqApiKey when voiceEnabled is true
        const invalidVoice = validateConfig({
            discordToken: 'MTAyOTM4NDc1NjQ3MzgxOTI4Mw.G_abcd.1234567890abcdef',
            clientId: '102938475647381928',
            clientSecret: 'my-super-secret-oauth2-key',
            guildId: '987654321098765432',
            apiSecret: 'f87a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8',
            port: 3001,
            voiceEnabled: true,
            groqApiKey: '',
        });
        assert.equal(invalidVoice.valid, false);
        assert.ok(invalidVoice.errors.some((e) => e.includes('Groq')));

        // Valid when key provided
        const validVoice = validateConfig({
            discordToken: 'MTAyOTM4NDc1NjQ3MzgxOTI4Mw.G_abcd.1234567890abcdef',
            clientId: '102938475647381928',
            clientSecret: 'my-super-secret-oauth2-key',
            guildId: '987654321098765432',
            apiSecret: 'f87a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8',
            port: 3001,
            voiceEnabled: true,
            groqApiKey: 'gsk_test_groq_api_key_12345',
        });
        assert.equal(validVoice.valid, true);

        // Persistence & encryption
        const manager = new ConfigManager(tmpDir);
        manager.saveConfig({
            discordToken: 'MTAyOTM4NDc1NjQ3MzgxOTI4Mw.G_abcd.1234567890abcdef',
            clientId: '102938475647381928',
            clientSecret: 'my-super-secret-oauth2-key',
            guildId: '987654321098765432',
            apiSecret: 'f87a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8',
            port: 3001,
            voiceEnabled: true,
            groqApiKey: 'gsk_test_groq_api_key_12345',
        });

        // Inspect raw disk
        const rawContent = JSON.parse(fs.readFileSync(manager.configFile, 'utf8'));
        assert.equal(rawContent.voiceEnabled, true);
        assert.ok(rawContent.groqApiKey.startsWith('enc:'));
        assert.notEqual(rawContent.groqApiKey, 'gsk_test_groq_api_key_12345');

        // Load through manager
        const loaded = manager.loadConfig();
        assert.equal(loaded.voiceEnabled, true);
        assert.equal(loaded.groqApiKey, 'gsk_test_groq_api_key_12345');

        // Format env content
        const envStr = manager.formatEnvContent(loaded);
        assert.ok(envStr.includes('VOICE_ENABLED=true'));
        assert.ok(envStr.includes('GROQ_API_KEY=gsk_test_groq_api_key_12345'));

        // When voice is disabled
        const disabledEnv = manager.formatEnvContent({ ...loaded, voiceEnabled: false });
        assert.ok(disabledEnv.includes('VOICE_ENABLED=false'));
    });
});
