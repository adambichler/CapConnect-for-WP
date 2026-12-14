/** Isolated Contact Form 7 browser regression suite using the real CF7 frontend script. */
const { chromium } = require('playwright');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { installMocks } = require('./woocommerce-browser.cjs');
const root = resolve(__dirname, '..');

/** Builds realistic Contact Form 7 markup rendered through Capconnect_Integrations::renderWidgetContactForm7(). */
function renderCf7Markup(mode) {
    const script = `
        define('ABSPATH', __DIR__ . '/');
        class WPCF7 {}
        class Capconnect_Settings {
            public static function isConfigured(): bool { return true; }
            public static function getEndpoint(): string { return 'https://captcha.example.test'; }
        }
        class Capconnect_Verifier {}
        class Capconnect_Login_Recovery {}
        class Capconnect_Login_Proof {}
        class Capconnect_WooCommerce { public function __construct($w) {} public function init(): void {} }
        class Capconnect_Widget {
            public function enqueueAssets(): void {}
            public function renderForMode(): string {
                return $GLOBALS['mode'] === 'programmatic'
                    ? '<div class="capconnect-programmatic-wrapper tpow-programmatic-wrapper"><input type="hidden" name="cap-token"><div class="capconnect-error-message tpow-error-message" style="display: none;" role="alert"></div></div>'
                    : '<cap-widget data-cap-api-endpoint="https://captcha.example.test" data-cap-disable-prefetch required></cap-widget>';
            }
        }
        $GLOBALS['mode'] = $argv[1];
        function get_option($key, $default = false) { return $key === 'capconnect_mode' ? $GLOBALS['mode'] : $default; }
        function add_filter() {}
        function add_action() {}
        function __($v) { return $v; }
        require 'includes/class-cap-integrations.php';
        $integrations = new Capconnect_Integrations();
        echo $integrations->renderWidgetContactForm7('<p><label>E-Mail <span class="wpcf7-form-control-wrap" data-name="your-email"><input class="wpcf7-form-control wpcf7-email" type="email" name="your-email" value="adam@example.test" /></span></label></p><p><input class="wpcf7-form-control wpcf7-submit has-spinner" type="submit" value="Senden" /></p>');
    `;
    return execFileSync('php', ['-r', script, mode], { cwd: root, encoding: 'utf8' });
}

/** Wraps rendered CF7 form elements in the real Contact Form 7 container structure. */
function wrapCf7Form(id, elementsHtml) {
    return '<div class="wpcf7 no-js" id="wpcf7-f' + id + '-p1-o1" data-wpcf7-id="' + id + '">'
        + '<div class="screen-reader-response"><p role="status" aria-live="polite" aria-atomic="true"></p><ul></ul></div>'
        + '<form action="/#wpcf7-f' + id + '-p1-o1" method="post" class="wpcf7-form init" novalidate="novalidate" data-status="init">'
        + '<fieldset class="hidden-fields-container">'
        + '<input type="hidden" name="_wpcf7" value="' + id + '">'
        + '<input type="hidden" name="_wpcf7_version" value="6.1.6">'
        + '<input type="hidden" name="_wpcf7_locale" value="de_DE">'
        + '<input type="hidden" name="_wpcf7_unit_tag" value="wpcf7-f' + id + '-p1-o1">'
        + '<input type="hidden" name="_wpcf7_container_post" value="1">'
        + '<input type="hidden" name="_wpcf7_posted_data_hash" value="">'
        + '</fieldset>'
        + elementsHtml
        + '<div class="wpcf7-response-output" aria-hidden="true"></div>'
        + '</form></div>';
}

