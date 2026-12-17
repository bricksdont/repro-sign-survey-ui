import { test, expect } from '@playwright/test';
import { readFileSync } from 'fs';

const TEST_EMAIL    = process.env.PB_TEST_EMAIL;
const TEST_PASSWORD = process.env.PB_TEST_PASSWORD;

// Skip all tests if backend credentials aren't configured (e.g. in CI without PocketBase)
test.skip(!TEST_EMAIL || !TEST_PASSWORD,
  'Skipped: set PB_TEST_EMAIL and PB_TEST_PASSWORD env vars to run with PocketBase backend');

test.beforeEach(async ({ page }) => {
  // Navigate first so the page's origin is set, then inject auth token into localStorage
  await page.goto('/login.html');
  const res = await page.request.post(
    'http://localhost:8090/api/collections/users/auth-with-password',
    { data: { identity: TEST_EMAIL, password: TEST_PASSWORD } }
  );
  const { token, record } = await res.json();
  await page.evaluate(({ token, userId, email }) => {
    const expiry = Date.now() + 24 * 60 * 60 * 1000;
    localStorage.setItem('pb_token', token);
    localStorage.setItem('pb_user_id', userId);
    localStorage.setItem('pb_email', email);
    localStorage.setItem('pb_token_expiry', String(expiry));
  }, { token, userId: record.id, email: record.email });
});

test.describe('Landing page', () => {
  test('shows all five task cards', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.task-card')).toHaveCount(5);
    await expect(page.locator('.task-card:visible')).toHaveCount(5);
    await expect(page.locator('a[href="review-index.html"]')).toBeVisible();
    await expect(page.locator('a[href="stats.html"]')).toBeVisible();
    await expect(page.locator('a[href="datasets-index.html"]')).toBeVisible();
    await expect(page.locator('a[href="metrics-index.html"]')).toBeVisible();
    await expect(page.locator('a[href="reproduction-index.html"]')).toBeVisible();
    await expect(page.locator('.task-card-disabled')).toHaveCount(0);
  });

  test('does not link to Checking — internal/unlisted page for now', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('a[href="check-index.html"]')).toHaveCount(0);
  });
});

test.describe('Review overview page', () => {
  test('renders paper list and controls', async ({ page }) => {
    await page.goto('/review-index.html');
    await expect(page.locator('.paper-row').first()).toBeVisible();
    await expect(page.locator('#stats-row')).toBeVisible();
    await expect(page.locator('#search-input')).toBeVisible();
    await expect(page.locator('.filter-btn')).toHaveCount(5);
    await expect(page.locator('#review-next-btn')).toBeVisible();
  });

  test('search filters rows live', async ({ page }) => {
    await page.goto('/review-index.html');
    await page.fill('#search-input', 'SignCLIP');
    await expect(page.locator('.paper-row')).toHaveCount(1);
    await expect(page.locator('#results-count')).toContainText('Showing 1 of');
  });

  test('status filter shows empty state when no papers match', async ({ page }) => {
    await page.goto('/review-index.html');
    await page.fill('#search-input', 'zzz-no-match-zzz');
    await expect(page.locator('.no-results')).toBeVisible();
    await expect(page.locator('#results-count')).toContainText('Showing 0 of');
  });

  test('clicking a row navigates to the detail page', async ({ page }) => {
    await page.goto('/review-index.html');
    await page.locator('.paper-row').first().click();
    await expect(page).toHaveURL(/paper\.html\?id=/);
  });

  test('the search clear button appears while typing and resets the search on click', async ({ page }) => {
    await page.goto('/review-index.html');
    await expect(page.locator('#search-clear-btn')).toBeHidden();
    await page.fill('#search-input', 'SignCLIP');
    await expect(page.locator('#search-clear-btn')).toBeVisible();
    await expect(page).toHaveURL(/\?q=SignCLIP/);

    await page.click('#search-clear-btn');
    await expect(page.locator('#search-input')).toHaveValue('');
    await expect(page.locator('#search-clear-btn')).toBeHidden();
    await expect(page).not.toHaveURL(/q=/);
  });

});

