/*
 * Copyright (c) 2026 Chandra Kant (Ronin-CK)
 * All Rights Reserved.
 * This product and its source code are proprietary.
 */

const STYLE_ID = 'firefox-hdr-optimizer-style';
const IMAGE_STYLE_ID = 'firefox-hdr-optimizer-image-style';
const ASPECT_STYLE_ID = 'video-enhancer-aspect-style';
const SVG_FILTER_ID = 'video-enhancer-filter';
const SVG_CONTAINER_ID = 'video-enhancer-svg-container';
const DEBOUNCE_DELAY = 100;
const HUD_IDLE_TIMEOUT = 2500;

const state = {
    currentSharpness: null,
    currentWarmth: null,
    currentWarmthMode: null,
    currentShadowBoost: null,
    currentHighlights: null,
    currentGamma: null,
    currentTint: null,
    currentVibrance: null,
    currentPerformanceMode: false
};

function debounce(fn, delay) {
    let timerId = null;
    return function (...args) {
        clearTimeout(timerId);
        timerId = setTimeout(() => fn.apply(this, args), delay);
    };
}

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

function getNumericValue(value, fallback) {
    const num = parseFloat(value);
    return Number.isFinite(num) ? num : fallback;
}

let _svgElements = null;

function ensureSVGContainer() {
    let container = document.getElementById(SVG_CONTAINER_ID);
    const targetParent = document.fullscreenElement || document.body || document.documentElement;
    if (!targetParent) return null;

    if (!container) {
        container = document.createElement('div');
        container.id = SVG_CONTAINER_ID;
        container.style.cssText = 'position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;opacity:0.01;pointer-events:none;overflow:hidden;z-index:-1;';

        container.innerHTML = `
            <svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" aria-hidden="true" focusable="false" style="position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;opacity:0.01;pointer-events:none;">
                <!-- High-Performance Zero-Copy Linear SVG Pipeline (100% Native WebRender GPU Shaders) -->
                <filter id="video-enhancer-filter" color-interpolation-filters="sRGB" x="0%" y="0%" width="100%" height="100%">
                    <!-- 1. Single-Pass Unified Tone Curve: Combines HDR Shadow Boost & Filmic Highlight Rolloff into a single 1D GPU lookup -->
                    <feComponentTransfer id="ve-tone-transfer" in="SourceGraphic" result="toneOut" x="0%" y="0%" width="100%" height="100%">
                        <feFuncR id="ve-tone-r" type="identity"/>
                        <feFuncG id="ve-tone-g" type="identity"/>
                        <feFuncB id="ve-tone-b" type="identity"/>
                        <feFuncA type="identity"/>
                    </feComponentTransfer>

                    <!-- 2. Perceptual Vibrance Matrix: GPU 5x4 matrix multiply boosting nature/chroma while protecting skin tones -->
                    <feColorMatrix id="ve-vibrance-matrix" in="toneOut" result="vibranceOut" type="matrix" x="0%" y="0%" width="100%" height="100%"
                        values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0"/>
                </filter>
            </svg>
        `;
        targetParent.appendChild(container);
        _svgElements = null;
    } else if (container.parentNode !== targetParent) {
        targetParent.appendChild(container);
    }

    if (!_svgElements || !_svgElements.vMat?.isConnected) {
        _svgElements = {
            filterEl: document.getElementById('video-enhancer-filter'),
            toneTransfer: document.getElementById('ve-tone-transfer'),
            toneR: document.getElementById('ve-tone-r'),
            toneG: document.getElementById('ve-tone-g'),
            toneB: document.getElementById('ve-tone-b'),
            vMat: document.getElementById('ve-vibrance-matrix'),
            sharpBlur: document.getElementById('ve-sharpness-blur'),
            sharpComp: document.getElementById('ve-sharpness-comp')
        };
    }

    return container;
}

function updateSVGFiltersInPlace(sharpness, warmth, warmthMode = WARMTH_MODE.SIMPLE, shadowBoost = 0, highlights = 0, tint = 0, vibrance = 0, performanceMode = false, gamma = 100) {
    if (performanceMode) {
        document.getElementById(SVG_CONTAINER_ID)?.remove();
        _svgElements = null;
        state.currentSharpness = 0;
        state.currentWarmth = 0;
        state.currentWarmthMode = null;
        state.currentShadowBoost = 0;
        state.currentHighlights = 0;
        state.currentGamma = 100;
        state.currentTint = 0;
        state.currentVibrance = 0;
        state.currentPerformanceMode = true;
        return { changed: true, shadowId: null, mainId: null };
    }

    const normSharpness = clamp(Math.round(sharpness), 0, 100);
    const normWarmth = clamp(warmth, -100, 100);
    const normTint = clamp(tint, -100, 100);
    const normShadowBoost = clamp(Math.round(shadowBoost), 0, 100);
    const normHighlights = clamp(Math.round(highlights), 0, 100);
    const normGamma = clamp(Math.round(gamma), 50, 200);
    const normVibrance = clamp(Math.round(vibrance), 0, 100);
    const normMode = warmthMode === "cinematic" ? "cinematic" : "simple";

    // Zero-latency fast path: skip DOM manipulation if parameters have not changed
    if (
        normSharpness === state.currentSharpness &&
        normWarmth === state.currentWarmth &&
        normTint === state.currentTint &&
        normMode === state.currentWarmthMode &&
        normShadowBoost === state.currentShadowBoost &&
        normHighlights === state.currentHighlights &&
        normGamma === state.currentGamma &&
        normVibrance === state.currentVibrance &&
        state.currentPerformanceMode === false
    ) {
        return { changed: false, mainId: SVG_FILTER_ID };
    }

    ensureSVGContainer();
    if (!_svgElements) return { changed: false, mainId: SVG_FILTER_ID };

    const { filterEl, toneR, toneG, toneB, vMat } = _svgElements;

    // 1. Single-Pass Unified Tone Curve: Combines Gamma, HDR Shadow Boost, Filmic Highlight Rolloff & Cinematic Split-Tone into one 1D GPU lookup
    // Lifts low shadows (RGB 5..60) while preserving true black at 0 and cleanly rolling off peaks at 1.0
    const hasSplitTone = normMode === "cinematic" && Math.abs(normWarmth) > 0.5;
    const prevSplitTone = state.currentWarmthMode === "cinematic" && Math.abs(state.currentWarmth || 0) > 0.5;
    if (
        (
            normShadowBoost !== state.currentShadowBoost ||
            normHighlights !== state.currentHighlights ||
            normGamma !== state.currentGamma ||
            hasSplitTone !== prevSplitTone ||
            (hasSplitTone && normWarmth !== state.currentWarmth)
        ) &&
        toneR
    ) {
        if (normShadowBoost <= 0 && normHighlights <= 0 && normGamma === 100 && !hasSplitTone) {
            for (const el of [toneR, toneG, toneB]) {
                if (el) {
                    el.setAttribute("type", "identity");
                    el.removeAttribute("tableValues");
                }
            }
        } else {
            const sbStr = normShadowBoost / 100;
            const hlStr = normHighlights / 100;
            const gammaExp = 100 / normGamma;
            const splitAmt = hasSplitTone ? clamp(normWarmth / 30, -1, 1) * 0.045 : 0;
            const knee = 0.18;
            const ptsR = [];
            const ptsG = [];
            const ptsB = [];

            for (let i = 0; i <= 32; i++) {
                const x = i / 32.0;
                let y = normGamma !== 100 ? Math.pow(x, gammaExp) : x;

                // Shadow lift: smooth bell-curve peaking in deep shadows, 0 at pure black & white
                if (sbStr > 0 && x > 0.0 && x < 1.0) {
                    const lift = Math.sqrt(x) * Math.pow(1.0 - x, 2.0) * 2.3;
                    y += sbStr * 0.55 * lift;
                }

                // Highlight rolloff: soft filmic shoulder compression above knee
                if (hlStr > 0 && x > knee) {
                    const t = (x - knee) / (1.0 - knee);
                    const compression = hlStr * 0.40 * Math.pow(t, 1.35);
                    y = Math.max(y - compression, knee);
                }

                y = Math.max(0.0, Math.min(1.0, y));
                if (splitAmt !== 0) {
                    // Cool teal shadows, warm amber highlights; anchored at input x = 0 (black), 0.5 (midtone), and 1.0 (white)
                    const split = Math.sin(x * Math.PI * 2);
                    ptsR.push(Math.max(0.0, Math.min(1.0, y - splitAmt * split)).toFixed(4));
                    ptsG.push(Math.max(0.0, Math.min(1.0, y - splitAmt * 0.15 * split)).toFixed(4));
                    ptsB.push(Math.max(0.0, Math.min(1.0, y + splitAmt * split)).toFixed(4));
                } else {
                    const val = y.toFixed(4);
                    ptsR.push(val);
                    ptsG.push(val);
                    ptsB.push(val);
                }
            }

            const strR = ptsR.join(" ");
            const strG = hasSplitTone ? ptsG.join(" ") : strR;
            const strB = hasSplitTone ? ptsB.join(" ") : strR;
            const channelTables = [[toneR, strR], [toneG, strG], [toneB, strB]];
            for (const [el, tableValuesStr] of channelTables) {
                if (el) {
                    el.setAttribute("type", "table");
                    el.setAttribute("tableValues", tableValuesStr);
                }
            }
        }
    }

    // 2. Perceptual Vibrance Matrix Update
    if (vMat && normVibrance !== state.currentVibrance) {
        if (normVibrance <= 0) {
            vMat.setAttribute("values", "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0");
        } else {
            const v = normVibrance / 100;
            // Rows sum to 1.0 (strict luminance neutrality, zero shift on pure gray/white).
            // Restrains red gain (0.25) to protect skin tones while expanding nature & sky chrominance (0.35 green, 0.28 blue).
            const r1 = 1 + (0.25 * v);
            const r2 = -0.15 * v;
            const r3 = -0.10 * v;

            const g1 = -0.12 * v;
            const g2 = 1 + (0.35 * v);
            const g3 = -0.23 * v;

            const b1 = -0.10 * v;
            const b2 = -0.18 * v;
            const b3 = 1 + (0.28 * v);

            vMat.setAttribute("values", [
                r1.toFixed(4), r2.toFixed(4), r3.toFixed(4), "0", "0",
                g1.toFixed(4), g2.toFixed(4), g3.toFixed(4), "0", "0",
                b1.toFixed(4), b2.toFixed(4), b3.toFixed(4), "0", "0",
                "0", "0", "0", "1", "0"
            ].join(" "));
        }
    }

    // 3. Dynamic GPU Unsharp-Mask Sharpness (Zero Spatial Overhead when <= 0)
    if (normSharpness !== state.currentSharpness) {
        const targetFilter = filterEl || document.getElementById("video-enhancer-filter");
        if (targetFilter) {
            let blurEl = document.getElementById("ve-sharpness-blur");
            let compEl = document.getElementById("ve-sharpness-comp");

            if (normSharpness <= 0) {
                if (blurEl) blurEl.remove();
                if (compEl) compEl.remove();
                _svgElements.sharpBlur = null;
                _svgElements.sharpComp = null;
            } else {
                if (!blurEl) {
                    blurEl = document.createElementNS("http://www.w3.org/2000/svg", "feGaussianBlur");
                    blurEl.id = "ve-sharpness-blur";
                    blurEl.setAttribute("in", "vibranceOut");
                    blurEl.setAttribute("result", "sharpnessBlur");
                    blurEl.setAttribute("stdDeviation", "0.7");
                    blurEl.setAttribute("edgeMode", "duplicate");
                    targetFilter.appendChild(blurEl);
                    _svgElements.sharpBlur = blurEl;
                }
                if (!compEl) {
                    compEl = document.createElementNS("http://www.w3.org/2000/svg", "feComposite");
                    compEl.id = "ve-sharpness-comp";
                    compEl.setAttribute("in", "vibranceOut");
                    compEl.setAttribute("in2", "sharpnessBlur");
                    compEl.setAttribute("operator", "arithmetic");
                    compEl.setAttribute("k1", "0");
                    compEl.setAttribute("k4", "0");
                    compEl.setAttribute("x", "0%");
                    compEl.setAttribute("y", "0%");
                    compEl.setAttribute("width", "100%");
                    compEl.setAttribute("height", "100%");
                    targetFilter.appendChild(compEl);
                    _svgElements.sharpComp = compEl;
                }

                const strength = (normSharpness / 100) * 1.5;
                compEl.setAttribute("k2", (1 + strength).toFixed(4));
                compEl.setAttribute("k3", (-strength).toFixed(4));
            }
        }
    }

    state.currentSharpness = normSharpness;
    state.currentWarmth = normWarmth;
    state.currentTint = normTint;
    state.currentWarmthMode = normMode;
    state.currentShadowBoost = normShadowBoost;
    state.currentHighlights = normHighlights;
    state.currentGamma = normGamma;
    state.currentVibrance = normVibrance;
    state.currentPerformanceMode = false;

    return { changed: true, mainId: SVG_FILTER_ID };
}

function buildFilterString(values, performanceMode = false) {
    const brightness = getNumericValue(values.brightness, 100);
    const contrast = getNumericValue(values.contrast, 100);
    const saturate = getNumericValue(values.saturate, 100);
    const vibrance = getNumericValue(values.vibrance, 0);
    const sharpness = parseInt(values.sharpness ?? 0, 10);
    const shadowBoost = getNumericValue(values.shadowBoost, 0);
    const highlights = getNumericValue(values.highlights, 0);
    const gamma = getNumericValue(values.gamma, 100);

    // In performanceMode (where SVG vibrance matrix is disabled), provide a lightweight CSS saturation boost fallback
    const effectiveSaturate = performanceMode ? saturate + (vibrance * 0.30) : saturate;

    const warmth = getNumericValue(values.warmth, 0);
    const warmthMode = values.warmthMode === WARMTH_MODE.CINEMATIC ? WARMTH_MODE.CINEMATIC : WARMTH_MODE.SIMPLE;
    const tint = getNumericValue(values.tint, 0);
    const hasCinematicSplitTone = !performanceMode && warmthMode === WARMTH_MODE.CINEMATIC && Math.abs(warmth) > 0.5;

    const filters = [];

    // Unified single-pass SVG filter: only inject when detail, color, or tone curve features are active
    const needsSvg = !performanceMode && (
        shadowBoost > 0.5 ||
        sharpness > 0 ||
        highlights > 0.5 ||
        Math.abs(gamma - 100) >= 1 ||
        hasCinematicSplitTone ||
        vibrance > 0.5
    );
    if (needsSvg) {
        filters.push(`url(#${SVG_FILTER_ID})`);
    }

    filters.push(
        `brightness(${brightness.toFixed(2)}%)`,
        `contrast(${contrast.toFixed(2)}%)`,
        `saturate(${effectiveSaturate.toFixed(2)}%)`
    );

    // Instant pure CSS GPU color temperature & tint for zero-latency 60fps response
    if (Math.abs(warmth) > 0.5) {
        const cssWarmth = hasCinematicSplitTone ? warmth * 0.5 : warmth;
        if (cssWarmth > 0) {
            const sepiaPct = clamp(cssWarmth * 0.45, 0, 50).toFixed(2);
            const hueDeg = (-cssWarmth * 0.4).toFixed(2);
            filters.push(`sepia(${sepiaPct}%)`, `hue-rotate(${hueDeg}deg)`);
        } else {
            const hueDeg = (cssWarmth * 0.8).toFixed(2);
            filters.push(`hue-rotate(${hueDeg}deg)`);
        }
    }

    if (Math.abs(tint) > 0.5) {
        const tintHue = (tint * 0.5).toFixed(2);
        filters.push(`hue-rotate(${tintHue}deg)`);
    }

    return filters.join(" ");
}

function buildImageFilterString(values, performanceMode = false) {
    return buildFilterString(values, performanceMode);
}

let _videoStyleTag = null;
let _cachedVideoFilter = null;
let _imageStyleTag = null;
let _cachedImageFilter = null;
let _lastEnableImages = null;
let _lastAspectRatio = null;
let _lastAudioBoost = null;
let _lastAudioCompressor = null;

function ensureVideoStyleTag() {
    if (!_videoStyleTag || !_videoStyleTag.isConnected) {
        _videoStyleTag = document.getElementById(STYLE_ID);
        if (!_videoStyleTag) {
            _videoStyleTag = document.createElement('style');
            _videoStyleTag.id = STYLE_ID;
            _videoStyleTag.textContent = `
                :root {
                    --ve-video-filter: none;
                }
                video, .html5-main-video, .video-stream, .html5-video-player video,
                [class*="player"] video, [data-player] video {
                    filter: var(--ve-video-filter) !important;
                }
            `;
            const target = document.head || document.documentElement;
            target.appendChild(_videoStyleTag);
        }
    }
    return _videoStyleTag;
}

let _iframeHasContentScript = false;

function isSearchEnginePage() {
    try {
        const host = window.location.hostname.toLowerCase();
        if (host.includes('youtube.com')) return false;
        return (
            host === 'www.google.com' ||
            host === 'google.com' ||
            host.startsWith('www.google.') ||
            host.startsWith('google.') ||
            host.includes('.google.') ||
            host.endsWith('.google.com') ||
            host === 'bing.com' ||
            host === 'www.bing.com' ||
            host === 'duckduckgo.com' ||
            host === 'www.duckduckgo.com' ||
            host.includes('search.yahoo.') ||
            host.includes('yandex.') ||
            host.includes('baidu.com') ||
            host.includes('ecosia.org') ||
            host.includes('kagi.com') ||
            host.includes('startpage.com')
        );
    } catch (_) {
        return false;
    }
}

function hasVideoInCurrentFrame() {
    if (isSearchEnginePage()) return false;
    const videos = document.querySelectorAll('video');
    for (let i = 0; i < videos.length; i++) {
        const v = videos[i];
        const rect = v.getBoundingClientRect();
        if (rect.width >= 160 && rect.height >= 90) {
            const style = window.getComputedStyle(v);
            if (style.display !== 'none' && style.visibility !== 'hidden' && parseFloat(style.opacity || '1') > 0) {
                return true;
            }
        }
    }
    return false;
}

function hasPlayingVideoInCurrentFrame() {
    if (isSearchEnginePage()) return false;
    const videos = document.querySelectorAll('video');
    for (let i = 0; i < videos.length; i++) {
        const v = videos[i];
        const rect = v.getBoundingClientRect();
        if (rect.width >= 160 && rect.height >= 90) {
            const style = window.getComputedStyle(v);
            if (style.display !== 'none' && style.visibility !== 'hidden' && parseFloat(style.opacity || '1') > 0) {
                if ((!v.paused || v.currentTime > 0) && !v.ended) {
                    return true;
                }
            }
        }
    }
    return false;
}

let _iframeHasVideo = false;
let _iframeHudDesired = false;
let _iframeMouseBridgeBound = false;
let _iframeInteractBridgeBound = false;

