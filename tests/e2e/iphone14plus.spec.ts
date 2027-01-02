import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const manifest = JSON.parse(
  readFileSync(resolve(process.cwd(), 'public/catalog/catalog-manifest.json'), 'utf8'),
) as { eanShards: { path: string; prefix?: string }[] };
const firstPlEanPath = manifest.eanShards.find((s) => s.prefix?.startsWith('590'))!.path;
const ean590 = JSON.parse(
  readFileSync(resolve(process.cwd(), 'public/catalog', firstPlEanPath), 'utf8'),
) as Record<string, [string, string]>;
const REAL_PL_EAN = Object.keys(ean590)[0];

const FORBIDDEN_MEAL_LABELS = [
  'Śniadanie',
  'Drugie śniadanie',
  'Obiad',
  'Podwieczorek',
  'Kolacja',
];

test.describe('iPhone 14 Plus (428x926) Chronological OLED PWA', () => {
  test('layout, OLED dark theme, safe thumb-zone, >=16px inputs, zero meal categories, zero database.json', async ({ page }) => {
    const requestedUrls: string[] = [];
    page.on('request', (req) => requestedUrls.push(req.url()));

    await page.goto('/');
    await expect(page.getByTestId('bottom-bar')).toBeVisible();

    // Pure OLED black background & zero horizontal overflow
    const metrics = await page.evaluate(() => {
      const bodyStyle = getComputedStyle(document.body);
      const searchEl = document.querySelector('[data-testid="search-input"]') as HTMLElement;
      const barRect = document.querySelector('[data-testid="bottom-bar"]')!.getBoundingClientRect();
      const plusRect = document.querySelector('[data-testid="btn-add-menu"]')!.getBoundingClientRect();
      const barcodeRect = document.querySelector('[data-testid="btn-barcode"]')!.getBoundingClientRect();
      return {
        bg: bodyStyle.backgroundColor,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        searchFontSize: parseFloat(getComputedStyle(searchEl).fontSize),
        barBottom: barRect.bottom,
        barTop: barRect.top,
        viewportH: window.innerHeight,
        plusH: plusRect.height,
        plusW: plusRect.width,
        barcodeH: barcodeRect.height,
        barcodeW: barcodeRect.width,
        bodyText: document.body.innerText,
      };
    });

    expect(metrics.bg).toBe('rgb(0, 0, 0)');
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
    expect(metrics.searchFontSize).toBeGreaterThanOrEqual(16);
    // Thumb-zone: bottom bar sits in lower portion of the 926pt viewport
    expect(metrics.barTop).toBeGreaterThan(metrics.viewportH - 120);
    expect(metrics.plusH).toBeGreaterThanOrEqual(44);
    expect(metrics.plusW).toBeGreaterThanOrEqual(44);
    expect(metrics.barcodeH).toBeGreaterThanOrEqual(44);
    expect(metrics.barcodeW).toBeGreaterThanOrEqual(44);

    // Zero meal categories anywhere
    for (const bad of FORBIDDEN_MEAL_LABELS) {
      expect(metrics.bodyText).not.toContain(bad);
    }

    // Never fetches any monolithic database.json
    expect(requestedUrls.some((u) => u.includes('database.json'))).toBe(false);
  });

  test('full Polish NL + Cooking Yield (rostbef 220g cooked in butter) -> chronological timeline -> water/caffeine -> edit/delete/undo', async ({ page }) => {
    await page.goto('/');

    // 1. Type Polish NL query into bottom thumb-zone search bar
    const search = page.getByTestId('search-input');
    await search.click();
    await search.fill('stek rostbef 220g po usmażeniu na maśle medium');

    await expect(page.getByTestId('nl-banner')).toBeVisible();
    await expect(page.getByTestId('nl-banner')).toContainText('220g');
    await expect(page.getByTestId('nl-banner')).toContainText('Patelnia');
    await expect(page.getByTestId('nl-banner')).toContainText('Masło');

    // Pick first Rostbef result
    const firstHit = page.getByTestId('search-result-row').first();
    await expect(firstHit).toBeVisible();
    await firstHit.click();

    // ProductLogSheet opens prefilled with cooked mode, pan_fry, butter, medium
    await expect(page.getByTestId('product-log-sheet')).toBeVisible();
    await expect(page.getByTestId('mode-cooked')).toHaveClass(/active/);
    await expect(page.getByTestId('method-pan_fry')).toHaveClass(/active/);
    await expect(page.getByTestId('fat-butter')).toHaveClass(/active/);
    await expect(page.getByTestId('doneness-medium')).toHaveClass(/active/);

    // Expand transparent physics breakdown
    await page.getByTestId('toggle-breakdown').click();
    const breakdown = page.getByTestId('breakdown-details');
    await expect(breakdown).toBeVisible();
    await expect(breakdown).toContainText('Surowa masa jadalna');
    await expect(breakdown).toContainText('Wchłonięty tłuszcz');

    // Confirm log onto chronological timeline
    await page.getByTestId('btn-confirm-log').click();
    await expect(page.getByTestId('timeline-entry')).toHaveCount(1);
    const totalKcal = Number(await page.getByTestId('total-kcal').innerText());
    expect(totalKcal).toBeGreaterThan(350);

    // 2. Expand Micronutrient panel & log +250ml water and +Espresso
    await page.getByTestId('macro-summary-toggle').click();
    await expect(page.getByTestId('micro-panel')).toBeVisible();
    await page.getByTestId('quick-water-250').click();
    await page.getByTestId('quick-caffeine-80').click();
    await expect(page.getByTestId('timeline-entry')).toHaveCount(3);
    await page.getByRole('button', { name: 'Zamknij panel mikroskładników' }).click(); // close micro sheet

    // 3. Edit entry -> Duplicate & Delete with Undo
    await page.getByTestId('timeline-entry').first().click();
    await expect(page.getByTestId('entry-edit-sheet')).toBeVisible();
    await page.getByTestId('btn-duplicate-entry').click();
    await expect(page.getByTestId('timeline-entry')).toHaveCount(4);

    await page.getByTestId('timeline-entry').first().click();
    await page.getByTestId('btn-delete-entry').click();
    await expect(page.getByTestId('timeline-entry')).toHaveCount(3);
    await expect(page.getByTestId('undo-toast')).toBeVisible();
    await page.getByTestId('btn-undo-delete').click();
    await expect(page.getByTestId('timeline-entry')).toHaveCount(4);

    // 4. Verify sharded RAM budget via live diagnostics (never loaded whole catalog!)
    const memStats = await page.evaluate(async () => {
      const diag = (window as unknown as { __CALORIE_DIAG__: { getMemoryStats: () => Promise<{ inMemoryBytes: number; maxRamBytes: number; networkFetches: { search: number; details: number } }> } }).__CALORIE_DIAG__;
      return diag.getMemoryStats();
    });
    expect(memStats.inMemoryBytes).toBeLessThan(memStats.maxRamBytes);
    expect(memStats.networkFetches.search).toBeLessThanOrEqual(4);
    expect(memStats.networkFetches.details).toBeLessThanOrEqual(2);
  });

  test('barcode modal (real Polish EAN + scale barcode warning) & Settings/IntegrationInbox fridge flow', async ({ page }) => {
    await page.goto('/');

    // 1. Open barcode scanner & test Polish 20-29 scale barcode warning
    await page.getByTestId('btn-barcode').click();
    await expect(page.getByTestId('barcode-modal')).toBeVisible();
    await page.getByTestId('manual-ean-input').fill('2101234005009');
    await page.getByTestId('btn-ean-lookup').click();
    await expect(page.getByTestId('ean-scale-alert')).toBeVisible();

    // 2. Look up a REAL Polish 5900* EAN from public/catalog/ean/e_5900.json
    await page.getByTestId('manual-ean-input').fill(REAL_PL_EAN);
    await page.getByTestId('btn-ean-lookup').click();
    await expect(page.getByTestId('product-log-sheet')).toBeVisible();

    // Test non-destructive label override
    await page.getByTestId('btn-edit-label').click();
    await page.getByTestId('ov-kcal').fill('321');
    await page.getByTestId('btn-save-override').click();
    await expect(page.getByTestId('product-log-sheet')).toContainText('nadpisano');
    await page.getByTestId('btn-confirm-log').click();
    await expect(page.getByTestId('timeline-entry')).toHaveCount(1);

    // 3. Settings: configure Client ID, import IntegrationInbox JSON, verify "W lodówce" chip
    await page.getByTestId('btn-settings').click();
    await expect(page.getByTestId('settings-sheet')).toBeVisible();
    await page.getByTestId('input-client-id').fill('demo-test-id.apps.googleusercontent.com');
    await page.getByTestId('btn-save-client-id').click();

    const inboxBatch = JSON.stringify({
      schemaVersion: '1.0.0',
      kind: 'shopping-app/purchases',
      batch_id: 'e2e_1',
      producer: 'shopping-app',
      createdAtMs: Date.now(),
      items: [
        {
          purchase_item_id: 'pur_e2e_1',
          name: 'Skyr Pilos',
          brand: 'Pilos',
          store: 'Lidl',
          package_weight_g: 150,
          quantity: 2,
          price_pln: 2.99,
          purchasedAtMs: Date.now(),
        },
      ],
    });
    await page.getByTestId('advanced-settings-summary').click();
    await page.getByTestId('inbox-json-input').fill(inboxBatch);
    await page.getByTestId('btn-import-inbox').click();
    await expect(page.getByTestId('memory-diagnostics')).toContainText('45');
    await page.getByTestId('settings-sheet').getByRole('button', { name: 'Zamknij' }).click();

    // "W lodówce" suggestion chip now appears on the home screen!
    await expect(page.getByTestId('habit-strip')).toContainText('W lodówce: Skyr Pilos');
  });

  test('no flickering search results, Polish-first names, and custom dish with free-text description', async ({ page }) => {
    await page.goto('/');

    const search = page.getByTestId('search-input');
    await search.click();
    await search.fill('burger');

    // Wait for results to settle
    const rows = page.getByTestId('search-result-row');
    await expect(rows.first()).toBeVisible();
    const initialNames = await rows.allInnerTexts();
    // No foreign English/French/Cyrillic noise in top results
    expect(initialNames.join(' ')).not.toMatch(/Oignon|Nature|Baobab|Chewing gum|[А-Яа-я]/);

    // Verify ZERO flicker/loop over 700ms of idle time
    await page.waitForTimeout(700);
    const laterNames = await rows.allInnerTexts();
    expect(laterNames).toEqual(initialNames);

    // Describe and log user's own custom dish directly from search
    await search.fill('Moja jajecznica z boczkiem');
    await page.getByTestId('btn-add-custom-from-search').click();
    await expect(page.getByTestId('custom-product-sheet')).toBeVisible();
    await expect(page.getByTestId('custom-name')).toHaveValue('Moja jajecznica z boczkiem');
    await page.getByTestId('custom-description').fill('3 jajka wiejskie, 30g boczku, szczypiorek, bez chleba');
    await page.getByTestId('custom-kcal').fill('480');
    await page.getByTestId('custom-protein').fill('28');
    await page.getByTestId('custom-carbs').fill('3');
    await page.getByTestId('custom-fat').fill('39');
    await expect(page.getByTestId('custom-live-preview')).toContainText('480 kcal');
    await page.getByTestId('btn-save-custom').click();

    await expect(page.getByTestId('timeline-entry')).toHaveCount(1);
    await expect(page.getByTestId('timeline-entry').first()).toContainText('Moja jajecznica z boczkiem');
    await expect(page.getByTestId('timeline-entry').first()).toContainText('3 jajka wiejskie, 30g boczku');
    await expect(page.getByTestId('total-kcal')).toHaveText('480');

    // Edit logged entry's calories directly & verify persistence after reload
    await page.getByTestId('timeline-entry').first().click();
    await page.getByTestId('edit-entry-kcal').fill('525');
    await page.getByTestId('btn-save-entry').click();
    await expect(page.getByTestId('total-kcal')).toHaveText('525');

    // Search "jeżyny" -> fresh "Jeżyny (świeże)" ranks #1 above juices/cookies/beer!
    await search.click();
    await search.fill('jeżyny');
    await expect(rows.first()).toContainText('Jeżyny (świeże)');

    // Close search, edit daily calorie target in Settings, verify version badge, reload page, verify both persisted!
    await page.getByRole('button', { name: 'Wyczyść wyszukiwanie' }).click();
    await page.getByTestId('btn-settings').click();
    await expect(page.getByTestId('app-version-badge')).toHaveText(/^v\d+$/);
    await page.getByTestId('target-kcal-input').fill('2150');
    await page.getByTestId('btn-save-targets').click();
    await page.getByTestId('settings-sheet').getByRole('button', { name: 'Zamknij' }).click();

    await page.reload();
    await expect(page.getByTestId('macro-summary-toggle')).toContainText('525 / 2150 kcal');
  });

  test('describe multi-ingredient Polish meal (sandwich with sopocka ham, butter & poznańska roll) + 1-tap extra butter -> timeline', async ({ page }) => {
    await page.goto('/');

    const search = page.getByTestId('search-input');
    await search.click();
    await search.fill('Kanapka z 2 plastrami szynki sopockiej kawałkiem masła i bułka poznańska');

    // Automatically detects multi-ingredient meal description and highlights 1-tap analyzer button
    await page.getByTestId('btn-open-meal-desc-from-search').click();
    await expect(page.getByTestId('meal-description-sheet')).toBeVisible();

    // Wait for all 3 ingredients to resolve from the Polish catalog
    const rows = page.getByTestId('meal-ingredient-row');
    await expect(rows).toHaveCount(3);
    const listText = await page.getByTestId('meal-ingredients-list').innerText();
    expect(listText).toContain('Szynka sopocka');
    expect(listText).toContain('Masło (ekstra 82%)');
    expect(listText).toContain('Bułka poznańska');

    const kcalBeforeExtra = parseInt(await page.getByTestId('meal-total-kcal').innerText(), 10);
    // 40g szynka sopocka (~58) + 10g masło (~75) + 75g bułka poznańska (~206) ≈ 338 kcal
    expect(kcalBeforeExtra).toBeGreaterThan(300);
    expect(kcalBeforeExtra).toBeLessThan(380);

    // Tap 1-tap "+ Masło 5g" quick extra -> stacks butter +5g (+37 kcal)
    await page.getByTestId('quick-extra-pl_maslo_ekstra-5').click();
    await expect
      .poll(async () => parseInt(await page.getByTestId('meal-total-kcal').innerText(), 10))
      .toBeGreaterThan(kcalBeforeExtra + 30);
    const kcalAfterExtra = parseInt(await page.getByTestId('meal-total-kcal').innerText(), 10);

    // Log meal onto chronological timeline
    await page.getByTestId('btn-confirm-meal-desc').click();
    await expect(page.getByTestId('timeline-entry')).toHaveCount(1);
    await expect(page.getByTestId('timeline-entry').first()).toContainText('Kanapka');
    await expect(page.getByTestId('timeline-entry').first()).toContainText('szynki sopockiej');
    await expect(page.getByTestId('total-kcal')).toHaveText(String(kcalAfterExtra));
  });
});