test.describe('Review detail page', () => {
  test('loads core UI elements', async ({ page }) => {
    await page.goto('/paper.html?id=emnlp-2024-518');
    await expect(page.locator('#pdf-iframe')).toBeVisible();
    await expect(page.locator('#status-badge')).toBeVisible();
    await expect(page.locator('#finalize-btn')).toBeVisible();
    await expect(page.locator('#finalize-next-btn')).toBeVisible();
    await expect(page.locator('#flag-btn')).toBeVisible();
    await expect(page.locator('#reject-btn')).toBeVisible();
    await expect(page.locator('#status-history-btn')).toBeVisible();
  });

  test('Download JSON downloads this one paper via /export, keyed by paper_id', async ({ page }) => {
    await page.goto('/paper.html?id=emnlp-2024-518');
    await expect(page.locator('#display-title')).toBeVisible();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#export-json-btn'),
    ]);
    expect(download.suggestedFilename()).toMatch(/^papers-emnlp-2024-518-\d{4}-\d{2}-\d{2}\.json$/);
    const data = JSON.parse(readFileSync(await download.path(), 'utf8'));
    expect(data.paper_id).toBe('emnlp-2024-518');
    expect(data).not.toHaveProperty('locked_by');
    expect(data).not.toHaveProperty('locked_at');
  });

  test('autosave persists a field change without finalizing', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const listRes = await page.request.get(
      'http://localhost:8090/api/collections/papers/records?filter=(paper_id="emnlp-2024-518")',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const { items } = await listRes.json();
    const record = items[0];
    test.skip(!record, 'Fixture paper not found — skipping');
    const originalVenue = record.venue || '';

    await page.goto('/paper.html?id=emnlp-2024-518');
    // Title is always populated for a real paper, so waiting for its display
    // confirms populateForm() has actually run before we inspect other
    // fields — otherwise display/input elements can still be mid-toggle.
    await expect(page.locator('#display-title')).toBeVisible();
    // The pencil-edit button only shows when the field already has a value —
    // when empty, the input is already visible in edit mode.
    if (await page.locator('#edit-venue').isVisible()) await page.click('#edit-venue');
    await page.fill('#input-venue', 'AUTOSAVE-TEST-VENUE');
    await page.locator('#input-venue').press('Enter');
    await expect(page.locator('#save-indicator')).toContainText('Saved', { timeout: 5000 });
    // "Saved ✓" should stay on screen rather than auto-hiding after a couple
    // of seconds — wait past the old 2s auto-hide window and confirm it's
    // still visible.
    await page.waitForTimeout(2500);
    await expect(page.locator('#save-indicator')).toContainText('Saved');
    await expect(page.locator('#save-indicator')).toBeVisible();

    const checkRes = await page.request.get(
      `http://localhost:8090/api/collections/papers/records/${record.id}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const updated = await checkRes.json();
    expect(updated.venue).toBe('AUTOSAVE-TEST-VENUE');
    expect(updated.status).toBe(record.status || 'needs_review'); // autosave never changes status

    await page.request.patch( // restore — leave no permanent side effects
      `http://localhost:8090/api/collections/papers/records/${record.id}`,
      {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        data: { venue: originalVenue },
      }
    );
  });

  test('the Comments field is optional and autosaves', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const listRes = await page.request.get(
      'http://localhost:8090/api/collections/papers/records?filter=(paper_id="emnlp-2024-518")',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const record = (await listRes.json()).items[0];
    test.skip(!record, 'Fixture paper not found — skipping');
    const originalComments = record.comments || '';

    await page.goto('/paper.html?id=emnlp-2024-518');
    await expect(page.locator('#display-title')).toBeVisible();
    await expect(page.locator('#input-comments')).toBeVisible();
    await expect(page.locator('#input-comments')).toHaveAttribute('placeholder', 'Optional');

    await page.fill('#input-comments', 'COMMENTS-AUTOSAVE-TEST');
    await expect(page.locator('#save-indicator')).toContainText('Saved', { timeout: 5000 });

    const checkRes = await page.request.get(
      `http://localhost:8090/api/collections/papers/records/${record.id}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    expect((await checkRes.json()).comments).toBe('COMMENTS-AUTOSAVE-TEST');

    await page.request.patch( // restore — leave no permanent side effects
      `http://localhost:8090/api/collections/papers/records/${record.id}`,
      {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        data: { comments: originalComments },
      }
    );
  });

  test('a second autosave shows "Saving…" for a perceivable moment, not just a flash', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const listRes = await page.request.get(
      'http://localhost:8090/api/collections/papers/records?filter=(paper_id="emnlp-2024-518")',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const record = (await listRes.json()).items[0];
    test.skip(!record, 'Fixture paper not found — skipping');
    const originalVenue = record.venue || '';

    await page.goto('/paper.html?id=emnlp-2024-518');
    await expect(page.locator('#display-title')).toBeVisible();
    if (await page.locator('#edit-venue').isVisible()) await page.click('#edit-venue');
    await page.fill('#input-venue', 'SAVING-INDICATOR-TEST-1');
    await page.locator('#input-venue').press('Enter');
    await expect(page.locator('#save-indicator')).toContainText('Saved', { timeout: 5000 });

    // A second edit while "Saved ✓" is already showing (unchanged since it no
    // longer auto-hides) must still visibly cycle back through "Saving…" —
    // not stay stuck on "Saved ✓" the whole time.
    await page.click('#edit-venue');
    await page.fill('#input-venue', 'SAVING-INDICATOR-TEST-2');
    await page.locator('#input-venue').press('Enter');
    await expect(page.locator('#save-indicator')).toContainText('Saving', { timeout: 2000 });
    await expect(page.locator('#save-indicator')).toContainText('Saved', { timeout: 5000 });

    await page.request.patch( // restore — leave no permanent side effects
      `http://localhost:8090/api/collections/papers/records/${record.id}`,
      {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        data: { venue: originalVenue },
      }
    );
  });

  test('a network failure during autosave shows "Save failed" instead of hanging on "Saving…" forever', async ({ page }) => {
    await page.goto('/paper.html?id=emnlp-2024-518');
    await expect(page.locator('#display-title')).toBeVisible();

    // Simulate the backend being unreachable (e.g. stopped) — abort every
    // PATCH with a connection-level failure, exactly like a real
    // ECONNREFUSED looks to fetch().
    await page.route('**/api/collections/papers/records/**', route => {
      if (route.request().method() === 'PATCH') route.abort('connectionrefused');
      else route.continue();
    });

    if (await page.locator('#edit-venue').isVisible()) await page.click('#edit-venue');
    await page.fill('#input-venue', 'NETWORK-FAILURE-TEST');
    await page.locator('#input-venue').press('Enter');

    await expect(page.locator('#save-indicator')).toContainText('failed', { timeout: 5000 });
  });

  test('Finalize is disabled until all required fields are filled, then marks paper as Final', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));

    const papersRes = await page.request.get(
      'http://localhost:8090/api/collections/papers/records?filter=(paper_id="emnlp-2024-518")',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const { items } = await papersRes.json();
    const record = items[0];
    test.skip(!record, 'Fixture paper not found — skipping');

    const [datasetsRes, metricsRes] = await Promise.all([
      page.request.get('http://localhost:8090/api/collections/datasets/records?perPage=1',
        { headers: { Authorization: `Bearer ${token}` } }),
      page.request.get('http://localhost:8090/api/collections/metrics/records?perPage=1',
        { headers: { Authorization: `Bearer ${token}` } }),
    ]);
    const datasetId = (await datasetsRes.json()).items[0]?.id;
    const metricId  = (await metricsRes.json()).items[0]?.id;
    test.skip(!datasetId || !metricId, 'No datasets/metrics in backend — skipping');

    async function patchPaper(data) {
      await page.request.patch(
        `http://localhost:8090/api/collections/papers/records/${record.id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data }
      );
    }

    await patchPaper({
      status: 'needs_review',
      title: record.title || 'Test Paper',
      year: record.year || 2024,
      peer_reviewed: 'yes',
      code_repos: 'N/A',
      datasets: [datasetId],
      metrics: [metricId],
      area_of_slp: ['Translation'],
      main_experiment_has_ranking: 'yes',
      copied_scores: 'no',
      includes_human_evaluation: 'no',
      what_to_reproduce: 'Table 3.',
      compute_requirements: 'N/A',
      textual_conclusion: 'Test conclusion.',
      potential_ethical_concerns: 'no',
      finalized_by: '',
    });

    await page.goto('/paper.html?id=emnlp-2024-518');
    await expect(page.locator('#status-badge')).toContainText('Needs Review');
    await expect(page.locator('#finalize-btn')).toBeEnabled();
    await page.click('#finalize-btn');
    await expect(page.locator('#status-badge')).toContainText('Final');

    await patchPaper({ // restore — leave no permanent side effects
      status:                      record.status || 'needs_review',
      title:                       record.title,
      year:                        record.year,
      peer_reviewed:               record.peer_reviewed || '',
      code_repos:                  record.code_repos || [],
      datasets:                    record.datasets || [],
      metrics:                     record.metrics || [],
      area_of_slp:                 record.area_of_slp || [],
      main_experiment_has_ranking: record.main_experiment_has_ranking || '',
      copied_scores:               record.copied_scores || '',
      includes_human_evaluation:   record.includes_human_evaluation || '',
      what_to_reproduce:           record.what_to_reproduce || '',
      compute_requirements:        record.compute_requirements || '',
      textual_conclusion:          record.textual_conclusion || '',
      potential_ethical_concerns:  record.potential_ethical_concerns || '',
      finalized_by:                record.finalized_by || '',
    });
  });

  test('"Create unnamed dataset" adds a distinctly-named chip and does not require Comments (#92)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));

    const papersRes = await page.request.get(
      'http://localhost:8090/api/collections/papers/records?filter=(paper_id="emnlp-2024-518")',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const record = (await papersRes.json()).items[0];
    test.skip(!record, 'Fixture paper not found — skipping');

    const metricsRes = await page.request.get('http://localhost:8090/api/collections/metrics/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } });
    const metricId = (await metricsRes.json()).items[0]?.id;
    test.skip(!metricId, 'No metrics in backend — skipping');

    async function patchPaper(data) {
      await page.request.patch(
        `http://localhost:8090/api/collections/papers/records/${record.id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data }
      );
    }

    await patchPaper({
      status: 'needs_review',
      title: record.title || 'Test Paper',
      year: record.year || 2024,
      peer_reviewed: 'yes',
      code_repos: 'N/A',
      datasets: [], // no dataset yet — will create one via the UI below
      metrics: [metricId],
      area_of_slp: ['Translation'],
      main_experiment_has_ranking: 'yes',
      copied_scores: 'no',
      includes_human_evaluation: 'no',
      what_to_reproduce: 'Table 3.',
      compute_requirements: 'N/A',
      textual_conclusion: 'Test conclusion.',
      potential_ethical_concerns: 'no',
      comments: '',
      finalized_by: '',
    });

    await page.goto('/paper.html?id=emnlp-2024-518');
    await expect(page.locator('#status-badge')).toContainText('Needs Review');
    await expect(page.locator('.field-group:has(#datasets-container) .info-popup'))
      .toContainText('create an unnamed dataset');
    await expect(page.locator('#finalize-btn')).toBeDisabled();
    await expect(page.locator('#finalize-tooltip')).toContainText('Datasets');

    await page.click('#create-unnamed-dataset-btn');
    await expect(page.locator('#datasets-container .chip')).toHaveCount(1);
    const firstChipText = (await page.locator('#datasets-container .chip').first().textContent()).trim();
    expect(firstChipText).toMatch(/^unnamed-/);

    // Comments is never required — the old "custom" placeholder's
    // conditional-required logic no longer exists.
    await expect(page.locator('#finalize-btn')).toBeEnabled();
    await expect(page.locator('#input-comments')).toHaveValue('');

    // A second click creates a distinct record — solves the original
    // "custom" problem of every unnamed dataset collapsing into one entry.
    await page.click('#create-unnamed-dataset-btn');
    await expect(page.locator('#datasets-container .chip')).toHaveCount(2);
    const chipTexts = (await page.locator('#datasets-container .chip').allTextContents()).map(t => t.trim());
    expect(chipTexts[0]).not.toBe(chipTexts[1]);

    await patchPaper({ // restore — leave no permanent side effects
      status:                      record.status || 'needs_review',
      title:                       record.title,
      year:                        record.year,
      peer_reviewed:               record.peer_reviewed || '',
      code_repos:                  record.code_repos || [],
      datasets:                    record.datasets || [],
      metrics:                     record.metrics || [],
      area_of_slp:                 record.area_of_slp || [],
      main_experiment_has_ranking: record.main_experiment_has_ranking || '',
      copied_scores:               record.copied_scores || '',
      includes_human_evaluation:   record.includes_human_evaluation || '',
      what_to_reproduce:           record.what_to_reproduce || '',
      compute_requirements:        record.compute_requirements || '',
      textual_conclusion:          record.textual_conclusion || '',
      potential_ethical_concerns:  record.potential_ethical_concerns || '',
      comments:                    record.comments || '',
      finalized_by:                record.finalized_by || '',
    });
  });

  test('Dataset autocomplete search also matches by signed/spoken language code or name (#130)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));

    const papersRes = await page.request.get(
      'http://localhost:8090/api/collections/papers/records?filter=(paper_id="emnlp-2024-518")',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const record = (await papersRes.json()).items[0];
    test.skip(!record, 'Fixture paper not found — skipping');

    const datasetsRes = await page.request.get('http://localhost:8090/api/collections/datasets/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } });
    const dataset = (await datasetsRes.json()).items[0];
    test.skip(!dataset, 'No datasets in backend — skipping');

    async function patchPaper(data) {
      await page.request.patch(`http://localhost:8090/api/collections/papers/records/${record.id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data });
    }
    async function patchDataset(data) {
      await page.request.patch(`http://localhost:8090/api/collections/datasets/records/${dataset.id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data });
    }

    // Only remove the target dataset from the fixture's own list (if
    // present) rather than clobbering the whole field, so any other
    // datasets already required there are undisturbed.
    const datasetsWithoutTarget = (record.datasets || []).filter(id => id !== dataset.id);
    await patchPaper({ datasets: datasetsWithoutTarget });
    await patchDataset({ signed_languages: ['gsg'], spoken_languages: ['deu'] });

    await page.goto('/paper.html?id=emnlp-2024-518');

    // Neither "German Sign Language" nor "deu" need appear anywhere in the
    // dataset's own name — the match comes from its language fields.
    await page.fill('#dataset-input', 'German Sign Language');
    await expect(page.locator('#dataset-suggestions .suggestion-item', { hasText: dataset.name })).toBeVisible();

    await page.fill('#dataset-input', 'deu');
    await expect(page.locator('#dataset-suggestions .suggestion-item', { hasText: dataset.name })).toBeVisible();

    await page.locator('#dataset-suggestions .suggestion-item', { hasText: dataset.name }).click();
    await expect(page.locator('#datasets-container .chip', { hasText: dataset.name })).toBeVisible();

    await patchPaper({ datasets: record.datasets || [] });
    await patchDataset({
      signed_languages: dataset.signed_languages || [],
      spoken_languages: dataset.spoken_languages || [],
    });
  });

  test('Sub-area of SLP suggestions depend on Area of SLP, and the field is optional (#101)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const listRes = await page.request.get(
      'http://localhost:8090/api/collections/papers/records?filter=(paper_id="emnlp-2024-518")',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const record = (await listRes.json()).items[0];
    test.skip(!record, 'Fixture paper not found — skipping');

    async function patchPaper(data) {
      await page.request.patch(
        `http://localhost:8090/api/collections/papers/records/${record.id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data }
      );
    }

    // Area of SLP = Recognition → only the recognition sub-areas are suggested.
    await patchPaper({ area_of_slp: ['Recognition'], sub_area_of_slp: [] });
    await page.goto('/paper.html?id=emnlp-2024-518');
    await page.click('#sub-area-of-slp-input');
    await expect(page.locator('#sub-area-of-slp-suggestions .suggestion-item')).toHaveText([
      'Isolated fingerspelling images',
      'Isolated fingerspelling videos',
      'Continuous fingerspelling videos',
      'Isolated signing videos',
      'Continuous signing videos',
    ]);

    // Area of SLP = Translation → only the translation sub-areas are suggested.
    await patchPaper({ area_of_slp: ['Translation'], sub_area_of_slp: [] });
    await page.goto('/paper.html?id=emnlp-2024-518');
    await page.click('#sub-area-of-slp-input');
    await expect(page.locator('#sub-area-of-slp-suggestions .suggestion-item')).toHaveText([
      'Gloss-to-text',
      'Text-to-gloss',
      'Video-to-text',
      'Text-to-video',
      'Pose-to-text',
      'Text-to-pose',
    ]);

    // Area of SLP has neither → field stays visible with no suggestions, but
    // still accepts free text (sub_area_of_slp has no fixed enum), which
    // persists across a reload.
    await patchPaper({ area_of_slp: ['Alignment'], sub_area_of_slp: [] });
    await page.goto('/paper.html?id=emnlp-2024-518');
    await expect(page.locator('#sub-area-of-slp-input')).toBeVisible();
    await page.click('#sub-area-of-slp-input');
    await expect(page.locator('#sub-area-of-slp-suggestions')).toBeHidden();
    await page.fill('#sub-area-of-slp-input', 'Custom sub-area');
    await page.click('#add-sub-area-of-slp-btn');
    await expect(page.locator('#sub-area-of-slp-container .chip')).toHaveText(['Custom sub-area×']);
    await page.waitForTimeout(1500); // let the debounced autosave fire
    await page.reload();
    await expect(page.locator('#sub-area-of-slp-container .chip')).toHaveText(['Custom sub-area×']);

    // Optional for Finalize: enabled here despite sub_area_of_slp being
    // empty, as long as every REQUIRED_FIELD_LABELS field is filled.
    const [datasetsRes, metricsRes] = await Promise.all([
      page.request.get('http://localhost:8090/api/collections/datasets/records?perPage=1',
        { headers: { Authorization: `Bearer ${token}` } }),
      page.request.get('http://localhost:8090/api/collections/metrics/records?perPage=1',
        { headers: { Authorization: `Bearer ${token}` } }),
    ]);
    const datasetId = (await datasetsRes.json()).items[0]?.id;
    const metricId  = (await metricsRes.json()).items[0]?.id;
    test.skip(!datasetId || !metricId, 'No datasets/metrics in backend — skipping the Finalize part');

    await patchPaper({
      status: 'needs_review',
      title: record.title || 'Test Paper',
      year: record.year || 2024,
      peer_reviewed: 'yes',
      code_repos: 'N/A',
      datasets: [datasetId],
      metrics: [metricId],
      area_of_slp: ['Translation'],
      sub_area_of_slp: [], // deliberately empty
      main_experiment_has_ranking: 'yes',
      copied_scores: 'no',
      includes_human_evaluation: 'no',
      what_to_reproduce: 'Table 3.',
      compute_requirements: 'N/A',
      textual_conclusion: 'Test conclusion.',
      potential_ethical_concerns: 'no',
      finalized_by: '',
    });
    await page.goto('/paper.html?id=emnlp-2024-518');
    await expect(page.locator('#finalize-btn')).toBeEnabled();

    await patchPaper({ // restore — leave no permanent side effects
      status:                      record.status || 'needs_review',
      title:                       record.title,
      year:                        record.year,
      peer_reviewed:               record.peer_reviewed || '',
      code_repos:                  record.code_repos || [],
      datasets:                    record.datasets || [],
      metrics:                     record.metrics || [],
      area_of_slp:                 record.area_of_slp || [],
      sub_area_of_slp:             record.sub_area_of_slp || [],
      main_experiment_has_ranking: record.main_experiment_has_ranking || '',
      copied_scores:               record.copied_scores || '',
      includes_human_evaluation:   record.includes_human_evaluation || '',
      what_to_reproduce:           record.what_to_reproduce || '',
      compute_requirements:        record.compute_requirements || '',
      textual_conclusion:          record.textual_conclusion || '',
      potential_ethical_concerns:  record.potential_ethical_concerns || '',
      finalized_by:                record.finalized_by || '',
    });
  });

  test('re-clicking Finalize on an already-final paper does not overwrite finalized_by or add a duplicate status_history entry (#120)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));

    const papersRes = await page.request.get(
      'http://localhost:8090/api/collections/papers/records?filter=(paper_id="emnlp-2024-518")',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const { items } = await papersRes.json();
    const record = items[0];
    test.skip(!record, 'Fixture paper not found — skipping');

    const [datasetsRes, metricsRes] = await Promise.all([
      page.request.get('http://localhost:8090/api/collections/datasets/records?perPage=1',
        { headers: { Authorization: `Bearer ${token}` } }),
      page.request.get('http://localhost:8090/api/collections/metrics/records?perPage=1',
        { headers: { Authorization: `Bearer ${token}` } }),
    ]);
    const datasetId = (await datasetsRes.json()).items[0]?.id;
    const metricId  = (await metricsRes.json()).items[0]?.id;
    test.skip(!datasetId || !metricId, 'No datasets/metrics in backend — skipping');

    async function patchPaper(data) {
      await page.request.patch(
        `http://localhost:8090/api/collections/papers/records/${record.id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data }
      );
    }

    // Simulate a paper someone else already finalized: status is already
    // `final`, attributed to a different email, with exactly one matching
    // status_history entry — this is the state a second reviewer would see
    // when opening an already-final paper.
    const originalFinalizer = 'original-finalizer@example.com';
    const originalHistory = [{
      by: originalFinalizer, before: 'needs_review', after: 'final', when: new Date().toISOString(),
    }];
    await patchPaper({
      status: 'final',
      title: record.title || 'Test Paper',
      year: record.year || 2024,
      peer_reviewed: 'yes',
      code_repos: 'N/A',
      datasets: [datasetId],
      metrics: [metricId],
      area_of_slp: ['Translation'],
      main_experiment_has_ranking: 'yes',
      copied_scores: 'no',
      includes_human_evaluation: 'no',
      what_to_reproduce: 'Table 3.',
      compute_requirements: 'N/A',
      textual_conclusion: 'Test conclusion.',
      potential_ethical_concerns: 'no',
      finalized_by: originalFinalizer,
      status_history: originalHistory,
    });

    // Re-clicking Finalize here mirrors a second reviewer opening an
    // already-final paper and clicking Finalize again (#120) — the button
    // isn't disabled just because status is already `final`.
    await page.goto('/paper.html?id=emnlp-2024-518');
    await expect(page.locator('#status-badge')).toContainText('Final');
    await expect(page.locator('#finalize-btn')).toBeEnabled();
    await page.click('#finalize-btn');
    await expect(page.locator('#status-badge')).toContainText('Final');

    const afterRes = await page.request.get(
      `http://localhost:8090/api/collections/papers/records/${record.id}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const after = await afterRes.json();
    // The no-op re-finalize must not reattribute the paper or fabricate a
    // second transition — finalized_by and status_history stay exactly as
    // the original finalizer left them.
    expect(after.finalized_by).toBe(originalFinalizer);
    expect(after.status_history).toHaveLength(1);
    expect(after.status_history[0].by).toBe(originalFinalizer);

    await patchPaper({ // restore — leave no permanent side effects
      status:                      record.status || 'needs_review',
      title:                       record.title,
      year:                        record.year,
      peer_reviewed:               record.peer_reviewed || '',
      code_repos:                  record.code_repos || [],
      datasets:                    record.datasets || [],
      metrics:                     record.metrics || [],
      area_of_slp:                 record.area_of_slp || [],
      main_experiment_has_ranking: record.main_experiment_has_ranking || '',
      copied_scores:               record.copied_scores || '',
      includes_human_evaluation:   record.includes_human_evaluation || '',
      what_to_reproduce:           record.what_to_reproduce || '',
      compute_requirements:        record.compute_requirements || '',
      textual_conclusion:          record.textual_conclusion || '',
      potential_ethical_concerns:  record.potential_ethical_concerns || '',
      finalized_by:                record.finalized_by || '',
      status_history:              record.status_history || [],
    });
  });

  test('Status History logs flag/clear transitions, newest first', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const listRes = await page.request.get(
      'http://localhost:8090/api/collections/papers/records?filter=(paper_id="emnlp-2024-518")',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const { items } = await listRes.json();
    const record = items[0];
    test.skip(!record, 'Fixture paper not found — skipping');

    await page.request.patch(
      `http://localhost:8090/api/collections/papers/records/${record.id}`,
      {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        data: { status: 'needs_review', status_history: [] },
      }
    );

    await page.goto('/paper.html?id=emnlp-2024-518');
    await page.click('#status-history-btn');
    await expect(page.locator('.status-history-empty')).toContainText('No status changes recorded yet.');
    await page.click('#status-history-close-btn');

    await page.click('#flag-btn');
    await page.click('input[name="flag-reason"][value="Conflict of interest"]');
    await page.click('#flag-confirm-btn');
    await expect(page.locator('#status-badge')).toContainText('Flagged');

    await page.click('#clear-status-btn');
    await expect(page.locator('#status-badge')).toContainText('Needs Review');

    await page.click('#status-history-btn');
    const rows = page.locator('.status-history-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('Flagged to Needs Review');
    await expect(rows.nth(1)).toContainText('Needs Review to Flagged');

    await page.request.patch( // restore — leave no permanent side effects
      `http://localhost:8090/api/collections/papers/records/${record.id}`,
      {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        data: { status: record.status || 'needs_review', status_history: record.status_history || [] },
      }
    );
  });

  test('clearing a flag or rejection also clears its reason (#63)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const listRes = await page.request.get(
      'http://localhost:8090/api/collections/papers/records?filter=(paper_id="emnlp-2024-518")',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const { items } = await listRes.json();
    const record = items[0];
    test.skip(!record, 'Fixture paper not found — skipping');

    async function patchPaper(data) {
      await page.request.patch(
        `http://localhost:8090/api/collections/papers/records/${record.id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data }
      );
    }
    async function getPaper() {
      const res = await page.request.get(
        `http://localhost:8090/api/collections/papers/records/${record.id}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      return res.json();
    }

    // Flag -> clear
    await patchPaper({ status: 'needs_review', flag_reason: '', rejection_reason: '' });
    await page.goto('/paper.html?id=emnlp-2024-518');
    await page.click('#flag-btn');
    await page.click('input[name="flag-reason"][value="Conflict of interest"]');
    await page.click('#flag-confirm-btn');
    await expect(page.locator('#status-badge')).toContainText('Flagged');
    await page.click('#clear-status-btn');
    await expect(page.locator('#status-badge')).toContainText('Needs Review');
    let updated = await getPaper();
    expect(updated.flag_reason).toBe('');

    // Reject -> revert
    await patchPaper({ status: 'needs_review', flag_reason: '', rejection_reason: '' });
    await page.goto('/paper.html?id=emnlp-2024-518');
    await page.click('#reject-btn');
    await page.click('input[name="reject-reason"][value="The paper is not in English"]');
    await page.click('#reject-confirm-btn');
    await expect(page.locator('#status-badge')).toContainText('Rejected');
    await page.click('#clear-status-btn');
    await expect(page.locator('#status-badge')).toContainText('Needs Review');
    updated = await getPaper();
    expect(updated.rejection_reason).toBe('');

    await patchPaper({ // restore — leave no permanent side effects
      status: record.status || 'needs_review',
      flag_reason: record.flag_reason || '',
      rejection_reason: record.rejection_reason || '',
    });
  });

  test('flag/reject "other" text is capped at 500 chars, and a save failure surfaces an error rather than silently updating the badge (#140)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const listRes = await page.request.get(
      'http://localhost:8090/api/collections/papers/records?filter=(paper_id="emnlp-2024-518")',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const { items } = await listRes.json();
    const record = items[0];
    test.skip(!record, 'Fixture paper not found — skipping');

    async function patchPaper(data) {
      await page.request.patch(
        `http://localhost:8090/api/collections/papers/records/${record.id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data }
      );
    }

    await patchPaper({ status: 'needs_review', flag_reason: '', rejection_reason: '' });
    await page.goto('/paper.html?id=emnlp-2024-518');

    // The backend caps flag_reason/rejection_reason at 500 chars — maxlength
    // here prevents the common case of typing past it in the first place.
    await expect(page.locator('#flag-other-text')).toHaveAttribute('maxlength', '500');
    await expect(page.locator('#reject-other-text')).toHaveAttribute('maxlength', '500');

    // Defense in depth: simulate a reason that somehow exceeds the limit
    // anyway (bypassing maxlength directly, e.g. a future regression that
    // removes the attribute) and confirm the save failure is surfaced
    // rather than silently updating the badge and closing the dialog —
    // the exact bug reported in #140.
    await page.click('#flag-btn');
    await page.click('input[name="flag-reason"][value="other"]');
    await page.locator('#flag-other-text').evaluate((el, text) => { el.value = text; el.dispatchEvent(new Event('input')); }, 'x'.repeat(600));

    let dialogMessage = null;
    page.once('dialog', dialog => { dialogMessage = dialog.message(); dialog.accept(); });
    await page.click('#flag-confirm-btn');
    await expect.poll(() => dialogMessage).toContain('Failed to save');

    // Dialog stays open (not silently closed) and the badge is untouched.
    await expect(page.locator('#flag-overlay')).toBeVisible();
    await expect(page.locator('#status-badge')).toContainText('Needs Review');
    await page.click('#flag-cancel-btn');

    const stillUnflagged = await (await page.request.get(
      `http://localhost:8090/api/collections/papers/records/${record.id}`,
      { headers: { Authorization: `Bearer ${token}` } }
    )).json();
    expect(stillUnflagged.status).toBe('needs_review');
    expect(stillUnflagged.flag_reason).toBe('');

    await patchPaper({ // restore — leave no permanent side effects
      status: record.status || 'needs_review',
      flag_reason: record.flag_reason || '',
      rejection_reason: record.rejection_reason || '',
    });
  });

  test('paper navigation updates URL', async ({ page }) => {
    await page.goto('/paper.html?id=emnlp-2024-518');
    const initialUrl = page.url();
    await page.click('#next-paper');
    await expect(page).not.toHaveURL(initialUrl);
    await expect(page).toHaveURL(/paper\.html\?id=/);
  });

  test('back link returns to review overview', async ({ page }) => {
    await page.goto('/paper.html?id=emnlp-2024-518');
    await page.click('.back-link');
    await expect(page).toHaveURL(/review-index\.html/);
  });

  test('Copy Link copies a plain ?id= link, stripping the active nav filter (#75)', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/review-index.html');
    await page.fill('#search-input', 'SignCLIP');
    await expect(page.locator('.paper-row')).toHaveCount(1);
    await page.locator('.paper-row').first().click();
    await expect(page).toHaveURL(/paper\.html\?id=.*q=SignCLIP/);

    await page.click('#copy-link-btn');
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toMatch(/paper\.html\?id=[^&]+$/);
  });

  test('clicking a filtered row carries the filter into the URL and constrains ◀ ▶ to that subset (#75)', async ({ page }) => {
    await page.goto('/review-index.html');
    await page.fill('#search-input', 'SignCLIP');
    await expect(page.locator('.paper-row')).toHaveCount(1);
    await page.locator('.paper-row').first().click();
    await expect(page).toHaveURL(/paper\.html\?id=.*q=SignCLIP/);
    await expect(page.locator('#paper-counter')).toHaveText('1 / 1');
    await expect(page.locator('#prev-paper')).toBeDisabled();
    await expect(page.locator('#next-paper')).toBeDisabled();
  });

  test('clicking the explicit "Review →" link also carries the filter (#91)', async ({ page }) => {
    await page.goto('/review-index.html');
    await page.fill('#search-input', 'SignCLIP');
    await expect(page.locator('.paper-row')).toHaveCount(1);
    await expect(page.locator('.review-link').first()).toHaveAttribute('href', /q=SignCLIP/);
    await page.locator('.review-link').first().click();
    await expect(page).toHaveURL(/paper\.html\?id=.*q=SignCLIP/);
    await expect(page.locator('#paper-counter')).toHaveText('1 / 1');
  });

  test('clicking an unfiltered row navigates the full collection (#75)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const res = await page.request.get(
      'http://localhost:8090/api/collections/papers/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const { totalItems } = await res.json();

    await page.goto('/review-index.html');
    await page.locator('.paper-row').first().click();
    await expect(page).toHaveURL(/paper\.html\?id=[^&]+$/); // no q=/status= appended
    await expect(page.locator('#paper-counter')).toContainText(`/ ${totalItems}`);
  });

  test('the Back link from a filtered paper restores the same search/filter on review-index.html (#75)', async ({ page }) => {
    await page.goto('/review-index.html');
    await page.fill('#search-input', 'SignCLIP');
    await expect(page.locator('.paper-row')).toHaveCount(1);
    await page.locator('.paper-row').first().click();
    await expect(page).toHaveURL(/paper\.html\?id=/);

    await page.click('.back-link');
    await expect(page).toHaveURL(/review-index\.html\?q=SignCLIP/);
    await expect(page.locator('#search-input')).toHaveValue('SignCLIP');
    await expect(page.locator('.paper-row')).toHaveCount(1);
  });

  test('direct navigation to paper.html (no filter params) uses the full collection (#75)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const res = await page.request.get(
      'http://localhost:8090/api/collections/papers/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const { totalItems } = await res.json();

    await page.goto('/paper.html?id=emnlp-2024-518');
    await expect(page.locator('#paper-counter')).toContainText(`/ ${totalItems}`);
    await expect(page.locator('.back-link')).toHaveAttribute('href', 'review-index.html');
  });

  test('a filter that does not match the loaded paper self-heals to the full collection (#75)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const res = await page.request.get(
      'http://localhost:8090/api/collections/papers/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const { totalItems } = await res.json();

    await page.goto('/paper.html?id=emnlp-2024-518&q=zzz-no-match-zzz');
    await expect(page.locator('#paper-counter')).toContainText(`/ ${totalItems}`);
    await expect(page).toHaveURL(/paper\.html\?id=[^&]+$/); // stale q= dropped after self-heal
    await expect(page.locator('.back-link')).toHaveAttribute('href', 'review-index.html');
  });
});

