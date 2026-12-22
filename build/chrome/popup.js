/*
 * Copyright (c) 2026 Chandra Kant (Ronin-CK)
 * All Rights Reserved.
 */

let currentPresetName = DEFAULT_ACTIVE_PRESET;
let currentScope = 'global';
let activeTabId = null;

let state = {
    enabled: true,
    presets: deepClone(PRESET_DEFAULTS),
    hostname: null,
    siteSettings: {},
    globalSettings: null,
    enableImages: false,
    presetNames: { ...DEFAULT_PRESET_NAMES },
    performanceMode: false,
    aspectRatio: 'default',
    audioBoost: 100,
    audioCompressor: false,
    themeColor: '#ff9800',
    enableHud: false,
    globalPaused: false,
    popupSize: 'compact'
};

function debounce(func, wait) {
    let timeout;
    return function (...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => func.apply(this, args), wait);
    };
}

async function getActiveTab() {
    const isWebTab = (t) => t && t.id && (!t.url || (!t.url.startsWith('chrome-extension://') && !t.url.startsWith('moz-extension://')));

    try {
        const tabs = await browser.tabs.query({ active: true, currentWindow: true });
        const valid = tabs?.find(isWebTab);
        if (valid) return valid;
    } catch (e) {
        // Ignored, fallback below
    }

    try {
        const lastFocused = await browser.tabs.query({ active: true, lastFocusedWindow: true });
        const valid = lastFocused?.find(isWebTab);
        if (valid) return valid;
    } catch (e) {
        // Ignored
    }

    try {
        const anyActive = await browser.tabs.query({ active: true });
        const valid = anyActive?.find(isWebTab);
        if (valid) return valid;
    } catch (e) {
        // Ignored
    }

    try {
        const allTabs = await browser.tabs.query({});
        const valid = allTabs?.find(isWebTab);
        if (valid) return valid;
    } catch (e) {
        // Ignored
    }

    return null;
}

async function getCurrentHostname() {
    const tab = await getActiveTab();
    if (tab?.id) {
        activeTabId = tab.id;
    }
    if (tab?.url) {
        try {
            const url = new URL(tab.url);
            if (url.protocol.startsWith('http')) {
                return url.hostname.replace(/^www\./, '');
            }
        } catch (e) {
            console.error(e);
        }
    }
    return null;
}

async function isRestrictedPage() {
    const tab = await getActiveTab();
    if (!tab?.url) return false;
    const url = tab.url;
    return !url.startsWith('http://') && !url.startsWith('https://');
}

async function loadState() {
    try {
        const [stored, hostname] = await Promise.all([
            browser.storage.local.get(STORAGE_KEYS),
            getCurrentHostname()
        ]);

        state.hostname = hostname;
        state.siteSettings = stored.siteSettings || {};
        let siteSettingsChanged = false;
        // Global-only keys should never be copied into per-site settings.
        const globalOnlyKeys = GLOBAL_ONLY_KEYS;
        for (const host of Object.keys(state.siteSettings)) {
            const entry = state.siteSettings[host];
            if (!entry || typeof entry !== 'object') continue;
            for (const key of globalOnlyKeys) {
                if (Object.prototype.hasOwnProperty.call(entry, key)) {
                    delete entry[key];
                    siteSettingsChanged = true;
                }
            }
        }
        if (siteSettingsChanged) {
            browser.storage.local.set({ siteSettings: state.siteSettings }).catch(console.error);
        }

        state.presetNames = { ...DEFAULT_PRESET_NAMES, ...(stored.presetNames || {}) };
        state.themeColor = stored.themeColor || '#ff9800';
        applyThemeColor(state.themeColor, false);
        state.popupSize = stored.popupSize || 'compact';
        applyPopupSize(state.popupSize, false);
        state.globalPaused = Boolean(stored.globalPaused);

        const presetMigration = migratePresetVersion(stored);
        if (presetMigration) {
            browser.storage.local.set(presetMigration).catch(console.error);
        }

        const hudMigration = migrateDefaultHudOff(stored);
        if (hudMigration) {
            browser.storage.local.set(hudMigration).catch(console.error);
        }

        loadSettingsFromData(stored);

        state.globalSettings = {
            enabled: state.enabled,
            enableImages: state.enableImages,
            activePreset: currentPresetName,
            presets: deepClone(state.presets),
            presetVersion: PRESET_VERSION,
            performanceMode: state.performanceMode,
            aspectRatio: state.aspectRatio,
            audioBoost: state.audioBoost,
            audioCompressor: state.audioCompressor,
            enableHud: state.enableHud,
            globalPaused: state.globalPaused,
            themeColor: state.themeColor,
            popupSize: state.popupSize
        };

        if (hostname && state.siteSettings[hostname]) {
            currentScope = 'site';
            const globalEnableImages = state.enableImages;
            const globalEnableHud = state.enableHud;
            loadSettingsFromData(state.siteSettings[hostname]);
            if (state.siteSettings[hostname].enableImages === undefined) {
                state.enableImages = globalEnableImages;
            }
            state.enableHud = globalEnableHud;
            if (state.siteSettings[hostname].performanceMode === undefined && isPerformanceDefaultHost(hostname)) {
                state.performanceMode = true;
            }
        } else if (isPerformanceDefaultHost(hostname)) {
            // Default 60fps/live platforms (YouTube, Twitch, Kick) to site scope with Performance Mode enabled out-of-the-box
            currentScope = 'site';
            state.performanceMode = true;
        }

        const siteLabel = document.getElementById('tab-site-label');
        const siteTab = document.getElementById('tab-site');
        if (siteLabel && siteTab) {
            siteLabel.textContent = hostname || 'No site';
            siteTab.disabled = !hostname;
        }

    } catch (e) {
        console.error('Video Enhancer Load State Error:', e);
        state.enabled = true;
        state.enableImages = false;
        state.enableHud = false;
        currentPresetName = DEFAULT_ACTIVE_PRESET;
        state.presets = deepClone(PRESET_DEFAULTS);
    }
}

