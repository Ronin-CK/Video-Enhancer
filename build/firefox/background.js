/*
 * Copyright (c) 2026 Chandra Kant (Ronin-CK)
 * All Rights Reserved.
 * This product and its source code are proprietary.
 */


const DEFAULT_STATE = {
    enabled: true
};

async function ensureHudDefaultDisabled() {
    try {
        const stored = await browser.storage.local.get(STORAGE_KEYS);
        const updates = migrateDefaultHudOff(stored);
        if (updates) {
            await browser.storage.local.set(updates);
        }
    } catch (e) {
        console.error('Video Enhancer HUD Migration Error:', e);
    }
}

browser.runtime?.onInstalled?.addListener(() => {
    ensureHudDefaultDisabled();
});

ensureHudDefaultDisabled();

function getHostname(url) {
    if (!url) return null;
    try {
        const urlObj = new URL(url);
        if (urlObj.protocol.startsWith('http')) {
            return urlObj.hostname.replace(/^www\./, '');
        }
    } catch (e) {
        console.error('Video Enhancer Hostname Error:', e);
    }
    return null;
}

function updateBadge(enabled, tabId, isSiteOverride = false) {
    const text = enabled ? 'ON' : 'OFF';

    let color = '#757575'; // default OFF color
    if (enabled) {
        color = isSiteOverride ? '#FFC107' : '#4CAF50';
    }

    const actionApi = browser.browserAction || browser.action;
    const details = { text };
    if (tabId) details.tabId = tabId;
    if (actionApi?.setBadgeText) {
        actionApi.setBadgeText(details);
    }

    const colorDetails = { color };
    if (tabId) colorDetails.tabId = tabId;
    if (actionApi?.setBadgeBackgroundColor) {
        actionApi.setBadgeBackgroundColor(colorDetails);
    }
}

function applyBadgeToTab(tab, stored) {
    if (!tab || !tab.id || !tab.url || !stored) return;

    const hostname = getHostname(tab.url);
    let enabled = stored.enabled !== undefined ? stored.enabled : DEFAULT_STATE.enabled;
    let isSiteOverride = false;

    if (hostname && stored.siteSettings && stored.siteSettings[hostname]) {
        const siteEnabled = stored.siteSettings[hostname].enabled ?? true;
        if (siteEnabled !== enabled || (siteEnabled && !enabled)) {
            isSiteOverride = true;
        }
        enabled = siteEnabled;
    }

    updateBadge(enabled, tab.id, isSiteOverride);
}

async function updateBadgeForTab(tabId, cachedTab = null, cachedStored = null) {
    try {
        const [tab, stored] = await Promise.all([
            cachedTab ? Promise.resolve(cachedTab) : browser.tabs.get(tabId),
            cachedStored ? Promise.resolve(cachedStored) : browser.storage.local.get(STORAGE_KEYS)
        ]);
        applyBadgeToTab(tab, stored);
    } catch (e) {
        console.error('Video Enhancer Badge Update Error:', e);
    }
}

async function updateAllTabs() {
    try {
        const [tabs, stored] = await Promise.all([
            browser.tabs.query({}),
            browser.storage.local.get(STORAGE_KEYS)
        ]);
        for (const tab of tabs) {
            if (tab.id) {
                applyBadgeToTab(tab, stored);
            }
        }
    } catch (e) {
        console.error('Video Enhancer UpdateAllTabs Error:', e);
    }
}

browser.commands.onCommand.addListener(async (command) => {
    if (command !== 'toggle-enhancer') return;

    try {
        const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) return;

        const stored = await browser.storage.local.get(STORAGE_KEYS);
        const hostname = getHostname(tab.url);

        let currentEnabled;
        let isSiteScope = false;

        if (hostname && stored.siteSettings?.[hostname]) {
            isSiteScope = true;
            currentEnabled = stored.siteSettings[hostname].enabled ?? true;
        } else {
            currentEnabled = stored.enabled ?? true;
        }

        const newEnabled = !currentEnabled;

        if (isSiteScope) {
            stored.siteSettings[hostname].enabled = newEnabled;
            await browser.storage.local.set({ siteSettings: stored.siteSettings });
        } else {
            stored.enabled = newEnabled;
            await browser.storage.local.set({ enabled: newEnabled });
        }

        browser.tabs.sendMessage(tab.id, {
            type: 'UPDATE_SETTINGS',
            settings: {
                ...stored,
                ...(isSiteScope ? stored.siteSettings[hostname] : {}),
                enabled: newEnabled
            },
            ignoreStorage: true
        }).catch(() => {});

        applyBadgeToTab(tab, stored);
    } catch (e) {
        console.error('Video Enhancer Toggle Error:', e);
    }
});

browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.enabled !== undefined || changes.siteSettings !== undefined)) {
        updateAllTabs();
    }
});

browser.tabs.onActivated.addListener((activeInfo) => {
    updateBadgeForTab(activeInfo.tabId);
});

browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status === 'complete' || changeInfo.url) {
        updateBadgeForTab(tabId, tab);
    }
});

browser.tabs.query({ active: true, currentWindow: true }).then((tabs) => {
    if (tabs[0] && tabs[0].id) {
        updateBadgeForTab(tabs[0].id, tabs[0]);
    }
});

browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'VE_MOUSE_ACTIVITY' || message.type === 'VE_ESCAPE_PRESSED' || message.type === 'VE_CLICK_OUTSIDE' || message.type === 'VE_TOGGLE_HUD' || message.type === 'VE_CYCLE_PRESET') {
        if (sender.tab?.id) {
            browser.tabs.sendMessage(sender.tab.id, message, { frameId: 0 }).catch(() => {
                browser.tabs.sendMessage(sender.tab.id, message).catch(() => {});
            });
        }
        return false;
    }
    if (message.type === 'GET_TAB_HOSTNAME') {
        const hostname = getHostname(sender.tab?.url);
        sendResponse({ hostname });
        return false;
    }
    if (message.type === 'SYNC_TAB_SETTINGS' && message.settings) {
        if (sender.tab?.id) {
            browser.tabs.sendMessage(sender.tab.id, {
                type: 'UPDATE_SETTINGS',
                settings: message.settings,
                ignoreStorage: true
            }).catch(() => {});
        }
        return false;
    }
    if (message.type === 'BROADCAST_SETTINGS' && message.settings) {
        browser.tabs.query({}).then(tabs => {
            for (const tab of tabs) {
                if (tab.id && tab.id !== sender.tab?.id) {
                    browser.tabs.sendMessage(tab.id, {
                        type: 'UPDATE_SETTINGS',
                        settings: message.settings,
                        ignoreStorage: true
                    }).catch(() => {});
                }
            }
        }).catch(() => {});
        return false;
    }
});