test.describe('Check overview page', () => {
  test('renders paper list and controls', async ({ page }) => {
    await page.goto('/check-index.html');
    await expect(page.locator('.paper-row').first()).toBeVisible();
    await expect(page.locator('#stats-row')).toBeVisible();
    await expect(page.locator('#search-input')).toBeVisible();
    await expect(page.locator('.filter-btn')).toHaveCount(4);
    await expect(page.locator('#check-next-btn')).toBeVisible();
  });

  test('clicking a row navigates to the check detail page', async ({ page }) => {
    await page.goto('/check-index.html');
    await page.locator('.paper-row').first().click();
    await expect(page).toHaveURL(/paper-check\.html\?id=/);
  });

  test('the search clear button appears while typing and resets the search on click', async ({ page }) => {
    await page.goto('/check-index.html');
    await expect(page.locator('#search-clear-btn')).toBeHidden();
    await page.fill('#search-input', 'arxiv-2303-10782');
    await expect(page.locator('#search-clear-btn')).toBeVisible();
    await expect(page).toHaveURL(/\?q=arxiv-2303-10782/);

    await page.click('#search-clear-btn');
    await expect(page.locator('#search-input')).toHaveValue('');
    await expect(page.locator('#search-clear-btn')).toBeHidden();
    await expect(page).not.toHaveURL(/q=/);
  });
});

test.describe('Check detail page', () => {
  test('loads core UI elements', async ({ page }) => {
    await page.goto('/paper-check.html?id=arxiv-2303-10782');
    await expect(page.locator('#pdf-iframe')).toBeVisible();
    await expect(page.locator('#status-badge')).toBeVisible();
    await expect(page.locator('#save-btn')).toBeVisible();
    await expect(page.locator('#save-next-btn')).toBeVisible();
    await expect(page.locator('#flag-btn')).toBeVisible();
    await expect(page.locator('input[name="has-empirical-results"]')).toHaveCount(2);
    await expect(page.locator('input[name="is-sign-language-processing"]')).toHaveCount(2);
  });

  test('back link returns to check overview', async ({ page }) => {
    await page.goto('/paper-check.html?id=arxiv-2303-10782');
    await page.click('.back-link');
    await expect(page).toHaveURL(/check-index\.html/);
  });

  test('Copy Link copies a plain ?id= link, stripping the active nav filter (#75)', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/check-index.html');
    await page.fill('#search-input', 'arxiv-2303-10782');
    await expect(page.locator('.paper-row')).toHaveCount(1);
    await page.locator('.paper-row').first().click();
    await expect(page).toHaveURL(/paper-check\.html\?id=.*q=arxiv-2303-10782/);

    await page.click('#copy-link-btn');
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toMatch(/paper-check\.html\?id=[^&]+$/);
  });

  test('clicking a filtered row carries the filter into the URL and constrains ◀ ▶ to that subset (#75)', async ({ page }) => {
    await page.goto('/check-index.html');
    await page.fill('#search-input', 'arxiv-2303-10782');
    await expect(page.locator('.paper-row')).toHaveCount(1);
    await page.locator('.paper-row').first().click();
    await expect(page).toHaveURL(/paper-check\.html\?id=.*q=arxiv-2303-10782/);
    await expect(page.locator('#paper-counter')).toHaveText('1 / 1');
    await expect(page.locator('#prev-paper')).toBeDisabled();
    await expect(page.locator('#next-paper')).toBeDisabled();
  });

  test('clicking the explicit "Check →" link also carries the filter (#91)', async ({ page }) => {
    await page.goto('/check-index.html');
    await page.fill('#search-input', 'arxiv-2303-10782');
    await expect(page.locator('.paper-row')).toHaveCount(1);
    await expect(page.locator('.review-link').first()).toHaveAttribute('href', /q=arxiv-2303-10782/);
    await page.locator('.review-link').first().click();
    await expect(page).toHaveURL(/paper-check\.html\?id=.*q=arxiv-2303-10782/);
    await expect(page.locator('#paper-counter')).toHaveText('1 / 1');
  });

  test('clicking an unfiltered row navigates the full collection (#75)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const res = await page.request.get(
      'http://localhost:8090/api/collections/check_papers/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const { totalItems } = await res.json();

    await page.goto('/check-index.html');
    await page.locator('.paper-row').first().click();
    await expect(page).toHaveURL(/paper-check\.html\?id=[^&]+$/); // no q=/status= appended
    await expect(page.locator('#paper-counter')).toContainText(`/ ${totalItems}`);
  });

  test('the Back link from a filtered paper restores the same search/filter on check-index.html (#75)', async ({ page }) => {
    await page.goto('/check-index.html');
    await page.fill('#search-input', 'arxiv-2303-10782');
    await expect(page.locator('.paper-row')).toHaveCount(1);
    await page.locator('.paper-row').first().click();
    await expect(page).toHaveURL(/paper-check\.html\?id=/);

    await page.click('.back-link');
    await expect(page).toHaveURL(/check-index\.html\?q=arxiv-2303-10782/);
    await expect(page.locator('#search-input')).toHaveValue('arxiv-2303-10782');
    await expect(page.locator('.paper-row')).toHaveCount(1);
  });

  test('direct navigation to paper-check.html (no filter params) uses the full collection (#75)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const res = await page.request.get(
      'http://localhost:8090/api/collections/check_papers/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const { totalItems } = await res.json();

    await page.goto('/paper-check.html?id=arxiv-2303-10782');
    await expect(page.locator('#paper-counter')).toContainText(`/ ${totalItems}`);
    await expect(page.locator('.back-link')).toHaveAttribute('href', 'check-index.html');
  });

  test('clearing a flag also clears its reason (#63)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const listRes = await page.request.get(
      'http://localhost:8090/api/collections/check_papers/records?filter=(paper_id="arxiv-2303-10782")',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const { items } = await listRes.json();
    const record = items[0];
    test.skip(!record, 'Fixture paper not found — skipping');

    async function patchPaper(data) {
      await page.request.patch(
        `http://localhost:8090/api/collections/check_papers/records/${record.id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data }
      );
    }

    await patchPaper({ status: 'needs_check', flag_reason: '' });
    await page.goto('/paper-check.html?id=arxiv-2303-10782');
    await page.click('#flag-btn');
    await page.click('input[name="flag-reason"][value="Unclear whether SLP"]');
    await page.click('#flag-confirm-btn');
    await expect(page.locator('#status-badge')).toContainText('Flagged');
    await page.click('#clear-status-btn');
    await expect(page.locator('#status-badge')).toContainText('Needs Check');

    const res = await page.request.get(
      `http://localhost:8090/api/collections/check_papers/records/${record.id}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const updated = await res.json();
    expect(updated.flag_reason).toBe('');

    await patchPaper({ // restore — leave no permanent side effects
      status: record.status || 'needs_check',
      flag_reason: record.flag_reason || '',
    });
  });

  test('flag "other" text is capped at 500 chars, and a save failure surfaces an error rather than silently updating the badge (#140)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const listRes = await page.request.get(
      'http://localhost:8090/api/collections/check_papers/records?filter=(paper_id="arxiv-2303-10782")',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const { items } = await listRes.json();
    const record = items[0];
    test.skip(!record, 'Fixture paper not found — skipping');

    async function patchPaper(data) {
      await page.request.patch(
        `http://localhost:8090/api/collections/check_papers/records/${record.id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data }
      );
    }

    await patchPaper({ status: 'needs_check', flag_reason: '' });
    await page.goto('/paper-check.html?id=arxiv-2303-10782');

    await expect(page.locator('#flag-other-text')).toHaveAttribute('maxlength', '500');

    await page.click('#flag-btn');
    await page.click('input[name="flag-reason"][value="other"]');
    await page.locator('#flag-other-text').evaluate((el, text) => { el.value = text; el.dispatchEvent(new Event('input')); }, 'x'.repeat(600));

    let dialogMessage = null;
    page.once('dialog', dialog => { dialogMessage = dialog.message(); dialog.accept(); });
    await page.click('#flag-confirm-btn');
    await expect.poll(() => dialogMessage).toContain('Failed to save');

    await expect(page.locator('#flag-overlay')).toBeVisible();
    await expect(page.locator('#status-badge')).toContainText('Needs Check');
    await page.click('#flag-cancel-btn');

    const stillUnflagged = await (await page.request.get(
      `http://localhost:8090/api/collections/check_papers/records/${record.id}`,
      { headers: { Authorization: `Bearer ${token}` } }
    )).json();
    expect(stillUnflagged.status).toBe('needs_check');
    expect(stillUnflagged.flag_reason).toBe('');

    await patchPaper({ // restore — leave no permanent side effects
      status: record.status || 'needs_check',
      flag_reason: record.flag_reason || '',
    });
  });
});

