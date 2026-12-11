<?php
/** Tests verification statistics with an in-memory WordPress/database fixture. */
declare(strict_types=1);
define('ABSPATH', __DIR__ . '/');
define('ARRAY_A', 'ARRAY_A');
$GLOBALS['counts'] = [];
$GLOBALS['result'] = ['status' => 200, 'body' => '{"success":true}', 'type' => 'application/json'];
$GLOBALS['fail_open'] = false;
$GLOBALS['storage_fails'] = false;
class FixtureDB {
    public string $prefix = 'wp_';
    public string $last_error = '';
    /** Returns the prepared statement and arguments without executing SQL. */
    public function prepare($query, ...$args) { return [$query, $args]; }
    /** Simulates error-output suppression. */
    public function suppress_errors($suppress) { return false; }
    /** Applies the atomic increment to the memory fixture. */
    public function query($prepared) {
        if ($GLOBALS['storage_fails']) throw new RuntimeException('Storage unavailable');
        [$query, $args] = $prepared;
        preg_match('/\(day, (verified|rejected|technical)\)/', $query, $match);
        $GLOBALS['counts'][$args[0]][$match[1]] = ($GLOBALS['counts'][$args[0]][$match[1]] ?? 0) + 1;
    }
    /** Calculates lifetime totals from fixture rows. */
    public function get_row($query, $format) {
        $result = ['verified' => 0, 'rejected' => 0, 'technical' => 0];
        foreach ($GLOBALS['counts'] as $row) foreach ($result as $key => $value) $result[$key] += $row[$key] ?? 0;
        return $result;
    }
    /** Selects daily fixture rows in the requested date range. */
    public function get_results($prepared, $format) {
        [, $args] = $prepared;
        $rows = [];
        foreach ($GLOBALS['counts'] as $date => $row) if ($date >= $args[0] && $date <= $args[1]) $rows[] = array_merge(['day' => $date, 'verified' => 0, 'rejected' => 0, 'technical' => 0], $row);
        return $rows;
    }
}
$GLOBALS['wpdb'] = new FixtureDB();
/** Supplies a site timezone with daylight-saving transitions. */
function wp_timezone() { return new DateTimeZone('Europe/Vienna'); }
/** Formats the fixture's current date in the site timezone. */
function wp_date($format, $timestamp = null) { return (new DateTimeImmutable('@' . ($timestamp ?? time())))->setTimezone(wp_timezone())->format($format); }
/** Supplies fixture settings. */
function get_option($key, $default = false) { return $key === 'capconnect_fail_open' ? $GLOBALS['fail_open'] : ($key === 'date_format' ? 'M j' : $default); }
/** Provides a fixed endpoint without network access. */
class Capconnect_Settings {
    /** Supplies the configured verification endpoint. */
    public static function getEndpoint(): string { return 'https://example.test'; }
    /** Ignores service notifications in this fixture. */
    public static function sendAlertEmail($message): void {}
}
class WP_Error { /** Returns a simulated transport error. */ public function get_error_message() { return 'offline'; } }
/** Returns a fixed origin. */
function home_url($path = '') { return 'https://example.test' . $path; }
/** Parses fixture URLs. */
function wp_parse_url($url) { return parse_url($url); }
/** Encodes fixture requests. */
function wp_json_encode($value) { return json_encode($value); }
/** Returns the configured simulated response. */
function wp_remote_post($url, $args) { return $GLOBALS['result']; }
/** Identifies simulated transport errors. */
function is_wp_error($response) { return $response instanceof WP_Error; }
/** Returns the simulated status. */
function wp_remote_retrieve_response_code($response) { return $response['status']; }
/** Returns the simulated body. */
function wp_remote_retrieve_body($response) { return $response['body']; }
/** Returns the simulated content type. */
function wp_remote_retrieve_header($response, $header) { return $response['type']; }
/** Returns untranslated fixture strings. */
function __($text, $domain = '') { return $text; }
/** Escapes fixture output. */
function esc_html($value) { return htmlspecialchars((string) $value, ENT_QUOTES, 'UTF-8'); }
/** Escapes fixture attributes. */
function esc_attr($value) { return esc_html($value); }
/** Outputs a translated fixture string. */
function esc_html_e($value, $domain = '') { echo esc_html($value); }
/** Outputs a translated fixture attribute. */
function esc_attr_e($value, $domain = '') { echo esc_attr($value); }
/** Formats a fixture number. */
function number_format_i18n($value, $decimals = 0) { return number_format((float) $value, $decimals); }
/** Checks a test condition. */
function check($condition, $message) { if (! $condition) throw new RuntimeException($message); }
require dirname(__DIR__) . '/includes/class-cap-statistics.php';
require dirname(__DIR__) . '/includes/class-cap-verifier.php';
$verifier = new Capconnect_Verifier();
check(! $verifier->verify(''), 'Missing token rejected');
check($verifier->verify('valid'), 'Valid token accepted');
$GLOBALS['result']['body'] = '{"success":false}';
check(! $verifier->verify('invalid'), 'Invalid token rejected');
$GLOBALS['result']['status'] = 503;
$GLOBALS['fail_open'] = true;
check($verifier->verify('token'), 'Fail-open still accepts a transient failure');
$GLOBALS['result']['status'] = 403;
check(! $verifier->verify('token'), 'HTTP error rejected');
$GLOBALS['result']['status'] = 200;
$GLOBALS['result']['body'] = 'invalid';
check(! $verifier->verify('token'), 'Invalid JSON rejected');
$GLOBALS['result']['body'] = '{"success":true}';
$GLOBALS['result']['type'] = 'text/plain';
check(! $verifier->verify('token'), 'Invalid content type rejected');
$GLOBALS['result'] = new WP_Error();
check($verifier->verify('token'), 'Transport failure follows fail-open');
$GLOBALS['storage_fails'] = true;
check(! $verifier->verify(''), 'Storage failure does not change verification');
$GLOBALS['storage_fails'] = false;
$old = (new DateTimeImmutable('today', wp_timezone()))->modify('-8 days')->format('Y-m-d');
$GLOBALS['counts'][$old] = ['verified' => 10];
$data = Capconnect_Statistics::data();
check($data['totals'] === ['verified' => 11, 'rejected' => 2, 'technical' => 5], 'Lifetime totals include old rows and distinguish outcomes');
check(count($data['days']) === 7, 'Seven local calendar days are returned');
check($data['days'][0]['date']->format('Y-m-d') === (new DateTimeImmutable('today', wp_timezone()))->modify('-6 days')->format('Y-m-d'), 'First day uses site calendar');
check($data['days'][0]['counts']['verified'] === 0, 'Missing dates have zero counts');
check((int) $data['days'][6]['counts']['technical'] === 5, 'Current day includes errors even with fail-open');
ob_start();
Capconnect_Statistics::render();
$markup = ob_get_clean();
check(substr_count($markup, '<polyline') === 3, 'Three outcomes are represented by lines');
check(substr_count($markup, 'class="capconnect-chart-point ') === 21 && ! str_contains($markup, '<circle'), 'Each chart point is rendered independently of SVG scaling');
check(str_contains($markup, 'href="#debug" class="capconnect-debug-link"'), 'Technical errors link to the debug log');
check(substr_count($markup, 'class="capconnect-chart-target"') === 7, 'Each day has a keyboard-accessible target');
check(str_contains($markup, 'Verified: 1, Rejected: 2, Technical errors: 5'), 'A day target describes all outcomes');
check(! str_contains($markup, '<table') && ! str_contains($markup, 'Totals are recorded'), 'The table and introductory notice are not displayed');
if (getenv('CAPCONNECT_RENDER_FIXTURE')) file_put_contents(getenv('CAPCONNECT_RENDER_FIXTURE'), $markup);
echo "Statistics tests passed.\n";