function loadSettingsFromData(data) {
    state.enabled = data.enabled ?? true;
    state.enableImages = data.enableImages ?? false;
    state.performanceMode = data.performanceMode ?? false;
    state.aspectRatio = data.aspectRatio || 'default';
    state.audioBoost = parseInt(data.audioBoost || 100, 10);
    state.audioCompressor = data.audioCompressor ?? false;
    state.enableHud = Boolean(data.enableHud);

    if (data.activePreset === 'warm') {
        currentPresetName = 'image';
    } else {
        currentPresetName = data.activePreset || DEFAULT_ACTIVE_PRESET;
    }

    if (data.presets) {
        state.presets = validateAllPresets(data.presets, data.presetVersion || PRESET_VERSION);
    } else {
        state.presets = deepClone(PRESET_DEFAULTS);
    }

    if (!state.presets[currentPresetName]) {
        currentPresetName = DEFAULT_ACTIVE_PRESET;
    }
}

function saveState() {
    const data = {
        enabled: state.enabled,
        enableImages: state.enableImages,
        activePreset: currentPresetName,
        presets: state.presets,
        presetVersion: PRESET_VERSION,
        performanceMode: state.performanceMode,
        aspectRatio: state.aspectRatio,
        audioBoost: state.audioBoost,
        audioCompressor: state.audioCompressor,
        presetNames: state.presetNames,
        enableHud: Boolean(state.enableHud),
        globalPaused: Boolean(state.globalPaused),
        hudDefaultOffMigrated: true,
        hudDefaultOffMigratedV2: true,
        themeColor: state.themeColor || '#ff9800',
        popupSize: state.popupSize || 'compact'
    };

    if (currentScope === 'global') {
        browser.storage.local.set(data).catch(console.error);
        state.globalSettings = deepClone(data);
    } else if (currentScope === 'site' && state.hostname) {
        if (!state.siteSettings) state.siteSettings = {};
        const siteData = deepClone(data);
        // Global-only keys should never be copied into per-site settings.
        const globalOnlyKeys = GLOBAL_ONLY_KEYS;
        for (const key of globalOnlyKeys) delete siteData[key];
        state.siteSettings[state.hostname] = siteData;
        browser.storage.local.set({
            siteSettings: state.siteSettings,
            enableImages: state.enableImages,
            globalPaused: Boolean(state.globalPaused)
        }).catch(console.error);
    }

    updateTabsUI();
}

function switchScope(newScope) {
    if (newScope === currentScope) return;
    if (newScope === 'site' && !state.hostname) return;

    currentScope = newScope;
    const globalEnableHud = Boolean(state.enableHud);

    if (newScope === 'site') {
        const siteData = state.siteSettings[state.hostname];
        if (siteData) {
            const currentImgSetting = state.enableImages;
            loadSettingsFromData(siteData);
            if (siteData.enableImages === undefined) {
                state.enableImages = currentImgSetting;
            }
            if (siteData.performanceMode === undefined && isPerformanceDefaultHost(state.hostname)) {
                state.performanceMode = true;
            }
        } else if (state.globalSettings) {
            loadSettingsFromData(state.globalSettings);
            if (isPerformanceDefaultHost(state.hostname)) {
                state.performanceMode = true;
            }
        }
        state.enableHud = globalEnableHud;
    } else {
        if (state.globalSettings) {
            loadSettingsFromData(state.globalSettings);
            state.enableHud = globalEnableHud;
        } else {
            loadState();
            return;
        }
    }
    updateAllUI();
    broadcastChanges();
}

function updateFooterStatus() {
    const statusWrap = document.getElementById('footer-status');
    const statusText = document.getElementById('footer-status-text');
    if (!statusWrap || !statusText) return;

    if (state.globalPaused) {
        statusWrap.classList.add('is-off');
        statusText.textContent = 'Paused · Global';
    } else if (!state.enabled) {
        statusWrap.classList.add('is-off');
        statusText.textContent = 'Bypassed';
    } else {
        statusWrap.classList.remove('is-off');
        statusText.textContent = 'Active';
    }
}

function updateToggleUI() {
    const toggle = document.getElementById('enabled-toggle');
    if (toggle) {
        toggle.checked = state.enabled;
        toggle.disabled = Boolean(state.globalPaused);
    }

    const pauseToggle = document.getElementById('global-pause-toggle');
    if (pauseToggle) pauseToggle.checked = Boolean(state.globalPaused);

    const imgToggle = document.getElementById('images-toggle');
    if (imgToggle) imgToggle.checked = state.enableImages;

    const perfToggle = document.getElementById('performance-toggle');
    if (perfToggle) perfToggle.checked = state.performanceMode;

    const compToggle = document.getElementById('compressor-toggle');
    if (compToggle) compToggle.checked = state.audioCompressor;

    const hudToggle = document.getElementById('hud-toggle');
    if (hudToggle) hudToggle.checked = Boolean(state.enableHud);

    const aspectSelect = document.getElementById('aspectRatio');
    if (aspectSelect) aspectSelect.value = state.aspectRatio || 'default';

    const sizeSelect = document.getElementById('popupSize');
    if (sizeSelect) sizeSelect.value = state.popupSize || 'compact';

    const audioSlider = document.getElementById('audioBoost');
    if (audioSlider) {
        audioSlider.value = state.audioBoost || 100;
        updateSliderFill(audioSlider);
        const audioVal = document.getElementById('audioBoost-value');
        if (audioVal) audioVal.textContent = `${state.audioBoost}%`;
    }

    updateFooterStatus();
}