function postToTopFrames(msg, allowRuntimeFallback = true) {
    let posted = false;
    try {
        window.top.postMessage(msg, '*');
        posted = true;
    } catch (_) {}
    if (window.parent !== window.top) {
        try {
            window.parent.postMessage(msg, '*');
            posted = true;
        } catch (_) {}
    }
    if ((!posted || allowRuntimeFallback) && typeof browser !== 'undefined' && browser.runtime?.sendMessage) {
        try {
            browser.runtime.sendMessage(msg).catch(() => {});
        } catch (_) {}
    }
}

function syncIframeHudBridge(enableHud = _iframeHudDesired) {
    if (window.top === window.self || isSearchEnginePage()) return;
    _iframeHudDesired = Boolean(enableHud);

    if ((_iframeHudDesired || _iframeHasVideo) && !_iframeInteractBridgeBound) {
        _iframeInteractBridgeBound = true;

        window.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' || e.key === 'Esc' || e.keyCode === 27) {
                if (_iframeHudDesired) {
                    postToTopFrames({ type: 'VE_ESCAPE_PRESSED' }, true);
                }
                return;
            }
            if (e.altKey && e.shiftKey && (e.key === 'H' || e.key === 'h')) {
                if (!_iframeHudDesired) return;
                e.preventDefault();
                e.stopPropagation();
                postToTopFrames({ type: 'VE_TOGGLE_HUD' }, true);
                return;
            }
            if (!e.altKey && !e.ctrlKey && !e.metaKey) {
                let direction = 0;
                if (e.key === '[' || e.key === '{') direction = -1;
                else if (e.key === ']' || e.key === '}') direction = 1;
                if (direction !== 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    postToTopFrames({ type: 'VE_CYCLE_PRESET', direction }, true);
                }
            }
        }, true);

        window.addEventListener('pointerdown', (e) => {
            if (_iframeHudDesired && e.button === 0) {
                postToTopFrames({ type: 'VE_CLICK_OUTSIDE' }, true);
            }
        }, true);
    }

    if (_iframeHudDesired && _iframeHasVideo && !_iframeMouseBridgeBound) {
        _iframeMouseBridgeBound = true;
        let lastMouseNotify = 0;
        const notifyTopMouse = () => {
            if (!_iframeHudDesired) return;
            const now = Date.now();
            if (now - lastMouseNotify > 60) {
                lastMouseNotify = now;
                // Prefer direct postMessage across frames so mouse movement never wakes the background worker
                postToTopFrames({ type: 'VE_MOUSE_ACTIVITY' }, false);
            }
        };
        ['pointermove', 'mousemove', 'pointerenter', 'pointerover', 'pointerdown', 'touchstart', 'wheel'].forEach(evt => {
            window.addEventListener(evt, notifyTopMouse, { capture: true, passive: true });
        });
    }
}

function announceIframeActive() {
    if (window.top === window.self) return;
    if (isSearchEnginePage()) return;
    const hasVid = hasVideoInCurrentFrame() || hasPlayingVideoInCurrentFrame();
    if (!hasVid) return;
    _iframeHasVideo = true;
    syncIframeHudBridge();
    postToTopFrames({ type: 'VE_IFRAME_ACTIVE', hasVideo: true }, false);
}

if (window.top !== window.self && !isSearchEnginePage()) {
    announceIframeActive();
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', announceIframeActive, { once: true });
    }
    ['play', 'playing', 'loadeddata', 'canplay'].forEach(evt => {
        document.addEventListener(evt, announceIframeActive, { capture: true, passive: true });
    });
}

window.addEventListener('message', (event) => {
    if (event.data?.type === 'VE_MOUSE_ACTIVITY') {
        if (window.top !== window.self) {
            try { window.top.postMessage({ type: 'VE_MOUSE_ACTIVITY' }, '*'); } catch (_) {}
            try { window.parent.postMessage({ type: 'VE_MOUSE_ACTIVITY' }, '*'); } catch (_) {}
        }
        if (hudController) {
            hudController._hasIframeMouseActivity = true;
            hudController.handleMouseMove();
        }
        return;
    }
    if (event.data?.type === 'VE_ESCAPE_PRESSED') {
        if (hudController?.isOpen) {
            hudController.closeTweakPanel();
        }
        return;
    }
    if (event.data?.type === 'VE_CLICK_OUTSIDE') {
        if (hudController?.isOpen) {
            hudController.closeTweakPanel();
        }
        return;
    }
    if (event.data?.type === 'VE_TOGGLE_HUD') {
        if (hudController) {
            hudController.toggleTweakPanel();
        }
        return;
    }
    if (event.data?.type === 'VE_CYCLE_PRESET') {
        if (hudController && typeof event.data.direction === 'number') {
            hudController.cyclePreset(event.data.direction);
        }
        return;
    }
    if ((event.data?.type === 'VE_IFRAME_ACTIVE' || event.data?.type === 'VE_IFRAME_READY') && event.data?.hasVideo) {
        _iframeHasContentScript = true;
        const playerIframe = findVideoPlayerIframe();
        if (playerIframe) {
            playerIframe.style.removeProperty('filter');
        }
    }
});

if (window.top === window.self) {
    const notifyIframesFullscreen = () => {
        const isFS = Boolean(document.fullscreenElement);
        const iframes = document.querySelectorAll('iframe');
        for (let i = 0; i < iframes.length; i++) {
            try {
                iframes[i].contentWindow?.postMessage({
                    type: 'VE_PARENT_FULLSCREEN_CHANGE',
                    isFullscreen: isFS
                }, '*');
            } catch (_) {}
        }
    };
    document.addEventListener('fullscreenchange', notifyIframesFullscreen, { passive: true });
    document.addEventListener('webkitfullscreenchange', notifyIframesFullscreen, { passive: true });
}

function findVideoPlayerIframe() {
    if (isSearchEnginePage()) return null;
    if (!document.querySelector('iframe')) return null;

    const selectors = [
        'iframe[src*="youtube.com/embed"]', 'iframe[src*="youtube-nocookie.com/embed"]',
        'iframe[src*="player.vimeo.com"]', 'iframe[src*="dailymotion.com/embed"]',
        'iframe[src*="twitch.tv"]', 'iframe[src*="streamable.com"]',
        'iframe[src*="bilibili.com"]', 'iframe[src*="bilibili.tv"]',
        'iframe[src*="flixcloud"]', 'iframe[src*="megacloud"]', 'iframe[src*="rapid-cloud"]',
        'iframe[src*="streamtape"]', 'iframe[src*="vidsrc"]', 'iframe[src*="vidcloud"]',
        'iframe[src*="mp4upload"]', 'iframe[src*="streamwish"]', 'iframe[src*="filemoon"]',
        'iframe[src*="embed"]', 'iframe[src*="player"]', 'iframe[src*="anime"]',
        'iframe[src*="stream"]', 'iframe[src*="video"]', 'iframe[src*="/e/"]', 'iframe[src*="/v/"]',
        'iframe[allowfullscreen]', 'iframe[allow*="fullscreen"]',
        'iframe#video-player', 'iframe.video-player', 'iframe[id*="video-player"]', 'iframe[class*="video-player"]',
        'iframe[id*="player"]', 'iframe[class*="player"]',
        '#video-player iframe', '.video-player iframe',
        '#watch-player iframe', '#player-wrapper iframe',
        '#player iframe', '.player iframe', '.video-wrapper iframe', '#video-wrapper iframe',
        '[class*="player"] iframe', '[id*="player"] iframe'
    ];

    const isNonPlayerFrame = (frame) => {
        if (!frame || frame.nodeName !== 'IFRAME') return true;
        const id = (frame.id || '').toLowerCase();
        const className = (typeof frame.className === 'string' ? frame.className : '').toLowerCase();
        const src = (frame.src || frame.getAttribute('src') || '').toLowerCase();
        const idAndClass = `${id} ${className}`;
        return (
            idAndClass.includes('ad-') ||
            idAndClass.includes('ads-') ||
            idAndClass.includes('banner') ||
            idAndClass.includes('disqus') ||
            idAndClass.includes('chat') ||
            src.includes('doubleclick') ||
            src.includes('googleads') ||
            src.includes('googletagmanager') ||
            src.includes('recaptcha') ||
            src.includes('analytics') ||
            src.includes('disqus') ||
            src.includes('facebook.com') ||
            src.includes('twitter.com')
        );
    };

    const isFrameVisibleAndSized = (frame) => {
        const rect = frame.getBoundingClientRect();
        if (rect.width < 240 || rect.height < 140) return false;
        const style = window.getComputedStyle(frame);
        return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
    };

    // 1. Try high-priority selectors
    try {
        const matched = document.querySelectorAll(selectors.join(', '));
        for (let i = 0; i < matched.length; i++) {
            const frame = matched[i];
            if (!isNonPlayerFrame(frame) && isFrameVisibleAndSized(frame)) {
                return frame;
            }
        }
    } catch (_) {}

    // 2. Fallback: inspect all iframes, pick largest visible non-ad iframe
    const allIframes = document.querySelectorAll('iframe');
    let bestFrame = null;
    let maxArea = 0;
    for (let i = 0; i < allIframes.length; i++) {
        const frame = allIframes[i];
        if (isNonPlayerFrame(frame) || !isFrameVisibleAndSized(frame)) continue;
        const rect = frame.getBoundingClientRect();
        const area = rect.width * rect.height;
        if (area > maxArea) {
            maxArea = area;
            bestFrame = frame;
        }
    }
    return bestFrame;
}

function updateVideoStyle(filterValue, forceRepaint = false, iframeFilterValue = filterValue) {
    const applyIframeFilter = (cssFilter) => {
        const playerIframe = findVideoPlayerIframe();
        if (!playerIframe) return;
        if (cssFilter === 'none') {
            if (playerIframe.style.getPropertyValue('filter')) {
                playerIframe.style.removeProperty('filter');
            }
        } else if (playerIframe.style.getPropertyValue('filter') !== cssFilter) {
            playerIframe.style.setProperty('filter', cssFilter, 'important');
        }
    };

    if (filterValue === _cachedVideoFilter && !forceRepaint) {
        if (!_iframeHasContentScript && !document.querySelector('video, .html5-main-video')) {
            applyIframeFilter(iframeFilterValue);
        }
        return;
    }
    _cachedVideoFilter = filterValue;

    ensureVideoStyleTag();

    // 1. Instant CSS variable on :root - zero CSS reparsing, immediate GPU compositor uniform update
    document.documentElement.style.setProperty('--ve-video-filter', filterValue);

    // 2. Direct inline style fallback pointing at the CSS variable so slider drags only update :root
    const videos = document.querySelectorAll('video, .html5-main-video');
    for (let i = 0; i < videos.length; i++) {
        if (filterValue === 'none') {
            if (videos[i].style.getPropertyValue('filter')) {
                videos[i].style.removeProperty('filter');
            }
        } else if (videos[i].style.getPropertyValue('filter') !== 'var(--ve-video-filter)') {
            videos[i].style.setProperty('filter', 'var(--ve-video-filter)', 'important');
        }
    }

    // 3. Fallback for video player iframe when no local video element exists and iframe content script is inactive
    if (!videos.length && !_iframeHasContentScript) {
        applyIframeFilter(iframeFilterValue);
    }
}

function ensureImageStyleTag() {
    if (!_imageStyleTag || !_imageStyleTag.isConnected) {
        _imageStyleTag = document.getElementById(IMAGE_STYLE_ID);
        if (!_imageStyleTag) {
            _imageStyleTag = document.createElement('style');
            _imageStyleTag.id = IMAGE_STYLE_ID;
            _imageStyleTag.textContent = `
                :root {
                    --ve-image-filter: none;
                }
                img:not(#video-enhancer-hud-host *):not(.html5-video-player *):not(#movie_player *):not([class*="html5-video-player"] *),
                canvas:not(#video-enhancer-hud-host *):not(.html5-video-player *):not(#movie_player *),
                [role="img"]:not(#video-enhancer-hud-host *):not(.html5-video-player *):not(#movie_player *),
                [style*="background-image"]:not(#video-enhancer-hud-host *):not(body):not(html),
                [class*="bg-cover"]:not(#video-enhancer-hud-host *):not(body):not(html),
                .chapter-img, .wp-manga-chapter-img, .page-image, .comic-page, .manga-image,
                .reading-content img, .reader-area img, .entry-content img, .viewer_item img, ._images,
                .md-page img, .md-page canvas, #comic_image_area img, .canvas-container canvas,
                ytd-thumbnail img, yt-image img, yt-img-shadow img, .ytp-videowall-still-image {
                    filter: var(--ve-image-filter) !important;
                }
            `;
            const target = document.head || document.documentElement;
            target.appendChild(_imageStyleTag);
        }
    }
    return _imageStyleTag;
}

function updateImageStyle(enableImages, validated, performanceMode = false, forceRepaint = false) {
    if (!enableImages) {
        if (_lastEnableImages === false) return;
        _lastEnableImages = false;
        _cachedImageFilter = null;
        if (_imageStyleTag) {
            _imageStyleTag.remove();
            _imageStyleTag = null;
        }
        document.documentElement.style.removeProperty('--ve-image-filter');
        return;
    }

    _lastEnableImages = true;
    ensureImageStyleTag();

    const imageFilter = buildImageFilterString(validated, performanceMode);
    if (imageFilter === _cachedImageFilter && !forceRepaint) return;
    _cachedImageFilter = imageFilter;

    document.documentElement.style.setProperty('--ve-image-filter', imageFilter);
}

function updateVideoAspect(aspectRatio) {
    const val = aspectRatio || 'default';
    if (val === _lastAspectRatio) return;
    _lastAspectRatio = val;

    const target = document.head || document.documentElement;
    let style = document.getElementById(ASPECT_STYLE_ID);

    if (val === 'default') {
        style?.remove();
        return;
    }

    if (!style) {
        style = document.createElement('style');
        style.id = ASPECT_STYLE_ID;
        target.appendChild(style);
    }

    let css = '';
    if (val === 'fill') {
        css = 'video, .html5-main-video { object-fit: cover !important; }';
    } else if (val === 'stretch') {
        css = 'video, .html5-main-video { object-fit: fill !important; }';
    } else if (val === 'crop219') {
        css = 'video, .html5-main-video { transform: scale(1.334) !important; transform-origin: center center !important; }';
    } else if (val === 'flip') {
        css = 'video, .html5-main-video { transform: scaleX(-1) !important; transform-origin: center center !important; }';
    }
    style.textContent = css;
}

const audioNodesMap = new WeakMap();
let sharedAudioCtx = null;

function applyAudioEnhancements(boost = 100, compressorActive = false) {
    const boostLevel = clamp(parseInt(boost || 100, 10), 100, 400);
    const compActive = Boolean(compressorActive);

    if (boostLevel === _lastAudioBoost && compActive === _lastAudioCompressor) return;
    _lastAudioBoost = boostLevel;
    _lastAudioCompressor = compActive;

    const needsAudio = boostLevel > 100 || compActive;
    const videos = document.querySelectorAll('video');
    if (!videos.length && !needsAudio) return;

    if (!sharedAudioCtx && needsAudio) {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return;
        try {
            sharedAudioCtx = new AudioContextClass();
        } catch (e) {
            return;
        }
    }

    if (sharedAudioCtx && sharedAudioCtx.state === 'suspended' && needsAudio) {
        const resumeCtx = () => {
            sharedAudioCtx?.resume();
            window.removeEventListener('click', resumeCtx);
            window.removeEventListener('keydown', resumeCtx);
        };
        window.addEventListener('click', resumeCtx, { once: true });
        window.addEventListener('keydown', resumeCtx, { once: true });
    }

    videos.forEach(video => {
        try {
            let nodes = audioNodesMap.get(video);
            if (!nodes && needsAudio && sharedAudioCtx) {
                const source = sharedAudioCtx.createMediaElementSource(video);
                const gainNode = sharedAudioCtx.createGain();
                const compressorNode = sharedAudioCtx.createDynamicsCompressor();

                compressorNode.threshold.setValueAtTime(-24, sharedAudioCtx.currentTime);
                compressorNode.knee.setValueAtTime(30, sharedAudioCtx.currentTime);
                compressorNode.ratio.setValueAtTime(12, sharedAudioCtx.currentTime);
                compressorNode.attack.setValueAtTime(0.003, sharedAudioCtx.currentTime);
                compressorNode.release.setValueAtTime(0.25, sharedAudioCtx.currentTime);

                source.connect(compressorNode);
                compressorNode.connect(gainNode);
                gainNode.connect(sharedAudioCtx.destination);

                nodes = { source, gainNode, compressorNode };
                audioNodesMap.set(video, nodes);
            }

            if (nodes && sharedAudioCtx) {
                const gainMultiplier = boostLevel / 100;
                nodes.gainNode.gain.setValueAtTime(gainMultiplier, sharedAudioCtx.currentTime);
                nodes.compressorNode.threshold.setValueAtTime(compActive ? -24 : 0, sharedAudioCtx.currentTime);
            }
        } catch (e) {
            // Cross-origin audio or already captured stream
        }
    });
}

function handleFullscreenChange() {
    const fsElement = document.fullscreenElement || document.webkitFullscreenElement;
    const container = document.getElementById(SVG_CONTAINER_ID);
    if (!container) return;

    if (fsElement) {
        if (fsElement.nodeName === 'VIDEO' && fsElement.parentNode) {
            fsElement.parentNode.insertBefore(container, fsElement);
        } else if (typeof fsElement.appendChild === 'function') {
            try {
                fsElement.appendChild(container);
            } catch (e) {
                if (fsElement.parentNode) fsElement.parentNode.insertBefore(container, fsElement);
            }
        }
    } else if (document.body && container.parentNode !== document.body) {
        document.body.appendChild(container);
    }
}

document.addEventListener('fullscreenchange', handleFullscreenChange);
document.addEventListener('webkitfullscreenchange', handleFullscreenChange);