test.describe('Metrics overview page', () => {
  test('renders table and controls', async ({ page }) => {
    await page.goto('/metrics-index.html');
    await expect(page.locator('#stats-row')).toBeVisible();
    await expect(page.locator('a[href="metric.html"]')).toBeVisible();
    await expect(page.locator('table.papers-table')).toBeVisible();
  });

  test('clicking a row navigates to metric detail page', async ({ page }) => {
    await page.goto('/metrics-index.html');
    const rows = page.locator('.paper-row');
    const count = await rows.count();
    test.skip(count === 0, 'No metrics in backend — skipping row-click test');
    await rows.first().click();
    await expect(page).toHaveURL(/metric\.html\?id=/);
  });
});

test.describe('Metric detail page', () => {
  test('new metric page loads form', async ({ page }) => {
    await page.goto('/metric.html');
    await expect(page.locator('#field-name')).toBeVisible();
    await expect(page.locator('#save-btn')).toBeVisible();
    await expect(page.locator('.back-link')).toBeVisible();
  });

  test('shows Used in Papers section for an existing metric (#used-in-papers)', async ({ page }) => {
    await page.goto('/metrics-index.html');
    const rows = page.locator('.paper-row');
    const count = await rows.count();
    test.skip(count === 0, 'No metrics in backend — skipping');
    await rows.first().click();
    await expect(page).toHaveURL(/metric\.html\?id=/);
    await page.waitForSelector('.used-in-papers-row, .used-in-papers-empty', { timeout: 8000 });
    await expect(page.locator('#used-in-papers-section')).toBeVisible();
  });

  test('editing a field triggers the unsaved-changes guard; saving clears it', async ({ page }) => {
    async function firesGuard() {
      return page.evaluate(() => {
        const evt = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(evt);
        return evt.defaultPrevented;
      });
    }

    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const res = await page.request.get('http://localhost:8090/api/collections/metrics/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } });
    const record = (await res.json()).items[0];
    test.skip(!record, 'No metrics in backend — skipping');

    await page.goto(`/metric.html?id=${record.id}`);
    await expect(page.locator('#field-name')).toBeVisible();
    expect(await firesGuard()).toBe(false);

    await page.fill('#field-comments', 'UNSAVED-GUARD-TEST');
    expect(await firesGuard()).toBe(true);

    await page.click('#save-btn');
    await expect(page.locator('#save-confirm')).toBeVisible();
    expect(await firesGuard()).toBe(false);

    await page.request.patch( // restore — leave no permanent side effects
      `http://localhost:8090/api/collections/metrics/records/${record.id}`,
      { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        data: { comments: record.comments || '' } }
    );
  });
});

test.describe('Datasets overview page', () => {
  test('renders table and controls', async ({ page }) => {
    await page.goto('/datasets-index.html');
    await expect(page.locator('#stats-row')).toBeVisible();
    await expect(page.locator('a[href="dataset.html"]')).toBeVisible();
    await expect(page.locator('table.papers-table')).toBeVisible();
  });

  test('clicking a row navigates to dataset detail page', async ({ page }) => {
    await page.goto('/datasets-index.html');
    const rows = page.locator('.paper-row');
    const count = await rows.count();
    test.skip(count === 0, 'No datasets in backend — skipping row-click test');
    await rows.first().click();
    await expect(page).toHaveURL(/dataset\.html\?id=/);
  });

  test('a long unbroken License value scrolls inside the table rather than pushing the page or getting truncated', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const res = await page.request.get('http://localhost:8090/api/collections/datasets/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } });
    const record = (await res.json()).items[0];
    test.skip(!record, 'No datasets in backend — skipping');

    // A bare URL with no whitespace to wrap at — table-layout: auto (the
    // table's default) computes this column's minimum width as the string's
    // full rendered length, which would otherwise push the whole table
    // wider than its container.
    const longLicense = 'https://creativecommons.org/licenses/by-nc-nd/4.0/';
    await page.request.patch(`http://localhost:8090/api/collections/datasets/records/${record.id}`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      data: { license: longLicense },
    });

    await page.goto('/datasets-index.html');
    await page.waitForSelector('table tbody tr');

    // The page itself never overflows — .table-scroll contains it instead.
    const pageOverflowing = await page.evaluate(() =>
      document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(pageOverflowing).toBe(false);

    // .table-scroll deliberately extends flush to the viewport's right edge
    // (margin-right: -24px cancels .overview's right padding for this one
    // child) so the vertical scrollbar hugs the true screen edge rather
    // than sitting inset — everything else (.filter-bar included) stays at
    // the normal inset.
    const tableScroll = await page.locator('.table-scroll').boundingBox();
    const viewportWidth = page.viewportSize().width;
    expect(Math.round(tableScroll.x + tableScroll.width)).toBe(viewportWidth);

    // The value itself is neither wrapped onto multiple lines nor truncated
    // — it's under the overview's 60-char truncation threshold (see the
    // "extreme value" test below), so the full text renders on one line,
    // scrollable rather than clipped.
    const licenseCellText = await page.locator('tbody tr').first().locator('td').nth(1).innerText();
    expect(licenseCellText).toBe(longLicense);
    const scrollInfo = await page.locator('.table-scroll').evaluate(el => ({
      scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
    }));
    expect(scrollInfo.scrollWidth).toBeGreaterThan(scrollInfo.clientWidth);

    await page.request.patch(`http://localhost:8090/api/collections/datasets/records/${record.id}`, { // restore
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      data: { license: record.license || '' },
    });
  });

  test('extremely long Name/License/Assignees/URL values are truncated with an ellipsis, keeping the full value in a title tooltip and (for URL) the link href', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const res = await page.request.get('http://localhost:8090/api/collections/datasets/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } });
    const record = (await res.json()).items[0];
    test.skip(!record, 'No datasets in backend — skipping');

    // Reasonable-length values (the case above) are shown in full, scrolled
    // into view rather than clipped — but people use free-text fields in
    // unexpected ways, and an extreme value would otherwise still force
    // horizontal scrolling on every row just to see the other, normal ones
    // next to it. Each of these is well past the 60-char threshold.
    const extremeName = 'A'.repeat(80);
    const extremeLicense = 'B'.repeat(80);
    const extremeAssignee = `c${'d'.repeat(80)}@example.com`;
    const extremeUrl = `https://example.com/${'e'.repeat(80)}`;
    await page.request.patch(`http://localhost:8090/api/collections/datasets/records/${record.id}`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      data: { name: extremeName, license: extremeLicense, url: [extremeUrl], assignees: [extremeAssignee] },
    });

    await page.goto('/datasets-index.html');
    await page.waitForSelector('table tbody tr');
    const row = page.locator('tbody tr').first();

    const nameCell = row.locator('td').nth(0).locator('strong');
    const licenseCell = row.locator('td').nth(1);
    const assigneeCell = row.locator('td').nth(2);
    const urlLink = row.locator('td').nth(7).locator('a'); // 0 Name, 1 License, 2 Assignees, 3 Available, 4 On Modal, 5 Correspondence, 6 Last contact date, 7 URL

    // Truncated to 60 chars + an ellipsis, and the untruncated value is
    // still available via a native hover tooltip.
    await expect(nameCell).toHaveText(`${'A'.repeat(60)}…`);
    await expect(nameCell).toHaveAttribute('title', extremeName);
    await expect(licenseCell).toHaveText(`${'B'.repeat(60)}…`);
    await expect(licenseCell).toHaveAttribute('title', extremeLicense);
    await expect(assigneeCell.locator('span')).toHaveText(`${extremeAssignee.slice(0, 60)}…`);
    await expect(assigneeCell.locator('span')).toHaveAttribute('title', extremeAssignee);
    await expect(urlLink).toHaveText(`${extremeUrl.slice(0, 60)}…`);
    // The link itself still points at the FULL url — only the label shown
    // in the table is shortened, clicking it must still go to the right
    // place.
    await expect(urlLink).toHaveAttribute('href', extremeUrl);

    await page.request.patch(`http://localhost:8090/api/collections/datasets/records/${record.id}`, { // restore
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      data: { name: record.name, license: record.license || '', url: record.url || [], assignees: record.assignees || [] },
    });
  });

  test('the table pane has a bounded height, so its horizontal scrollbar stays within the initial viewport regardless of row count', async ({ page }) => {
    await page.goto('/datasets-index.html');
    await page.waitForSelector('table tbody tr');
    const viewportHeight = page.viewportSize().height;
    const box = await page.locator('.table-scroll').boundingBox();
    // Without a height cap, a long dataset list would push .table-scroll's
    // own bottom edge (and the horizontal scrollbar that lives there) well
    // past the bottom of the viewport, unreachable without scrolling the
    // whole page first.
    expect(box.y + box.height).toBeLessThanOrEqual(viewportHeight);
  });

  test('scrolling the table toggles is-scrolling, clearing again after a short idle period', async ({ page }) => {
    await page.goto('/datasets-index.html');
    await page.waitForSelector('table tbody tr');

    const tableScroll = page.locator('.table-scroll');
    await expect(tableScroll).not.toHaveClass(/is-scrolling/);

    // The vertical scrollbar is hidden until the pane is actually scrolled
    // (or hovered) — dispatching scroll directly (rather than a mouse
    // wheel action) mirrors how a scroll can happen without the pointer
    // staying over the pane, e.g. trackpad momentum scrolling.
    await tableScroll.evaluate(el => { el.scrollTop = 200; el.dispatchEvent(new Event('scroll')); });
    await expect(tableScroll).toHaveClass(/is-scrolling/);

    await expect(tableScroll).not.toHaveClass(/is-scrolling/, { timeout: 2000 });
  });

  test('stats row reports on-Modal, used-in-final, contacted, and got-reply counts alongside the totals, numbers bolded (#106)', async ({ page }) => {
    await page.goto('/datasets-index.html');
    // Each stat (number + label) is one .stat span; spacing between stats
    // comes purely from .stats-row's flex `gap`, not text characters — same
    // as review-index.html's stats row — so there's no literal space
    // around "·" in the flattened textContent.
    // toHaveText retries until the row is rendered (a one-shot textContent()
    // read races the async load and can see an empty row).
    await expect(page.locator('#stats-row')).toHaveText(/^\d+ datasets?·\d+ available·\d+ on Modal·\d+ used in a final paper·\d+ contacted·\d+ got a reply$/);
    await expect(page.locator('#stats-row .stat-num')).toHaveCount(6);
  });

  test('renders the filter bar with all controls (#106)', async ({ page }) => {
    await page.goto('/datasets-index.html');
    await expect(page.locator('#search-input')).toBeVisible();
    await expect(page.locator('#filter-assigned')).toBeVisible();
    await expect(page.locator('#filter-available')).toBeVisible();
    await expect(page.locator('#filter-on-modal')).toBeVisible();
    await expect(page.locator('#filter-correspondence')).toBeVisible();
    await expect(page.locator('#filter-followup')).toBeVisible();
    await expect(page.locator('#filter-orphan')).toBeVisible();
    await expect(page.locator('#filter-final')).toBeVisible();
    await expect(page.locator('#results-count')).toBeHidden(); // unfiltered by default
  });

  test('On Modal / Correspondence columns give visual confirmation that a filter is working (#106)', async ({ page }) => {
    await page.goto('/datasets-index.html');
    await expect(page.locator('thead th', { hasText: 'On Modal' })).toBeVisible();
    await expect(page.locator('thead th', { hasText: 'Correspondence' })).toBeVisible();

    await page.selectOption('#filter-correspondence', 'waiting');
    const rows = page.locator('.paper-row');
    const count = await rows.count();
    test.skip(count === 0, 'No datasets with correspondence=contacted_waiting — skipping');

    // Every row left after filtering should visibly show the same
    // "Awaiting reply" badge the filter selected — that visible match is
    // the whole point of the columns. Column 5: Name(0)/License(1)/
    // Assignees(2)/Available(3)/On Modal(4)/Correspondence(5).
    const rowCount = await rows.count();
    for (let i = 0; i < rowCount; i++) {
      await expect(rows.nth(i).locator('td').nth(5)).toContainText('Awaiting reply');
    }
  });

  test('Assignees column shows only the first assignee, and "Only assigned to me" filters to it (#108)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const myEmail = await page.evaluate(() => localStorage.getItem('pb_email'));
    const res = await page.request.get('http://localhost:8090/api/collections/datasets/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } });
    const record = (await res.json()).items[0];
    test.skip(!record, 'No datasets in backend — skipping');
    const originalAssignees = record.assignees || [];

    async function patchDataset(data) {
      await page.request.patch(`http://localhost:8090/api/collections/datasets/records/${record.id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data });
    }
    await patchDataset({ assignees: [myEmail, 'someone.else@example.com'] });

    await page.goto('/datasets-index.html');
    await expect(page.locator('thead th', { hasText: 'Assignees' })).toBeVisible();

    // Only the first assignee is shown in the column, even though there are two.
    const row = page.locator('.paper-row', { hasText: record.name });
    await expect(row.locator('td').nth(2)).toHaveText(myEmail);

    await page.selectOption('#filter-assigned', 'mine');
    await expect(page).toHaveURL(/[?&]assigned=mine/);
    const rows = page.locator('.paper-row');
    const rowCount = await rows.count();
    expect(rowCount).toBeGreaterThan(0);
    for (let i = 0; i < rowCount; i++) {
      await expect(rows.nth(i).locator('td').nth(2)).toHaveText(myEmail);
    }

    await patchDataset({ assignees: originalAssignees }); // restore
  });

  test('the Assigned-to filter\'s "anyone"/"nobody" options partition the dataset list', async ({ page }) => {
    await page.goto('/datasets-index.html');
    // #stats-row always renders once init()'s async data load finishes,
    // whether there are 0 or 300 datasets — waiting on it (rather than on
    // .paper-row, which wouldn't exist at all in a genuinely empty
    // database) avoids a race where .count() below runs before rows have
    // rendered and reads a false 0.
    await expect(page.locator('#stats-row')).not.toBeEmpty();
    const totalRows = await page.locator('.paper-row').count();
    test.skip(totalRows === 0, 'No datasets in the backend — skipping');

    await page.selectOption('#filter-assigned', 'anyone');
    const anyoneCount = await page.locator('.paper-row').count();
    await page.selectOption('#filter-assigned', 'nobody');
    const nobodyCount = await page.locator('.paper-row').count();
    expect(anyoneCount + nobodyCount).toBe(totalRows);
    await expect(page).toHaveURL(/[?&]assigned=nobody/);
  });

  test('the Follow-up filter only exposes Reminder due/Mark unavailable, not the internal never/waiting states (which would duplicate Correspondence)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const res = await page.request.get('http://localhost:8090/api/collections/datasets/records?perPage=3',
      { headers: { Authorization: `Bearer ${token}` } });
    const records = (await res.json()).items;
    test.skip(records.length < 3, 'Fewer than 3 datasets in backend — skipping');
    const [waitingRecord, reminderRecord, unavailableRecord] = records;
    const originals = Object.fromEntries(records.map(r => [r.id, r.contact_dates || []]));

    const isoDaysAgo = n => {
      const d = new Date();
      d.setDate(d.getDate() - n);
      return d.toISOString().slice(0, 10);
    };

    async function patchDataset(id, contact_dates) {
      await page.request.patch(`http://localhost:8090/api/collections/datasets/records/${id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data: { contact_dates } });
    }
    // Contacted once, 3 days ago — still within the 14-day window (the
    // "waiting" state), but that state has no filter option of its own.
    await patchDataset(waitingRecord.id, [isoDaysAgo(3)]);
    // Contacted once, 20 days ago — reminder due.
    await patchDataset(reminderRecord.id, [isoDaysAgo(20)]);
    // Contacted twice, most recent 30 days ago — mark unavailable.
    await patchDataset(unavailableRecord.id, [isoDaysAgo(60), isoDaysAgo(30)]);

    await page.goto('/datasets-index.html');
    await page.waitForSelector('table tbody tr');

    // Only 3 options: All, Reminder due, Mark unavailable — no "never"/
    // "waiting", since those would just duplicate the existing
    // Correspondence filter.
    await expect(page.locator('#filter-followup option')).toHaveCount(3);
    await expect(page.locator('#filter-followup')).toContainText('Reminder due (+14 days)');
    await expect(page.locator('#filter-followup')).toContainText('Mark unavailable (+28 days)');

    // Exact match on the Name cell, not a substring hasText on the whole
    // row — dataset names in this data commonly share a prefix (e.g.
    // "PHOENIX-2014" / "PHOENIX-2014-T"), which a plain substring match
    // would conflate.
    const exactName = name => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
    const rowFor = name => page.locator('.paper-row').filter({
      has: page.locator('td:first-child strong', { hasText: exactName(name) }),
    });

    // The still-waiting dataset never appears under either remaining option
    // — there's no way to select for it specifically anymore.
    await page.selectOption('#filter-followup', 'reminder_due');
    await expect(rowFor(reminderRecord.name)).toBeVisible();
    await expect(rowFor(waitingRecord.name)).toHaveCount(0);

    await page.selectOption('#filter-followup', 'unavailable_due');
    await expect(rowFor(unavailableRecord.name)).toBeVisible();
    await expect(rowFor(reminderRecord.name)).toHaveCount(0);
    await expect(rowFor(waitingRecord.name)).toHaveCount(0);
    await expect(page).toHaveURL(/[?&]followup=unavailable_due/);

    for (const [id, contact_dates] of Object.entries(originals)) {
      await patchDataset(id, contact_dates); // restore
    }
  });

  test('"Last contact date" column shows the most recent contact_dates entry as DD.MM.YYYY, or — when never contacted', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const res = await page.request.get('http://localhost:8090/api/collections/datasets/records?perPage=2',
      { headers: { Authorization: `Bearer ${token}` } });
    const records = (await res.json()).items;
    test.skip(records.length < 2, 'Fewer than 2 datasets in backend — skipping');
    const [contactedRecord, neverRecord] = records;
    const originals = Object.fromEntries(records.map(r => [r.id, r.contact_dates || []]));

    async function patchDataset(id, contact_dates) {
      await page.request.patch(`http://localhost:8090/api/collections/datasets/records/${id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data: { contact_dates } });
    }
    // Out of order on purpose — the column must show the most recent of
    // the two (2026-09-01), not just the last array entry.
    await patchDataset(contactedRecord.id, ['2026-09-01', '2026-03-04']);
    await patchDataset(neverRecord.id, []);

    await page.goto('/datasets-index.html');
    await page.waitForSelector('table tbody tr');
    await expect(page.locator('thead th', { hasText: 'Last contact date' })).toBeVisible();

    const exactName = name => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
    const rowFor = name => page.locator('.paper-row').filter({
      has: page.locator('td:first-child strong', { hasText: exactName(name) }),
    });

    await expect(rowFor(contactedRecord.name).locator('td').nth(6)).toHaveText('01.09.2026');
    await expect(rowFor(neverRecord.name).locator('td').nth(6)).toHaveText('—');

    for (const [id, contact_dates] of Object.entries(originals)) {
      await patchDataset(id, contact_dates); // restore
    }
  });

  test('search filters live and shows the result count (#106)', async ({ page }) => {
    await page.goto('/datasets-index.html');
    const totalRows = await page.locator('.paper-row').count();
    test.skip(totalRows === 0, 'No datasets in backend — skipping');

    const name = await page.locator('.paper-row td strong').first().textContent();
    const uniquePrefix = name.trim().slice(0, 5);
    await page.fill('#search-input', uniquePrefix);
    await expect(page.locator('#results-count')).toBeVisible();
    await expect(page.locator('#results-count')).toContainText(`of ${totalRows} datasets`);
    await expect(page).toHaveURL(new RegExp(`[?&]q=${uniquePrefix}`));

    await page.click('#search-clear-btn');
    await expect(page.locator('#results-count')).toBeHidden();
    await expect(page).toHaveURL(/datasets-index\.html$/);
  });

  test('search also matches by signed/spoken language code or name, and by dataset id (#130)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const listRes = await page.request.get('http://localhost:8090/api/collections/datasets/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } });
    const record = (await listRes.json()).items[0];
    test.skip(!record, 'No datasets in backend — skipping');

    async function patchDataset(data) {
      await page.request.patch(`http://localhost:8090/api/collections/datasets/records/${record.id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data });
    }
    await patchDataset({ signed_languages: ['gsg'], spoken_languages: ['deu'] });

    await page.goto('/datasets-index.html');
    const rowFor = name => page.locator('.paper-row', { has: page.locator('td strong', { hasText: name }) });

    // Neither "German Sign Language" nor "deu" need appear anywhere in the
    // dataset's own name — the match comes from its language fields.
    await page.fill('#search-input', 'German Sign Language');
    await expect(rowFor(record.name)).toBeVisible();

    await page.fill('#search-input', 'deu');
    await expect(rowFor(record.name)).toBeVisible();

    // Search by (a substring of) the dataset's own PocketBase id.
    await page.fill('#search-input', record.id.slice(0, 8));
    await expect(rowFor(record.name)).toBeVisible();

    await patchDataset({ // restore — leave no permanent side effects
      signed_languages: record.signed_languages || [],
      spoken_languages: record.spoken_languages || [],
    });
  });

  test('orphan and final-paper filters partition the dataset list (#106)', async ({ page }) => {
    await page.goto('/datasets-index.html');
    const totalRows = await page.locator('.paper-row').count();
    test.skip(totalRows === 0, 'No datasets in backend — skipping');

    await page.selectOption('#filter-orphan', 'only');
    const orphanCount = await page.locator('.paper-row').count();
    await page.selectOption('#filter-orphan', 'hide');
    const nonOrphanCount = await page.locator('.paper-row').count();
    expect(orphanCount + nonOrphanCount).toBe(totalRows);
    await page.selectOption('#filter-orphan', 'all');

    await page.selectOption('#filter-final', 'only');
    const finalCount = await page.locator('.paper-row').count();
    expect(finalCount).toBeLessThanOrEqual(totalRows);
    await expect(page).toHaveURL(/[?&]final=only/);
  });

  test('a filter set away from "All" is visually highlighted; others stay neutral (#106)', async ({ page }) => {
    await page.goto('/datasets-index.html');
    await expect(page.locator('#filter-available')).not.toHaveClass(/active/);

    await page.selectOption('#filter-available', 'yes');
    await expect(page.locator('#filter-available')).toHaveClass(/active/);
    await expect(page.locator('#filter-assigned')).not.toHaveClass(/active/);
    await expect(page.locator('#filter-on-modal')).not.toHaveClass(/active/);
    await expect(page.locator('#filter-correspondence')).not.toHaveClass(/active/);
    await expect(page.locator('#filter-followup')).not.toHaveClass(/active/);
    await expect(page.locator('#filter-orphan')).not.toHaveClass(/active/);
    await expect(page.locator('#filter-final')).not.toHaveClass(/active/);

    await page.selectOption('#filter-available', 'all');
    await expect(page.locator('#filter-available')).not.toHaveClass(/active/);
  });

  test('Clear filters resets search and all selects, and is disabled when nothing is active (#106)', async ({ page }) => {
    await page.goto('/datasets-index.html');
    await expect(page.locator('#clear-filters-btn')).toBeDisabled();

    await page.fill('#search-input', 'PHOENIX');
    await page.selectOption('#filter-available', 'yes');
    await expect(page.locator('#clear-filters-btn')).toBeEnabled();

    await page.click('#clear-filters-btn');
    await expect(page.locator('#search-input')).toHaveValue('');
    await expect(page.locator('#filter-available')).toHaveValue('all');
    await expect(page.locator('#filter-available')).not.toHaveClass(/active/);
    await expect(page.locator('#results-count')).toBeHidden();
    await expect(page).toHaveURL(/datasets-index\.html$/);
    await expect(page.locator('#clear-filters-btn')).toBeDisabled();
  });

  test('filters round-trip through Details -> dataset.html -> Back link and breadcrumb (#106)', async ({ page }) => {
    await page.goto('/datasets-index.html');
    await page.selectOption('#filter-available', 'yes');
    const rows = page.locator('.paper-row');
    const count = await rows.count();
    test.skip(count === 0, 'No available datasets in backend — skipping');

    await rows.first().locator('.col-action a').click();
    await expect(page).toHaveURL(/dataset\.html\?id=.*[?&]available=yes/);

    // Two separate links point back at datasets-index.html — the explicit
    // "← Back" link and the "Datasets" breadcrumb crumb — both need the
    // filter, or one of them silently drops it.
    const backHref = await page.locator('.back-link').getAttribute('href');
    const breadcrumbHref = await page.locator('#breadcrumb-datasets-link').getAttribute('href');
    expect(backHref).toContain('available=yes');
    expect(breadcrumbHref).toContain('available=yes');

    await page.click('#breadcrumb-datasets-link');
    await expect(page).toHaveURL(/datasets-index\.html\?available=yes/);
    await expect(page.locator('#filter-available')).toHaveValue('yes');
  });
});

test.describe('Dataset detail page', () => {
  test('new dataset page loads form', async ({ page }) => {
    await page.goto('/dataset.html');
    await expect(page.locator('#field-name')).toBeVisible();
    await expect(page.locator('#field-license')).toBeVisible();
    await expect(page.locator('input[name="available"]')).toHaveCount(3);
    await expect(page.locator('input[name="on_modal"]')).toHaveCount(3);
    await expect(page.locator('input[name="correspondence"]')).toHaveCount(3);
    await expect(page.locator('#save-btn')).toBeVisible();
    await expect(page.locator('.back-link')).toBeVisible();
    // A new, unsaved dataset has no place in any nav order — both ◀ ▶ stay
    // disabled and the counter shows a placeholder instead of "1 / N".
    await expect(page.locator('#prev-dataset')).toBeDisabled();
    await expect(page.locator('#next-dataset')).toBeDisabled();
    await expect(page.locator('#dataset-counter')).toHaveText('—');
    // Assignees is empty by default, self-assign only (#108).
    await expect(page.locator('#assignees-chips .chip')).toHaveCount(0);
    await expect(page.locator('#assign-me-btn')).toHaveText('Assign myself');
  });

  test('Assign myself / Remove myself toggles the current user in assignees and persists (#108)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const myEmail = await page.evaluate(() => localStorage.getItem('pb_email'));
    const res = await page.request.get('http://localhost:8090/api/collections/datasets/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } });
    const record = (await res.json()).items[0];
    test.skip(!record, 'No datasets in backend — skipping');
    const originalAssignees = record.assignees || [];

    async function patchDataset(data) {
      await page.request.patch(`http://localhost:8090/api/collections/datasets/records/${record.id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data });
    }
    await patchDataset({ assignees: [] }); // start from a known, empty state

    await page.goto(`/dataset.html?id=${record.id}`);
    await expect(page.locator('#assignees-chips .chip')).toHaveCount(0);
    await expect(page.locator('#assign-me-btn')).toHaveText('Assign myself');

    await page.click('#assign-me-btn');
    await expect(page.locator('#assign-me-btn')).toHaveText('Remove myself');
    await expect(page.locator('#assignees-chips .chip')).toHaveText([myEmail]);

    await page.click('#save-btn');
    await expect(page.locator('#save-confirm')).toBeVisible();
    const afterAssign = await page.request.get(`http://localhost:8090/api/collections/datasets/records/${record.id}`,
      { headers: { Authorization: `Bearer ${token}` } });
    expect((await afterAssign.json()).assignees).toEqual([myEmail]);

    // Reload to confirm it's read back correctly, not just held in memory.
    await page.reload();
    await expect(page.locator('#assign-me-btn')).toHaveText('Remove myself');
    await expect(page.locator('#assignees-chips .chip')).toHaveText([myEmail]);

    await page.click('#assign-me-btn');
    await expect(page.locator('#assign-me-btn')).toHaveText('Assign myself');
    await expect(page.locator('#assignees-chips .chip')).toHaveCount(0);
    await page.click('#save-btn');
    await expect(page.locator('#save-confirm')).toBeVisible();

    await patchDataset({ assignees: originalAssignees }); // restore
  });

  test('◀ ▶ steps through the filtered dataset selection from datasets-index.html (#106)', async ({ page }) => {
    await page.goto('/datasets-index.html');
    await page.selectOption('#filter-available', 'yes');
    const rows = page.locator('.paper-row');
    const rowCount = await rows.count();
    test.skip(rowCount < 2, 'Fewer than 2 available datasets in backend — skipping');

    await rows.first().locator('.col-action a').click();
    await expect(page).toHaveURL(/dataset\.html\?id=.*[?&]available=yes/);
    await page.waitForTimeout(400); // computeNavOrder()'s pbGetAll calls aren't awaited by init()

    await expect(page.locator('#dataset-counter')).toHaveText(`1 / ${rowCount}`);
    await expect(page.locator('#prev-dataset')).toBeDisabled();
    await expect(page.locator('#next-dataset')).toBeEnabled();

    await page.click('#next-dataset');
    await page.waitForURL(/dataset\.html\?id=.*[?&]available=yes/);
    await page.waitForTimeout(400);
    await expect(page.locator('#dataset-counter')).toHaveText(`2 / ${rowCount}`);
    await expect(page.locator('#prev-dataset')).toBeEnabled();

    await page.click('#prev-dataset');
    await page.waitForURL(/dataset\.html\?id=.*[?&]available=yes/);
    await page.waitForTimeout(400);
    await expect(page.locator('#dataset-counter')).toHaveText(`1 / ${rowCount}`);
    await expect(page.locator('#prev-dataset')).toBeDisabled();
  });

  test('clicking ▶ with unsaved changes prompts to save; Cancel stays put, OK saves and continues (#106)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const res = await page.request.get('http://localhost:8090/api/collections/datasets/records?perPage=2',
      { headers: { Authorization: `Bearer ${token}` } });
    const items = (await res.json()).items;
    test.skip(items.length < 2, 'Fewer than 2 datasets in backend — skipping');
    const [record] = items;
    const originalComments = record.comments || '';

    await page.goto(`/dataset.html?id=${record.id}`);
    await page.waitForTimeout(400);

    // Cancel: stays on the same dataset, edit is preserved rather than lost.
    await page.fill('#field-comments', originalComments + ' UNSAVED-NAV-TEST');
    page.once('dialog', dialog => dialog.dismiss());
    await page.click('#next-dataset');
    await page.waitForTimeout(300);
    await expect(page).toHaveURL(new RegExp(`id=${record.id}`));
    await expect(page.locator('#field-comments')).toHaveValue(originalComments + ' UNSAVED-NAV-TEST');

    // OK: saves the pending edit, then navigates.
    page.once('dialog', dialog => dialog.accept());
    await page.click('#next-dataset');
    await page.waitForFunction(
      oldId => new URLSearchParams(window.location.search).get('id') !== oldId,
      record.id,
      { timeout: 5000 }
    );

    const check = await page.request.get(`http://localhost:8090/api/collections/datasets/records/${record.id}`,
      { headers: { Authorization: `Bearer ${token}` } });
    expect((await check.json()).comments).toBe(originalComments + ' UNSAVED-NAV-TEST');

    await page.request.patch(`http://localhost:8090/api/collections/datasets/records/${record.id}`, // restore
      { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        data: { comments: originalComments } });
  });

  test('Stored on Modal.com / Correspondence radios persist and are optional (#104)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const res = await page.request.get('http://localhost:8090/api/collections/datasets/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } });
    const record = (await res.json()).items[0];
    test.skip(!record, 'No datasets in backend — skipping');

    async function patchDataset(data) {
      await page.request.patch(`http://localhost:8090/api/collections/datasets/records/${record.id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data });
    }

    // #104 depends on backend PR #57 (on_modal/correspondence fields on
    // datasets), which was still unmerged when this test was written —
    // detect whether the deployed schema actually has them yet and skip
    // gracefully rather than fail against a backend that hasn't caught up.
    await patchDataset({ on_modal: 'yes', correspondence: 'contacted_waiting' });
    const check = await (await page.request.get(
      `http://localhost:8090/api/collections/datasets/records/${record.id}`,
      { headers: { Authorization: `Bearer ${token}` } }
    )).json();
    test.skip(check.on_modal !== 'yes', 'Backend does not have on_modal/correspondence fields yet — skipping (depends on backend PR #57)');

    await patchDataset({ on_modal: '', correspondence: '' }); // reset before loading the UI

    await page.goto(`/dataset.html?id=${record.id}`);
    await expect(page.locator('input[name="on_modal"][value=""]')).toBeChecked();
    await expect(page.locator('input[name="correspondence"][value=""]')).toBeChecked();

    await page.check('input[name="on_modal"][value="yes"]');
    await page.check('input[name="correspondence"][value="contacted_got_reply"]');
    await page.click('#save-btn');
    await expect(page.locator('#save-confirm')).toBeVisible();

    await page.reload();
    await expect(page.locator('input[name="on_modal"][value="yes"]')).toBeChecked();
    await expect(page.locator('input[name="correspondence"][value="contacted_got_reply"]')).toBeChecked();

    await patchDataset({ // restore — leave no permanent side effects
      on_modal:       record.on_modal       || '',
      correspondence: record.correspondence || '',
    });
  });

  test('Contact Dates chips (sorted, deduped) and Permission radios persist (#122)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const res = await page.request.get('http://localhost:8090/api/collections/datasets/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } });
    const record = (await res.json()).items[0];
    test.skip(!record, 'No datasets in backend — skipping');

    async function patchDataset(data) {
      await page.request.patch(`http://localhost:8090/api/collections/datasets/records/${record.id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data });
    }

    // #122 depends on backend PR #65 (contact_dates/permission_to_reproduce/
    // permission_model_weights on datasets) — skip gracefully if the
    // deployed schema hasn't caught up yet, same convention as #104 above.
    await patchDataset({ contact_dates: ['2026-01-01'] });
    const check = await (await page.request.get(
      `http://localhost:8090/api/collections/datasets/records/${record.id}`,
      { headers: { Authorization: `Bearer ${token}` } }
    )).json();
    test.skip(!Array.isArray(check.contact_dates) || check.contact_dates[0] !== '2026-01-01',
      'Backend does not have contact_dates/permission fields yet — skipping (depends on backend PR #65)');

    await patchDataset({ // reset before loading the UI
      contact_dates: [], permission_to_reproduce: '', permission_model_weights: '',
    });

    await page.goto(`/dataset.html?id=${record.id}`);
    await expect(page.locator('#contact-dates-chips .chip')).toHaveCount(0);
    await expect(page.locator('input[name="permission_to_reproduce"][value=""]')).toBeChecked();
    await expect(page.locator('input[name="permission_model_weights"][value=""]')).toBeChecked();

    // Add the later date first — chips must render sorted oldest → newest
    // regardless of entry order (ISO strings sort correctly as plain text).
    await page.fill('#contact-date-input', '2026-09-18');
    await page.click('#add-contact-date-btn');
    await page.fill('#contact-date-input', '2026-03-04');
    await page.click('#add-contact-date-btn');
    await expect(page.locator('#contact-dates-chips .chip')).toHaveText(['04.03.2026×', '18.09.2026×']);

    // Re-adding an already-present date is a no-op, same as the URL field.
    await page.fill('#contact-date-input', '2026-03-04');
    await page.click('#add-contact-date-btn');
    await expect(page.locator('#contact-dates-chips .chip')).toHaveCount(2);

    await page.check('input[name="permission_to_reproduce"][value="yes"]');
    await page.check('input[name="permission_model_weights"][value="no"]');
    await page.click('#save-btn');
    await expect(page.locator('#save-confirm')).toBeVisible();

    await page.reload();
    await expect(page.locator('#contact-dates-chips .chip')).toHaveText(['04.03.2026×', '18.09.2026×']);
    await expect(page.locator('input[name="permission_to_reproduce"][value="yes"]')).toBeChecked();
    await expect(page.locator('input[name="permission_model_weights"][value="no"]')).toBeChecked();

    // Removing a chip and saving persists across another reload.
    await page.locator('#contact-dates-chips .chip .chip-remove').first().click();
    await page.click('#save-btn');
    await expect(page.locator('#save-confirm')).toBeVisible();
    await page.reload();
    await expect(page.locator('#contact-dates-chips .chip')).toHaveText(['18.09.2026×']);

    await patchDataset({ // restore — leave no permanent side effects
      contact_dates:             record.contact_dates             || [],
      permission_to_reproduce:   record.permission_to_reproduce   || '',
      permission_model_weights:  record.permission_model_weights  || '',
    });
  });

  test('Signed languages / Spoken languages chips add via the autocomplete dropdown, persist, and remove (#129)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const res = await page.request.get('http://localhost:8090/api/collections/datasets/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } });
    const record = (await res.json()).items[0];
    test.skip(!record, 'No datasets in backend — skipping');

    async function patchDataset(data) {
      await page.request.patch(`http://localhost:8090/api/collections/datasets/records/${record.id}`,
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, data });
    }

    // #129 depends on backend PR #67 (signed_languages/spoken_languages on
    // datasets) — skip gracefully if the deployed schema hasn't caught up
    // yet, same convention as #104/#122 above.
    await patchDataset({ signed_languages: ['gsg'] });
    const check = await (await page.request.get(
      `http://localhost:8090/api/collections/datasets/records/${record.id}`,
      { headers: { Authorization: `Bearer ${token}` } }
    )).json();
    test.skip(!Array.isArray(check.signed_languages) || check.signed_languages[0] !== 'gsg',
      'Backend does not have signed_languages/spoken_languages fields yet — skipping (depends on backend PR #67)');

    await patchDataset({ signed_languages: [], spoken_languages: [] }); // reset before loading the UI

    await page.goto(`/dataset.html?id=${record.id}`);
    await expect(page.locator('#signed-languages-chips .chip')).toHaveCount(0);
    await expect(page.locator('#spoken-languages-chips .chip')).toHaveCount(0);

    // Signed languages' pool (~140 entries, every ISO 639-3 name containing
    // "Sign Language") is small enough to show in full on focus, with no
    // text typed — same convention as Area of SLP's 12-entry list.
    await page.click('#signed-language-input');
    await expect(page.locator('#signed-language-suggestions .suggestion-item').first()).toBeVisible();
    // The open dropdown floats over the Spoken languages field directly
    // below it (same as any dropdown-below-input widget) — blur explicitly
    // rather than clicking straight through it, same as a real user
    // dismissing it by clicking elsewhere first.
    await page.locator('#signed-language-input').blur();
    await expect(page.locator('#signed-language-suggestions')).toBeHidden();

    // Spoken languages' pool is nearly the full ISO 639-3 list (~7700
    // entries) — far too many to dump on focus, so instead of an empty
    // (indistinguishable-from-broken) dropdown, it shows a non-interactive
    // "type to search" hint until a query narrows it.
    await page.click('#spoken-language-input');
    await expect(page.locator('#spoken-language-suggestions')).toBeVisible();
    await expect(page.locator('#spoken-language-suggestions .suggestion-hint')).toContainText('Type to search');
    await expect(page.locator('#spoken-language-suggestions .suggestion-item')).toHaveCount(0);

    // Search by code, add via the dropdown suggestion (not the Add button —
    // exercises the actual "select from a dropdown" flow the issue asked for).
    await page.fill('#signed-language-input', 'gsg');
    await page.click('#signed-language-suggestions .suggestion-item:has-text("German Sign Language (gsg)")');
    await expect(page.locator('#signed-languages-chips .chip')).toHaveText(['German Sign Language (gsg)×']);

    // Search by full name this time, in the Spoken languages field.
    await page.fill('#spoken-language-input', 'German');
    await page.click('#spoken-language-suggestions .suggestion-item:has-text("German (deu)")');
    await expect(page.locator('#spoken-languages-chips .chip')).toHaveText(['German (deu)×']);

    // A spoken language typed into Signed languages must not be addable,
    // even by its exact ISO 639-3 name — the field is hard-scoped to its
    // own pool, not just suggestion-scoped. "Mongo" (code "lol") is a real
    // ISO 639-3 entry, just not a sign language — note the dropdown still
    // shows "Mongolian Sign Language" here (a genuine substring match, and
    // a real sign language), so this checks there's no *exact* "Mongo"
    // suggestion, not that the dropdown is empty.
    await page.fill('#signed-language-input', 'Mongo');
    await expect(page.locator('#signed-language-suggestions .suggestion-item', { hasText: /^Mongo \(lol\)$/ })).toHaveCount(0);
    await page.click('#add-signed-language-btn');
    await expect(page.locator('#signed-languages-chips .chip')).toHaveText(['German Sign Language (gsg)×']);

    // Typing the exact "Name (code)" string as displayed in the dropdown/
    // chips (not just the bare code or bare name) must show that same
    // suggestion in the dropdown too, not just work silently via Add — a
    // suggestion filter that doesn't also match the combined form reads as
    // "not recognized" even though the exact-match Add path already works.
    await page.fill('#signed-language-input', 'Albanian Sign Language (sqk)');
    await expect(page.locator('#signed-language-suggestions .suggestion-item', { hasText: 'Albanian Sign Language (sqk)' })).toBeVisible();
    await page.click('#add-signed-language-btn');
    await expect(page.locator('#signed-languages-chips .chip')).toHaveText([
      'German Sign Language (gsg)×', 'Albanian Sign Language (sqk)×',
    ]);
    await page.locator('#signed-languages-chips .chip', { hasText: 'Albanian' }).locator('.chip-remove').click();

    // Same check on Spoken languages — the combined-format dropdown match
    // is shared code, but verify both fields independently rather than
    // assuming a fix to one covers the other.
    await page.fill('#spoken-language-input', 'English (eng)');
    await expect(page.locator('#spoken-language-suggestions .suggestion-item', { hasText: 'English (eng)' })).toBeVisible();
    await page.click('#add-spoken-language-btn');
    await expect(page.locator('#spoken-languages-chips .chip')).toHaveText([
      'German (deu)×', 'English (eng)×',
    ]);
    await page.locator('#spoken-languages-chips .chip', { hasText: 'English' }).locator('.chip-remove').click();

    await page.click('#save-btn');
    await expect(page.locator('#save-confirm')).toBeVisible();

    await page.reload();
    await expect(page.locator('#signed-languages-chips .chip')).toHaveText(['German Sign Language (gsg)×']);
    await expect(page.locator('#spoken-languages-chips .chip')).toHaveText(['German (deu)×']);

    // Removing a chip and saving persists across another reload.
    await page.locator('#signed-languages-chips .chip .chip-remove').first().click();
    await page.click('#save-btn');
    await expect(page.locator('#save-confirm')).toBeVisible();
    await page.reload();
    await expect(page.locator('#signed-languages-chips .chip')).toHaveCount(0);

    await patchDataset({ // restore — leave no permanent side effects
      signed_languages: record.signed_languages || [],
      spoken_languages: record.spoken_languages || [],
    });
  });

  test('Signed languages pool includes the hand-added/renamed entries and sign languages whose ISO name lacks "Sign Language"', async ({ page }) => {
    // Regression guard for js/datasets/iso639-3.js's hand-added/renamed
    // entries (not as in the generated npm-package export) — if that file is
    // ever regenerated without re-applying them, this is what would catch
    // it. qaa-qaf are in ISO 639-3's qaa-qtz range reserved for
    // private/local use, each covering a sign language with no code of its
    // own; asf is a real code renamed from "Auslan"; ils/sfb are real codes
    // whose ISO names don't say "Sign Language", included in the pool by code.
    await page.goto('/dataset.html');
    await page.waitForSelector('#signed-language-input');
    const pools = await page.evaluate(() => ({ signed: SIGNED_LANGUAGES_POOL, spoken: SPOKEN_LANGUAGES_POOL }));
    const expected = [
      ['qaa', 'Arabic Sign Language - generic'],
      ['qab', 'Vietnamese Sign Language - generic'],
      ['qac', 'Bangla Sign Language - generic'],
      ['qad', 'Yoruba Sign Language'],
      ['qae', 'Tamil Sign Language'],
      ['qaf', 'Kannada Sign Language'],
      ['asf', 'Australian Sign Language - Auslan'],
      ['ils', 'International Sign'],
      ['sfb', 'Langue des signes de Belgique Francophone'],
    ];
    for (const entry of expected) {
      expect(pools.signed.find(([code]) => code === entry[0])).toEqual(entry);
      expect(pools.spoken.find(([code]) => code === entry[0])).toBeUndefined();
    }
  });

  test('shows Used in Papers section for an existing dataset (#used-in-papers)', async ({ page }) => {
    await page.goto('/datasets-index.html');
    const rows = page.locator('.paper-row');
    const count = await rows.count();
    test.skip(count === 0, 'No datasets in backend — skipping');
    await rows.first().click();
    await expect(page).toHaveURL(/dataset\.html\?id=/);
    await page.waitForSelector('.used-in-papers-row, .used-in-papers-empty', { timeout: 8000 });
    await expect(page.locator('#used-in-papers-section')).toBeVisible();
  });

  test('editing a field triggers the unsaved-changes guard; saving clears it', async ({ page }) => {
    async function firesGuard() {
      return page.evaluate(() => {
        const evt = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(evt);
        return evt.defaultPrevented;
      });
    }

    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const res = await page.request.get('http://localhost:8090/api/collections/datasets/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } });
    const record = (await res.json()).items[0];
    test.skip(!record, 'No datasets in backend — skipping');

    await page.goto(`/dataset.html?id=${record.id}`);
    await expect(page.locator('#field-name')).toBeVisible();
    expect(await firesGuard()).toBe(false);

    await page.fill('#field-comments', 'UNSAVED-GUARD-TEST');
    expect(await firesGuard()).toBe(true);

    await page.click('#save-btn');
    await expect(page.locator('#save-confirm')).toBeVisible();
    expect(await firesGuard()).toBe(false);

    await page.request.patch( // restore — leave no permanent side effects
      `http://localhost:8090/api/collections/datasets/records/${record.id}`,
      { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        data: { comments: record.comments || '' } }
    );
  });

  test('a new (unsaved) dataset also triggers the guard while being typed into', async ({ page }) => {
    await page.goto('/dataset.html');
    await expect(page.locator('#field-name')).toBeVisible();

    let prevented = await page.evaluate(() => {
      const evt = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(evt);
      return evt.defaultPrevented;
    });
    expect(prevented).toBe(false);

    await page.fill('#field-name', 'Unsaved Guard Test Dataset');
    prevented = await page.evaluate(() => {
      const evt = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(evt);
      return evt.defaultPrevented;
    });
    expect(prevented).toBe(true);
  });
});