function renderPresetButtons() {
    const grid = document.getElementById('preset-grid');
    if (!grid) return;

    grid.innerHTML = '';

    const allKeys = Object.keys(state.presets);

    allKeys.forEach(key => {
        const isCustom = !PRESET_DEFAULTS[key];
        const displayName = state.presetNames[key] || DEFAULT_PRESET_NAMES[key] || key;

        const item = document.createElement('div');
        item.className = `preset-item ${isCustom ? 'custom-item' : ''}`;
        item.dataset.preset = key;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `preset-btn ${key === currentPresetName ? 'active' : ''}`;
        btn.textContent = displayName;
        btn.title = 'Click to activate · Right-click to rename';
        btn.addEventListener('click', handlePresetClick);
        btn.addEventListener('contextmenu', handlePresetRightClick);

        item.appendChild(btn);

        if (isCustom) {
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'preset-action-btn preset-delete';
            delBtn.title = 'Delete custom preset';
            delBtn.setAttribute('aria-label', `Delete custom preset ${displayName}`);
            delBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" style="width:9px;height:9px;stroke:currentColor;stroke-width:2.5;stroke-linecap:round;fill:none;"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
            delBtn.addEventListener('click', (e) => handlePresetDelete(e, key));
            item.appendChild(delBtn);
        }

        grid.appendChild(item);
    });
}

function updatePresetButtonsUI() {
    const grid = document.getElementById('preset-grid');
    if (!grid) return;
    const items = grid.querySelectorAll('.preset-item');
    if (items.length !== Object.keys(state.presets).length) {
        renderPresetButtons();
        return;
    }
    items.forEach(item => {
        const btn = item.querySelector('.preset-btn');
        if (btn) {
            btn.classList.toggle('active', item.dataset.preset === currentPresetName);
        }
    });
}

function handleCreateCustomPreset() {
    const customId = `custom_${Date.now()}`;
    const baseVals = state.presets[currentPresetName] || PRESET_DEFAULTS.balanced;
    const newPreset = deepClone(baseVals);

    const count = Object.keys(state.presets).filter(k => !PRESET_DEFAULTS[k]).length + 1;
    const newName = `Custom ${count}`;

    state.presets[customId] = newPreset;
    state.presetNames[customId] = newName;
    currentPresetName = customId;

    browser.storage.local.set({ presetNames: state.presetNames }).catch(console.error);
    saveState();
    updateAllUI();
    broadcastChanges();
    showToast(`Created "${newName}"`);
}

function handlePresetDelete(e, key) {
    e.stopPropagation();
    delete state.presets[key];
    delete state.presetNames[key];

    if (currentPresetName === key) {
        currentPresetName = DEFAULT_ACTIVE_PRESET;
    }

    browser.storage.local.set({ presetNames: state.presetNames }).catch(console.error);
    saveState();
    updateAllUI();
    broadcastChanges();
    showToast('Preset deleted');
}

function handleResetActivePreset() {
    const factory = PRESET_DEFAULTS[currentPresetName] || PRESET_DEFAULTS.balanced;
    const defaultName = DEFAULT_PRESET_NAMES[currentPresetName] || currentPresetName;

    state.presets[currentPresetName] = deepClone(factory);
    if (DEFAULT_PRESET_NAMES[currentPresetName]) {
        state.presetNames[currentPresetName] = defaultName;
        browser.storage.local.set({ presetNames: state.presetNames }).catch(console.error);
    }

    renderPresetButtons();
    updateSlidersUI();
    updateSelectsUI();
    broadcastChanges();
    saveState();

    const displayName = state.presetNames[currentPresetName] || defaultName;
    showToast(`Reset ${displayName} to defaults`);
}

function updateSlidersUI() {
    const vals = state.presets[currentPresetName];
    if (!vals) return;
    const isPerf = Boolean(state.performanceMode);

    SLIDER_KEYS.forEach(key => {
        const slider = document.getElementById(key);
        if (slider) {
            const fallbackDef = SLIDER_RANGES[key]?.def ?? 0;
            const value = vals[key] !== undefined ? vals[key] : (PRESET_DEFAULTS[currentPresetName]?.[key] ?? fallbackDef);
            slider.value = value;
            updateValueDisplay(key, value, document.getElementById(`${key}-value`));
            updateSliderFill(slider);

            if (key === 'shadowBoost' || key === 'highlights' || key === 'gamma' || key === 'sharpness') {
                const row = slider.closest('.control-row');
                const resetBtn = row?.querySelector('.btn-slider-reset');
                if (row) {
                    row.classList.toggle('disabled-perf', isPerf);
                    row.title = isPerf ? 'Bypassed in Performance Mode' : '';
                }
                slider.disabled = isPerf;
                if (resetBtn) resetBtn.disabled = isPerf;
            }
        }
    });
}