function applyFilters(data) {
    try {
        if (!data || data.enabled === false) {
            removeFilters();
            return;
        }

        const presets = data.presets || PRESET_DEFAULTS;
        const rawValues = presets[data.activePreset || 'balanced'] || PRESET_DEFAULTS.balanced;
        const activeValues = { ...PRESET_DEFAULTS[data.activePreset || 'balanced'], ...rawValues };

        const validated = validatePreset(activeValues, data.activePreset || 'balanced');

        const sharpness = parseInt(validated.sharpness ?? 0, 10);
        const warmth = getNumericValue(validated.warmth, 0);
        const tint = getNumericValue(validated.tint, 0);
        const warmthMode = validated.warmthMode || 'simple';
        const shadowBoost = getNumericValue(validated.shadowBoost, 0);
        const highlights = getNumericValue(validated.highlights, 0);
        const gamma = getNumericValue(validated.gamma, 100);
        const vibrance = getNumericValue(validated.vibrance, 0);
        const performanceMode = data.performanceMode ?? false;
        const enableImages = data.enableImages ?? false;

        const hasSvgTarget = Boolean(document.querySelector('video, .html5-main-video')) || Boolean(enableImages);
        const svgResult = (hasSvgTarget || (performanceMode && document.getElementById(SVG_CONTAINER_ID)))
            ? updateSVGFiltersInPlace(sharpness, warmth, warmthMode, shadowBoost, highlights, tint, vibrance, performanceMode, gamma)
            : { changed: false };
        const filterValue = buildFilterString(validated, performanceMode);
        const iframeFilterValue = performanceMode ? filterValue : buildFilterString(validated, true);

        updateVideoStyle(filterValue, Boolean(svgResult?.changed), iframeFilterValue);
        updateImageStyle(enableImages, validated, performanceMode, Boolean(svgResult?.changed));
        updateVideoAspect(data.aspectRatio);
        applyAudioEnhancements(data.audioBoost, data.audioCompressor);
    } catch (error) {
        console.error('Video Enhancer Apply Error:', error);
    }
}

let _removingFiltersInternally = false;

function removeFilters() {

    document.getElementById(STYLE_ID)?.remove();
    _videoStyleTag = null;
    _cachedVideoFilter = null;

    document.getElementById(IMAGE_STYLE_ID)?.remove();
    _imageStyleTag = null;
    _cachedImageFilter = null;
    _lastEnableImages = null;

    _removingFiltersInternally = true;
    document.getElementById(SVG_CONTAINER_ID)?.remove();
    _svgElements = null;
    Promise.resolve().then(() => { _removingFiltersInternally = false; });

    document.documentElement.style.removeProperty('--ve-video-filter');
    document.documentElement.style.removeProperty('--ve-image-filter');

    const videos = document.querySelectorAll('video, .html5-main-video');
    for (let i = 0; i < videos.length; i++) {
        videos[i].style.removeProperty('filter');
    }

    const playerIframe = findVideoPlayerIframe();
    if (playerIframe) {
        playerIframe.style.removeProperty('filter');
    }

    updateVideoAspect('default');
    applyAudioEnhancements(100, false);

    _lastAspectRatio = null;
    _lastAudioBoost = null;
    _lastAudioCompressor = null;
    state.currentSharpness = null;
    state.currentWarmth = null;
    state.currentTint = null;
    state.currentWarmthMode = null;
    state.currentShadowBoost = null;
    state.currentHighlights = null;
    state.currentVibrance = null;
    state.currentPerformanceMode = false;
}

let _cachedIframeHostname = null;

async function getHostnameAsync() {
    if (window.top === window.self) {
        return window.location.hostname.replace(/^www\./, '');
    }
    if (_cachedIframeHostname) return _cachedIframeHostname;
    try {
        if (document.referrer) {
            _cachedIframeHostname = new URL(document.referrer).hostname.replace(/^www\./, '');
            return _cachedIframeHostname;
        }
    } catch (e) {}

    try {
        const response = await new Promise((resolve) => {
            browser.runtime.sendMessage({ type: 'GET_TAB_HOSTNAME' }, (res) => {
                if (browser.runtime.lastError) resolve(null);
                else resolve(res);
            });
        });
        if (response?.hostname) {
            _cachedIframeHostname = response.hostname;
            return _cachedIframeHostname;
        }
    } catch (e) {}
    return window.location.hostname.replace(/^www\./, '');
}

function resolveSettings(data, hostname) {
    let resolved = data ? { ...data } : {};
    resolved.presets = validateAllPresets(data?.presets, data?.presetVersion);
    resolved.activePreset = data?.activePreset || DEFAULT_ACTIVE_PRESET;
    resolved.enabled = data?.enabled !== undefined ? data.enabled : true;

    if (data?.siteSettings && data.siteSettings[hostname]) {
        resolved = {
            ...resolved,
            ...data.siteSettings[hostname],
            presets: validateAllPresets(data.siteSettings[hostname].presets || data.presets, data?.presetVersion)
        };
    }
    resolved.enableImages = (data?.siteSettings?.[hostname]?.enableImages !== undefined)
        ? data.siteSettings[hostname].enableImages
        : (data?.enableImages ?? false);

    // Performance Mode: Enabled by default on 60fps/live platforms (YouTube, Twitch, Kick) for maximum smoothness unless explicitly overridden
    if (data?.siteSettings?.[hostname]?.performanceMode !== undefined) {
        resolved.performanceMode = Boolean(data.siteSettings[hostname].performanceMode);
    } else if (isPerformanceDefaultHost(hostname)) {
        resolved.performanceMode = true;
    } else {
        resolved.performanceMode = data?.performanceMode ?? false;
    }

    if (resolved.activePreset === 'warm') {
        resolved.activePreset = 'image';
    }
    resolved.presets = validateAllPresets(resolved.presets, data?.presetVersion);
    resolved.enableHud = data?.hudDefaultOffMigrated === true ? Boolean(data?.enableHud) : false;
    resolved.presetNames = data?.presetNames ? deepClone(data.presetNames) : { ...DEFAULT_PRESET_NAMES };
    resolved.globalPaused = Boolean(data?.globalPaused);
    if (resolved.globalPaused) {
        resolved.enabled = false;
    }
    return resolved;
}

// Fullscreen OSD and Quick-Tweak HUD Controller

function getLuminanceContrast(hex) {
    if (!hex) return '#000000';
    let c = hex.replace('#', '');
    if (c.length === 3) c = c.split('').map(x => x + x).join('');
    const r = parseInt(c.substring(0, 2), 16) || 0;
    const g = parseInt(c.substring(2, 4), 16) || 0;
    const b = parseInt(c.substring(4, 6), 16) || 0;
    return (r * 299 + g * 587 + b * 114) / 1000 >= 140 ? '#000000' : '#ffffff';
}

class VideoEnhancerHUD {
    constructor() {
        this._domBuilt = false;
        this.host = null;
        this.shadow = null;

        this.rawStoredData = null;
        this.hostname = null;
        this.currentSettings = {
            enabled: true,
            activePreset: 'balanced',
            presets: deepClone(PRESET_DEFAULTS),
            enableHud: false
        };
        this.isOpen = false;
        this.isMounted = false;
        this.osdTimer = null;
        this.mouseIdleTimer = null;
        this._hostHideTimer = null;
        this._miniVisible = false;
        this._osdVisible = false;
        this._raisedOver = null;
        this._lastPointerX = null;
        this._lastPointerY = null;
        this.isMiniHovered = false;
        this._lastIframeMouseTime = 0;

        this.debouncedSaveWorkingSettings = debounce(() => this.saveWorkingSettings(), 250);
        this.savedPosition = null;
        this.isDragging = false;
        this.themeColor = '#ff9800';

        // Keep handleMouseMove available on the lightweight instance for VE_MOUSE_ACTIVITY messages
        this.handleMouseMove = (e) => {
            if (this.isDragging) return;
            if (!this.isHudAllowed() && !this.isOpen) return;

            if (e && typeof e.clientX === 'number' && typeof e.clientY === 'number') {
                if (e.clientX === this._lastPointerX && e.clientY === this._lastPointerY) {
                    return;
                }
                this._lastPointerX = e.clientX;
                this._lastPointerY = e.clientY;
            }

            if (!this.hasEligibleContent()) {
                if (this.isMounted) {
                    this.unmount();
                }
                return;
            }

            const bounds = this.getContainerBounds();
            if (!this.isPlayerInView(bounds)) {
                return;
            }

            // When e is undefined (forwarded from child iframe) or in fullscreen, cursor is inside player
            if (e && typeof e.clientX === 'number' && bounds.isPlayer && !this.isFullscreen()) {
                const buffer = 15;
                const isOverPlayer = (
                    e.clientX >= (bounds.left - buffer) &&
                    e.clientX <= (bounds.right + buffer) &&
                    e.clientY >= (bounds.top - buffer) &&
                    e.clientY <= (bounds.bottom + buffer)
                );
                let isOverMini = Boolean(this.isMiniHovered);
                if (!isOverMini && this.miniHud && this._miniVisible) {
                    const mRect = this.miniHud.getBoundingClientRect();
                    if (e.clientX >= (mRect.left - 5) && e.clientX <= (mRect.right + 5) &&
                        e.clientY >= (mRect.top - 5) && e.clientY <= (mRect.bottom + 5)) {
                        isOverMini = true;
                    }
                }
                if (!isOverPlayer && !isOverMini) {
                    return;
                }
            }

            if (!this.isMounted) {
                this.mount();
            }

            this.bindPlayerHoverListeners();
            if (!this.isOpen) {
                this._showMiniHud();
            }
        };

        this.bindShortcutListener();
    }

    bindShortcutListener() {
        window.addEventListener('keydown', (e) => {
            if (this.isOpen && (e.key === 'Escape' || e.key === 'Esc' || e.keyCode === 27)) {
                e.preventDefault();
                e.stopPropagation();
                this.closeTweakPanel();
                return;
            }

            const realTarget = e.composedPath ? e.composedPath()[0] : e.target;
            const tag = realTarget?.tagName?.toLowerCase();
            if (tag === 'input' || tag === 'textarea' || tag === 'select' || realTarget?.isContentEditable) return;

            if (e.altKey && e.shiftKey && (e.key === 'H' || e.key === 'h')) {
                if (!this.isHudEnabled()) return;
                e.preventDefault();
                e.stopPropagation();
                this.toggleTweakPanel();
                return;
            }

            if ((this.isFullscreen() || this.isOpen) && !e.altKey && !e.ctrlKey && !e.metaKey) {
                if (e.key === '[' || e.key === '{') {
                    e.preventDefault();
                    e.stopPropagation();
                    this.cyclePreset(-1);
                } else if (e.key === ']' || e.key === '}') {
                    e.preventDefault();
                    e.stopPropagation();
                    this.cyclePreset(1);
                }
            }
        }, true);
    }

    ensureBuilt() {
        if (this._domBuilt) return;
        this._domBuilt = true;
        this.host = document.createElement('div');
        this.host.id = 'video-enhancer-hud-host';
        this.shadow = this.host.attachShadow({ mode: 'open' });

        this.buildDOM();
        this.applyTheme(this.themeColor);
        this.bindEvents();
        this.renderPresetButtons();
        this.updateScopeUI();
        this.updateStatusIndicators();
        this.updateSlidersUI();
        if (this.enabledToggle) {
            this.enabledToggle.checked = this.currentSettings?.enabled ?? true;
        }
    }