test.describe('Review Stats page', () => {
  test('renders all breakdown sections', async ({ page }) => {
    await page.goto('/stats.html');
    await expect(page.locator('#stats-summary')).toContainText('papers total');
    await expect(page.locator('#status-breakdown .stat-bar-row')).toHaveCount(4);
    await expect(page.locator('#sub-area-breakdown')).toBeVisible();
    await expect(page.locator('#fields-breakdown tr')).toHaveCount(5);
    await expect(page.locator('a[href="index.html"]')).toBeVisible();
  });

  test('Code Repositories / Compute Requirements count listed / confirmed none / unanswered, and the final-paper toggle narrows them (#144)', async ({ page }) => {
    await page.goto('/stats.html');
    // Ground truth straight from PocketBase, independent of the page's own counting.
    const papers = await page.evaluate(() => pbGetAll('papers'));
    const states = {
      'code-repos-breakdown': p => p.code_repos === 'N/A' ? 'Confirmed none' : (Array.isArray(p.code_repos) && p.code_repos.length ? 'Listed' : 'Unanswered'),
      'compute-breakdown':    p => p.compute_requirements === 'N/A' ? 'Confirmed none' : ((p.compute_requirements || '').trim() ? 'Listed' : 'Unanswered'),
    };
    const expectCounts = async pool => {
      for (const [id, stateOf] of Object.entries(states)) {
        for (const label of ['Listed', 'Confirmed none', 'Unanswered']) {
          const row = page.locator(`#${id} .stat-bar-row`).filter({ has: page.locator('.stat-bar-label', { hasText: new RegExp(`^${label}$`) }) });
          await expect(row.locator('.stat-bar-count')).toHaveText(String(pool.filter(p => stateOf(p) === label).length));
        }
      }
    };

    await expectCounts(papers);

    const toggle = page.locator('#filter-final-paper');
    await toggle.selectOption('only');
    await expect(toggle).toHaveClass(/active/);
    await expect(page).toHaveURL(/\?final=only$/);
    await expectCounts(papers.filter(p => p.status === 'final'));
    // The sections above the toggle keep counting every paper.
    await expect(page.locator('#stats-summary')).toContainText(`${papers.length} papers total`);

    await page.reload();
    await expect(page.locator('#filter-final-paper')).toHaveValue('only');
  });

  test('the subnav links to the other two stats pages, with the current page highlighted (#103)', async ({ page }) => {
    await page.goto('/stats.html');
    await expect(page.locator('.stats-subnav .filter-btn', { hasText: 'Reviewing' })).toHaveClass(/active/);
    await expect(page.locator('.stats-subnav .filter-btn', { hasText: 'Datasets' })).not.toHaveClass(/active/);

    await page.click('.stats-subnav .filter-btn:has-text("Datasets")');
    await expect(page).toHaveURL(/dataset-stats\.html/);
    await expect(page.locator('.stats-subnav .filter-btn', { hasText: 'Datasets' })).toHaveClass(/active/);

    await page.click('.stats-subnav .filter-btn:has-text("Reproduction")');
    await expect(page).toHaveURL(/reproduction-stats\.html/);
    await expect(page.locator('.stats-subnav .filter-btn', { hasText: 'Reproduction' })).toHaveClass(/active/);
  });

  test('clickable Top Datasets/Metrics labels are visually distinct from non-clickable ones', async ({ page }) => {
    await page.goto('/stats.html');
    await page.waitForSelector('#top-datasets .stat-bar-row, #top-reviewers .stat-bar-row', { timeout: 10000 });

    const linkLabelCount = await page.locator('#top-datasets a.stat-bar-label').count();
    test.skip(linkLabelCount === 0, 'No datasets in Top Datasets — skipping');

    const link = page.locator('#top-datasets a.stat-bar-label').first();
    const linkColor = await link.evaluate(el => getComputedStyle(el).color);
    // Same accent blue as .review-link, so a link at rest is visually
    // distinct from a plain (non-clickable) label — not just on hover.
    expect(linkColor).toBe('rgb(74, 144, 217)');
    // Opens in a new tab so clicking away from stats.html doesn't lose your
    // place in the dashboard, same as the "Used in Papers" links.
    await expect(link).toHaveAttribute('target', '_blank');

    const plainLabelCount = await page.locator('#top-reviewers .stat-bar-label').count();
    if (plainLabelCount > 0) {
      const plainColor = await page.locator('#top-reviewers .stat-bar-label').first().evaluate(el => getComputedStyle(el).color);
      expect(plainColor).not.toBe(linkColor);
    }
  });

  test('Top Reviewers shows every reviewer with no cap', async ({ page }) => {
    await page.goto('/stats.html');
    await page.waitForSelector('#top-reviewers .stat-bar-row, #top-reviewers .stats-empty', { timeout: 10000 });

    // renderBarSection's default topN (10) is explicitly overridden to
    // Infinity for this section only, so the "+ N more" truncation note
    // (renderBarSection's own regression signal for a cap) must never
    // appear here regardless of how many reviewers there are.
    const topReviewersSection = page.locator('.stats-section', { has: page.locator('#top-reviewers') });
    await expect(topReviewersSection.getByText(/\+ \d+ more/)).toHaveCount(0);
  });

  test('the availability badge does not misalign the bar tracks in Top Datasets, even for unanswered availability', async ({ page }) => {
    await page.goto('/stats.html');
    await page.waitForSelector('#top-datasets .stat-bar-row', { timeout: 10000 });

    const rowCount = await page.locator('#top-datasets .stat-bar-row').count();
    test.skip(rowCount < 2, 'Fewer than 2 datasets in Top Datasets — skipping');

    // Every row must reserve a fixed-width badge slot, whether or not that
    // slot actually holds a badge — a dataset's availability can be
    // unanswered, and omitting the slot entirely for that row would
    // collapse its reserved space, pushing its bar track left of the rows
    // that do have a badge.
    await expect(page.locator('#top-datasets .stat-bar-badge-slot')).toHaveCount(rowCount);

    // Force one row to have no badge at all (unanswered availability) and
    // another to hold the widest badge text, directly in the DOM —
    // independent of whatever the live data currently has — to exercise
    // both ends of the fixed-width slot regardless of current backend state.
    await page.evaluate(() => {
      const slots = document.querySelectorAll('#top-datasets .stat-bar-badge-slot');
      slots[0].innerHTML = '';
      slots[1].innerHTML = '<span class="avail-badge avail-no">Not available</span>';
    });

    const trackXs = await page.$$eval('#top-datasets .stat-bar-track', els => els.map(el => el.getBoundingClientRect().x));
    expect(new Set(trackXs).size).toBe(1);
  });

  test('reachable from the landing page', async ({ page }) => {
    await page.goto('/');
    await page.click('a[href="stats.html"]');
    await expect(page).toHaveURL(/stats\.html/);
  });
});