function updateSelectsUI() {
    const vals = state.presets[currentPresetName];
    if (!vals) return;

    SELECT_KEYS.forEach(key => {
        const el = document.getElementById(key);
        if (el && vals[key] !== undefined) el.value = vals[key];
    });
    updateWarmthModeState();
}

function updateWarmthModeState() {
    const vals = state.presets[currentPresetName];
    const select = document.getElementById('warmthMode');
    const container = document.getElementById('warmth-mode-container');

    if (!select || !vals) return;

    const isActive = Math.abs(vals.warmth || 0) > 0;
    if (container) {
        container.style.display = isActive ? 'block' : 'none';
    }
    select.disabled = !isActive;
}

function updateValueDisplay(key, value, el) {
    if (!el) return;
    if (key === 'warmth') el.textContent = `${value > 0 ? '+' : ''}${value}°`;
    else if (key === 'tint') el.textContent = value === 0 ? 'Off' : `${value > 0 ? '+' : ''}${value}`;
    else if (key === 'gamma') el.textContent = (value / 100).toFixed(2);
    else if (key === 'sharpness' || key === 'shadowBoost' || key === 'highlights' || key === 'vibrance') {
        el.textContent = value === 0 ? 'Off' : `${value}%`;
    } else {
        el.textContent = `${value}%`;
    }
}

function updateSliderFill(slider) {
    const min = parseFloat(slider.min);
    const max = parseFloat(slider.max);
    const val = parseFloat(slider.value);
    const pct = ((val - min) / (max - min)) * 100;

    // Solid flat split color fill, zero gradients!
    slider.style.background = `linear-gradient(to right,
        var(--accent-color) 0%,
        var(--accent-color) ${pct}%,
        #262632 ${pct}%,
        #262632 100%)`;
}

function updateMasterToggleLabel() {
    const labelText = state.globalPaused
        ? 'Globally paused'
        : (currentScope === 'site' ? 'Enable on this site' : 'Enable by default everywhere');
    const wrap = document.getElementById('enabled-toggle-wrap');
    const toggle = document.getElementById('enabled-toggle');

    if (wrap) {
        wrap.title = labelText;
        wrap.setAttribute('aria-label', labelText);
    }
    if (toggle) toggle.title = labelText;
}

function updateTabsUI() {
    document.getElementById('tab-global')?.classList.toggle('active', currentScope === 'global');
    document.getElementById('tab-site')?.classList.toggle('active', currentScope === 'site');
    updateMasterToggleLabel();

    const siteTab = document.getElementById('tab-site');
    const hasSiteOverride = Boolean(state.hostname && state.siteSettings && state.siteSettings[state.hostname]);

    if (siteTab) {
        siteTab.classList.toggle('has-override', hasSiteOverride && currentScope !== 'site');
    }
}

function updateAllUI() {
    updateTabsUI();
    updateToggleUI();
    updatePresetButtonsUI();
    updateSlidersUI();
    updateSelectsUI();
}

function toggleEnabled(e) {
    if (state.globalPaused) {
        e.target.checked = state.enabled;
        showToast('Globally paused');
        return;
    }
    state.enabled = e.target.checked;
    updateFooterStatus();
    saveState();
    broadcastChanges();
}

function toggleGlobalPause(e) {
    const isPaused = Boolean(e.target.checked);
    state.globalPaused = isPaused;
    if (state.globalSettings) {
        state.globalSettings.globalPaused = isPaused;
    }
    browser.storage.local.set({ globalPaused: isPaused }).catch(console.error);
    updateAllUI();
    broadcastChanges();
    showToast(isPaused ? 'Paused everywhere' : 'Resumed everywhere');
}

function toggleImagesEnabled(e) {
    const isChecked = e.target.checked;
    state.enableImages = isChecked;
    if (state.globalSettings) {
        state.globalSettings.enableImages = isChecked;
    }
    browser.storage.local.set({ enableImages: isChecked }).catch(console.error);

    if (currentScope === 'site' && state.hostname) {
        if (!state.siteSettings) state.siteSettings = {};
        if (!state.siteSettings[state.hostname]) {
            state.siteSettings[state.hostname] = {};
        }
        state.siteSettings[state.hostname].enableImages = isChecked;
        browser.storage.local.set({ siteSettings: state.siteSettings }).catch(console.error);
    }
    saveState();
    broadcastChanges();
    showToast(isChecked ? 'Image enhance on' : 'Image enhance off');
}

function togglePerformanceMode(e) {
    state.performanceMode = e.target.checked;
    updateSlidersUI();
    updateFooterStatus();
    saveState();
    broadcastChanges();
    showToast(state.performanceMode ? 'Performance mode on' : 'Quality mode on');
}

function toggleCompressor(e) {
    state.audioCompressor = e.target.checked;
    saveState();
    broadcastChanges();
}

function toggleHud(e) {
    const isChecked = e.target.checked;
    state.enableHud = isChecked;
    if (state.globalSettings) {
        state.globalSettings.enableHud = isChecked;
    }
    browser.storage.local.set({
        enableHud: isChecked,
        hudDefaultOffMigrated: true,
        hudDefaultOffMigratedV2: true
    }).catch(console.error);
    saveState();
    broadcastChanges();

    const hudMsg = { type: 'SET_HUD_ENABLED', enabled: isChecked };
    if (activeTabId) {
        browser.tabs.sendMessage(activeTabId, hudMsg).catch(() => {});
    } else {
        browser.tabs.query({ active: true, currentWindow: true }).then(tabs => {
            if (tabs[0]?.id) browser.tabs.sendMessage(tabs[0].id, hudMsg).catch(() => {});
        });
    }

    showToast(isChecked ? 'HUD enabled' : 'HUD disabled');
}