    buildDOM() {
        const style = document.createElement('style');
        style.textContent = `
            :host {
                all: initial;
                --bg-color: #0c0c0f;
                --card-bg: #131318;
                --surface-color: #16161d;
                --surface-hover: #1f1f29;
                --accent-color: #ff9800;
                --accent-text: #000000;
                --border-color: #24242e;
                --border-hover: #3c3c4e;
                --border-control: #78788e;
                --text-color: #f0f0f5;
                --subtle-text: #9292a4;
                --warning-color: #ff9800;
                --danger-color: #ff4757;
                position: fixed;
                top: 0;
                left: 0;
                width: 0;
                height: 0;
                margin: 0;
                padding: 0;
                border: 0;
                background: transparent;
                pointer-events: none;
                z-index: 2147483647;
                font-family: sans-serif;
                font-size: 12px;
                color: var(--text-color);
                box-sizing: border-box;
                overflow: visible;
                -webkit-font-smoothing: antialiased;
            }
            .ve-hud-wrapper {
                font-family: sans-serif;
                font-size: 12px;
                line-height: normal;
                text-align: left;
                color: var(--text-color);
                -webkit-font-smoothing: antialiased;
            }
            * {
                box-sizing: border-box;
                margin: 0;
                padding: 0;
            }
            button:not(:disabled),
            select:not(:disabled),
            input[type="range"]:not(:disabled),
            .ve-toggle {
                cursor: pointer;
            }
            button:not(:disabled):active {
                transform: scale(0.98);
            }
            button:disabled,
            select:disabled,
            input:disabled {
                cursor: not-allowed;
                opacity: 0.45;
            }
            .ic {
                width: 13px;
                height: 13px;
                stroke: currentColor;
                stroke-width: 1.8;
                stroke-linecap: round;
                stroke-linejoin: round;
                fill: none;
                vertical-align: middle;
                display: inline-block;
                flex-shrink: 0;
            }
            .unskew {
                display: inline-flex;
                align-items: center;
                gap: 5px;
            }
            .ve-skew-btn {
                appearance: none;
                background: var(--surface-color);
                border: 1px solid var(--border-color);
                color: #c8c8d4;
                border-radius: 999px;
                cursor: pointer;
                font-family: inherit;
                font-weight: 500;
                outline: none;
                box-shadow: none !important;
                transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
            }
            .ve-skew-btn:not(:disabled):hover {
                background: var(--surface-hover);
                border-color: var(--border-hover);
                color: #ffffff;
            }
            .ve-skew-btn:focus-visible {
                outline: 2px solid var(--accent-color);
                outline-offset: 2px;
            }

            /* OSD Pill */
            .ve-osd-pill {
                position: fixed;
                top: 28px;
                left: 50%;
                transform: translateX(-50%) translateY(-12px);
                background: var(--bg-color);
                border: 1px solid var(--accent-color);
                border-radius: 999px;
                padding: 6px 14px 6px 8px;
                color: var(--text-color);
                font-size: 11.5px;
                font-weight: 600;
                opacity: 0;
                pointer-events: none;
                transition: opacity 0.2s ease, transform 0.2s ease;
                z-index: 2147483647;
                white-space: nowrap;
                display: none;
                align-items: center;
                gap: 8px;
                box-shadow: 0 4px 16px rgba(0, 0, 0, 0.5);
                contain: layout style;
            }
            .ve-osd-pill.visible {
                display: flex;
                opacity: 1;
                transform: translateX(-50%) translateY(0);
            }
            .ve-brand-tag {
                background: var(--accent-color);
                color: var(--accent-text);
                font-size: 9px;
                font-weight: 800;
                letter-spacing: 0.4px;
                padding: 2px 8px;
                border-radius: 999px;
                display: inline-block;
            }
            .ve-brand-tag > span {
                display: inline-block;
            }

            /* Mini HUD */
            .ve-mini-hud {
                position: fixed;
                top: 18px;
                left: 18px;
                right: auto;
                display: flex;
                align-items: center;
                gap: 8px;
                background: rgba(12, 12, 15, 0.94);
                border: 1px solid var(--border-color);
                border-radius: 999px;
                padding: 4px 5px 4px 11px;
                opacity: 0;
                pointer-events: none;
                transition: opacity 0.2s ease, transform 0.2s ease, border-color 0.15s ease;
                z-index: 2147483646;
                user-select: none;
                touch-action: none;
                cursor: grab;
                box-shadow: 0 4px 16px rgba(0, 0, 0, 0.5);
                contain: layout style;
            }
            .ve-mini-hud.visible {
                opacity: 0.98 !important;
                pointer-events: auto !important;
            }
            .ve-mini-hud.dragging {
                cursor: grabbing !important;
                opacity: 0.98 !important;
                pointer-events: auto !important;
            }
            .ve-mini-hud.hidden {
                display: none !important;
                opacity: 0 !important;
                pointer-events: none !important;
                visibility: hidden !important;
            }
            .ve-live-dot {
                width: 6px;
                height: 6px;
                border-radius: 50%;
                background: var(--accent-color);
                display: inline-block;
                flex-shrink: 0;
            }
            .ve-mini-hud.is-off .ve-live-dot,
            .ve-footer-status.is-off .ve-live-dot {
                background: #646478;
            }
            .ve-mini-info {
                display: inline-flex;
                align-items: center;
                gap: 6px;
            }
            .ve-mini-status {
                font-size: 11px;
                font-weight: 600;
                color: var(--text-color);
                white-space: nowrap;
            }
            .ve-mini-btn {
                padding: 4px 10px;
                font-size: 10.5px;
                font-weight: 600;
                color: var(--text-color);
                display: inline-flex;
                align-items: center;
                gap: 5px;
            }
            .ve-mini-btn:not(:disabled):hover {
                border-color: var(--accent-color);
            }

            /* Tweak Panel (mirrors main popup shell) */
            .ve-tweak-panel {
                position: fixed;
                top: 18px;
                left: 18px;
                width: 336px;
                max-width: calc(100vw - 24px);
                max-height: calc(100vh - 36px);
                background: var(--bg-color);
                border: 1px solid var(--border-color);
                border-radius: 16px;
                box-shadow: 0 12px 36px rgba(0, 0, 0, 0.65);
                padding: 12px 14px 10px;
                display: none;
                flex-direction: column;
                overflow-y: auto;
                overflow-x: hidden;
                pointer-events: auto;
                cursor: default;
                z-index: 2147483647;
                scrollbar-width: thin;
                scrollbar-color: var(--border-color) transparent;
                contain: layout style;
            }
            .ve-tweak-panel:focus {
                outline: none;
            }
            .ve-tweak-panel.open {
                display: flex;
            }
            .ve-header {
                display: flex;
                justify-content: space-between;
                align-items: center;
                margin-bottom: 9px;
                padding-bottom: 9px;
                border-bottom: 1px solid var(--border-color);
                cursor: grab;
                user-select: none;
                touch-action: none;
            }
            .ve-header.dragging {
                cursor: grabbing;
            }
            .ve-brand {
                font-size: 13.5px;
                font-weight: 700;
                letter-spacing: -0.1px;
                display: flex;
                align-items: center;
                gap: 7px;
                color: #ffffff;
            }
            .ve-drag-grip {
                width: 12px;
                height: 12px;
                color: var(--subtle-text);
                opacity: 0.7;
                flex-shrink: 0;
            }
            .ve-header-actions {
                display: flex;
                align-items: center;
                gap: 8px;
            }
            .ve-close-btn {
                width: 24px;
                height: 24px;
                border-radius: 50%;
                background: transparent;
                border: none;
                color: var(--subtle-text);
                cursor: pointer;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                transition: background 0.15s ease, color 0.15s ease;
            }
            .ve-close-btn:hover {
                background: rgba(255, 255, 255, 0.08);
                color: #ffffff;
            }
            .ve-close-btn:focus-visible {
                outline: 2px solid var(--accent-color);
                outline-offset: 1px;
                color: #ffffff;
            }

            /* Pill Toggle Switch (matches popup .toggle) */
            .ve-toggle {
                position: relative;
                width: 36px;
                height: 20px;
                cursor: pointer;
                display: inline-block;
                flex-shrink: 0;
            }
            .ve-toggle input {
                opacity: 0;
                width: 0;
                height: 0;
                position: absolute;
            }
            .ve-toggle-track {
                position: absolute;
                inset: 0;
                background: #22222c;
                border: 1px solid var(--border-control);
                border-radius: 999px;
                transition: background 0.15s ease, border-color 0.15s ease;
            }
            .ve-toggle input:focus-visible + .ve-toggle-track {
                outline: 2px solid var(--accent-color);
                outline-offset: 2px;
            }
            .ve-toggle input:checked + .ve-toggle-track {
                background: var(--accent-color);
                border-color: var(--accent-color);
            }
            .ve-toggle-thumb {
                position: absolute;
                top: 3px;
                left: 3px;
                width: 14px;
                height: 14px;
                border-radius: 50%;
                background: #b4b4c4;
                transition: transform 0.15s ease, background 0.15s ease;
            }
            .ve-toggle input:checked ~ .ve-toggle-thumb {
                transform: translateX(16px);
                background: var(--accent-text);
            }

            /* Scope Pill Bar */
            .ve-scope-bar {
                display: flex;
                justify-content: space-between;
                align-items: center;
                gap: 8px;
                margin-bottom: 10px;
                background: var(--card-bg);
                padding: 4px 5px 4px 10px;
                border: 1px solid var(--border-color);
                border-radius: 999px;
                min-height: 30px;
            }
            .ve-scope-info {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                min-width: 0;
                color: var(--text-color);
            }
            .ve-scope-ic {
                width: 12px;
                height: 12px;
                flex-shrink: 0;
                stroke: var(--subtle-text);
                stroke-width: 2;
                fill: none;
            }
            .ve-scope-tag {
                font-size: 11px;
                font-weight: 600;
                color: var(--text-color);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .ve-scope-bar.has-override .ve-scope-ic {
                stroke: var(--warning-color);
            }
            /* Section Header & Quiet Action Pill */
            .ve-section-header {
                display: flex;
                justify-content: space-between;
                align-items: center;
                margin-bottom: 7px;
            }
            .ve-section-title {
                font-size: 11.5px;
                font-weight: 600;
                color: #a6a6b8;
                letter-spacing: 0.1px;
            }
            .ve-text-action-btn {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                padding: 3px 9px;
                font-size: 11px;
                font-weight: 500;
                border: none;
                border-radius: 999px;
                background: transparent;
                color: var(--subtle-text);
                font-family: inherit;
                transition: background 0.15s ease, color 0.15s ease;
            }
            .ve-text-action-btn:hover {
                color: var(--danger-color);
                background: rgba(255, 71, 87, 0.1);
            }
            .ve-text-action-btn:focus-visible {
                outline: 2px solid var(--accent-color);
                outline-offset: 1px;
            }
            .ve-ic-mini {
                width: 11px;
                height: 11px;
                stroke: currentColor;
                stroke-width: 2.2;
                fill: none;
                stroke-linecap: round;
                stroke-linejoin: round;
            }

            /* Preset Grid (matches popup pill presets) */
            .ve-preset-grid {
                display: grid;
                grid-template-columns: repeat(3, 1fr);
                gap: 5px;
                margin-bottom: 8px;
            }
            .ve-preset-btn {
                width: 100%;
                padding: 6px 8px;
                font-size: 11.5px;
                font-weight: 500;
                background: #14141a;
                border: 1px solid var(--border-color);
                border-radius: 999px;
                color: #c8c8d4;
                text-align: center;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                display: block;
            }
            .ve-preset-btn:not(:disabled):hover {
                background: #1c1c24;
                border-color: var(--border-hover);
                color: #ffffff;
            }
            .ve-preset-btn.active {
                background: color-mix(in srgb, var(--accent-color) 16%, #14141a) !important;
                border: 1.5px solid var(--accent-color) !important;
                color: #ffffff !important;
                font-weight: 600;
            }

            /* Adjustments Card & Segmented Subnav Pill */
            .ve-panel-card {
                background: var(--card-bg);
                border: 1px solid var(--border-color);
                border-radius: 14px;
                padding: 10px 12px;
                margin-bottom: 7px;
            }
            .ve-adjust-subnav {
                display: grid;
                grid-template-columns: 1fr 1fr;
                width: 100%;
                gap: 3px;
                background: var(--bg-color);
                border: 1px solid var(--border-color);
                border-radius: 999px;
                padding: 3px;
                margin-bottom: 11px;
            }
            .ve-subtab-btn {
                padding: 5px 10px;
                font-size: 11px;
                font-weight: 500;
                text-align: center;
                background: transparent;
                border: 1px solid transparent;
                border-radius: 999px;
                color: var(--subtle-text);
                display: block;
                width: 100%;
            }
            .ve-subtab-btn:not(:disabled):hover {
                color: #ffffff;
                background: rgba(255, 255, 255, 0.04);
                border-color: transparent;
            }
            .ve-subtab-btn.active {
                background: #23232c !important;
                border-color: rgba(255, 255, 255, 0.14) !important;
                color: #ffffff !important;
                font-weight: 600;
            }

            /* Single-row 4-column Slider Grid (matches popup .control-row) */
            .ve-control-row {
                display: grid;
                grid-template-columns: 98px 20px minmax(80px, 1fr) 38px;
                align-items: center;
                gap: 6px;
                margin-bottom: 10px;
            }
            .ve-control-row:last-child {
                margin-bottom: 2px;
            }
            .ve-control-row.ve-disabled-perf {
                opacity: 0.42;
            }
            .ve-control-row.ve-disabled-perf .ve-range {
                cursor: not-allowed;
            }
            .ve-control-row.ve-disabled-perf .ve-btn-slider-reset {
                pointer-events: none;
            }
            .ve-control-name {
                min-width: 0;
                font-size: 11.5px;
                font-weight: 500;
                color: #e0e0ea;
                display: flex;
                align-items: center;
                white-space: nowrap;
                cursor: pointer;
            }
            .ve-control-name .ic {
                margin-right: 6px;
                opacity: 0.85;
            }
            .ve-control-name span {
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .ve-btn-slider-reset {
                background: transparent;
                border: none;
                border-radius: 50%;
                padding: 3px;
                color: #8d8fa0;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                justify-self: center;
                opacity: 0.78;
                transition: opacity 0.15s ease, color 0.15s ease, background 0.15s ease;
                width: 20px;
                height: 20px;
            }
            .ve-btn-slider-reset:not(:disabled):hover {
                opacity: 1;
                background: rgba(255, 255, 255, 0.06);
                color: var(--accent-color);
            }
            .ve-btn-slider-reset:focus-visible {
                opacity: 1;
                color: var(--accent-color);
                outline: 2px solid var(--accent-color);
                outline-offset: 1px;
            }
            .ve-ic-reset {
                width: 12px;
                height: 12px;
                stroke: currentColor;
                stroke-width: 2;
                fill: none;
                stroke-linecap: round;
                stroke-linejoin: round;
            }
            .ve-control-val {
                font-family: inherit;
                font-variant-numeric: tabular-nums;
                font-size: 11.5px;
                font-weight: 600;
                color: color-mix(in srgb, var(--accent-color) 82%, #ffffff);
                cursor: pointer;
                padding: 2px 5px;
                border-radius: 999px;
                width: 100%;
                text-align: right;
                justify-self: end;
                transition: background 0.15s ease;
            }
            .ve-control-val:hover {
                background: rgba(255, 255, 255, 0.07);
            }
            .ve-control-val-input {
                width: 40px;
                justify-self: end;
                font-family: inherit;
                font-size: 11.5px;
                text-align: right;
                background: var(--bg-color);
                color: #ffffff;
                border: 1px solid var(--accent-color);
                padding: 1px 5px;
                border-radius: 8px;
                outline: none;
                cursor: text;
            }
            .ve-control-val-input:focus-visible {
                outline: 2px solid var(--accent-color);
                outline-offset: 1px;
            }
            input[type="number"].ve-control-val-input::-webkit-inner-spin-button,
            input[type="number"].ve-control-val-input::-webkit-outer-spin-button {
                -webkit-appearance: none;
                margin: 0;
            }
            input[type="number"].ve-control-val-input {
                -moz-appearance: textfield;
            }

            /* Range Slider with Vertical Pill Handle (matches popup) */
            .ve-range {
                -webkit-appearance: none;
                appearance: none;
                width: 100%;
                height: 3px;
                border-radius: 999px;
                outline: none;
                cursor: pointer;
                background: #262632;
                border: none;
            }
            .ve-range:focus-visible {
                outline: 2px solid var(--accent-color);
                outline-offset: 4px;
            }
            .ve-range::-webkit-slider-thumb {
                -webkit-appearance: none;
                appearance: none;
                width: 6px;
                height: 14px;
                background: #e8e8f0;
                border: 1px solid #131318;
                cursor: pointer;
                border-radius: 999px;
                box-shadow: 0 1px 2px rgba(0, 0, 0, 0.45);
                transition: background 0.12s ease, transform 0.1s ease;
            }
            .ve-range:not(:disabled)::-webkit-slider-thumb:hover {
                background: #ffffff;
                transform: scale(1.12);
            }
            .ve-range::-moz-range-thumb {
                width: 6px;
                height: 14px;
                background: #e8e8f0;
                border: 1px solid #131318;
                cursor: pointer;
                border-radius: 999px;
                box-shadow: 0 1px 2px rgba(0, 0, 0, 0.45);
                transition: background 0.12s ease, transform 0.1s ease;
            }
            .ve-range:not(:disabled)::-moz-range-thumb:hover {
                background: #ffffff;
                transform: scale(1.12);
            }
            .ve-range::-moz-range-track {
                background: transparent;
                height: 3px;
                border-radius: 999px;
            }
            .ve-range::-moz-range-progress {
                background: var(--accent-color);
                height: 3px;
                border-radius: 999px;
            }

            /* Warmth Style Select inside HDR & Detail */
            .ve-select-row {
                margin-top: 8px;
                padding-top: 8px;
                border-top: 1px solid var(--border-color);
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
            }
            .ve-select-label {
                font-size: 11px;
                font-weight: 500;
                color: #c8c8d4;
                white-space: nowrap;
            }
            .ve-control-select {
                flex: 1;
                min-width: 0;
                max-width: 178px;
                padding: 5px 10px;
                background: var(--surface-color);
                border: 1px solid var(--border-color);
                color: #ffffff;
                font-size: 11px;
                font-weight: 500;
                font-family: inherit;
                outline: none;
                border-radius: 10px;
            }
            .ve-control-select:focus,
            .ve-control-select:not(:disabled):hover {
                border-color: var(--accent-color);
            }
            .ve-control-select:focus-visible {
                outline: 2px solid var(--accent-color);
                outline-offset: 2px;
            }
            .ve-control-select option {
                background: #141418;
                color: #ffffff;
            }

            /* Footer (mirrors popup .footer) */
            .ve-footer {
                margin-top: 2px;
                padding-top: 8px;
                border-top: 1px solid var(--border-color);
                display: flex;
                justify-content: space-between;
                align-items: center;
                font-size: 10.5px;
                font-weight: 500;
                color: var(--subtle-text);
            }
            .ve-footer-status {
                display: inline-flex;
                align-items: center;
                gap: 6px;
            }
            .ve-footer-shortcut {
                display: inline-flex;
                align-items: center;
                gap: 5px;
            }
            .ve-footer kbd {
                background: #1a1a22;
                border: 1px solid #2e2e3a;
                padding: 1.5px 7px;
                border-radius: 999px;
                color: #e4e4ee;
                font-family: ui-monospace, 'SF Mono', Monaco, Consolas, monospace;
                font-size: 9.5px;
            }

            @media (prefers-reduced-motion: reduce) {
                *, *::before, *::after {
                    animation-duration: 0.01ms !important;
                    animation-iteration-count: 1 !important;
                    transition-duration: 0.01ms !important;
                    scroll-behavior: auto !important;
                }
            }
        `;
        this.shadow.appendChild(style);

        const wrapper = document.createElement('div');
        wrapper.className = 've-hud-wrapper';
        wrapper.innerHTML = `
            <!-- OSD Pill -->
            <div id="ve-osd" class="ve-osd-pill" role="status" aria-live="polite">
                <span class="unskew">
                    <span class="ve-brand-tag"><span>HDR</span></span>
                    <span id="ve-osd-text">Video Enhancer</span>
                </span>
            </div>

            <!-- Mini HUD -->
            <div id="ve-mini-hud" class="ve-mini-hud" title="Drag to move • Click Tweak to expand • Double-click to reset">
                <span class="ve-mini-info">
                    <span class="ve-live-dot" aria-hidden="true"></span>
                    <span class="ve-mini-status" id="ve-mini-status">HDR · Balanced</span>
                </span>
                <button type="button" id="ve-btn-open-hud" class="ve-skew-btn ve-mini-btn" title="Open Quick Tweak Panel (Alt+Shift+H)" aria-label="Open Quick Tweak panel">
                    <svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>
                    <span>Tweak</span>
                </button>
            </div>

            <!-- Quick Tweak Panel -->
            <div id="ve-tweak-panel" class="ve-tweak-panel" role="dialog" aria-label="Video Enhancer Quick Tweak">
                <div class="ve-header" id="ve-header" title="Drag to reposition panel • Double-click to reset">
                    <div class="ve-brand">
                        <span class="ve-brand-tag"><span>HDR</span></span>
                        <span>Quick Tweak</span>
                        <svg class="ic ve-drag-grip" viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="5" r="1.5"/><circle cx="15" cy="5" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="19" r="1.5"/><circle cx="15" cy="19" r="1.5"/></svg>
                    </div>
                    <div class="ve-header-actions">
                        <label class="ve-toggle" title="Toggle Enhancer Engine" aria-label="Toggle Enhancer Engine">
                            <input type="checkbox" id="ve-toggle-enabled">
                            <div class="ve-toggle-track"></div>
                            <div class="ve-toggle-thumb"></div>
                        </label>
                        <button type="button" id="ve-btn-close-hud" class="ve-close-btn" title="Close Panel (Esc)" aria-label="Close quick tweak panel">
                            <svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                        </button>
                    </div>
                </div>

                <div class="ve-scope-bar" id="ve-scope-bar">
                    <span class="ve-scope-info">
                        <svg class="ve-scope-ic ve-scope-ic-global" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
                        <svg class="ve-scope-ic ve-scope-ic-site" viewBox="0 0 24 24" aria-hidden="true" style="display: none;"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 21V9"/></svg>
                        <span class="ve-scope-tag" id="ve-scope-label">Global</span>
                    </span>
                </div>

                <div class="ve-section-header">
                    <span class="ve-section-title">Presets</span>
                    <button type="button" id="ve-btn-reset-preset" class="ve-text-action-btn" title="Reset active preset to factory defaults" aria-label="Reset active preset to factory defaults">
                        <svg class="ve-ic-mini" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
                        <span>Reset</span>
                    </button>
                </div>
                <div class="ve-preset-grid" id="ve-preset-grid"></div>

                <div class="ve-panel-card">
                    <div class="ve-adjust-subnav" role="tablist" aria-label="Adjustment groups">
                        <button type="button" class="ve-skew-btn ve-subtab-btn active" id="ve-subtab-basic" role="tab" aria-selected="true" aria-controls="ve-subview-basic">Basic Tone</button>
                        <button type="button" class="ve-skew-btn ve-subtab-btn" id="ve-subtab-hdr" role="tab" aria-selected="false" aria-controls="ve-subview-hdr">HDR &amp; Detail</button>
                    </div>

                    <!-- Subview: Basic Tone -->
                    <div id="ve-subview-basic" role="tabpanel" aria-labelledby="ve-subtab-basic">
                        <div class="ve-control-row">
                            <label class="ve-control-name" for="ve-slider-brightness"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg><span>Brightness</span></label>
                            <button type="button" class="ve-btn-slider-reset" data-slider="brightness" title="Reset Brightness to default" aria-label="Reset Brightness to default">
                                <svg viewBox="0 0 24 24" class="ve-ic-reset" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>
                            </button>
                            <input type="range" class="ve-range" id="ve-slider-brightness" min="50" max="150" value="100">
                            <span class="ve-control-val" id="ve-val-brightness" title="Click to type value">100%</span>
                        </div>

                        <div class="ve-control-row">
                            <label class="ve-control-name" for="ve-slider-contrast"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/></svg><span>Contrast</span></label>
                            <button type="button" class="ve-btn-slider-reset" data-slider="contrast" title="Reset Contrast to default" aria-label="Reset Contrast to default">
                                <svg viewBox="0 0 24 24" class="ve-ic-reset" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>
                            </button>
                            <input type="range" class="ve-range" id="ve-slider-contrast" min="75" max="135" value="100">
                            <span class="ve-control-val" id="ve-val-contrast" title="Click to type value">100%</span>
                        </div>

                        <div class="ve-control-row">
                            <label class="ve-control-name" for="ve-slider-saturate"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg><span>Saturation</span></label>
                            <button type="button" class="ve-btn-slider-reset" data-slider="saturate" title="Reset Saturation to default" aria-label="Reset Saturation to default">
                                <svg viewBox="0 0 24 24" class="ve-ic-reset" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>
                            </button>
                            <input type="range" class="ve-range" id="ve-slider-saturate" min="50" max="200" value="100">
                            <span class="ve-control-val" id="ve-val-saturate" title="Click to type value">100%</span>
                        </div>

                        <div class="ve-control-row">
                            <label class="ve-control-name" for="ve-slider-vibrance"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="12" r="4.5"/><circle cx="15" cy="12" r="4.5"/></svg><span>Vibrance</span></label>
                            <button type="button" class="ve-btn-slider-reset" data-slider="vibrance" title="Reset Vibrance to default" aria-label="Reset Vibrance to default">
                                <svg viewBox="0 0 24 24" class="ve-ic-reset" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>
                            </button>
                            <input type="range" class="ve-range" id="ve-slider-vibrance" min="0" max="100" value="0">
                            <span class="ve-control-val" id="ve-val-vibrance" title="Click to type value">Off</span>
                        </div>
                    </div>

                    <!-- Subview: HDR & Detail -->
                    <div id="ve-subview-hdr" role="tabpanel" aria-labelledby="ve-subtab-hdr" style="display: none;">
                        <div class="ve-control-row">
                            <label class="ve-control-name" for="ve-slider-shadowBoost"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg><span>Shadow Boost</span></label>
                            <button type="button" class="ve-btn-slider-reset" data-slider="shadowBoost" title="Reset Shadow Boost to default" aria-label="Reset Shadow Boost to default">
                                <svg viewBox="0 0 24 24" class="ve-ic-reset" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>
                            </button>
                            <input type="range" class="ve-range" id="ve-slider-shadowBoost" min="0" max="100" value="0">
                            <span class="ve-control-val" id="ve-val-shadowBoost" title="Click to type value">Off</span>
                        </div>

                        <div class="ve-control-row" title="Softens clipped bright highlights">
                            <label class="ve-control-name" for="ve-slider-highlights"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3v18M3 12h18"/></svg><span>Highlights</span></label>
                            <button type="button" class="ve-btn-slider-reset" data-slider="highlights" title="Reset Highlights to default" aria-label="Reset Highlights to default">
                                <svg viewBox="0 0 24 24" class="ve-ic-reset" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>
                            </button>
                            <input type="range" class="ve-range" id="ve-slider-highlights" min="0" max="100" value="0">
                            <span class="ve-control-val" id="ve-val-highlights" title="Click to type value">Off</span>
                        </div>

                        <div class="ve-control-row" title="Adjusts midtone brightness curve while keeping black and white anchored">
                            <label class="ve-control-name" for="ve-slider-gamma"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20Q9 7 21 4"/><path d="M3 20h18"/></svg><span>Gamma</span></label>
                            <button type="button" class="ve-btn-slider-reset" data-slider="gamma" title="Reset Gamma to default" aria-label="Reset Gamma to default">
                                <svg viewBox="0 0 24 24" class="ve-ic-reset" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>
                            </button>
                            <input type="range" class="ve-range" id="ve-slider-gamma" min="50" max="200" step="5" value="100">
                            <span class="ve-control-val" id="ve-val-gamma" title="Click to type value">1.00</span>
                        </div>

                        <div class="ve-control-row">
                            <label class="ve-control-name" for="ve-slider-sharpness"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><polygon points="12 2 2 22 22 22"/></svg><span>Sharpness</span></label>
                            <button type="button" class="ve-btn-slider-reset" data-slider="sharpness" title="Reset Sharpness to default" aria-label="Reset Sharpness to default">
                                <svg viewBox="0 0 24 24" class="ve-ic-reset" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>
                            </button>
                            <input type="range" class="ve-range" id="ve-slider-sharpness" min="0" max="100" value="0">
                            <span class="ve-control-val" id="ve-val-sharpness" title="Click to type value">Off</span>
                        </div>

                        <div class="ve-control-row">
                            <label class="ve-control-name" for="ve-slider-warmth"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 14.76V3.5a2.5 2.5 0 0 0-5 0v11.26a4.5 4.5 0 1 0 5 0z"/></svg><span>Warmth</span></label>
                            <button type="button" class="ve-btn-slider-reset" data-slider="warmth" title="Reset Warmth to default" aria-label="Reset Warmth to default">
                                <svg viewBox="0 0 24 24" class="ve-ic-reset" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>
                            </button>
                            <input type="range" class="ve-range" id="ve-slider-warmth" min="-30" max="30" value="0">
                            <span class="ve-control-val" id="ve-val-warmth" title="Click to type value">0°</span>
                        </div>

                        <div class="ve-control-row">
                            <label class="ve-control-name" for="ve-slider-tint"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="12" y1="3" x2="12" y2="21"/></svg><span>Tint</span></label>
                            <button type="button" class="ve-btn-slider-reset" data-slider="tint" title="Reset Tint to default" aria-label="Reset Tint to default">
                                <svg viewBox="0 0 24 24" class="ve-ic-reset" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>
                            </button>
                            <input type="range" class="ve-range" id="ve-slider-tint" min="-30" max="30" value="0">
                            <span class="ve-control-val" id="ve-val-tint" title="Click to type value">Off</span>
                        </div>

                        <div class="ve-select-row" id="ve-warmth-mode-container" style="display: none;">
                            <label class="ve-select-label" for="ve-warmthMode">Warmth Style</label>
                            <select class="ve-control-select" id="ve-warmthMode">
                                <option value="simple">Simple: Uniform Shift</option>
                                <option value="cinematic">Cinematic: Split Tone</option>
                            </select>
                        </div>
                    </div>
                </div>

                <div class="ve-footer">
                    <span id="ve-footer-status" class="ve-footer-status"><span class="ve-live-dot" aria-hidden="true"></span><span id="ve-footer-status-text">Active</span></span>
                    <span class="ve-footer-shortcut"><kbd>Alt+Shift+H</kbd> Toggle</span>
                </div>
            </div>
        `;
        this.shadow.appendChild(wrapper);

        this.osd = this.shadow.getElementById('ve-osd');
        this.osdText = this.shadow.getElementById('ve-osd-text');
        this.miniHud = this.shadow.getElementById('ve-mini-hud');
        this.miniStatus = this.shadow.getElementById('ve-mini-status');
        this.panel = this.shadow.getElementById('ve-tweak-panel');
        this.scopeBar = this.shadow.getElementById('ve-scope-bar');
        this.scopeLabel = this.shadow.getElementById('ve-scope-label');
        this.enabledToggle = this.shadow.getElementById('ve-toggle-enabled');
        this.presetGrid = this.shadow.getElementById('ve-preset-grid');
        this.footerStatus = this.shadow.getElementById('ve-footer-status');
        this.footerStatusText = this.shadow.getElementById('ve-footer-status-text');
        this.warmthModeSelect = this.shadow.getElementById('ve-warmthMode');
        this.warmthModeContainer = this.shadow.getElementById('ve-warmth-mode-container');
    }