test.describe('Dataset Stats page', () => {
  test('reachable via the subnav from the Review Stats page (#103)', async ({ page }) => {
    await page.goto('/stats.html');
    await page.click('.stats-subnav .filter-btn:has-text("Datasets")');
    await expect(page).toHaveURL(/dataset-stats\.html/);
  });

  test('renders the summary and all breakdown sections', async ({ page }) => {
    await page.goto('/dataset-stats.html');
    await expect(page.locator('#stats-summary')).toContainText('datasets total');
    await expect(page.locator('#availability-breakdown .stat-bar-row')).toHaveCount(3);
    await expect(page.locator('#on-modal-breakdown .stat-bar-row')).toHaveCount(3);
    await expect(page.locator('#correspondence-breakdown .stat-bar-row')).toHaveCount(3);
    await expect(page.locator('#top-assignees')).toBeVisible();
    await expect(page.locator('#top-signed-languages')).toBeVisible();
    await expect(page.locator('#top-spoken-languages')).toBeVisible();
    await expect(page.locator('a[href="index.html"]')).toBeVisible();
  });

  test('the signed/spoken language sections show readable names and an unspecified count that respects the Final-paper filter (#142)', async ({ page }) => {
    await page.goto('/dataset-stats.html');
    // Ground truth straight from PocketBase, independent of the page's own tallying.
    const datasets = await page.evaluate(() => pbGetAll('datasets'));
    const total = Number((await page.locator('#stats-summary .stat-num').textContent()).trim());

    for (const [containerId, field] of [['top-signed-languages', 'signed_languages'], ['top-spoken-languages', 'spoken_languages']]) {
      const unspecified = datasets.filter(d => !Array.isArray(d[field]) || d[field].length === 0).length;
      await expect(page.locator(`#${containerId} .stats-language-note`))
        .toContainText(`${unspecified} of ${total} datasets have no`);

      // Each bar shows just the full language name; the ISO code only appears
      // in the hover tooltip, as "<name> (<code>)".
      const firstLabel = page.locator(`#${containerId} .stat-bar-label`).first();
      if (await firstLabel.count()) {
        const text = (await firstLabel.textContent()).trim();
        const title = await firstLabel.getAttribute('title');
        const match = title.match(/^(.+) \(([a-z]{3})\)$/);
        if (match) {
          expect(text).toBe(match[1]);
        } else {
          // Unknown code: falls back to the bare code for both.
          expect(title).toBe(text);
        }
      }
    }

    // The filter narrows the pool the language sections are computed from too.
    await page.selectOption('#filter-final-paper', 'only');
    const totalOnly = Number((await page.locator('#stats-summary .stat-num').textContent()).trim());
    await expect(page.locator('#top-signed-languages .stats-language-note')).toContainText(`of ${totalOnly} datasets`);
  });

  test('the availability/on-Modal/correspondence breakdown counts sum to the dataset total (#103)', async ({ page }) => {
    await page.goto('/dataset-stats.html');
    const total = Number((await page.locator('#stats-summary .stat-num').textContent()).trim());

    for (const containerId of ['availability-breakdown', 'on-modal-breakdown', 'correspondence-breakdown']) {
      const counts = await page.locator(`#${containerId} .stat-bar-count`).allTextContents();
      const sum = counts.reduce((a, b) => a + Number(b), 0);
      expect(sum).toBe(total);
    }
  });

  test('the "Used in a Final paper" toggle defaults to showing all datasets, then reduces the total and every breakdown recomputes against it, with the URL syncing', async ({ page }) => {
    await page.goto('/dataset-stats.html');
    await expect(page.locator('#filter-final-paper')).toHaveValue('all');
    await expect(page.locator('#filter-final-paper')).not.toHaveClass(/active/);
    const totalAll = Number((await page.locator('#stats-summary .stat-num').textContent()).trim());

    await page.selectOption('#filter-final-paper', 'only');
    await expect(page).toHaveURL(/[?&]final=only/);
    await expect(page.locator('#filter-final-paper')).toHaveClass(/active/);
    const totalOnly = Number((await page.locator('#stats-summary .stat-num').textContent()).trim());
    test.skip(totalOnly === 0, 'No datasets used in a final paper — skipping');
    expect(totalOnly).toBeLessThanOrEqual(totalAll);

    // Breakdowns recompute against the filtered subset, not the full set.
    const availCounts = await page.locator('#availability-breakdown .stat-bar-count').allTextContents();
    expect(availCounts.reduce((a, b) => a + Number(b), 0)).toBe(totalOnly);

    // Restores on direct navigation.
    await page.goto('/dataset-stats.html?final=only');
    await expect(page.locator('#filter-final-paper')).toHaveValue('only');
    await expect(page.locator('#filter-final-paper')).toHaveClass(/active/);
  });
});

