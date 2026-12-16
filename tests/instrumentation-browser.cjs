const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { deflateRawSync } = require('node:zlib');
const { chromium } = require('playwright');

const assets = resolve(__dirname, '../assets');

/** Misst die Schriftbreite beim Laden und beantwortet die Finalisierung des Widgets. */
function probe() {
    window.onload = () => {
        const span = document.createElement('span');
        span.textContent = 'Prüfung';
        document.body.append(span);
        const width = span.getBoundingClientRect().width;
        window.addEventListener('message', ({ data }) => {
            if (data.type === 'cap:finalize' && data.nonce === 'test') {
                parent.postMessage({ type: 'cap:instr', result: { width } }, '*');
            }
        });
        parent.postMessage({ type: 'cap:ready', nonce: 'test' }, '*');
    };
}

/** Liefert eine lokale Format-2-Challenge und erfasst den aktiven Frame vor dessen Entfernung. */
function setup({ blob, isolated }) {
    if (isolated) window.CAP_ISOLATE = true;
    window.CAPCONNECT_HIDE_ATTRIBUTION = !isolated;
    window.CAPCONNECT_CONFIG = { mode: 'programmatic', apiEndpoint: '/captcha/' };
    window.CAP_CUSTOM_WASM_URL = '/cap_wasm_bg.wasm';
    window.CAP_CUSTOM_HASHWX_URL = '/hashwx.wasm';
    window.requests = [];
    window.CAP_CUSTOM_FETCH = async (url, options) => {
        requests.push(url);
        if (url.endsWith('challenge')) {
            return Response.json({ format: 2, token: 'test', challenges: [
                { protocol: 'hashwx', payload: { c: 'ab'.repeat(32), d: 1, n: 64 } },
                { protocol: 'instrumentation', payload: { blob } }
            ] });
        }
        window.solutions = JSON.parse(options.body).solutions;
        return Response.json({ success: true, token: 'gültig', expires: Date.now() + 60000 });
    };
    window.addEventListener('message', event => {
        if (event.data?.type !== 'cap:ready') return;
        const frame = document.querySelector('iframe') || document.querySelector('cap-widget').shadowRoot.querySelector('iframe');
        window.mount = {
            sandbox: frame.getAttribute('sandbox'),
            fallback: frame.parentNode === document.documentElement,
            nonce: frame.srcdoc.includes('nonce="test-nonce"')
        };
    });
}

/** Prüft sichtbare Widgets und den gemeinsamen programmatischen Formularablauf mit echtem HashWX. */
async function main() {
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
        const page = await browser.newPage();
        // Begrenze den Speicherbedarf aufeinanderfolgender WASM-Tests bei paralleler Berechnung.
        const session = await page.context().newCDPSession(page);
        await session.send("Emulation.setHardwareConcurrencyOverride", { hardwareConcurrency: 2 });
        const blob = deflateRawSync('(' + probe.toString() + ')()').toString('base64');
        await page.route('**/*', route => {
            const path = new URL(route.request().url()).pathname;
            if (['/cap_wasm_bg.wasm', '/hashwx.wasm'].includes(path)) {
                return route.fulfill({ path: resolve(assets, 'wasm', path.slice(1)) });
            }
            if (path !== '/') return route.abort();
            return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="de"><title>Prüfung</title>
                <cap-widget data-cap-csp-nonce="test-nonce" data-cap-disable-prefetch data-cap-api-endpoint="/captcha/"></cap-widget>
                <form id="lostpasswordform"></form>
                <form class="checkout" data-capconnect-wc="checkout_register"></form>
                <div data-capconnect-wc="blocks"></div>
                <form class="wpcf7-form"></form>
                <form class="forminator-custom-form" data-capconnect-integration="forminator"></form>
                <form data-capconnect-integration="gravityforms"></form></html>` });
        });
        for (const isolated of [false, true]) {
            await page.goto('https://capconnect.test/');
            await page.evaluate(setup, { blob, isolated });
            await page.addScriptTag({ path: resolve(assets, 'js/capconnect-widget.js') });
            await page.addScriptTag({ path: resolve(assets, 'js/capconnect-forms.js') });
            await page.mouse.move(10, 10);
            await page.keyboard.press('Tab');
            assert.deepEqual(await page.evaluate(() => {
                const root = document.querySelector('cap-widget').shadowRoot;
                return [requests, CAP_SCRIPT_NONCE, CAP_CSS_NONCE, root.querySelector('style').nonce,
                    getComputedStyle(root.querySelector('.label-wrapper')).display, !!root.querySelector('.credits')];
            }), [[], 'test-nonce', 'test-nonce', 'test-nonce', 'grid', isolated]);

            const roots = await page.evaluate(() => {
                const containers = document.querySelectorAll('form, [data-capconnect-wc="blocks"]');
                for (const root of containers) {
                    root.innerHTML = '<div class="capconnect-programmatic-wrapper"><input type="hidden" name="cap-token"></div>';
                }
                return containers.length;
            });
            for (let index = -1; index < roots; index++) {
                const hidden = index >= 0;
                const result = await page.evaluate(async index => {
                    window.mount = null;
                    window.solutions = null;
                    const root = document.querySelectorAll('form, [data-capconnect-wc="blocks"]')[index];
                    if (root) await CAPCONNECT_FORMS.solve(root);
                    else await document.querySelector('cap-widget').solve();
                    return { mount, solutions, token: root?.querySelector('input[name="cap-token"]').value };
                }, index);
                assert.deepEqual(result.mount, {
                    sandbox: isolated ? 'allow-scripts' : 'allow-scripts allow-same-origin',
                    fallback: hidden, nonce: true
                });
                assert.match(result.solutions[0].nonce, /^\d+$/);
                if (!isolated) assert.ok(result.solutions[1].instr.width > 0);
                if (hidden) assert.equal(result.token, 'gültig');
            }
        }
        console.log('HashWX, Instrumentierung und CapConnect-Anpassungen erfolgreich geprüft.');
    } finally {
        await browser.close();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