    bindEvents() {
        // Mini HUD Open Button
        this.shadow.getElementById('ve-btn-open-hud')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.openTweakPanel();
        });

        // Close Button
        this.shadow.getElementById('ve-btn-close-hud')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.closeTweakPanel();
        });

        // Master Toggle
        this.enabledToggle?.addEventListener('change', (e) => {
            e.stopPropagation();
            if (!this.currentSettings) return;
            if (this.rawStoredData?.globalPaused) {
                e.target.checked = false;
                this.currentSettings.enabled = false;
                this.updateStatusIndicators();
                this.showOSD('Globally paused');
                return;
            }
            this.currentSettings.enabled = e.target.checked;
            applyFilters(this.currentSettings);
            this.updateStatusIndicators();
            this.saveWorkingSettings();
            this.showOSD(this.currentSettings.enabled ? 'Enhancer Active' : 'Enhancer Bypassed');
        });

        // Reset Preset Button
        this.shadow.getElementById('ve-btn-reset-preset')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.resetActivePreset();
        });

        // Subtabs
        const subBasic = this.shadow.getElementById('ve-subtab-basic');
        const subHdr = this.shadow.getElementById('ve-subtab-hdr');
        const viewBasic = this.shadow.getElementById('ve-subview-basic');
        const viewHdr = this.shadow.getElementById('ve-subview-hdr');

        subBasic?.addEventListener('click', (e) => {
            e.stopPropagation();
            subBasic.classList.add('active');
            subBasic.setAttribute('aria-selected', 'true');
            subHdr?.classList.remove('active');
            subHdr?.setAttribute('aria-selected', 'false');
            viewBasic.style.display = 'block';
            viewHdr.style.display = 'none';
            if (this.isOpen) this.applySavedPosition();
        });

        subHdr?.addEventListener('click', (e) => {
            e.stopPropagation();
            subHdr.classList.add('active');
            subHdr.setAttribute('aria-selected', 'true');
            subBasic?.classList.remove('active');
            subBasic?.setAttribute('aria-selected', 'false');
            viewHdr.style.display = 'block';
            viewBasic.style.display = 'none';
            if (this.isOpen) this.applySavedPosition();
        });

        // Sliders & Click-to-Type Readouts
        const sliderKeys = ['brightness', 'contrast', 'saturate', 'vibrance', 'shadowBoost', 'highlights', 'gamma', 'sharpness', 'warmth', 'tint'];
        sliderKeys.forEach((key) => {
            const slider = this.shadow.getElementById(`ve-slider-${key}`);
            const labelEl = this.shadow.getElementById(`ve-val-${key}`);
            if (!slider) return;

            slider.addEventListener('input', (e) => {
                e.stopPropagation();
                const val = parseInt(e.target.value, 10);
                this.onSliderInput(key, val);
            });

            slider.addEventListener('dblclick', (e) => {
                e.stopPropagation();
                if (slider.disabled) return;
                const activeP = this.currentSettings?.activePreset || DEFAULT_ACTIVE_PRESET;
                const factory = PRESET_DEFAULTS[activeP] || PRESET_DEFAULTS.balanced;
                const defVal = factory[key] !== undefined ? factory[key] : (SLIDER_RANGES[key]?.def ?? 0);
                slider.value = defVal;
                this.onSliderInput(key, defVal);
            });

            if (labelEl) {
                this.makeValueDisplayEditable(labelEl, key);
            }
        });

        // Warmth Style Selector
        this.warmthModeSelect?.addEventListener('change', (e) => {
            e.stopPropagation();
            if (!this.currentSettings) return;
            const activeKey = this.currentSettings.activePreset || DEFAULT_ACTIVE_PRESET;
            if (!this.currentSettings.presets) this.currentSettings.presets = deepClone(PRESET_DEFAULTS);
            if (!this.currentSettings.presets[activeKey]) {
                this.currentSettings.presets[activeKey] = deepClone(PRESET_DEFAULTS[activeKey] || PRESET_DEFAULTS.balanced);
            }
            this.currentSettings.presets[activeKey].warmthMode = e.target.value;
            applyFilters(this.currentSettings);
            this.broadcastLiveSettings();
            this.saveWorkingSettings();
        });

        // Individual Slider Reset Buttons
        this.shadow.querySelectorAll('.ve-btn-slider-reset').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const key = btn.dataset.slider;
                const slider = this.shadow.getElementById(`ve-slider-${key}`);
                if (!slider || slider.disabled) return;

                const activeP = this.currentSettings?.activePreset || DEFAULT_ACTIVE_PRESET;
                const factory = PRESET_DEFAULTS[activeP] || PRESET_DEFAULTS.balanced;
                const defVal = factory[key] !== undefined ? factory[key] : (SLIDER_RANGES[key]?.def ?? 0);

                slider.value = defVal;
                this.onSliderInput(key, defVal);
            });
        });

        // Stop click/drag/keyboard/wheel propagation inside panel and mini HUD so YouTube
        // won't treat slider drags as long-press 2x speed or player hotkeys.
        // Leave mousemove/pointermove/pointerover/pointerout bubbling so site cursor timers stay alive.
        const ISOLATED_EVENTS = [
            'pointerdown', 'pointerup', 'pointercancel',
            'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'auxclick',
            'touchstart', 'touchmove', 'touchend', 'touchcancel',
            'keydown', 'keyup', 'keypress', 'wheel'
        ];

        ISOLATED_EVENTS.forEach(evt => {
            this.panel?.addEventListener(evt, (e) => {
                e.stopPropagation();
                if (evt === 'keydown' && e.key === 'Escape') {
                    const realTarget = e.composedPath ? e.composedPath()[0] : e.target;
                    if (realTarget?.classList?.contains('ve-control-val-input')) return;
                    e.preventDefault();
                    this.closeTweakPanel();
                }
            });
            this.miniHud?.addEventListener(evt, (e) => {
                e.stopPropagation();
            });
        });

        // Draggable panel by its header
        const header = this.shadow.getElementById('ve-header');
        let isPanelDragging = false;
        let activePanelPointerId = null;
        let panelGrabOffsetX = 0;
        let panelGrabOffsetY = 0;
        let hasPanelDragged = false;

        if (header && this.panel) {
            const onPanelPointerMove = (e) => {
                if (!isPanelDragging || (activePanelPointerId !== null && e.pointerId !== activePanelPointerId)) return;
                e.preventDefault();
                e.stopPropagation();
                hasPanelDragged = true;

                const panelWidth = this.panel.offsetWidth || 336;
                const panelHeight = this.panel.offsetHeight || 440;

                const targetLeft = e.clientX - panelGrabOffsetX;
                const targetTop = e.clientY - panelGrabOffsetY;

                const clamped = this.clampWithinBounds(targetLeft, targetTop, panelWidth, panelHeight);

                this.panel.style.right = 'auto';
                this.panel.style.bottom = 'auto';
                this.panel.style.left = `${clamped.left}px`;
                this.panel.style.top = `${clamped.top}px`;
            };

            const stopPanelDrag = (e) => {
                if (isPanelDragging && activePanelPointerId !== null && e && typeof e.pointerId === 'number' && e.pointerId !== activePanelPointerId) {
                    return;
                }
                window.removeEventListener('pointermove', onPanelPointerMove, { capture: true });
                window.removeEventListener('pointerup', stopPanelDrag, { capture: true });
                window.removeEventListener('pointercancel', stopPanelDrag, { capture: true });
                header.removeEventListener('lostpointercapture', stopPanelDrag);

                if (isPanelDragging) {
                    if (e && e.type !== 'lostpointercapture') {
                        e.preventDefault();
                        e.stopPropagation();
                    }
                    const releaseId = activePanelPointerId;
                    activePanelPointerId = null;
                    isPanelDragging = false;
                    this.isDragging = false;
                    header.classList.remove('dragging');
                    try {
                        if (releaseId !== null) header.releasePointerCapture(releaseId);
                    } catch (_) {}

                    if (hasPanelDragged) {
                        const currentLeft = parseFloat(this.panel.style.left);
                        const currentTop = parseFloat(this.panel.style.top);
                        if (!isNaN(currentLeft) && !isNaN(currentTop)) {
                            const bounds = this.getContainerBounds();
                            const { width: miniWidth, height: miniHeight } = this.getMiniHudDimensions();
                            const panelWidth = this.panel.offsetWidth || 336;
                            const panelHeight = this.panel.offsetHeight || 440;
                            const playerRight = bounds.left + bounds.width;
                            const playerBottom = bounds.top + bounds.height;

                            let targetMiniLeft;
                            if (currentLeft + panelWidth <= playerRight - 10) {
                                targetMiniLeft = currentLeft;
                            } else {
                                targetMiniLeft = currentLeft + panelWidth - miniWidth;
                            }

                            let targetMiniTop;
                            if (currentTop + panelHeight <= playerBottom - 10) {
                                targetMiniTop = currentTop;
                            } else {
                                targetMiniTop = currentTop + panelHeight - miniHeight;
                            }

                            const miniClamped = this.clampWithinBounds(targetMiniLeft, targetMiniTop, miniWidth, miniHeight);
                            if (this.miniHud) {
                                this.miniHud.style.left = `${miniClamped.left}px`;
                                this.miniHud.style.top = `${miniClamped.top}px`;
                            }
                            this.saveHudPosition(miniClamped.left, miniClamped.top);
                        }
                    }
                }
            };

            header.addEventListener('pointerdown', (e) => {
                if (e.target.closest('.ve-toggle') || e.target.closest('.ve-close-btn')) return;
                if (e.button !== 0 || isPanelDragging) return;

                e.preventDefault();
                e.stopPropagation();

                this.isDragging = true;
                isPanelDragging = true;
                activePanelPointerId = e.pointerId;
                hasPanelDragged = false;
                header.classList.add('dragging');
                try {
                    header.setPointerCapture(e.pointerId);
                } catch (_) {}

                const panelRect = this.panel.getBoundingClientRect();
                panelGrabOffsetX = e.clientX - panelRect.left;
                panelGrabOffsetY = e.clientY - panelRect.top;

                window.addEventListener('pointermove', onPanelPointerMove, { capture: true });
                window.addEventListener('pointerup', stopPanelDrag, { capture: true });
                window.addEventListener('pointercancel', stopPanelDrag, { capture: true });
                header.addEventListener('lostpointercapture', stopPanelDrag);
            });

            header.addEventListener('dblclick', (e) => {
                if (e.target.closest('.ve-toggle') || e.target.closest('.ve-close-btn')) return;
                e.stopPropagation();
                this.resetHudPosition(true);
            });
        }

        // Draggable Mini HUD ("tweak bar")
        let isMiniDragging = false;
        let activeMiniPointerId = null;
        let miniGrabOffsetX = 0;
        let miniGrabOffsetY = 0;
        let hasMiniDragged = false;

        if (this.miniHud) {
            const onMiniPointerMove = (e) => {
                if (!isMiniDragging || (activeMiniPointerId !== null && e.pointerId !== activeMiniPointerId)) return;
                e.preventDefault();
                e.stopPropagation();
                hasMiniDragged = true;

                const miniWidth = this.miniHud.offsetWidth || 150;
                const miniHeight = this.miniHud.offsetHeight || 32;

                const targetLeft = e.clientX - miniGrabOffsetX;
                const targetTop = e.clientY - miniGrabOffsetY;

                const clamped = this.clampWithinBounds(targetLeft, targetTop, miniWidth, miniHeight);

                this.miniHud.style.right = 'auto';
                this.miniHud.style.bottom = 'auto';
                this.miniHud.style.left = `${clamped.left}px`;
                this.miniHud.style.top = `${clamped.top}px`;
            };

            const stopMiniDrag = (e) => {
                if (isMiniDragging && activeMiniPointerId !== null && e && typeof e.pointerId === 'number' && e.pointerId !== activeMiniPointerId) {
                    return;
                }
                window.removeEventListener('pointermove', onMiniPointerMove, { capture: true });
                window.removeEventListener('pointerup', stopMiniDrag, { capture: true });
                window.removeEventListener('pointercancel', stopMiniDrag, { capture: true });
                this.miniHud.removeEventListener('lostpointercapture', stopMiniDrag);

                if (isMiniDragging) {
                    if (e && e.type !== 'lostpointercapture') {
                        e.preventDefault();
                        e.stopPropagation();
                    }
                    const releaseId = activeMiniPointerId;
                    activeMiniPointerId = null;
                    isMiniDragging = false;
                    this.isDragging = false;
                    this.miniHud.classList.remove('dragging');
                    try {
                        if (releaseId !== null) this.miniHud.releasePointerCapture(releaseId);
                    } catch (_) {}

                    if (hasMiniDragged) {
                        const currentLeft = parseFloat(this.miniHud.style.left);
                        const currentTop = parseFloat(this.miniHud.style.top);
                        if (!isNaN(currentLeft) && !isNaN(currentTop)) {
                            this.saveHudPosition(currentLeft, currentTop);
                        }
                    }
                }
            };

            this.miniHud.addEventListener('pointerdown', (e) => {
                if (e.target.closest('#ve-btn-open-hud')) return;
                if (e.button !== 0 || isMiniDragging) return;

                e.preventDefault();
                e.stopPropagation();

                this.isDragging = true;
                isMiniDragging = true;
                activeMiniPointerId = e.pointerId;
                hasMiniDragged = false;
                this.miniHud.classList.add('dragging');
                try {
                    this.miniHud.setPointerCapture(e.pointerId);
                } catch (_) {}

                const miniRect = this.miniHud.getBoundingClientRect();
                miniGrabOffsetX = e.clientX - miniRect.left;
                miniGrabOffsetY = e.clientY - miniRect.top;

                window.addEventListener('pointermove', onMiniPointerMove, { capture: true });
                window.addEventListener('pointerup', stopMiniDrag, { capture: true });
                window.addEventListener('pointercancel', stopMiniDrag, { capture: true });
                this.miniHud.addEventListener('lostpointercapture', stopMiniDrag);
            });

            this.miniHud.addEventListener('dblclick', (e) => {
                if (e.target.closest('#ve-btn-open-hud')) return;
                e.stopPropagation();
                this.resetHudPosition(true);
            });

            this.miniHud.addEventListener('pointerenter', () => {
                if (this.isOpen) return;
                this.isMiniHovered = true;
                this._showMiniHud();
            });

            this.miniHud.addEventListener('pointerleave', () => {
                this.isMiniHovered = false;
                if (this.isOpen || this.isDragging) return;
                clearTimeout(this.mouseIdleTimer);
                this.mouseIdleTimer = setTimeout(() => {
                    if (!this.isOpen && !this.isMiniHovered && !this.isDragging) {
                        this._hideMiniHud();
                    }
                }, HUD_IDLE_TIMEOUT);
            });

            this.miniHud.addEventListener('pointermove', () => {
                if (this.isOpen) return;
                this.isMiniHovered = true;
                this._showMiniHud();
            });
        }

        this.panel?.addEventListener('pointerenter', () => {
            clearTimeout(this.mouseIdleTimer);
        });

        // Close tweak panel automatically when clicking outside (no fullscreen backdrop needed)
        const handleOutsideDismiss = (e) => {
            if (!this.isOpen) return;
            if (e.button !== 0) return;
            const path = e.composedPath ? e.composedPath() : [];
            if (path.includes(this.panel) || path.includes(this.miniHud)) return;
            this.closeTweakPanel();
        };
        window.addEventListener('pointerdown', handleOutsideDismiss, true);

        const handleEscapeDismiss = (e) => {
            if (this.isOpen && (e.key === 'Escape' || e.key === 'Esc' || e.keyCode === 27)) {
                e.preventDefault();
                e.stopPropagation();
                this.closeTweakPanel();
            }
        };
        this.panel?.addEventListener('keydown', handleEscapeDismiss);

        const captureOpts = { capture: true, passive: true };
        window.addEventListener('mousemove', this.handleMouseMove, captureOpts);
        window.addEventListener('pointermove', this.handleMouseMove, captureOpts);

        // Fullscreen change handler to re-mount host into active fullscreen element
        // and maintain proportional HUD position across windowed and fullscreen modes
        const handleFullscreen = () => {
            if (!this.isFullscreen()) {
                this.osd?.classList.remove('visible');
                clearTimeout(this.osdTimer);
                if (!this.isHudAllowed() && !this.isOpen) {
                    this.unmount();
                    return;
                }
            }
            if (this.isHudAllowed()) {
                this.mount();
                this.applySavedPosition();
                this.flashMiniHud();
            }
            // Reflow safety: re-apply after fullscreen layout reflow stabilizes
            setTimeout(() => {
                if (!this.isFullscreen() && !this.isHudAllowed() && !this.isOpen) {
                    this.unmount();
                    return;
                }
                if (this.isHudAllowed()) {
                    this.mount();
                    this.applySavedPosition();
                }
            }, 60);
        };
        document.addEventListener('fullscreenchange', handleFullscreen);
        document.addEventListener('webkitfullscreenchange', handleFullscreen);
        window.addEventListener('resize', () => {
            if (this.isMounted || this.isOpen) {
                this.applySavedPosition();
            }
        }, { passive: true });
        window.addEventListener('scroll', () => {
            if (this.isMounted || this.isOpen) {
                this.applySavedPosition();
            }
        }, { passive: true, capture: true });
    }

    isValidVideoElement(v) {
        if (!v || v.nodeName !== 'VIDEO') return false;
        if (isSearchEnginePage()) return false;

        const rect = v.getBoundingClientRect();
        if (rect.width < 160 || rect.height < 90) return false;

        const style = window.getComputedStyle(v);
        if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') === 0) {
            return false;
        }

        if (v.ended) return false;

        const isPlaying = !v.paused;
        const hasPlayed = v.currentTime > 0;

        if (isPlaying || hasPlayed || v.readyState >= 1 || v.duration > 0 || v.currentSrc || v.src || v.querySelector('source')) {
            return true;
        }

        return false;
    }

    hasVideo() {
        if (isSearchEnginePage()) return false;
        const videos = document.querySelectorAll('video');
        for (let i = 0; i < videos.length; i++) {
            if (this.isValidVideoElement(videos[i])) {
                return true;
            }
        }
        return false;
    }

    isEligiblePage() {
        const host = (window.location.hostname || '').toLowerCase();
        return host.includes('reanime') ||
               host.includes('aniwatch') ||
               host.includes('hianime') ||
               host.includes('crunchyroll') ||
               host.includes('9anime');
    }

    hasEligibleContent() {
        // Search engine result pages should NEVER mount the HUD
        if (isSearchEnginePage()) return false;

        // Child iframes should never mount a HUD - only the top window hosts the HUD
        if (window.top !== window.self) return false;

        // Active iframe player reported mouse activity
        if (this._hasIframeMouseActivity) return true;

        // 1. If this frame contains an active visible video element
        if (this.hasVideo()) return true;

        // 2. If this page hosts a visible video player iframe (e.g. reanime.to), top frame hosts the HUD for it
        if (findVideoPlayerIframe()) {
            return true;
        }

        // 3. Eligible anime/video streaming sites (e.g. reanime.to/home)
        if (this.isEligiblePage()) {
            return true;
        }

        // 4. Image enhancement (ONLY if explicitly enabled by user and not on search engines)
        if (this.currentSettings?.enableImages && !isSearchEnginePage()) {
            const imgs = document.querySelectorAll('img');
            for (let i = 0; i < imgs.length; i++) {
                const r = imgs[i].getBoundingClientRect();
                if (r.width >= 160 && r.height >= 90 && r.bottom > 30 && r.top < (window.innerHeight - 30)) {
                    return true;
                }
            }
        }

        return false;
    }

    applyTheme(color) {
        if (!color) return;
        this.themeColor = color;
        if (!this._domBuilt) return;
        const textCol = getLuminanceContrast(color);
        this.host.style.setProperty('--accent-color', color);
        this.host.style.setProperty('--accent-text', textCol);
        if (this.shadow) {
            if (this.shadow.host) {
                this.shadow.host.style.setProperty('--accent-color', color);
                this.shadow.host.style.setProperty('--accent-text', textCol);
            }
            if (this.panel) {
                this.panel.style.setProperty('--accent-color', color);
                this.panel.style.setProperty('--accent-text', textCol);
            }
            if (this.miniHud) {
                this.miniHud.style.setProperty('--accent-color', color);
                this.miniHud.style.setProperty('--accent-text', textCol);
            }
            if (this.osd) {
                this.osd.style.setProperty('--accent-color', color);
                this.osd.style.setProperty('--accent-text', textCol);
            }
            const dot = this.shadow.getElementById('ve-dot');
            if (dot) dot.style.background = color;
            const liveBadge = this.shadow.getElementById('ve-live-badge');
            if (liveBadge) liveBadge.style.color = color;
            this.shadow.querySelectorAll('.ve-range').forEach(slider => {
                const val = parseFloat(slider.value);
                if (!isNaN(val)) this.updateSliderFill(slider, val);
            });
        }
    }

    isFullscreen() {
        if (this._iframeIsFullscreen || this._parentIsFullscreen) return true;
        if (document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement) {
            return true;
        }
        if (Math.abs(window.innerHeight - screen.height) <= 4 && Math.abs(window.innerWidth - screen.width) <= 4) {
            return true;
        }
        if (window.top !== window.self) {
            if (Math.abs(window.innerWidth - screen.width) <= 15 && Math.abs(window.innerHeight - screen.height) <= 15) {
                return true;
            }
        }
        const videos = document.querySelectorAll('video');
        for (let i = 0; i < videos.length; i++) {
            const v = videos[i];
            if (v && (v.webkitDisplayingFullscreen || v.webkitPresentationMode === 'fullscreen')) {
                return true;
            }
        }
        return false;
    }

    isHudEnabled() {
        return this.currentSettings ? Boolean(this.currentSettings.enableHud) : false;
    }

    isHudAllowed() {
        return this.isHudEnabled();
    }

    setHudEnabled(enabled) {
        if (!this.currentSettings) this.currentSettings = {};
        this.currentSettings.enableHud = Boolean(enabled);
        if (!this.isHudEnabled()) {
            this.unmount();
        } else if (this.hasEligibleContent()) {
            this.mount();
            this.flashMiniHud();
        }
    }

    _layerOf(target) {
        if (!target) return null;
        const fs = document.fullscreenElement || document.webkitFullscreenElement;
        if (fs && fs.nodeName !== 'VIDEO' && (fs === target || fs.contains(target))) return fs;
        for (let n = target, i = 0; n && i < 64; n = n.parentElement, i += 1) {
            try {
                if ((n.localName === 'dialog' && n.matches(':modal')) || n.matches(':popover-open')) return n;
            } catch (_) {
                // Browser without :modal / :popover-open support
            }
        }
        return null;
    }

    _raisePopover(layer) {
        if (!this.host || !layer || typeof this.host.showPopover !== 'function') return;
        try {
            const isOpenPopover = this.host.matches(':popover-open');
            if (isOpenPopover && this._raisedOver === layer) return;
            if (!this.host.hasAttribute('popover')) {
                this.host.setAttribute('popover', 'manual');
            }
            if (isOpenPopover) this.host.hidePopover();
            this.host.showPopover();
            this._raisedOver = layer;
        } catch (_) {
            // Leave host mounted normally if popover cannot be shown
        }
    }

    _lowerPopover() {
        this._raisedOver = null;
        if (!this.host || typeof this.host.hidePopover !== 'function' || !this.host.hasAttribute('popover')) return;
        try {
            if (this.host.matches(':popover-open')) this.host.hidePopover();
        } catch (_) {}
        this.host.removeAttribute('popover');
    }

    syncHostVisibility() {
        if (!this._domBuilt || !this.host) return;
        const shouldShow = Boolean(this.isOpen || this._miniVisible || this._osdVisible || this.isDragging);
        if (shouldShow && this.host.parentElement) {
            clearTimeout(this._hostHideTimer);
            this.host.style.setProperty('display', 'block', 'important');
            const layer = this._layerOf(this.host.parentElement);
            if (layer) {
                this._raisePopover(layer);
            } else {
                this._lowerPopover();
            }
        } else {
            this._lowerPopover();
            this.host.style.setProperty('display', 'none', 'important');
        }
    }

    _showMiniHud() {
        if (!this._domBuilt || !this.isMounted || !this.isHudAllowed() || this.isOpen) return;
        const wasVisible = this._miniVisible;
        this._miniVisible = true;
        clearTimeout(this._hostHideTimer);
        if (this.miniHud) {
            this.miniHud.style.display = '';
            this.miniHud.classList.remove('hidden');
        }
        this.syncHostVisibility();
        if (!wasVisible) {
            this.applySavedPosition();
        }
        this.miniHud?.classList.add('visible');
        clearTimeout(this.mouseIdleTimer);
        this.mouseIdleTimer = setTimeout(() => {
            if (!this.isOpen && !this.isMiniHovered && !this.isDragging) {
                this._hideMiniHud();
            }
        }, HUD_IDLE_TIMEOUT);
    }

    _hideMiniHud(immediate = false) {
        if (this.isOpen || this.isDragging) return;
        this._miniVisible = false;
        this.miniHud?.classList.remove('visible');
        clearTimeout(this._hostHideTimer);
        if (immediate) {
            this.syncHostVisibility();
        } else {
            this._hostHideTimer = setTimeout(() => {
                if (!this._miniVisible && !this.isOpen && !this.isMiniHovered && !this.isDragging) {
                    this.syncHostVisibility();
                }
            }, 220);
        }
    }

    flashMiniHud() {
        this._showMiniHud();
    }

    mount(forceForOsd = false) {
        if (!forceForOsd && !this.isOpen && (!this.isHudAllowed() || !this.hasEligibleContent())) {
            this.unmount();
            return;
        }

        let target = document.fullscreenElement || document.webkitFullscreenElement || document.body || document.documentElement;
        if (!target) {
            this.unmount();
            return;
        }

        if (target.nodeName === 'IFRAME') {
            target = target.parentElement || document.body || document.documentElement;
        }

        this.ensureBuilt();

        if (this.host.parentElement !== target) {
            this._lowerPopover();
            target.appendChild(this.host);
        }

        // Shrink-wrap host to 0x0 so it never forms a full-viewport fixed layer over video/cursor planes
        const hostStyles = {
            all: 'initial',
            position: 'fixed',
            top: '0px',
            left: '0px',
            width: '0px',
            height: '0px',
            margin: '0px',
            padding: '0px',
            border: '0px',
            background: 'transparent',
            overflow: 'visible',
            'z-index': '2147483647',
            'pointer-events': 'none',
            opacity: '1',
            visibility: 'visible'
        };
        for (const [prop, val] of Object.entries(hostStyles)) {
            this.host.style.setProperty(prop, val, 'important');
        }

        if (!this.isOpen) {
            this.panel?.classList.remove('open');
        }

        if (!this.isHudAllowed()) {
            this._miniVisible = false;
            this.miniHud?.classList.remove('visible');
            this.miniHud?.classList.add('hidden');
            if (this.miniHud) this.miniHud.style.display = 'none';
        } else if (!this.isOpen) {
            if (this.miniHud) this.miniHud.style.display = '';
        }

        this.syncHostVisibility();

        this.isMounted = true;
        this.applySavedPosition();

        this.bindPlayerHoverListeners();

        const playerEl = this.getVideoPlayerElement();
        if (window.ResizeObserver && playerEl && this._observedPlayer !== playerEl) {
            if (this._playerResizeObserver) {
                this._playerResizeObserver.disconnect();
            }
            this._playerResizeObserver = new ResizeObserver(() => {
                if (this._miniVisible || this.isOpen) {
                    this.applySavedPosition();
                }
            });
            this._playerResizeObserver.observe(playerEl);
            this._observedPlayer = playerEl;
        }
    }

    bindPlayerHoverListeners() {
        if (!this._domBuilt || typeof this.handleMouseMove !== 'function') return;

        const bindTargetEvents = (el) => {
            if (!el || el._veMouseBound) return;
            el._veMouseBound = true;
            ['pointerenter', 'mouseenter', 'mouseover', 'pointerover', 'pointermove', 'mousemove'].forEach(evt => {
                el.addEventListener(evt, this.handleMouseMove, { capture: true, passive: true });
            });
            ['pointerleave', 'mouseleave'].forEach(evt => {
                el.addEventListener(evt, () => {
                    if (this.isOpen || this.isMiniHovered || this.isDragging) return;
                    clearTimeout(this.mouseIdleTimer);
                    this.mouseIdleTimer = setTimeout(() => {
                        if (!this.isOpen && !this.isMiniHovered && !this.isDragging) {
                            this._hideMiniHud();
                        }
                    }, 800);
                }, { passive: true });
            });
        };

        const targets = [
            this.getVideoPlayerElement(),
            findVideoPlayerIframe(),
            document.querySelector('.html5-video-player'),
            document.querySelector('#movie_player'),
            document.querySelector('[data-player]'),
            document.querySelector('#player'),
            document.querySelector('.player'),
            document.querySelector('#player-container'),
            document.querySelector('.player-container'),
            document.querySelector('#video-player'),
            document.querySelector('.video-player'),
            document.querySelector('.player-wrapper'),
            document.querySelector('#player-wrapper'),
            document.querySelector('video')
        ];

        targets.forEach(el => {
            if (!el) return;
            bindTargetEvents(el);
            if (el.parentElement) {
                bindTargetEvents(el.parentElement);
                if (el.parentElement.parentElement) {
                    bindTargetEvents(el.parentElement.parentElement);
                }
            }
        });
    }

    unmount() {
        this.isMounted = false;
        this.isOpen = false;
        this.isMiniHovered = false;
        this.isDragging = false;
        this._miniVisible = false;
        this._osdVisible = false;
        this._lastPointerX = null;
        this._lastPointerY = null;
        clearTimeout(this.osdTimer);
        clearTimeout(this.mouseIdleTimer);
        clearTimeout(this._hostHideTimer);

        if (this._playerResizeObserver) {
            this._playerResizeObserver.disconnect();
            this._playerResizeObserver = null;
            this._observedPlayer = null;
        }

        if (!this._domBuilt) return;

        this.panel?.classList.remove('open');
        this.miniHud?.classList.remove('visible');
        this.miniHud?.classList.remove('dragging');
        this.osd?.classList.remove('visible');
        this._lowerPopover();

        if (this.host?.parentElement) {
            this.host.parentElement.removeChild(this.host);
        }
    }

    updateData(data, hostname, resolvedSettings) {
        this.rawStoredData = deepClone(data);
        this.hostname = hostname;
        this.currentSettings = deepClone(resolvedSettings);

        const theme = data.themeColor || '#ff9800';
        this.applyTheme(theme);

        if (!this.isDragging) {
            if (data.hudPosition && typeof data.hudPosition.xRatio === 'number' && typeof data.hudPosition.yRatio === 'number') {
                this.savedPosition = data.hudPosition;
            } else if (data.hudPosition === null) {
                this.savedPosition = null;
            }
        }

        if (!this.isHudAllowed() || !this.hasEligibleContent()) {
            this.unmount();
            return;
        }

        if (!this._domBuilt) {
            if (window.top === window.self || this.isFullscreen()) {
                this.mount();
            }
            return;
        }

        this.renderPresetButtons();

        if (this.isMounted || this.isOpen) {
            this.mount();
            if (!this.isDragging) {
                this.applySavedPosition();
            }
        }

        // Update status indicators and Tweak Panel toggle
        const isEnabled = this.currentSettings.enabled ?? true;
        if (this.enabledToggle) {
            this.enabledToggle.checked = isEnabled;
        }
        this.updateStatusIndicators();

        this.updateScopeUI();
        this.updateSlidersUI();
    }

    updateStatusIndicators() {
        if (!this.currentSettings) return;
        const isPaused = Boolean(this.currentSettings.globalPaused || this.rawStoredData?.globalPaused);
        const isEnabled = (this.currentSettings.enabled ?? true) && !isPaused;
        const activeKey = this.currentSettings.activePreset || DEFAULT_ACTIVE_PRESET;
        const activeName = this.currentSettings.presetNames?.[activeKey] || DEFAULT_PRESET_NAMES[activeKey] || activeKey;

        if (this.enabledToggle) {
            this.enabledToggle.disabled = isPaused;
            this.enabledToggle.title = isPaused ? 'Globally paused' : 'Toggle enhancement';
        }
        if (this.miniHud) {
            this.miniHud.classList.toggle('is-off', !isEnabled);
        }
        if (this.miniStatus) {
            this.miniStatus.textContent = isEnabled ? `HDR · ${activeName}` : (isPaused ? 'HDR · Paused' : 'HDR · Off');
        }
        if (this.footerStatus && this.footerStatusText) {
            this.footerStatus.classList.toggle('is-off', !isEnabled);
            if (isPaused) {
                this.footerStatusText.textContent = 'Paused · Global';
            } else if (!isEnabled) {
                this.footerStatusText.textContent = 'Bypassed';
            } else {
                this.footerStatusText.textContent = 'Active';
            }
        }
    }

    updateScopeUI() {
        const hostname = this.hostname;
        const hasSiteOverride = Boolean(hostname && this.rawStoredData?.siteSettings?.[hostname]);

        if (this.scopeLabel) {
            this.scopeLabel.textContent = hostname || 'Global';
        }
        if (this.scopeBar) {
            this.scopeBar.classList.toggle('has-override', hasSiteOverride);
            const globalIc = this.scopeBar.querySelector('.ve-scope-ic-global');
            const siteIc = this.scopeBar.querySelector('.ve-scope-ic-site');
            if (globalIc) globalIc.style.display = hostname ? 'none' : 'inline-block';
            if (siteIc) siteIc.style.display = hostname ? 'inline-block' : 'none';
        }
    }

    renderPresetButtons() {
        if (!this.presetGrid || !this.currentSettings) return;
        this.presetGrid.innerHTML = '';

        const presets = this.currentSettings.presets || PRESET_DEFAULTS;
        const presetNames = this.currentSettings.presetNames || DEFAULT_PRESET_NAMES;
        const activeKey = this.currentSettings.activePreset || DEFAULT_ACTIVE_PRESET;

        Object.keys(presets).forEach(key => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.dataset.presetKey = key;
            btn.className = `ve-skew-btn ve-preset-btn ${key === activeKey ? 'active' : ''}`;
            const label = presetNames[key] || DEFAULT_PRESET_NAMES[key] || key;
            btn.textContent = label;
            btn.title = `Switch to ${label} preset`;
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.activatePreset(key);
            });
            this.presetGrid.appendChild(btn);
        });
    }

    updatePresetButtonsActiveState() {
        if (!this.presetGrid) return;
        const activeKey = this.currentSettings?.activePreset || DEFAULT_ACTIVE_PRESET;
        const btns = this.presetGrid.querySelectorAll('.ve-preset-btn');
        btns.forEach(btn => {
            btn.classList.toggle('active', btn.dataset.presetKey === activeKey);
        });
    }

    updateSlidersUI() {
        if (!this._domBuilt || !this.shadow || !this.currentSettings) return;
        const activeKey = this.currentSettings.activePreset || DEFAULT_ACTIVE_PRESET;
        const vals = this.currentSettings.presets?.[activeKey] || PRESET_DEFAULTS[activeKey] || PRESET_DEFAULTS.balanced;
        const isPerf = Boolean(this.currentSettings.performanceMode);

        const sliderKeys = ['brightness', 'contrast', 'saturate', 'vibrance', 'shadowBoost', 'highlights', 'gamma', 'sharpness', 'warmth', 'tint'];
        sliderKeys.forEach(key => {
            const slider = this.shadow.getElementById(`ve-slider-${key}`);
            if (slider && vals[key] !== undefined) {
                slider.value = vals[key];
                this.updateValueDisplay(key, vals[key]);
                this.updateSliderFill(slider, vals[key]);
            }
            if (slider && (key === 'shadowBoost' || key === 'highlights' || key === 'gamma' || key === 'sharpness')) {
                const row = slider.closest('.ve-control-row');
                const resetBtn = row?.querySelector('.ve-btn-slider-reset');
                if (row) {
                    row.classList.toggle('ve-disabled-perf', isPerf);
                    row.title = isPerf ? 'Bypassed in Performance Mode' : '';
                }
                slider.disabled = isPerf;
                if (resetBtn) resetBtn.disabled = isPerf;
            }
        });

        this.updateWarmthModeUI(vals);
        this.updateStatusIndicators();
    }

    updateWarmthModeUI(vals) {
        if (!this.warmthModeSelect || !this.warmthModeContainer || !vals) return;
        const warmthVal = vals.warmth || 0;
        const isActive = Math.abs(warmthVal) > 0;
        this.warmthModeContainer.style.display = isActive ? 'flex' : 'none';
        this.warmthModeSelect.disabled = !isActive;
        if (vals.warmthMode) {
            this.warmthModeSelect.value = vals.warmthMode;
        }
        if (this.isOpen) {
            this.clampOpenPanel();
        }
    }

    makeValueDisplayEditable(labelEl, key) {
        labelEl.addEventListener('click', (e) => {
            e.stopPropagation();
            const slider = this.shadow.getElementById(`ve-slider-${key}`);
            if (!slider || slider.disabled) return;

            const isGamma = key === 'gamma';
            const currentVal = parseInt(slider.value, 10);
            const input = document.createElement('input');
            input.type = 'number';
            input.className = 've-control-val-input';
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
                input.replaceWith(labelEl);
                this.onSliderInput(key, newVal);
            };

            input.addEventListener('keydown', (ev) => {
                ev.stopPropagation();
                if (ev.key === 'Enter') input.blur();
                if (ev.key === 'Escape') {
                    input.value = isGamma ? (currentVal / 100).toFixed(2) : currentVal;
                    input.blur();
                }
            });

            input.addEventListener('blur', commitValue, { once: true });
        });
    }

    updateValueDisplay(key, val) {
        const el = this.shadow.getElementById(`ve-val-${key}`);
        if (!el) return;

        if (key === 'warmth') el.textContent = `${val > 0 ? '+' : ''}${val}°`;
        else if (key === 'tint') el.textContent = val === 0 ? 'Off' : `${val > 0 ? '+' : ''}${val}`;
        else if (key === 'gamma') el.textContent = (val / 100).toFixed(2);
        else if (key === 'sharpness' || key === 'shadowBoost' || key === 'highlights' || key === 'vibrance') {
            el.textContent = val === 0 ? 'Off' : `${val}%`;
        } else {
            el.textContent = `${val}%`;
        }
    }

    updateSliderFill(slider, val) {
        const min = parseFloat(slider.min);
        const max = parseFloat(slider.max);
        const pct = ((val - min) / (max - min)) * 100;
        slider.style.background = `linear-gradient(to right,
            var(--accent-color, #ff9800) 0%,
            var(--accent-color, #ff9800) ${pct}%,
            #262632 ${pct}%,
            #262632 100%)`;
    }

    broadcastLiveSettings() {
        try {
            browser.runtime.sendMessage({
                type: 'SYNC_TAB_SETTINGS',
                settings: this.currentSettings
            }).catch(() => {});
        } catch (e) {}
    }

    onSliderInput(key, val) {
        if (!this.currentSettings) this.currentSettings = {};
        if (!this.currentSettings.presets) {
            this.currentSettings.presets = deepClone(PRESET_DEFAULTS);
        }
        const activeKey = this.currentSettings.activePreset || DEFAULT_ACTIVE_PRESET;
        if (!this.currentSettings.presets[activeKey]) {
            this.currentSettings.presets[activeKey] = deepClone(PRESET_DEFAULTS[activeKey] || PRESET_DEFAULTS.balanced);
        }
        this.currentSettings.presets[activeKey][key] = val;

        applyFilters(this.currentSettings);

        const slider = this.shadow.getElementById(`ve-slider-${key}`);
        if (slider) this.updateSliderFill(slider, val);
        this.updateValueDisplay(key, val);
        if (key === 'warmth') {
            this.updateWarmthModeUI(this.currentSettings.presets[activeKey]);
        }

        this.broadcastLiveSettings();
        this.debouncedSaveWorkingSettings();
    }

    activatePreset(presetName) {
        if (!this.currentSettings) this.currentSettings = {};
        this.currentSettings.activePreset = presetName;

        applyFilters(this.currentSettings);
        this.broadcastLiveSettings();
        this.saveWorkingSettings();

        const label = this.currentSettings.presetNames?.[presetName] || DEFAULT_PRESET_NAMES[presetName] || presetName;
        this.showOSD('Preset', label);

        this.updatePresetButtonsActiveState();
        this.updateSlidersUI();
    }

    resetActivePreset() {
        if (!this.currentSettings) this.currentSettings = {};
        const activeKey = this.currentSettings.activePreset || DEFAULT_ACTIVE_PRESET;
        const factory = PRESET_DEFAULTS[activeKey] || PRESET_DEFAULTS.balanced;
        const defaultName = DEFAULT_PRESET_NAMES[activeKey] || activeKey;

        if (!this.currentSettings.presets) this.currentSettings.presets = deepClone(PRESET_DEFAULTS);
        this.currentSettings.presets[activeKey] = deepClone(factory);

        if (DEFAULT_PRESET_NAMES[activeKey] && this.currentSettings.presetNames) {
            this.currentSettings.presetNames[activeKey] = defaultName;
        }

        applyFilters(this.currentSettings);
        this.broadcastLiveSettings();
        this.saveWorkingSettings();

        const label = this.currentSettings.presetNames?.[activeKey] || defaultName;
        this.showOSD('Preset Reset', label);

        this.updateSlidersUI();
        this.updatePresetButtonsActiveState();
    }

    cyclePreset(direction) {
        if (!this.currentSettings) return;
        const presets = Object.keys(this.currentSettings.presets || PRESET_DEFAULTS);
        if (!presets.length) return;

        const currentIdx = presets.indexOf(this.currentSettings.activePreset);
        const nextIdx = (currentIdx + direction + presets.length) % presets.length;
        this.activatePreset(presets[nextIdx]);
    }

    saveWorkingSettings() {
        if (!this.currentSettings || !this.rawStoredData) return;
        const hostname = this.hostname;

        // Ensure site override exists when tweaking on this domain
        if (hostname) {
            if (!this.rawStoredData.siteSettings) this.rawStoredData.siteSettings = {};
            this.rawStoredData.siteSettings[hostname] = {
                enabled: this.currentSettings.enabled,
                enableImages: this.currentSettings.enableImages,
                activePreset: this.currentSettings.activePreset,
                presets: this.currentSettings.presets,
                presetVersion: PRESET_VERSION,
                performanceMode: this.currentSettings.performanceMode,
                aspectRatio: this.currentSettings.aspectRatio,
                audioBoost: this.currentSettings.audioBoost,
                audioCompressor: this.currentSettings.audioCompressor,
                presetNames: this.currentSettings.presetNames
            };

            ignoreStorageUpdateUntil = Date.now() + 600;
            const siteSettingsSnapshot = this.rawStoredData.siteSettings;
            scheduleIdleTask(() => {
                ignoreStorageUpdateUntil = Math.max(ignoreStorageUpdateUntil, Date.now() + 600);
                browser.storage.local.set({ siteSettings: siteSettingsSnapshot }).catch(console.error);
            }, 300);
        } else {
            ignoreStorageUpdateUntil = Date.now() + 600;
            const globalSnapshot = {
                enabled: this.currentSettings.enabled,
                activePreset: this.currentSettings.activePreset,
                presets: this.currentSettings.presets,
                presetVersion: PRESET_VERSION
            };
            scheduleIdleTask(() => {
                ignoreStorageUpdateUntil = Math.max(ignoreStorageUpdateUntil, Date.now() + 600);
                browser.storage.local.set(globalSnapshot).catch(console.error);
            }, 300);
        }

        this.updateScopeUI();
    }

    showOSD(title, sub = '') {
        if (!this.isFullscreen()) return;
        if (!this.isHudEnabled() && !this.isOpen) return;
        if (!this.hasEligibleContent()) return;

        this.mount(true);
        if (!this.osd || !this.osdText) return;

        this._osdVisible = true;
        clearTimeout(this._hostHideTimer);
        this.syncHostVisibility();

        this.osdText.textContent = sub ? `${title} · ${sub}` : title;
        this.osd.classList.add('visible');

        clearTimeout(this.osdTimer);
        this.osdTimer = setTimeout(() => {
            this._osdVisible = false;
            this.osd?.classList.remove('visible');
            if (!this.isHudEnabled() && !this.isOpen) {
                this.unmount();
            } else {
                this.syncHostVisibility();
            }
        }, 1600);
    }

    getVideoPlayerElement() {
        if (isSearchEnginePage()) return null;

        const fs = document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement;
        if (fs) {
            if (fs.nodeName === 'VIDEO' && this.isValidVideoElement(fs)) {
                return fs;
            }
            const innerVideo = fs.querySelector('video');
            if (innerVideo && this.isValidVideoElement(innerVideo)) {
                return fs;
            }
            if (fs.nodeName === 'IFRAME' || fs.querySelector('iframe')) {
                return fs;
            }
            return fs;
        }

        // 1. YouTube and standard web video player containers - MUST contain a valid video element
        const playerContainers = document.querySelectorAll('.html5-video-player, #movie_player, .jwplayer, .vjs-tech');
        for (let i = 0; i < playerContainers.length; i++) {
            const container = playerContainers[i];
            const rect = container.getBoundingClientRect();
            if (rect.width >= 160 && rect.height >= 90) {
                const style = window.getComputedStyle(container);
                if (style.display !== 'none' && style.visibility !== 'hidden') {
                    const v = container.querySelector('video') || (container.nodeName === 'VIDEO' ? container : null);
                    if (v && this.isValidVideoElement(v)) {
                        return container;
                    }
                }
            }
        }

        // 2. Visible HTML5 video element with valid player dimensions and active playback
        const videos = document.querySelectorAll('video');
        for (let i = 0; i < videos.length; i++) {
            const v = videos[i];
            if (this.isValidVideoElement(v)) {
                const parent = v.parentElement;
                if (parent) {
                    const rect = v.getBoundingClientRect();
                    const pRect = parent.getBoundingClientRect();
                    if (Math.abs(pRect.width - rect.width) < 20 && Math.abs(pRect.height - rect.height) < 20) {
                        return parent;
                    }
                }
                return v;
            }
        }

        // 3. Video player iframes (e.g. streaming anime players, embed players)
        const iframe = findVideoPlayerIframe();
        if (iframe) {
            const rect = iframe.getBoundingClientRect();
            if (rect.width >= 160 && rect.height >= 90) {
                const style = window.getComputedStyle(iframe);
                if (style.display !== 'none' && style.visibility !== 'hidden') {
                    return iframe;
                }
            }
        }

        // 4. Fallback for image enhancement (only if user enabled images in settings and not on search engines)
        if (this.currentSettings?.enableImages && !isSearchEnginePage()) {
            const imgs = document.querySelectorAll('img');
            for (let i = 0; i < imgs.length; i++) {
                const img = imgs[i];
                const rect = img.getBoundingClientRect();
                if (rect.width >= 160 && rect.height >= 90 && rect.bottom > 30 && rect.top < (window.innerHeight - 30)) {
                    return img;
                }
            }
        }

        return null;
    }

    getContainerBounds() {
        if (this.isFullscreen() || window.top !== window.self) {
            return {
                width: window.innerWidth || 320,
                height: window.innerHeight || 240,
                left: 0,
                top: 0,
                right: window.innerWidth || 320,
                bottom: window.innerHeight || 240,
                isPlayer: true
            };
        }
        const player = this.getVideoPlayerElement();
        if (player) {
            const rect = player.getBoundingClientRect();
            if (rect.width >= 160 && rect.height >= 90) {
                return {
                    width: rect.width,
                    height: rect.height,
                    left: rect.left,
                    top: rect.top,
                    right: rect.right,
                    bottom: rect.bottom,
                    isPlayer: true
                };
            }
        }
        return {
            width: window.innerWidth || 320,
            height: window.innerHeight || 240,
            left: 0,
            top: 0,
            right: window.innerWidth || 320,
            bottom: window.innerHeight || 240,
            isPlayer: false
        };
    }

    isPlayerInView(bounds) {
        if (!bounds || !bounds.isPlayer) return true;
        if (this.isFullscreen() || window.top !== window.self) return true;
        return (
            bounds.bottom > 30 &&
            bounds.top < (window.innerHeight - 30) &&
            bounds.right > 30 &&
            bounds.left < (window.innerWidth - 30)
        );
    }

    clampWithinBounds(targetLeft, targetTop, width, height, padding = 10) {
        const bounds = this.getContainerBounds();

        // 1. Calculate horizontal bounds relative to player
        let minLeft = bounds.left + padding;
        let maxLeft = bounds.left + bounds.width - width - padding;

        if (maxLeft < minLeft) {
            maxLeft = minLeft;
        }

        const vpMinLeft = padding;
        const vpMaxLeft = Math.max(padding, window.innerWidth - width - padding);

        minLeft = Math.max(vpMinLeft, minLeft);
        maxLeft = Math.min(vpMaxLeft, maxLeft);
        if (maxLeft < minLeft) maxLeft = minLeft;

        const clampedLeft = Math.max(minLeft, Math.min(targetLeft, maxLeft));

        // 2. Calculate vertical bounds relative to player
        let minTop = bounds.top + padding;
        let maxTop = bounds.top + bounds.height - height - padding;

        if (maxTop < minTop) {
            maxTop = minTop;
        }

        const vpMinTop = padding;
        const vpMaxTop = Math.max(padding, window.innerHeight - height - padding);

        minTop = Math.max(vpMinTop, minTop);
        maxTop = Math.min(vpMaxTop, maxTop);
        if (maxTop < minTop) maxTop = minTop;

        const clampedTop = Math.max(minTop, Math.min(targetTop, maxTop));

        return { left: clampedLeft, top: clampedTop };
    }

    getMiniHudDimensions() {
        if (this.miniHud && this.miniHud.offsetWidth > 0) {
            this._cachedMiniWidth = this.miniHud.offsetWidth;
            this._cachedMiniHeight = this.miniHud.offsetHeight;
        }
        return {
            width: this._cachedMiniWidth || 150,
            height: this._cachedMiniHeight || 32
        };
    }

    applySavedPosition() {
        if (!this._domBuilt || this.isDragging) return;
        const bounds = this.getContainerBounds();
        const { width: miniWidth, height: miniHeight } = this.getMiniHudDimensions();

        const playerOutOfView = !this.isPlayerInView(bounds);
        if (this.miniHud) {
            this.miniHud.style.visibility = playerOutOfView ? 'hidden' : '';
        }
        if (this.panel) {
            // An open tweak panel must stay visible while controls are refreshed.
            // Reset actions re-run slider UI updates, which reposition the panel;
            // hiding it there made the HUD disappear after clicking Reset.
            this.panel.style.visibility = (playerOutOfView && !this.isOpen) ? 'hidden' : '';
        }
        if (playerOutOfView && !this.isOpen) return;

        const maxAvailableW = Math.max(1, bounds.width - miniWidth);
        const maxAvailableH = Math.max(1, bounds.height - miniHeight);

        let miniLeft, miniTop;
        if (this.savedPosition && typeof this.savedPosition.xRatio === 'number' && typeof this.savedPosition.yRatio === 'number') {
            const targetMiniLeft = bounds.left + Math.round(this.savedPosition.xRatio * maxAvailableW);
            const targetMiniTop = bounds.top + Math.round(this.savedPosition.yRatio * maxAvailableH);
            const clamped = this.clampWithinBounds(targetMiniLeft, targetMiniTop, miniWidth, miniHeight);
            miniLeft = clamped.left;
            miniTop = clamped.top;
        } else {
            const parsedLeft = parseFloat(this.miniHud?.style?.left);
            const parsedTop = parseFloat(this.miniHud?.style?.top);
            if (!isNaN(parsedLeft) && !isNaN(parsedTop) && parsedLeft > 0 && parsedTop > 0) {
                const clamped = this.clampWithinBounds(parsedLeft, parsedTop, miniWidth, miniHeight);
                miniLeft = clamped.left;
                miniTop = clamped.top;
            } else {
                // Default: top-left corner of player bounds, clamped within player
                const targetMiniLeft = bounds.left + 20;
                const targetMiniTop = bounds.top + 20;
                const clamped = this.clampWithinBounds(targetMiniLeft, targetMiniTop, miniWidth, miniHeight);
                miniLeft = clamped.left;
                miniTop = clamped.top;
            }
        }

        // Position Mini HUD
        if (this.miniHud) {
            this.miniHud.style.right = 'auto';
            this.miniHud.style.bottom = 'auto';
            this.miniHud.style.left = `${miniLeft}px`;
            this.miniHud.style.top = `${miniTop}px`;
        }

        // Position Tweak Panel (if open)
        if (this.panel && this.isOpen) {
            const panelWidth = (this.panel.offsetWidth > 0) ? this.panel.offsetWidth : 336;
            const panelHeight = (this.panel.offsetHeight > 0) ? this.panel.offsetHeight : 440;

            // Anchor Tweak Panel directly to where the Mini HUD is located within player
            let panelLeft;
            const playerRight = bounds.left + bounds.width;
            if (miniLeft + panelWidth <= playerRight - 10) {
                panelLeft = miniLeft;
            } else {
                panelLeft = (miniLeft + miniWidth) - panelWidth;
            }

            let panelTop;
            const playerBottom = bounds.top + bounds.height;
            if (miniTop + panelHeight <= playerBottom - 10) {
                panelTop = miniTop;
            } else {
                panelTop = (miniTop + miniHeight) - panelHeight;
            }

            const clamped = this.clampWithinBounds(panelLeft, panelTop, panelWidth, panelHeight);

            this.panel.style.right = 'auto';
            this.panel.style.bottom = 'auto';
            this.panel.style.left = `${clamped.left}px`;
            this.panel.style.top = `${clamped.top}px`;
        }
    }

    // Keep only the visible panel inside the player after its height changes.
    // Do not recompute the mini HUD position here: reset actions refresh sliders,
    // and a full applySavedPosition() could snap the HUD back to its default corner.
    clampOpenPanel() {
        if (!this.isOpen || !this.panel) return;
        const bounds = this.getContainerBounds();
        const panelWidth = this.panel.offsetWidth || 336;
        const panelHeight = this.panel.offsetHeight || 440;
        const parsedLeft = parseFloat(this.panel.style.left);
        const parsedTop = parseFloat(this.panel.style.top);
        const targetLeft = Number.isFinite(parsedLeft) ? parsedLeft : bounds.left + 20;
        const targetTop = Number.isFinite(parsedTop) ? parsedTop : bounds.top + 20;
        const clamped = this.clampWithinBounds(targetLeft, targetTop, panelWidth, panelHeight);

        this.panel.style.right = 'auto';
        this.panel.style.bottom = 'auto';
        this.panel.style.left = `${clamped.left}px`;
        this.panel.style.top = `${clamped.top}px`;
    }

    saveHudPosition(leftPx, topPx) {
        const bounds = this.getContainerBounds();
        const { width: miniWidth, height: miniHeight } = this.getMiniHudDimensions();

        const maxAvailableW = Math.max(1, bounds.width - miniWidth);
        const maxAvailableH = Math.max(1, bounds.height - miniHeight);

        const xRatio = Math.max(0, Math.min(1, (leftPx - bounds.left) / maxAvailableW));
        const yRatio = Math.max(0, Math.min(1, (topPx - bounds.top) / maxAvailableH));

        this.savedPosition = { xRatio, yRatio };

        if (typeof browser !== 'undefined' && browser.storage?.local) {
            ignoreStorageUpdateUntil = Date.now() + 500;
            const posSnapshot = this.savedPosition;
            scheduleIdleTask(() => {
                ignoreStorageUpdateUntil = Math.max(ignoreStorageUpdateUntil, Date.now() + 500);
                browser.storage.local.set({ hudPosition: posSnapshot }).catch(() => {});
            }, 300);
        }
    }

    resetHudPosition(persist = true) {
        this.savedPosition = null;
        if (this.miniHud) {
            this.miniHud.style.left = '';
            this.miniHud.style.top = '';
        }
        if (this.panel) {
            this.panel.style.left = '';
            this.panel.style.top = '';
        }
        this.applySavedPosition();
        if (persist && typeof browser !== 'undefined' && browser.storage?.local) {
            ignoreStorageUpdateUntil = Date.now() + 500;
            browser.storage.local.remove('hudPosition').catch(() => {});
            this.showOSD('HUD position reset');
        }
    }

    updatePositionFromStorage(newPos) {
        if (this.isDragging) return;
        if (newPos && typeof newPos.xRatio === 'number' && typeof newPos.yRatio === 'number') {
            this.savedPosition = newPos;
        } else {
            this.savedPosition = null;
        }
        this.applySavedPosition();
    }

    openTweakPanel() {
        if (!this.isHudEnabled() || !this.hasEligibleContent()) return;
        this.mount(true);

        // Safety net: the grid must be populated before the panel is shown,
        // even if settings arrived while the HUD was disabled.
        this.renderPresetButtons();

        this.isOpen = true;
        this._miniVisible = false;
        this.isMiniHovered = false;
        clearTimeout(this.mouseIdleTimer);
        clearTimeout(this._hostHideTimer);

        this.syncHostVisibility();
        this.panel?.classList.add('open');

        // Anchor tweak panel directly where the Mini HUD is located before hiding Mini HUD
        this.applySavedPosition();

        this.miniHud?.classList.add('hidden');
        this.miniHud?.classList.remove('visible');
        if (this.miniHud) this.miniHud.style.display = 'none';

        if (this.panel) {
            this.panel.tabIndex = -1;
            try {
                this.panel.focus({ preventScroll: true });
            } catch (_) {
                this.panel.focus();
            }
        }
    }

    closeTweakPanel() {
        this.isOpen = false;
        this.panel?.classList.remove('open');
        if (this.miniHud) {
            this.miniHud.style.display = '';
            this.miniHud.classList.remove('hidden');
        }
        this.applySavedPosition();
        this.flashMiniHud();

        if (this.panel) {
            this.panel.blur();
        }
    }

    toggleTweakPanel() {
        if (this.isOpen) {
            this.closeTweakPanel();
        } else {
            this.openTweakPanel();
        }
    }

    syncFromExternal(settings) {
        if (!settings) return;

        const prevPreset = this.currentSettings?.activePreset;
        const prevPresetsList = this.currentSettings?.presets ? Object.keys(this.currentSettings.presets).join(',') : '';

        if (this.currentSettings) {
            this.currentSettings = { ...this.currentSettings, ...settings };
        } else {
            this.currentSettings = deepClone(settings);
        }

        if (settings.themeColor) {
            if (this.rawStoredData) this.rawStoredData.themeColor = settings.themeColor;
            this.applyTheme(settings.themeColor);
        }
        if (typeof settings.enableHud === 'boolean') {
            this.setHudEnabled(settings.enableHud);
            syncIframeHudBridge(Boolean(settings.enableHud));
        }

        // If HUD is not built/mounted or host is not attached to DOM, skip all DOM work!
        if (!this._domBuilt || !this.isMounted || !this.host?.parentElement) {
            return;
        }

        if (!this.isHudAllowed()) {
            this.unmount();
            return;
        }

        // Only rebuild preset buttons if preset keys actually changed
        const newPresetsList = this.currentSettings?.presets ? Object.keys(this.currentSettings.presets).join(',') : '';
        if (prevPresetsList !== newPresetsList) {
            this.renderPresetButtons();
        } else if (prevPreset !== this.currentSettings.activePreset) {
            this.updatePresetButtonsActiveState();
        }

        // Only update tweak panel sliders if the tweak panel is open on screen
        if (this.isOpen) {
            this.updateSlidersUI();
        }

        if (this.enabledToggle && this.enabledToggle.checked !== (this.currentSettings.enabled ?? true)) {
            this.enabledToggle.checked = this.currentSettings.enabled ?? true;
        }

        this.updateStatusIndicators();
    }
}