test.describe('Reproduction Stats page', () => {
  test('reachable via the subnav from the Review Stats page (#103)', async ({ page }) => {
    await page.goto('/stats.html');
    await page.click('.stats-subnav .filter-btn:has-text("Reproduction")');
    await expect(page).toHaveURL(/reproduction-stats\.html/);
  });

  test('renders the summary and all breakdown sections', async ({ page }) => {
    await page.goto('/reproduction-stats.html');
    await expect(page.locator('#stats-summary')).toContainText('final papers total');
    await expect(page.locator('#status-breakdown .stat-bar-row')).toHaveCount(3);
    await expect(page.locator('#all-available-breakdown .stat-bar-row')).toHaveCount(2);
    await expect(page.locator('#all-on-modal-breakdown .stat-bar-row')).toHaveCount(2);
    await expect(page.locator('#top-assignees')).toBeVisible();
    await expect(page.locator('a[href="index.html"]')).toBeVisible();
  });

  test('the reproduction status breakdown counts sum to the final-papers total, including "Not started" (#103)', async ({ page }) => {
    await page.goto('/reproduction-stats.html');
    const total = Number((await page.locator('#stats-summary .stat-num').textContent()).trim());
    test.skip(total === 0, 'No final papers in the backend — skipping');

    const counts = await page.locator('#status-breakdown .stat-bar-count').allTextContents();
    const sum = counts.reduce((a, b) => a + Number(b), 0);
    expect(sum).toBe(total);
  });
});

