// ==UserScript==
// @name         YouTube 沉浸式翻译字幕拖动
// @namespace    https://github.com/Zekhi2/tampermonkey-scripts
// @version      2.0.1
// @description  拖动并记住 YouTube 上沉浸式翻译字幕窗口的位置，支持单页导航后自动恢复；修复多字幕重复窗口。
// @author       Zekhi
// @license      MIT
// @match        https://www.youtube.com/*
// @run-at       document-idle
// @grant        none
// @updateURL    https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/scripts/youtube-immersive-translate-captions.user.js
// @downloadURL  https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/scripts/youtube-immersive-translate-captions.user.js
// ==/UserScript==

(() => {
    'use strict';

    const HOST_ID = 'immersive-translate-caption-window';
    const STORAGE_KEY = 'imt-caption-position-v2';

    const initialized = new WeakSet();
    let activeHost = null;

    function getPosition() {
        try {
            return JSON.parse(localStorage.getItem(STORAGE_KEY));
        } catch {
            return null;
        }
    }

    function savePosition(left, top) {
        localStorage.setItem(
            STORAGE_KEY,
            JSON.stringify({ left, top })
        );
    }

    function clamp(value, min, max) {
        return Math.max(min, Math.min(max, value));
    }

    function cleanupHosts() {
        const hosts = [
            ...document.querySelectorAll(`#${HOST_ID}`)
        ];

        if (!hosts.length) return null;

        // 优先选择尚未被移动到 BODY 的新 Host
        const originalHosts = hosts.filter(
            host => host.parentElement !== document.body
        );

        const current = originalHosts.length
            ? originalHosts[originalHosts.length - 1]
            : hosts[hosts.length - 1];

        // 删除其他旧 Host
        hosts.forEach(host => {
            if (host !== current) {
                host.remove();
            }
        });

        // 只移动当前 Host
        if (current.parentElement !== document.body) {
            document.body.appendChild(current);
        }

        return current;
    }

    function setup(host) {
        if (!host?.shadowRoot || initialized.has(host)) return;

        initialized.add(host);
        activeHost = host;

        const root = host.shadowRoot;

        function configure() {
            const container = root.querySelector('.imt-caption-container');
            const captionWindow = root.querySelector('.imt-caption-window');

            if (!container || !captionWindow) return;

            Object.assign(host.style, {
                position: 'fixed',
                zIndex: '2147483647',
                width: 'min(90vw, 1000px)',
                height: 'auto',
                right: 'auto',
                transform: 'none',
                margin: '0',
                pointerEvents: 'none'
            });

            Object.assign(container.style, {
                position: 'relative',
                left: 'auto',
                right: 'auto',
                top: 'auto',
                bottom: 'auto',
                width: '100%',
                height: 'auto',
                pointerEvents: 'none'
            });

            Object.assign(captionWindow.style, {
                position: 'relative',
                left: '0',
                right: 'auto',
                top: 'auto',
                bottom: '0',
                width: '100%',
                margin: '0',
                pointerEvents: 'auto',
                cursor: 'move',
                userSelect: 'none',
                touchAction: 'none'
            });

            if (captionWindow.dataset.dragReady === 'true') return;
            captionWindow.dataset.dragReady = 'true';

            let dragging = false;
            let startX = 0;
            let startY = 0;
            let initialLeft = 0;
            let initialTop = 0;

            captionWindow.addEventListener('pointerdown', event => {
                if (event.button !== 0) return;

                const rect = host.getBoundingClientRect();

                dragging = true;
                startX = event.clientX;
                startY = event.clientY;
                initialLeft = rect.left;
                initialTop = rect.top;

                host.style.left = `${rect.left}px`;
                host.style.top = `${rect.top}px`;
                host.style.bottom = 'auto';

                captionWindow.style.cursor = 'grabbing';
                event.preventDefault();
            });

            document.addEventListener('pointermove', event => {
                if (!dragging || activeHost !== host) return;

                const maxLeft = window.innerWidth - host.offsetWidth;
                const maxTop = window.innerHeight - host.offsetHeight;

                const left = clamp(
                    initialLeft + event.clientX - startX,
                    0,
                    Math.max(0, maxLeft)
                );

                const top = clamp(
                    initialTop + event.clientY - startY,
                    0,
                    Math.max(0, maxTop)
                );

                host.style.left = `${left}px`;
                host.style.top = `${top}px`;
            });

            document.addEventListener('pointerup', () => {
                if (!dragging) return;

                dragging = false;
                captionWindow.style.cursor = 'move';

                if (activeHost === host) {
                    const rect = host.getBoundingClientRect();
                    savePosition(rect.left, rect.top);
                }
            });
        }

        function positionHost() {
            const saved = getPosition();

            if (
                saved &&
                Number.isFinite(saved.left) &&
                Number.isFinite(saved.top)
            ) {
                host.style.left = `${saved.left}px`;
                host.style.top = `${saved.top}px`;
            } else {
                const player = document.querySelector('#movie_player');
                const rect = player?.getBoundingClientRect();

                host.style.left = `${Math.max(0, rect?.left ?? 20)}px`;
                host.style.top = `${Math.max(0, (rect?.bottom ?? 100) + 8)}px`;
            }

            host.style.bottom = 'auto';
        }

        positionHost();
        configure();

        const shadowObserver = new MutationObserver(configure);
        shadowObserver.observe(root, {
            childList: true,
            subtree: true
        });
    }

    function update() {
        const host = cleanupHosts();
        if (host) setup(host);
    }

    update();

    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
        childList: true,
        subtree: true
    });

    document.addEventListener('yt-navigate-finish', update);
})();