let hudController = null;
let _cachedResolvedSettings = null;
let _inFlightLoadPromise = null;
let _staggerScheduled = false;

function scheduleStaggeredAutoMount() {
    if (_staggerScheduled || window.top !== window.self) return;
    if (!hudController?.isHudAllowed() || hudController.isMounted) return;
    _staggerScheduled = true;

    [250, 600, 1200, 2500, 4000].forEach(delay => {
        setTimeout(() => {
            if (hudController && hudController.isHudAllowed() && !hudController.isMounted) {
                checkAndAutoMount(`stagger-${delay}`);
            }
        }, delay);
    });
}

function loadAndApplySettings(source = 'unknown') {
    if (_inFlightLoadPromise && source !== 'storage-change') {
        return _inFlightLoadPromise;
    }

    const p = Promise.all([
        browser.storage.local.get(STORAGE_KEYS),
        getHostnameAsync()
    ])
        .then(([data, hostname]) => {
            const presetMigration = migratePresetVersion(data);
            if (presetMigration) {
                browser.storage.local.set(presetMigration).catch(console.error);
            }
            const hudMigration = migrateDefaultHudOff(data);
            if (hudMigration) {
                browser.storage.local.set(hudMigration).catch(console.error);
            }
            const resolved = resolveSettings(data, hostname);
            _cachedResolvedSettings = resolved;
            syncIframeHudBridge(Boolean(resolved.enableHud));
            applyFilters(resolved);
            if (hudController) {
                hudController.updateData(data, hostname, resolved);
                if (resolved.enableHud) {
                    scheduleStaggeredAutoMount();
                }
            }
        })
        .catch((error) => {
            console.error('Video Enhancer Load Error:', error);
        })
        .finally(() => {
            if (_inFlightLoadPromise === p) {
                _inFlightLoadPromise = null;
            }
        });

    _inFlightLoadPromise = p;
    return p;
}