function handleAspectChange(e) {
    state.aspectRatio = e.target.value;
    saveState();
    broadcastChanges();
}

function handleAudioBoostInput(e) {
    state.audioBoost = parseInt(e.target.value, 10);
    const label = document.getElementById('audioBoost-value');
    if (label) label.textContent = `${state.audioBoost}%`;
    updateSliderFill(e.target);
    broadcastChanges();
    debouncedSave();
}

function handlePresetClick(e) {
    const item = e.target.closest('.preset-item');
    if (!item) return;

    const name = item.dataset.preset;
    if (!name || name === currentPresetName) return;

    currentPresetName = name;
    updatePresetButtonsUI();
    updateSlidersUI();
    updateSelectsUI();
    broadcastChanges();
    saveState();
}

function handlePresetRightClick(e) {
    e.preventDefault();
    const btn = e.target.closest('.preset-btn');
    if (!btn) return;

    const item = btn.closest('.preset-item');
    const key = item.dataset.preset;

    const originalName = state.presetNames[key] || DEFAULT_PRESET_NAMES[key] || key;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'preset-rename-input';
    input.value = originalName;

    btn.textContent = '';
    btn.appendChild(input);
    input.focus();
    input.select();

    const commit = () => {
        let newName = input.value.trim();
        const factoryDefault = DEFAULT_PRESET_NAMES[key] || key;
        if (!newName) newName = factoryDefault;

        state.presetNames[key] = newName;
        browser.storage.local.set({ presetNames: state.presetNames }).catch(console.error);
        renderPresetButtons();
    };

    input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
            ev.preventDefault();
            input.blur();
        }
        if (ev.key === 'Escape') {
            ev.preventDefault();
            input.value = originalName;
            input.blur();
        }
    });

    input.addEventListener('blur', commit, { once: true });
    input.addEventListener('click', (ev) => ev.stopPropagation());
}

const debouncedSave = debounce(saveState, 300);

function handleSliderInput(e) {
    const key = e.target.id;
    const val = parseInt(e.target.value, 10);

    if (state.presets[currentPresetName]) {
        state.presets[currentPresetName][key] = val;
    }

    if (currentScope === 'site' && state.hostname) {
        if (!state.siteSettings) state.siteSettings = {};
        if (!state.siteSettings[state.hostname]) {
            state.siteSettings[state.hostname] = {
                enabled: state.enabled,
                enableImages: state.enableImages,
                activePreset: currentPresetName,
                presets: state.presets,
                performanceMode: state.performanceMode,
                aspectRatio: state.aspectRatio,
                audioBoost: state.audioBoost,
                audioCompressor: state.audioCompressor,
                presetNames: state.presetNames
            };
        }
        updateTabsUI();
    }

    updateValueDisplay(key, val, document.getElementById(`${key}-value`));
    updateSliderFill(e.target);

    if (key === 'warmth') updateWarmthModeState();

    broadcastChanges();
    debouncedSave();
}

function handleSliderDblClick(e) {
    const key = e.target.id;
    const factory = PRESET_DEFAULTS[currentPresetName] || PRESET_DEFAULTS.balanced;
    const defVal = factory[key] !== undefined ? factory[key] : (SLIDER_RANGES[key]?.def ?? 0);

    e.target.value = defVal;

    if (state.presets[currentPresetName]) {
        state.presets[currentPresetName][key] = defVal;
    }

    updateValueDisplay(key, defVal, document.getElementById(`${key}-value`));
    updateSliderFill(e.target);

    if (key === 'warmth') updateWarmthModeState();

    broadcastChanges();
    saveState();
}

function makeValueDisplayEditable(labelEl, sliderId) {
    labelEl.addEventListener('click', () => {
        const slider = document.getElementById(sliderId);
        if (!slider || slider.disabled) return;

        const isGamma = sliderId === 'gamma';
        const currentVal = parseInt(slider.value, 10);
        const input = document.createElement('input');
        input.type = 'number';
        input.className = 'control-val-input';
        input.value = isGamma ? (currentVal / 100).toFixed(2) : currentVal;
        input.min = isGamma ? (parseInt(slider.min, 10) / 100).toString() : slider.min;
        input.max = isGamma ? (parseInt(slider.max, 10) / 100).toString() : slider.max;
        if (isGamma) input.step = '0.05';

        labelEl.replaceWith(input);
        input.focus();
        input.select();

        const commitValue = () => {
            const raw = parseFloat(input.value);
            let newVal = Number.isFinite(raw) ? (isGamma ? Math.round(raw * 100) : Math.round(raw)) : currentVal;
            newVal = clamp(newVal, parseInt(slider.min, 10), parseInt(slider.max, 10));

            slider.value = newVal;
            if (state.presets[currentPresetName]) {
                state.presets[currentPresetName][sliderId] = newVal;
            }

            labelEl.textContent = '';
            input.replaceWith(labelEl);
            updateValueDisplay(sliderId, newVal, labelEl);
            updateSliderFill(slider);

            if (sliderId === 'warmth') updateWarmthModeState();

            broadcastChanges();
            saveState();
        };

        input.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') input.blur();
            if (ev.key === 'Escape') {
                input.value = isGamma ? (currentVal / 100).toFixed(2) : currentVal;
                input.blur();
            }
        });

        input.addEventListener('blur', commitValue, { once: true });
    });
}