/** Runs visible and programmatic end-to-end CF7 flows against the real CF7 index.js script. */
async function main() {
    const cf7ScriptPath = process.env.CAPCONNECT_TEST_CF7;
    if (!cf7ScriptPath) {
        throw new Error('CAPCONNECT_TEST_CF7 (contact-form-7/includes/js/index.js) muss gesetzt sein.');
    }
    const cf7Source = readFileSync(cf7ScriptPath, 'utf8');
    if (!cf7Source.includes('contact-form-7/v1')) {
        throw new Error('Das Contact-Form-7-Originalskript ist ungültig.');
    }

    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));

        let nextOutcome = 'mail_sent';
        const requests = [];

        await page.route('http://capconnect.test/wp-json/contact-form-7/v1/**', async route => {
            const url = route.request().url();
            if (url.endsWith('/feedback/schema')) {
                return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ rules: [] }) });
            }
            if (url.endsWith('/refill')) {
                return route.fulfill({ contentType: 'application/json', body: JSON.stringify({}) });
            }
            if (url.endsWith('/feedback')) {
                const body = route.request().postData() || '';
                const match = body.match(/name="cap-token"\r?\n\r?\n([^\r\n]*)/);
                requests.push({ token: match ? match[1] : '', raw: body });
                if (nextOutcome === 'network_error') {
                    return route.abort('connectionreset');
                }
                const payload = {
                    status: nextOutcome,
                    message: nextOutcome === 'mail_sent'
                        ? 'Vielen Dank für deine Nachricht.'
                        : nextOutcome === 'spam'
                            ? 'Prüfung fehlgeschlagen'
                            : 'Bitte Eingaben prüfen.',
                    posted_data_hash: nextOutcome === 'mail_sent' ? 'abc123' : '',
                    invalid_fields: nextOutcome === 'validation_failed'
                        ? [{ field: 'your-email', message: 'Ungültige E-Mail', idref: null }]
                        : [],
                };
                return route.fulfill({ contentType: 'application/json', body: JSON.stringify(payload) });
            }
            return route.continue();
        });

        for (const mode of ['programmatic', 'widget']) {
            requests.length = 0;
            const elementsHtml = renderCf7Markup(mode);
            const pageHtml = '<!doctype html><html><head></head><body>' + wrapCf7Form(14, elementsHtml) + '</body></html>';
            await page.route('http://capconnect.test/', route => route.fulfill({ contentType: 'text/html', body: pageHtml }));
            await page.goto('http://capconnect.test/');
            await page.evaluate(installMocks, { mode });
            await page.evaluate(() => {
                window.wp = { i18n: { __: s => s } };
                window.swv = { validate: () => new Map() };
                window.wpcf7 = { api: { root: 'http://capconnect.test/wp-json/', namespace: 'contact-form-7/v1' } };
            });
            if (mode === 'widget') {
                await page.evaluate(() => {
                    const widget = document.querySelector('cap-widget');
                    const hidden = document.createElement('input');
                    hidden.type = 'hidden';
                    hidden.name = 'cap-token';
                    widget.appendChild(hidden);
                    widget.addEventListener('solve', event => { hidden.value = event.detail.token; });
                    widget.addEventListener('reset', () => { hidden.value = ''; });
                });
            }
            // Load CapConnect BEFORE CF7, then trigger DOMContentLoaded via CF7 initialization.
            await page.addScriptTag({ path: resolve(root, 'assets/js/capconnect-forms.js') });
            await page.addScriptTag({ path: cf7ScriptPath });
            await page.evaluate(() => {
                document.dispatchEvent(new Event('DOMContentLoaded'));
            });
            await page.waitForFunction(() => document.querySelector('.wpcf7').classList.contains('js') && typeof window.wpcf7.submit === 'function');
            await page.waitForTimeout(30);

            // Verify W3C-valid DOM placement: wrapper is a sibling before the submit paragraph, not inside <p>.
            const validDom = await page.evaluate(() => {
                const wrapper = document.querySelector('[data-capconnect-integration="cf7"]');
                return !!wrapper && !wrapper.closest('p') && wrapper.nextElementSibling?.tagName === 'P';
            });
            assert.equal(validDom, true, 'CF7 wrapper is outside <p> and directly precedes the submit paragraph');

            if (mode === 'widget') {
                await page.locator('.wpcf7-submit').click();
                assert.equal(requests.length, 0, 'Unsolved visible widget blocks CF7 submit');
                assert.equal(await page.locator('.capconnect-error-message').isVisible(), true);
                await page.evaluate(() => window.wpcf7.submit(document.querySelector('form.wpcf7-form')));
                assert.equal(requests.length, 0, 'Unsolved visible widget blocks direct wpcf7.submit');
                assert.equal(await page.evaluate(() => solveAttempts), 0);
                await page.evaluate(() => document.querySelector('cap-widget').solve());
                assert.equal(await page.locator('.capconnect-error-message').isVisible(), false);
            }

            // 1. Field validation failure keeps token unconsumed.
            nextOutcome = 'validation_failed';
            await page.evaluate(() => { window.solveDelay = 25; });
            await page.locator('.wpcf7-submit').click();
            await page.waitForFunction(() => document.querySelector('form.wpcf7-form').getAttribute('data-status') === 'invalid');
            assert.equal(requests.length, 1);
            const token1 = requests[0].token;
            assert.match(token1, /^token-/);
            assert.equal(await page.locator('input[name="cap-token"]').inputValue(), token1, 'Validation failure preserves unconsumed token');

            // 2. Subsequent mail_sent uses the unconsumed token and resets the challenge.
            nextOutcome = 'mail_sent';
            await page.locator('.wpcf7-submit').click();
            await page.waitForFunction(() => document.querySelector('form.wpcf7-form').getAttribute('data-status') === 'sent');
            assert.equal(requests.length, 2);
            assert.equal(requests[1].token, token1);
            assert.equal(await page.locator('input[name="cap-token"]').inputValue(), '');
            if (mode === 'widget') {
                assert.equal(await page.locator('cap-widget').evaluate(w => w.token), '');
                await page.evaluate(() => document.querySelector('cap-widget').solve());
            }

            // 3. Spam response displays configured message and resets token.
            nextOutcome = 'spam';
            await page.locator('.wpcf7-submit').click();
            await page.waitForFunction(() => document.querySelector('form.wpcf7-form').getAttribute('data-status') === 'spam');
            assert.equal(requests.length, 3);
            assert.notEqual(requests[2].token, token1);
            assert.equal(await page.locator('.wpcf7-response-output').textContent(), 'Prüfung fehlgeschlagen');
            assert.equal(await page.locator('input[name="cap-token"]').inputValue(), '');

            // 4. Mail failure also consumes and resets token, so the next submission uses a fresh one.
            if (mode === 'widget') await page.evaluate(() => document.querySelector('cap-widget').solve());
            nextOutcome = 'mail_failed';
            await page.locator('.wpcf7-submit').click();
            await page.waitForFunction(() => document.querySelector('form.wpcf7-form').getAttribute('data-status') === 'failed');
            assert.equal(requests.length, 4);
            assert.notEqual(requests[3].token, requests[2].token);
            assert.equal(await page.locator('input[name="cap-token"]').inputValue(), '');

            // 5. Explicit form reset clears any solved token cleanly without sending, while unrelated body events do not.
            if (mode === 'widget') await page.evaluate(() => document.querySelector('cap-widget').solve());
            else await page.evaluate(() => window.CAPCONNECT_FORMS.solve(document.querySelector('form.wpcf7-form')));
            const beforeUnrelated = await page.locator('input[name="cap-token"]').inputValue();
            assert.match(beforeUnrelated, /^token-/);
            await page.evaluate(() => document.body.dispatchEvent(new CustomEvent('wpcf7spam', { bubbles: true })));
            assert.equal(await page.locator('input[name="cap-token"]').inputValue(), beforeUnrelated, 'Unrelated ancestor events do not reset a CF7 form');
            await page.evaluate(() => document.querySelector('form.wpcf7-form').reset());
            assert.equal(await page.locator('input[name="cap-token"]').inputValue(), '');
            if (mode === 'widget') {
                assert.equal(await page.locator('cap-widget').evaluate(w => w.token), '');
            }

            await page.unroute('http://capconnect.test/');
            console.log('Passed real Contact Form 7 lifecycle in ' + mode + ' mode.');
        }

        assert.deepEqual(errors, []);
        console.log('No browser JavaScript errors.');
    } finally {
        await browser.close();
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