function reapplyCachedSettings(source = 'reapply') {
    if (_cachedResolvedSettings) {
        applyFilters(_cachedResolvedSettings);
        return;
    }
    loadAndApplySettings(source);
}

const debouncedReapplySettings = debounce(() => reapplyCachedSettings('debounce'), DEBOUNCE_DELAY);

let ignoreStorageUpdateUntil = 0;

function initStorageListener() {
    browser.storage.onChanged.addListener((changes, area) => {
        if (Date.now() < ignoreStorageUpdateUntil) return;
        if (area === 'local') {
            if (changes.themeColor !== undefined) {
                hudController?.applyTheme(changes.themeColor.newValue);
            }
            if (changes.enableHud !== undefined) {
                const nextHud = Boolean(changes.enableHud.newValue);
                hudController?.setHudEnabled(nextHud);
                syncIframeHudBridge(nextHud);
            }
            if (changes.hudPosition !== undefined) {
                hudController?.updatePositionFromStorage(changes.hudPosition.newValue);
            }
            if (changes.enableImages !== undefined) {
                if (hudController) {
                    if (!hudController.currentSettings) hudController.currentSettings = {};
                    hudController.currentSettings.enableImages = changes.enableImages.newValue;
                    if (!hudController.hasEligibleContent()) {
                        hudController.unmount();
                    }
                }
            }
            loadAndApplySettings('storage-change');
        }
    });

    browser.runtime.onMessage.addListener((message) => {
        if (message.type === 'VE_MOUSE_ACTIVITY') {
            if (hudController) {
                hudController._hasIframeMouseActivity = true;
                hudController.handleMouseMove();
            }
            return;
        }
        if (message.type === 'VE_ESCAPE_PRESSED') {
            if (hudController?.isOpen) {
                hudController.closeTweakPanel();
            }
            return;
        }
        if (message.type === 'VE_CLICK_OUTSIDE') {
            if (hudController?.isOpen) {
                hudController.closeTweakPanel();
            }
            return;
        }
        if (message.type === 'VE_TOGGLE_HUD') {
            hudController?.toggleTweakPanel();
            return;
        }
        if (message.type === 'VE_CYCLE_PRESET') {
            if (hudController && typeof message.direction === 'number') {
                hudController.cyclePreset(message.direction);
            }
            return;
        }
        if (message.type === 'SET_HUD_ENABLED') {
            hudController?.setHudEnabled(message.enabled);
            syncIframeHudBridge(Boolean(message.enabled));
            return;
        }
        if (message.type === 'UPDATE_SETTINGS' && message.settings) {
            if (message.ignoreStorage) {
                ignoreStorageUpdateUntil = Date.now() + 500;
            }
            _cachedResolvedSettings = message.settings;
            applyFilters(message.settings);
            if (hudController) {
                hudController.syncFromExternal(message.settings);
            }
        }
    });
}

