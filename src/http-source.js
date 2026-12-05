const fs = require('fs');
const YAML = require('yaml');
const axios = require('axios');
const logger = require('./logger');

const SOURCE_OPTIONS = new Set(['url', 'result', 'quality', 'fallback']);
const RESULT_PATH = /^[\w$-]+(?:(?:\.[\w$-]+)|(?:\[\d+\]))*$/;

function isMapping(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateSource(name, definition) {
    const invalid = (message) => {
        throw new Error(`Source "${name}": ${message}`);
    };
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
        invalid('name must contain only letters, numbers, underscores or hyphens');
    }
    const config = typeof definition === 'string' ? { url: definition } : definition;
    if (!isMapping(config)) {
        invalid('expected a URL string or a mapping with url');
    }
    for (const key of Object.keys(config)) {
        if (!SOURCE_OPTIONS.has(key)) invalid(`unknown option "${key}"`);
    }
    if (typeof config.url !== 'string' || !/^https?:\/\//i.test(config.url)) {
        invalid('url must be an absolute HTTP(S) URL');
    }
    if (/[{}]/.test(config.url.replace(/\{(?:id|quality)\}/g, ''))) {
        invalid('url supports only {id} and {quality} placeholders');
    }
    try {
        new URL(config.url.replace(/\{(?:id|quality)\}/g, '1'));
    } catch {
        invalid('url is not a valid HTTP(S) URL');
    }
    if (config.result !== undefined &&
        (typeof config.result !== 'string' || !RESULT_PATH.test(config.result))) {
        invalid('result must be a body path such as payload.music.url or data[0].url');
    }
    if (config.fallback !== undefined && typeof config.fallback !== 'boolean') {
        invalid('fallback must be true or false');
    }
    if (config.quality !== undefined || config.url.includes('{quality}')) {
        if (!isMapping(config.quality) ||
            Object.keys(config.quality).some((key) => !['lossless', 'standard'].includes(key)) ||
            !['lossless', 'standard'].every((key) =>
                typeof config.quality[key] === 'string' ||
                (typeof config.quality[key] === 'number' && Number.isFinite(config.quality[key])))) {
            invalid('quality must define lossless and standard values');
        }
    }
    return config;
}

// Only read own properties; paths are data, never JavaScript expressions.
function readPath(body, result) {
    const keys = result.replace(/\[(\d+)\]/g, '.$1').split('.');
    return keys.reduce((value, key) =>
        value !== null && typeof value === 'object' &&
        Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined, body);
}

function httpUrl(value, base) {
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
        const url = new URL(value.trim(), base);
        if (!['http:', 'https:'].includes(url.protocol)) return null;
        return base ? url.href : value.trim();
    } catch {
        return null;
    }
}

function extractUrl(response, requestUrl, result) {
    const redirect = httpUrl(response.headers && response.headers.location, requestUrl);
    if (redirect) return redirect;
    const body = response.data;
    const candidates = result ? [readPath(body, result)] : [
        body,
        readPath(body, 'url'),
        readPath(body, 'data.url'),
        readPath(body, 'data[0].url'),
        readPath(body, '0.url'),
    ];
    for (const candidate of candidates) {
        const url = httpUrl(candidate);
        if (url) return url;
    }
    return null;
}

function createHttpSource(name, definition, getTimeout) {
    const config = validateSource(name, definition);
    return async (id, { signal } = {}) => {
        const quality = config.quality && config.quality[
            process.env.DISABLE_FLAC === 'true' ? 'standard' : 'lossless'
        ];
        const url = config.url.replace(/\{(id|quality)\}/g, (_, key) =>
            encodeURIComponent(key === 'id' ? String(id) : String(quality)));
        const attempts = config.fallback ? 2 : 1;
        for (let attempt = 0; attempt < attempts; attempt++) {
            if (signal && signal.aborted) return null;
            try {
                const response = await axios.get(url, {
                    timeout: getTimeout(),
                    signal,
                    ...(attempt === 0 ? {
                        maxRedirects: 0,
                        validateStatus: (status) => status >= 200 && status < 400,
                    } : {}),
                });
                return extractUrl(response, url, config.result);
            } catch (error) {
                if (signal && signal.aborted) return null;
                if (attempt === attempts - 1) {
                    logger.error(`${name} error: ${(error && error.message) || error}`);
                }
            }
        }
        return null;
    };
}

function loadHttpSources(configPath, getTimeout) {
    const sources = new Map();
    if (!fs.existsSync(configPath)) return sources;
    try {
        const config = YAML.parse(fs.readFileSync(configPath, 'utf8'));
        if (config === null) return sources; // An empty file allows JS-only sources.
        if (!isMapping(config)) throw new Error('expected a mapping of source names to URLs');
        for (const [name, definition] of Object.entries(config)) {
            sources.set(name, createHttpSource(name, definition, getTimeout));
        }
    } catch (error) {
        throw new Error(`Failed to load ${configPath}: ${error.message}`);
    }
    return sources;
}

module.exports = { createHttpSource, loadHttpSources };
