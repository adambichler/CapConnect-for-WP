<?php

declare(strict_types=1);

if (! defined('ABSPATH')) {
    exit;
}

/** Stores anonymous, daily verification totals and renders the dashboard. */
class Capconnect_Statistics
{
    private const VERSION = '1';
    private const VERSION_OPTION = 'capconnect_statistics_version';

    /** Creates or upgrades the current site's statistics table when necessary. */
    public static function install(): void
    {
        if (get_option(self::VERSION_OPTION) === self::VERSION) {
            return;
        }
        global $wpdb;
        require_once ABSPATH . 'wp-admin/includes/upgrade.php';
        $table = $wpdb->prefix . 'capconnect_statistics';
        $charset = $wpdb->get_charset_collate();
        dbDelta("CREATE TABLE {$table} (
            day date NOT NULL,
            verified bigint(20) unsigned NOT NULL DEFAULT 0,
            rejected bigint(20) unsigned NOT NULL DEFAULT 0,
            technical bigint(20) unsigned NOT NULL DEFAULT 0,
            PRIMARY KEY  (day)
        ) {$charset};");
        if ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $wpdb->esc_like($table))) === $table) {
            update_option(self::VERSION_OPTION, self::VERSION, false);
        }
    }

    /** Atomically records one outcome without affecting the verification result. */
    public static function record(string $outcome): void
    {
        if (! in_array($outcome, ['verified', 'rejected', 'technical'], true)) {
            return;
        }
        try {
            global $wpdb;
            $table = $wpdb->prefix . 'capconnect_statistics';
            $day = wp_date('Y-m-d');
            // The column name is selected exclusively from the fixed allowlist above.
            $suppressed = $wpdb->suppress_errors(true);
            try {
                $wpdb->query($wpdb->prepare(
                    "INSERT INTO {$table} (day, {$outcome}) VALUES (%s, 1) ON DUPLICATE KEY UPDATE {$outcome} = {$outcome} + 1",
                    $day
                ));
            } finally {
                $wpdb->suppress_errors($suppressed);
            }
        } catch (Throwable $error) {
            // Statistics are best effort and must never block a protected form.
        }
    }

    /** Returns lifetime totals and seven calendar days in the site timezone. */
    public static function data(): array
    {
        global $wpdb;
        $table = $wpdb->prefix . 'capconnect_statistics';
        $today = new DateTimeImmutable('today', wp_timezone());
        $start = $today->modify('-6 days');
        $totals = $wpdb->get_row("SELECT COALESCE(SUM(verified), 0) AS verified, COALESCE(SUM(rejected), 0) AS rejected, COALESCE(SUM(technical), 0) AS technical FROM {$table}", ARRAY_A);
        $totals_ok = $wpdb->last_error === '';
        $rows = $wpdb->get_results($wpdb->prepare("SELECT day, verified, rejected, technical FROM {$table} WHERE day >= %s AND day <= %s ORDER BY day", $start->format('Y-m-d'), $today->format('Y-m-d')), ARRAY_A);
        $by_day = [];
        foreach (is_array($rows) ? $rows : [] as $row) {
            $by_day[$row['day']] = $row;
        }
        $days = [];
        for ($i = 0; $i < 7; $i++) {
            $date = $start->modify('+' . $i . ' days');
            $key = $date->format('Y-m-d');
            $days[] = ['date' => $date, 'counts' => $by_day[$key] ?? ['verified' => 0, 'rejected' => 0, 'technical' => 0]];
        }
        return ['totals' => is_array($totals) ? $totals : ['verified' => 0, 'rejected' => 0, 'technical' => 0], 'days' => $days, 'available' => $totals_ok && $wpdb->last_error === ''];
    }

    /** Renders verification totals and an interactive seven-day line chart. */
    public static function render(): void
    {
        $data = self::data();
        $labels = [
            'verified' => __('Verified', 'capconnect-for-wp'),
            'rejected' => __('Rejected', 'capconnect-for-wp'),
            'technical' => __('Technical errors', 'capconnect-for-wp'),
        ];
        ?>
        <div class="capconnect-dashboard">
            <h2><?php esc_html_e('Verification overview', 'capconnect-for-wp'); ?></h2>
            <?php if (! $data['available']) : ?>
                <div class="notice notice-error inline"><p><?php esc_html_e('Statistics are currently unavailable.', 'capconnect-for-wp'); ?> <a href="#debug" class="capconnect-debug-link"><?php esc_html_e('View debug log', 'capconnect-for-wp'); ?></a></p></div>
            <?php else : ?>
                <div class="capconnect-stat-cards">
                    <?php foreach ($labels as $key => $label) : ?>
                        <div class="capconnect-stat-card capconnect-stat-<?php echo esc_attr($key); ?>">
                            <span><?php echo esc_html($label); ?></span>
                            <strong><?php echo esc_html(number_format_i18n((int) ($data['totals'][$key] ?? 0))); ?></strong>
                            <span class="capconnect-stat-period"><?php esc_html_e('All time', 'capconnect-for-wp'); ?></span>
                            <?php if ($key === 'technical') : ?>
                                <a href="#debug" class="capconnect-debug-link"><?php esc_html_e('View debug log', 'capconnect-for-wp'); ?></a>
                            <?php endif; ?>
                        </div>
                    <?php endforeach; ?>
                </div>
                <?php
                $max = 1;
                foreach ($data['days'] as $day) {
                    foreach ($labels as $key => $label) {
                        $max = max($max, (int) $day['counts'][$key]);
                    }
                }
                // Keep the axis in whole numbers, including when no checks were recorded.
                $max = max(2, (int) (ceil($max / 2) * 2));
                $paths = [];
                foreach ($labels as $key => $label) {
                    $points = [];
                    foreach ($data['days'] as $index => $day) {
                        $points[] = (50 + 100 * $index) . ',' . (190 - 150 * (int) $day['counts'][$key] / $max);
                    }
                    $paths[$key] = implode(' ', $points);
                }
                ?>
                <section class="capconnect-chart-card" aria-labelledby="capconnect-chart-title">
                    <div class="capconnect-chart-header">
                        <h3 id="capconnect-chart-title"><?php esc_html_e('Last 7 days', 'capconnect-for-wp'); ?></h3>
                        <div class="capconnect-chart-legend" aria-hidden="true">
                            <?php foreach ($labels as $key => $label) : ?>
                                <span class="capconnect-legend-item capconnect-series-<?php echo esc_attr($key); ?>"><span class="capconnect-legend-line"></span><?php echo esc_html($label); ?></span>
                            <?php endforeach; ?>
                        </div>
                    </div>
                    <div class="capconnect-chart-scroll" tabindex="0" aria-label="<?php esc_attr_e('Verification chart', 'capconnect-for-wp'); ?>">
                        <div class="capconnect-chart-inner">
                            <div class="capconnect-chart-layout">
                                <div class="capconnect-chart-axis" aria-hidden="true">
                                    <span><?php echo esc_html(number_format_i18n($max)); ?></span>
                                    <span><?php echo esc_html(number_format_i18n($max / 2)); ?></span>
                                    <span>0</span>
                                </div>
                                <div class="capconnect-chart-plot">
                                    <svg class="capconnect-chart-svg" viewBox="0 0 700 210" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                                        <line class="capconnect-chart-grid" x1="0" y1="40" x2="700" y2="40" />
                                        <line class="capconnect-chart-grid" x1="0" y1="115" x2="700" y2="115" />
                                        <line class="capconnect-chart-grid" x1="0" y1="190" x2="700" y2="190" />
                                        <?php foreach ($paths as $key => $points) : ?>
                                            <polyline class="capconnect-chart-line capconnect-series-<?php echo esc_attr($key); ?>" points="<?php echo esc_attr($points); ?>" />
                                        <?php endforeach; ?>
                                    </svg>
                                    <div class="capconnect-chart-targets">
                                        <?php foreach ($data['days'] as $index => $day) : ?>
                                            <?php
                                            $date = wp_date(get_option('date_format'), $day['date']->getTimestamp());
                                            $details = [$date];
                                            foreach ($labels as $key => $label) {
                                                $details[] = $label . ': ' . number_format_i18n((int) $day['counts'][$key]);
                                            }
                                            ?>
                                            <button type="button" class="capconnect-chart-target" aria-label="<?php echo esc_attr(implode(', ', $details)); ?>">
                                                <?php foreach ($labels as $key => $label) : ?>
                                                    <span class="capconnect-chart-point capconnect-series-<?php echo esc_attr($key); ?>" style="top:<?php echo esc_attr((string) ((190 - 150 * (int) $day['counts'][$key] / $max) / 210 * 100)); ?>%" aria-hidden="true"></span>
                                                <?php endforeach; ?>
                                                <span class="capconnect-chart-tooltip" aria-hidden="true">
                                                    <strong><?php echo esc_html($date); ?></strong>
                                                    <?php foreach ($labels as $key => $label) : ?>
                                                        <span class="capconnect-tooltip-row capconnect-series-<?php echo esc_attr($key); ?>"><span><i></i><?php echo esc_html($label); ?></span><b><?php echo esc_html(number_format_i18n((int) $day['counts'][$key])); ?></b></span>
                                                    <?php endforeach; ?>
                                                </span>
                                            </button>
                                        <?php endforeach; ?>
                                    </div>
                                </div>
                            </div>
                            <div class="capconnect-chart-dates" aria-hidden="true">
                                <?php foreach ($data['days'] as $day) : ?>
                                    <span><?php echo esc_html(wp_date(get_option('date_format'), $day['date']->getTimestamp())); ?></span>
                                <?php endforeach; ?>
                            </div>
                        </div>
                    </div>
                </section>
            <?php endif; ?>
        </div>
        <?php
    }
}