function initMutationObserver() {
    let mountDebounceTimer = null;
    const triggerDebouncedMount = () => {
        if (window.top !== window.self || !hudController?.isHudAllowed()) return;
        clearTimeout(mountDebounceTimer);
        mountDebounceTimer = setTimeout(() => {
            checkAndAutoMount('mutation');
        }, 60);
    };

    const NON_MEDIA_CONTAINER_TAGS = new Set([
        'SVG', 'PATH', 'IMG', 'STYLE', 'SCRIPT', 'LINK', 'META',
        'BR', 'HR', 'INPUT', 'BUTTON', 'CANVAS', 'TEXTAREA', 'SELECT'
    ]);

    const isMediaNode = (node) => {
        if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
        const id = node.id;
        if (id && (id === 'video-enhancer-hud-host' || id === STYLE_ID || id === IMAGE_STYLE_ID || id === ASPECT_STYLE_ID || id === SVG_CONTAINER_ID)) {
            return false;
        }
        const tag = node.nodeName;
        if (tag === 'VIDEO') return true;
        if (tag === 'IFRAME') {
            const src = (node.src || '').toLowerCase();
            const idAndClass = `${node.id} ${node.className}`.toLowerCase();
            if (idAndClass.includes('ad') || idAndClass.includes('banner') || src.includes('doubleclick') || src.includes('googleads') || src.includes('recaptcha')) {
                return false;
            }
            const rect = node.getBoundingClientRect();
            if (rect.width < 240 || rect.height < 140) return false;
            return Boolean(findVideoPlayerIframe());
        }
        if (NON_MEDIA_CONTAINER_TAGS.has(tag)) return false;
        if (node.firstElementChild) {
            return Boolean(node.querySelector('video'));
        }
        return false;
    };

    const observer = new MutationObserver((mutations) => {
        if (isSearchEnginePage()) return;

        let hasRemovedMedia = false;
        let hasAddedMedia = false;
        const checkRemovedMedia = Boolean(hudController?.isMounted);

        for (let i = 0; i < mutations.length; i++) {
            const m = mutations[i];
            const removed = m.removedNodes;
            for (let j = 0; j < removed.length; j++) {
                const node = removed[j];
                if (node.nodeType === Node.ELEMENT_NODE) {
                    if (node.id === SVG_CONTAINER_ID) {
                        if (!_removingFiltersInternally) {
                            debouncedReapplySettings();
                        }
                        return;
                    }
                    if (checkRemovedMedia && !hasRemovedMedia && isMediaNode(node)) {
                        hasRemovedMedia = true;
                    }
                }
            }
            if (!hasAddedMedia) {
                const added = m.addedNodes;
                for (let j = 0; j < added.length; j++) {
                    if (isMediaNode(added[j])) {
                        hasAddedMedia = true;
                        break;
                    }
                }
            }
        }

        if (hasRemovedMedia && hudController && !hudController.hasEligibleContent()) {
            hudController.unmount();
        }

        if (hasAddedMedia) {
            _cachedVideoFilter = null;
            debouncedReapplySettings();
            triggerDebouncedMount();
            if (window.top !== window.self) {
                announceIframeActive();
            }
        }
    });

    const startObserving = () => {
        if (document.body) observer.observe(document.body, { childList: true, subtree: true });
    };

    if (document.body) startObserving();
    else document.addEventListener('DOMContentLoaded', startObserving, { once: true });
    return observer;
}

function checkAndAutoMount(trigger = 'poll') {
    if (!hudController?.isHudAllowed()) return;
    if (hudController.hasEligibleContent()) {
        if (!hudController.isMounted) {
            hudController.mount();
        }
        hudController.bindPlayerHoverListeners();
    }
}

function init() {
    if (!isSearchEnginePage()) {
        hudController = new VideoEnhancerHUD();
        try {
            window.hudController = hudController;
        } catch (_) {}

        // Listen for media playback state changes (play, playing, pause, ended)
        ['play', 'playing', 'pause', 'ended'].forEach(evt => {
            document.addEventListener(evt, (e) => {
                if (e.target && e.target.nodeName === 'VIDEO') {
                    if (!hudController || (!hudController.isHudAllowed() && !hudController.isMounted && !hudController.isOpen)) {
                        return;
                    }
                    if (!hudController.hasEligibleContent()) {
                        if (hudController.isMounted && !hudController.isOpen) {
                            hudController.unmount();
                        }
                    } else {
                        checkAndAutoMount('media-' + evt);
                    }
                }
            }, { capture: true, passive: true });
        });
    }
    loadAndApplySettings('init');
    initStorageListener();
    initMutationObserver();

    // Intercept pushState & replaceState for single-page apps (Next.js / Nuxt / React, e.g. reanime.to)
    const wrapHistoryMethod = (method) => {
        const original = history[method];
        if (typeof original === 'function') {
            history[method] = function (...args) {
                const result = original.apply(this, args);
                try {
                    window.dispatchEvent(new Event('ve-location-change'));
                } catch (e) {}
                return result;
            };
        }
    };
    wrapHistoryMethod('pushState');
    wrapHistoryMethod('replaceState');
    window.addEventListener('popstate', () => {
        try {
            window.dispatchEvent(new Event('ve-location-change'));
        } catch (e) {}
    });

    window.addEventListener('ve-location-change', () => {
        _cachedVideoFilter = null;
        debouncedReapplySettings();
        if (hudController) checkAndAutoMount('ve-location-change');
    });

    window.addEventListener('yt-navigate-finish', () => {
        _cachedVideoFilter = null;
        debouncedReapplySettings();
        if (hudController) checkAndAutoMount('yt-navigate-finish');
    });

    const onDomOrLoadReady = (stage) => {
        reapplyCachedSettings(stage);
        if (hudController) checkAndAutoMount(stage);
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => onDomOrLoadReady('DOMContentLoaded'), { once: true });
    } else {
        setTimeout(() => onDomOrLoadReady('fallback-timeout'), 0);
    }

    window.addEventListener('load', () => onDomOrLoadReady('window-load'), { once: true });
}

init();