function broadcastChanges() {
    const payload = {
        type: 'UPDATE_SETTINGS',
        settings: {
            enabled: state.globalPaused ? false : state.enabled,
            globalPaused: Boolean(state.globalPaused),
            enableImages: state.enableImages,
            activePreset: currentPresetName,
            presets: state.presets,
            presetNames: state.presetNames,
            presetVersion: PRESET_VERSION,
            performanceMode: state.performanceMode,
            aspectRatio: state.aspectRatio,
            audioBoost: state.audioBoost,
            audioCompressor: state.audioCompressor,
            enableHud: Boolean(state.enableHud),
            themeColor: state.themeColor || '#ff9800',
            popupSize: state.popupSize || 'compact'
        },
        ignoreStorage: true
    };

    if (activeTabId) {
        browser.tabs.sendMessage(activeTabId, payload).catch(() => {});
    } else {
        getActiveTab().then(tab => {
            if (tab?.id) {
                activeTabId = tab.id;
                browser.tabs.sendMessage(activeTabId, payload).catch(() => {});
            }
        }).catch(() => {});
    }
}

function handleSelectChange(e) {
    const key = e.target.id;
    if (state.presets[currentPresetName]) {
        state.presets[currentPresetName][key] = e.target.value;
    }

    updatePresetButtonsUI();
    saveState();
    broadcastChanges();
}

function switchCategory(targetViewId) {
    document.querySelectorAll('.category-tab').forEach(btn => {
        const isActive = btn.dataset.target === targetViewId;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', String(isActive));
    });
    document.querySelectorAll('.category-view').forEach(view => {
        view.classList.toggle('hidden', view.id !== targetViewId);
    });
}

function switchSubTab(subTarget) {
    document.querySelectorAll('.subtab-btn').forEach(btn => {
        const isActive = btn.dataset.sub === subTarget;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', String(isActive));
    });
    document.querySelectorAll('.adjust-subview').forEach(view => {
        view.classList.toggle('hidden', view.id !== subTarget);
    });
}