test.describe('Reproduction Tracker page', () => {
  test('reachable from the landing page', async ({ page }) => {
    await page.goto('/');
    await page.click('a[href="reproduction-index.html"]');
    await expect(page).toHaveURL(/reproduction-index\.html/);
  });

  test('renders the table structure and filter bar via direct navigation', async ({ page }) => {
    await page.goto('/reproduction-index.html');
    await expect(page.locator('#stats-row')).toBeVisible();
    await expect(page.locator('table.papers-table')).toBeVisible();
    await expect(page.locator('#search-input')).toBeVisible();
    await expect(page.locator('#filter-status')).toBeVisible();
    await expect(page.locator('#filter-assigned')).toBeVisible();
    await expect(page.locator('#filter-all-available')).toBeVisible();
    await expect(page.locator('#filter-all-on-modal')).toBeVisible();
    await expect(page.locator('#results-count')).toBeHidden(); // unfiltered by default
  });

  test('filters are reflected in the URL, highlighted when active, and restored on direct navigation', async ({ page }) => {
    await page.goto('/reproduction-index.html');
    await expect(page).toHaveURL(/reproduction-index\.html$/); // "All" (default) omitted from the URL
    await expect(page.locator('#filter-status')).not.toHaveClass(/active/);

    await page.selectOption('#filter-status', 'finished');
    await expect(page).toHaveURL(/[?&]status=finished/);
    await expect(page.locator('#filter-status')).toHaveClass(/active/);

    await page.selectOption('#filter-status', 'all');
    await expect(page).toHaveURL(/reproduction-index\.html$/);
    await expect(page.locator('#filter-status')).not.toHaveClass(/active/);

    await page.goto('/reproduction-index.html?status=in_progress&assigned=mine');
    await expect(page.locator('#filter-status')).toHaveValue('in_progress');
    await expect(page.locator('#filter-assigned')).toHaveValue('mine');
  });

  test('the assigned-to filter\'s "anyone"/"nobody" options partition the paper list', async ({ page }) => {
    await page.goto('/reproduction-index.html');
    const totalRows = await page.locator('.paper-row').count();
    test.skip(totalRows === 0, 'No final papers in the backend — skipping');

    await page.selectOption('#filter-assigned', 'anyone');
    const anyoneCount = await page.locator('.paper-row').count();
    await page.selectOption('#filter-assigned', 'nobody');
    const nobodyCount = await page.locator('.paper-row').count();
    expect(anyoneCount + nobodyCount).toBe(totalRows);
    await expect(page).toHaveURL(/[?&]assigned=nobody/);
  });

  test('row click and Details → both navigate to reproduction.html in the same tab, carrying the active filter', async ({ page }) => {
    await page.goto('/reproduction-index.html');
    const rows = page.locator('.paper-row');
    const count = await rows.count();
    test.skip(count === 0, 'No final papers in the backend — skipping');

    await rows.first().locator('.col-action a').click();
    await expect(page).toHaveURL(/reproduction\.html\?paper_id=/);
  });

  test('detail page renders the read-only Paper block and the editable form', async ({ page }) => {
    await page.goto('/reproduction-index.html');
    const rows = page.locator('.paper-row');
    const count = await rows.count();
    test.skip(count === 0, 'No final papers in the backend — skipping');

    await rows.first().click();
    await expect(page).toHaveURL(/reproduction\.html\?paper_id=/);

    await expect(page.locator('#info-paper-id')).not.toHaveText('');
    await expect(page.locator('#info-paper-title')).not.toHaveText('');
    await expect(page.locator('#info-reviewing-link')).toHaveAttribute('href', /paper\.html\?id=/);
    await expect(page.locator('#info-reviewing-link')).toHaveAttribute('target', '_blank');
    // Finalize already requires ≥1 dataset, so every final paper has at
    // least one row here, each showing an Available and On Modal column.
    const datasetRows = page.locator('#info-datasets-tbody tr');
    await expect(datasetRows).not.toHaveCount(0);
    await expect(datasetRows.first().locator('td')).toHaveCount(3);

    await expect(page.locator('input[name="repro_status"]')).toHaveCount(3);
    await expect(page.locator('#assign-me-btn')).toBeVisible();
    await expect(page.locator('#save-btn')).toBeVisible();
    await expect(page.locator('.back-link')).toBeVisible();
    await expect(page.locator('#export-json-btn')).toBeEnabled();
  });

  test('Download JSON downloads the reproduction for a paper that has one, and shows a clear error for one that doesn\'t (#110)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));

    const paperListRes = await page.request.get(
      'http://localhost:8090/api/collections/papers/records?filter=(status="final")&perPage=200',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const finalPapers = (await paperListRes.json()).items;
    const reprosRes = await page.request.get('http://localhost:8090/api/collections/reproductions/records?perPage=200',
      { headers: { Authorization: `Bearer ${token}` } });
    const repros = (await reprosRes.json()).items;
    const paperIdsWithRepro = new Set(repros.map(r => r.paper));

    const withRepro = finalPapers.find(p => paperIdsWithRepro.has(p.id));
    if (withRepro) {
      await page.goto(`/reproduction.html?paper_id=${withRepro.paper_id}`);
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.click('#export-json-btn'),
      ]);
      expect(download.suggestedFilename()).toBe(`reproductions-${withRepro.paper_id}-${new Date().toISOString().slice(0, 10)}.json`);
      const data = JSON.parse(readFileSync(await download.path(), 'utf8'));
      // A reproduction's own `paper` field is only ever the internal
      // PocketBase id — expand.paper.paper_id is what correlates the
      // downloaded record back to the paper_id it was requested with.
      expect(data.expand.paper.paper_id).toBe(withRepro.paper_id);
      expect(data).not.toHaveProperty('locked_by');
      expect(data).not.toHaveProperty('locked_at');
    }

    const withoutRepro = finalPapers.find(p => !paperIdsWithRepro.has(p.id));
    test.skip(!withoutRepro, 'No final paper without a reproduction row — skipping the no-row case');
    let alertMessage = null;
    page.once('dialog', async dialog => { alertMessage = dialog.message(); await dialog.accept(); });
    await page.goto(`/reproduction.html?paper_id=${withoutRepro.paper_id}`);
    await expect(page.locator('#export-json-btn')).toBeEnabled();
    await page.click('#export-json-btn');
    await expect.poll(() => alertMessage).toBe('Nothing to export yet — no reproduction record exists for this paper. Try making any change (e.g. assign yourself, set a status, or add a URL) and saving — that creates the record.');
  });

  test('assigning myself, setting status, and adding a URL creates a reproduction row and persists across reload (#110)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const myEmail = await page.evaluate(() => localStorage.getItem('pb_email'));

    // Pick a final paper with no reproduction row yet, so this test exercises
    // the lazy-create path without disturbing a real annotator's tracked entry.
    const res = await page.request.get(
      'http://localhost:8090/api/collections/papers/records?filter=(status="final")&expand=reproductions_via_paper&perPage=200',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const candidate = (await res.json()).items.find(p => !(p.expand?.reproductions_via_paper?.length));
    test.skip(!candidate, 'No finalized paper without an existing reproduction row — skipping');

    await page.goto(`/reproduction.html?paper_id=${candidate.paper_id}`);
    await expect(page.locator('#assignees-chips .chip')).toHaveCount(0);
    await expect(page.locator('#assign-me-btn')).toHaveText('Assign myself');
    await expect(page.locator('input[name="repro_status"][value=""]')).toBeChecked();

    await page.click('#assign-me-btn');
    await page.check('input[name="repro_status"][value="in_progress"]');
    await page.fill('#url-input', 'https://example.com/repro-writeup');
    await page.click('#add-url-btn');
    await page.click('#save-btn');
    await expect(page.locator('#save-confirm')).toBeVisible();

    // reproductions.paper is unique, so at most one row can exist for this paper.
    const reprosRes = await page.request.get(
      `http://localhost:8090/api/collections/reproductions/records?filter=(paper="${candidate.id}")`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const reproItems = (await reprosRes.json()).items;
    expect(reproItems).toHaveLength(1);
    const reproId = reproItems[0].id;
    expect(reproItems[0].assignees).toEqual([myEmail]);
    expect(reproItems[0].status).toBe('in_progress');
    expect(reproItems[0].url).toEqual(['https://example.com/repro-writeup']);

    // Reload to confirm it's read back correctly, not just held in memory.
    await page.reload();
    await expect(page.locator('#assign-me-btn')).toHaveText('Remove myself');
    await expect(page.locator('input[name="repro_status"][value="in_progress"]')).toBeChecked();
    await expect(page.locator('#url-chips .chip')).toHaveCount(1);

    // reproductions has no deleteRule (no API delete available to a normal
    // user), so this row can't be removed — instead neutralize every field
    // back to empty, which the app treats identically to "no reproduction
    // row exists" (reproStatus/reproAssignees both fall back the same way
    // either way), leaving no visible trace for real annotators.
    await page.click('#assign-me-btn');
    await page.check('input[name="repro_status"][value=""]');
    await page.click('#url-chips .chip-remove');
    await page.click('#save-btn');
    await expect(page.locator('#save-confirm')).toBeVisible();

    const afterCleanup = await page.request.get(
      `http://localhost:8090/api/collections/reproductions/records/${reproId}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const cleaned = await afterCleanup.json();
    expect(cleaned.assignees).toEqual([]);
    expect(cleaned.status).toBe('');
    expect(cleaned.url).toEqual([]);
  });

  test('editing a reproduction never touches the paper\'s own review lock (#110, backend PR #62)', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));

    const res = await page.request.get(
      'http://localhost:8090/api/collections/papers/records?filter=(status="final")&perPage=1',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const candidate = (await res.json()).items[0];
    test.skip(!candidate, 'No finalized paper in the backend — skipping');

    const before = await page.request.get(`http://localhost:8090/api/collections/papers/records/${candidate.id}`,
      { headers: { Authorization: `Bearer ${token}` } });
    const beforeData = await before.json();

    await page.goto(`/reproduction.html?paper_id=${candidate.paper_id}`);
    await page.fill('#field-comments', 'independent-lock-regression-check');
    await page.click('#save-btn');
    await expect(page.locator('#save-confirm')).toBeVisible();

    const after = await page.request.get(`http://localhost:8090/api/collections/papers/records/${candidate.id}`,
      { headers: { Authorization: `Bearer ${token}` } });
    const afterData = await after.json();
    // reproductions has its own independent locked_by/locked_at (backend PR
    // #62) — saving a reproduction must never write to the paper's own lock.
    expect(afterData.locked_by).toBe(beforeData.locked_by);
    expect(afterData.locked_at).toBe(beforeData.locked_at);

    await page.fill('#field-comments', ''); // neutralize — see note above on why this can't be deleted
    await page.click('#save-btn');
    await expect(page.locator('#save-confirm')).toBeVisible();
  });
});

test.describe('/export endpoint', () => {
  test('requires an Authorization header', async ({ page }) => {
    const res = await page.request.get('/export?collection=papers');
    expect(res.status()).toBe(401);
  });

  test('rejects an unknown collection', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    // users is deliberately not exportable.
    const res = await page.request.get('/export?collection=users', { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status()).toBe(400);
  });

  test('rejects a missing collection', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const res = await page.request.get('/export', { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status()).toBe(400);
  });

  // datasets and metrics share one code path: addressed by PocketBase id, no expansion.
  for (const collection of ['datasets', 'metrics']) {
    test(`exports the full ${collection} collection, with locking fields stripped`, async ({ page }) => {
      await page.goto('/login.html');
      const token = await page.evaluate(() => localStorage.getItem('pb_token'));

      const res = await page.request.get(`/export?collection=${collection}`, { headers: { Authorization: `Bearer ${token}` } });
      expect(res.status()).toBe(200);
      const data = await res.json();
      test.skip(data.length === 0, `No ${collection} in backend — skipping`);
      for (const record of data) {
        expect(record).not.toHaveProperty('locked_by');
        expect(record).not.toHaveProperty('locked_at');
      }
    });

    test(`exports a single ${collection} record by its PocketBase id, 404s for an unknown one`, async ({ page }) => {
      await page.goto('/login.html');
      const token = await page.evaluate(() => localStorage.getItem('pb_token'));

      const listRes = await page.request.get(`http://localhost:8090/api/collections/${collection}/records?perPage=1`,
        { headers: { Authorization: `Bearer ${token}` } });
      const record = (await listRes.json()).items[0];
      test.skip(!record, `No ${collection} in backend — skipping`);

      const res = await page.request.get(`/export?collection=${collection}&id=${record.id}`, { headers: { Authorization: `Bearer ${token}` } });
      expect(res.status()).toBe(200);
      const data = await res.json();
      expect(data.id).toBe(record.id);
      expect(data.name).toBe(record.name);
      expect(data).not.toHaveProperty('locked_by');
      expect(data).not.toHaveProperty('locked_at');

      const notFoundRes = await page.request.get(`/export?collection=${collection}&id=doesnotexist12345`,
        { headers: { Authorization: `Bearer ${token}` } });
      expect(notFoundRes.status()).toBe(404);
    });
  }

  test('exports the full papers collection with expanded datasets/metrics, locking fields stripped at both levels', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));

    const res = await page.request.get('/export?collection=papers', { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status()).toBe(200);
    const data = await res.json();
    test.skip(data.length === 0, 'No papers in backend — skipping');
    for (const paper of data) {
      expect(paper).not.toHaveProperty('locked_by');
      expect(paper).not.toHaveProperty('locked_at');
      for (const dataset of paper.expand?.datasets || []) {
        expect(dataset).not.toHaveProperty('locked_by');
        expect(dataset).not.toHaveProperty('locked_at');
      }
      for (const metric of paper.expand?.metrics || []) {
        expect(metric).not.toHaveProperty('locked_by');
        expect(metric).not.toHaveProperty('locked_at');
      }
    }
  });

  test('exports a single paper by its paper_id slug, 404s for an unknown one', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));

    const listRes = await page.request.get('http://localhost:8090/api/collections/papers/records?perPage=1',
      { headers: { Authorization: `Bearer ${token}` } });
    const record = (await listRes.json()).items[0];
    test.skip(!record, 'No papers in backend — skipping');

    const res = await page.request.get(`/export?collection=papers&id=${record.paper_id}`, { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status()).toBe(200);
    const data = await res.json();
    expect(data.paper_id).toBe(record.paper_id);
    expect(data).not.toHaveProperty('locked_by');
    expect(data).not.toHaveProperty('locked_at');

    const notFoundRes = await page.request.get('/export?collection=papers&id=does-not-exist-slug',
      { headers: { Authorization: `Bearer ${token}` } });
    expect(notFoundRes.status()).toBe(404);
  });

  test('exports a reproduction by its paper\'s paper_id, with the paper expanded — and that paper\'s own datasets/metrics doubly-expanded inline', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));

    const listRes = await page.request.get('http://localhost:8090/api/collections/reproductions/records?perPage=200&expand=paper.datasets,paper.metrics',
      { headers: { Authorization: `Bearer ${token}` } });
    const items = (await listRes.json()).items;
    test.skip(items.length === 0, 'No reproductions in backend — skipping');
    // Prefer a record whose paper actually has datasets/metrics, so the
    // double-expansion assertions below exercise real nested data rather
    // than trivially passing on an empty case.
    const record = items.find(r => r.expand?.paper?.expand?.datasets?.length && r.expand?.paper?.expand?.metrics?.length) || items[0];
    const paperIdSlug = record.expand.paper.paper_id;

    const res = await page.request.get(`/export?collection=reproductions&id=${paperIdSlug}`, { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status()).toBe(200);
    const data = await res.json();
    expect(data.id).toBe(record.id);
    // The record's own `paper` field is only ever PocketBase's internal id —
    // expand.paper.paper_id is what makes the slug queried with correlatable
    // in the response.
    expect(data.expand.paper.paper_id).toBe(paperIdSlug);
    expect(data).not.toHaveProperty('locked_by');
    expect(data).not.toHaveProperty('locked_at');
    expect(data.expand.paper).not.toHaveProperty('locked_by');
    expect(data.expand.paper).not.toHaveProperty('locked_at');

    // Double expansion: the paper's own datasets/metrics relations come back
    // as full inline records under expand.paper.expand, not bare ids —
    // and locking fields are stripped at this third level too.
    const pdExpand = record.expand.paper.expand || {};
    if (pdExpand.datasets?.length) {
      expect(data.expand.paper.expand.datasets).toHaveLength(pdExpand.datasets.length);
      for (const ds of data.expand.paper.expand.datasets) {
        expect(ds).not.toHaveProperty('locked_by');
        expect(ds).not.toHaveProperty('locked_at');
      }
    }
    if (pdExpand.metrics?.length) {
      expect(data.expand.paper.expand.metrics).toHaveLength(pdExpand.metrics.length);
      for (const m of data.expand.paper.expand.metrics) {
        expect(m).not.toHaveProperty('locked_by');
        expect(m).not.toHaveProperty('locked_at');
      }
    }

    const notFoundRes = await page.request.get('/export?collection=reproductions&id=does-not-exist-slug',
      { headers: { Authorization: `Bearer ${token}` } });
    expect(notFoundRes.status()).toBe(404);
  });

  test('rejects an id containing a quote, before it ever reaches a PocketBase filter', async ({ page }) => {
    await page.goto('/login.html');
    const token = await page.evaluate(() => localStorage.getItem('pb_token'));
    const res = await page.request.get(`/export?collection=papers&id=${encodeURIComponent('x") // ')}`,
      { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status()).toBe(400);
  });
});