function exportSettings() {
    browser.storage.local.get(STORAGE_KEYS).then(data => {
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `video-enhancer-settings-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);

        showToast('Settings exported');
    }).catch(err => {
        console.error('Export error:', err);
        showToast('Export failed');
    });
}

async function applyImportedJson(text) {
    const data = JSON.parse(text);

    if (data.presets) {
        data.presets = validateAllPresets(data.presets, data.presetVersion || PRESET_VERSION);
    }
    data.presetVersion = PRESET_VERSION;
    if (data.presetNames) {
        const cleaned = {};
        for (const [k, v] of Object.entries(data.presetNames)) {
            if (typeof v === 'string') {
                cleaned[k] = v.slice(0, 30);
            }
        }
        data.presetNames = cleaned;
    }
    if (data.activePreset && !data.presets?.[data.activePreset] && !PRESET_DEFAULTS[data.activePreset]) {
        data.activePreset = DEFAULT_ACTIVE_PRESET;
    }
    migrateDefaultHudOff(data);

    await browser.storage.local.set(data);
    await loadState();
    updateAllUI();
    broadcastChanges();
    showToast('Settings imported');
}

function openFileImportPicker() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';

    input.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
            const text = await file.text();
            await applyImportedJson(text);
        } catch (err) {
            console.error('Import error:', err);
            showToast('Invalid settings file');
        }
    });

    input.click();
}

function importSettings() {
    const isFirefox = typeof navigator !== 'undefined' && navigator.userAgent.includes('Firefox');
    const inImportTab = window.location.search.includes('import=1');
    if (isFirefox && !inImportTab && typeof browser !== 'undefined' && browser.tabs?.create && browser.runtime?.getURL) {
        browser.tabs.create({ url: browser.runtime.getURL('popup.html?import=1') }).catch(console.error);
        return;
    }
    openFileImportPicker();
}

let toastTimeout = null;
function showToast(message) {
    let toast = document.getElementById('toast');
    if (!toast) return;

    clearTimeout(toastTimeout);
    toast.textContent = '';
    const span = document.createElement('span');
    span.textContent = message;
    toast.appendChild(span);
    toast.classList.add('visible');
    toastTimeout = setTimeout(() => toast.classList.remove('visible'), 2000);
}

function getContrastColor(hexColor) {
    if (!hexColor) return '#000000';
    let hex = hexColor.replace('#', '');
    if (hex.length === 3) {
        hex = hex.split('').map(c => c + c).join('');
    }
    const r = parseInt(hex.substring(0, 2), 16) || 0;
    const g = parseInt(hex.substring(2, 4), 16) || 0;
    const b = parseInt(hex.substring(4, 6), 16) || 0;
    const yiq = (r * 299 + g * 587 + b * 114) / 1000;
    return yiq >= 140 ? '#000000' : '#ffffff';
}

function hexToHsl(hex) {
    let c = (hex || '#ff9800').replace('#', '');
    if (c.length === 3) c = c.split('').map(x => x + x).join('');
    const r = (parseInt(c.substring(0, 2), 16) || 0) / 255;
    const g = (parseInt(c.substring(2, 4), 16) || 0) / 255;
    const b = (parseInt(c.substring(4, 6), 16) || 0) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0;
    const l = (max + min) / 2;
    if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        h /= 6;
    }
    return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
}

function hslToHex(h, s, l) {
    s /= 100;
    l /= 100;
    const k = n => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = n => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1))))).toString(16).padStart(2, '0');
    return `#${f(0)}${f(8)}${f(4)}`;
}

function syncHslSlidersFromHex(hex) {
    const { h, s, l } = hexToHsl(hex);
    const clampedL = Math.max(20, Math.min(85, l));
    const hEl = document.getElementById('hsl-hue');
    const sEl = document.getElementById('hsl-sat');
    const lEl = document.getElementById('hsl-lit');
    if (hEl) hEl.value = h;
    if (sEl) sEl.value = s;
    if (lEl) lEl.value = clampedL;
    const hVal = document.getElementById('hsl-hue-val');
    const sVal = document.getElementById('hsl-sat-val');
    const lVal = document.getElementById('hsl-lit-val');
    if (hVal) hVal.textContent = `${h}°`;
    if (sVal) sVal.textContent = `${s}%`;
    if (lVal) lVal.textContent = `${clampedL}%`;
}

function normalizeHexInput(raw) {
    if (typeof raw !== 'string') return null;
    let cleaned = raw.trim().replace(/^#+/, '');
    if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
        cleaned = cleaned.split('').map(c => c + c).join('');
    }
    if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return null;
    return `#${cleaned.toLowerCase()}`;
}

function applyThemeColor(color, shouldSave = false, notifyToast = true) {
    if (!color) return;
    state.themeColor = color;
    const textColor = getContrastColor(color);
    document.documentElement.style.setProperty('--accent-color', color);
    document.documentElement.style.setProperty('--accent-text', textColor);
    document.body.style.setProperty('--accent-color', color);
    document.body.style.setProperty('--accent-text', textColor);

    const norm = color.toLowerCase();
    document.querySelectorAll('.theme-swatch').forEach(sw => {
        sw.classList.toggle('active', (sw.dataset.color || '').toLowerCase() === norm);
    });

    syncHslSlidersFromHex(norm);

    const dot = document.getElementById('theme-custom-dot');
    if (dot) {
        dot.style.background = color;
    }

    const hexInput = document.getElementById('theme-hex-label');
    if (hexInput && document.activeElement !== hexInput) {
        hexInput.value = norm.toUpperCase();
    }

    document.querySelectorAll('input[type="range"]:not(.hsl-hue-bar)').forEach(updateSliderFill);

    if (shouldSave) {
        browser.storage.local.set({ themeColor: color }).catch(console.error);
        broadcastChanges();
        if (notifyToast) {
            showToast('Theme updated');
        }
    }
}

function applyPopupSize(size, shouldSave = false) {
    const validSizes = ['compact', 'comfortable', 'large'];
    const resolved = validSizes.includes(size) ? size : 'compact';
    state.popupSize = resolved;
    document.body.classList.remove('size-compact', 'size-comfortable', 'size-large');
    document.body.classList.add(`size-${resolved}`);
    const select = document.getElementById('popupSize');
    if (select && select.value !== resolved) select.value = resolved;
    if (shouldSave) {
        browser.storage.local.set({ popupSize: resolved }).catch(console.error);
        if (state.globalSettings) {
            state.globalSettings.popupSize = resolved;
        }
        showToast(resolved === 'large' ? 'Size: Large (420px)' : (resolved === 'comfortable' ? 'Size: Comfortable (380px)' : 'Size: Compact (340px)'));
    }
}

async function checkRestrictedPage() {
    const restricted = await isRestrictedPage();
    const banner = document.getElementById('restricted-banner');
    if (banner) {
        banner.classList.toggle('visible', Boolean(restricted));
    }
}

function attachEventListeners() {
    document.getElementById('enabled-toggle')?.addEventListener('change', toggleEnabled);
    document.getElementById('global-pause-toggle')?.addEventListener('change', toggleGlobalPause);
    document.getElementById('images-toggle')?.addEventListener('change', toggleImagesEnabled);
    document.getElementById('performance-toggle')?.addEventListener('change', togglePerformanceMode);
    document.getElementById('compressor-toggle')?.addEventListener('change', toggleCompressor);
    document.getElementById('hud-toggle')?.addEventListener('change', toggleHud);
    document.getElementById('aspectRatio')?.addEventListener('change', handleAspectChange);
    document.getElementById('popupSize')?.addEventListener('change', (e) => applyPopupSize(e.target.value, true));
    document.getElementById('audioBoost')?.addEventListener('input', handleAudioBoostInput);

    SLIDER_KEYS.forEach(k => {
        const slider = document.getElementById(k);
        const label = document.getElementById(`${k}-value`);
        if (slider) {
            slider.addEventListener('input', handleSliderInput);
            slider.addEventListener('change', () => saveState());
            slider.addEventListener('dblclick', handleSliderDblClick);
        }
        if (label && slider) {
            makeValueDisplayEditable(label, k);
        }
    });

    document.querySelectorAll('.btn-slider-reset').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const key = btn.dataset.slider;
            if (key === 'audioBoost') {
                const slider = document.getElementById('audioBoost');
                if (slider) {
                    slider.value = 100;
                    state.audioBoost = 100;
                    const label = document.getElementById('audioBoost-value');
                    if (label) label.textContent = '100%';
                    updateSliderFill(slider);
                    broadcastChanges();
                    saveState();
                }
                return;
            }

            const slider = document.getElementById(key);
            if (!slider) return;

            const factory = PRESET_DEFAULTS[currentPresetName] || PRESET_DEFAULTS.balanced;
            const defVal = factory[key] !== undefined ? factory[key] : (SLIDER_RANGES[key]?.def ?? 0);

            slider.value = defVal;
            if (state.presets[currentPresetName]) {
                state.presets[currentPresetName][key] = defVal;
            }

            updateValueDisplay(key, defVal, document.getElementById(`${key}-value`));
            updateSliderFill(slider);

            if (key === 'warmth') updateWarmthModeState();

            broadcastChanges();
            saveState();
        });
    });

    SELECT_KEYS.forEach(k => document.getElementById(k)?.addEventListener('change', handleSelectChange));

    document.getElementById('tab-global')?.addEventListener('click', () => switchScope('global'));
    document.getElementById('tab-site')?.addEventListener('click', () => switchScope('site'));
    document.querySelectorAll('.category-tab').forEach(btn => {
        btn.addEventListener('click', () => switchCategory(btn.dataset.target));
    });

    document.querySelectorAll('.subtab-btn').forEach(btn => {
        btn.addEventListener('click', () => switchSubTab(btn.dataset.sub));
    });

    document.querySelectorAll('.theme-swatch').forEach(sw => {
        sw.addEventListener('click', () => {
            applyThemeColor(sw.dataset.color, true);
        });
    });

    const customColorRow = document.getElementById('custom-color-row');
    const customColorBtn = document.getElementById('btn-custom-color');
    const customChevronBtn = document.getElementById('btn-custom-color-chevron');
    const customColorPanel = document.getElementById('custom-color-panel');
    const toggleCustomColorPanel = () => {
        if (!customColorPanel || !customColorBtn) return;
        const isHidden = customColorPanel.classList.toggle('hidden');
        customColorBtn.setAttribute('aria-expanded', String(!isHidden));
        customColorRow?.classList.toggle('is-expanded', !isHidden);
    };
    customColorBtn?.addEventListener('click', toggleCustomColorPanel);
    customChevronBtn?.addEventListener('click', toggleCustomColorPanel);

    const hexInput = document.getElementById('theme-hex-label');
    if (hexInput) {
        hexInput.addEventListener('focus', () => hexInput.select());
        hexInput.addEventListener('input', () => {
            const parsed = normalizeHexInput(hexInput.value);
            if (parsed) {
                applyThemeColor(parsed, true, false);
            }
        });
        hexInput.addEventListener('change', () => {
            const parsed = normalizeHexInput(hexInput.value);
            if (parsed) {
                hexInput.value = parsed.toUpperCase();
                applyThemeColor(parsed, true, true);
            } else {
                hexInput.value = (state.themeColor || '#ff9800').toUpperCase();
            }
        });
        hexInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                hexInput.blur();
            } else if (e.key === 'Escape') {
                hexInput.value = (state.themeColor || '#ff9800').toUpperCase();
                hexInput.blur();
            }
        });
    }

    const onHslChange = (notifyToast) => {
        const h = parseInt(document.getElementById('hsl-hue')?.value ?? 36, 10);
        const s = parseInt(document.getElementById('hsl-sat')?.value ?? 100, 10);
        const l = parseInt(document.getElementById('hsl-lit')?.value ?? 50, 10);
        applyThemeColor(hslToHex(h, s, l), true, notifyToast);
    };
    ['hsl-hue', 'hsl-sat', 'hsl-lit'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('input', () => onHslChange(false));
            el.addEventListener('change', () => onHslChange(true));
        }
    });

    document.getElementById('btn-reset-preset')?.addEventListener('click', handleResetActivePreset);
    document.getElementById('preset-add-btn')?.addEventListener('click', handleCreateCustomPreset);
    document.getElementById('btn-export')?.addEventListener('click', exportSettings);
    document.getElementById('btn-import')?.addEventListener('click', importSettings);

    document.getElementById('btn-import-choose-file')?.addEventListener('click', openFileImportPicker);

    const dropzone = document.getElementById('import-dropzone');
    if (dropzone) {
        dropzone.addEventListener('dragover', (e) => {
            e.preventDefault();
            dropzone.classList.add('drag-over');
        });
        dropzone.addEventListener('dragleave', () => {
            dropzone.classList.remove('drag-over');
        });
        dropzone.addEventListener('drop', async (e) => {
            e.preventDefault();
            dropzone.classList.remove('drag-over');
            const file = e.dataTransfer?.files?.[0];
            if (!file) return;
            try {
                const text = await file.text();
                await applyImportedJson(text);
            } catch (err) {
                console.error('Import drop error:', err);
                showToast('Invalid settings file');
            }
        });
    }

    document.getElementById('btn-import-apply')?.addEventListener('click', async () => {
        const text = document.getElementById('import-json-text')?.value?.trim();
        if (!text) {
            showToast('Paste exported JSON first');
            return;
        }
        try {
            await applyImportedJson(text);
        } catch (err) {
            console.error('Import error:', err);
            showToast('Invalid settings JSON');
        }
    });

    browser.storage.onChanged.addListener((changes, area) => {
        if (area === 'local') {
            // Avoid interrupting an active slider or text input interaction in popup
            const active = document.activeElement;
            if (active && (active.tagName === 'INPUT' || active.tagName === 'SELECT' || active.tagName === 'TEXTAREA')) {
                return;
            }
            loadState().then(() => {
                updateAllUI();
            }).catch(console.error);
        }
    });
}

async function init() {
    await loadState();
    updateAllUI();
    attachEventListeners();
    checkRestrictedPage();

    if (window.location.search.includes('import=1')) {
        document.body.classList.add('import-tab-mode');
        document.getElementById('import-tab-view')?.classList.remove('hidden');
    }

    setTimeout(() => {
        document.body.classList.remove('preload');
    }, 80);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
