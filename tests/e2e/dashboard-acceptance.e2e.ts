import { chromium, Browser, BrowserContext, Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ARTIFACTS_DIR = path.resolve('testing-artifacts');
const SCREENSHOTS_DIR = path.join(ARTIFACTS_DIR, 'screenshots');

if (!fs.existsSync(SCREENSHOTS_DIR)) {
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
}

interface TestReportItem {
  id: string;
  name: string;
  status: 'PASS' | 'FAIL';
  details?: string;
  screenshot?: string;
}

const report: TestReportItem[] = [];

function record(
  id: string,
  name: string,
  status: 'PASS' | 'FAIL',
  details?: string,
  screenshot?: string
) {
  report.push({ id, name, status, details, screenshot });
  const icon = status === 'PASS' ? '✔ PASS' : '❌ FAIL';
  console.log(
    `${icon} [${id}] ${name}${details ? ` - ${details}` : ''}${screenshot ? ` (Screenshot: ${screenshot})` : ''}`
  );
}

function parseFormattedNumber(text: string): number {
  const match = text.replace(/,/g, '').match(/\d+/);
  return match ? parseInt(match[0], 10) : 0;
}

async function runDashboardAcceptanceSuite() {
  console.log('=== DEALBEACON STAGE 18 DASHBOARD BROWSER ACCEPTANCE SUITE ===\n');
  const baseUrl = process.env.E2E_BASE_URL || 'http://127.0.0.1:3000';
  console.log(`Target: ${baseUrl}\n`);

  const browser: Browser = await chromium.launch({ headless: true });

  try {
    // -------------------------------------------------------------
    // Desktop Viewport (1440 x 900)
    // -------------------------------------------------------------
    const desktopContext: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page: Page = await desktopContext.newPage();

    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    // D01: Homepage initial load, light-theme header, public nav & contextual data notice
    {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      const h1Text = await page.locator('h1').innerText();
      const freeRecordsBadge = await page
        .locator('text=Free Public Records · Douglas County')
        .count();
      const adminNavLinks = await page
        .locator('header nav[aria-label="Primary Navigation"] a[href="/admin"]')
        .count();
      const hasSyntheticScore = await page.locator('text=Score 80+').count();
      const isDarkMode = await page.evaluate(() =>
        document.documentElement.classList.contains('dark')
      );

      // Open contextual Data & Source Notice popover and verify provenance disclosures
      const noticeBtn = page.locator('button:has-text("Data & Source Notice")');
      await noticeBtn.click();
      const noticeOpen = await noticeBtn.getAttribute('aria-expanded');
      const noticeContent = await page
        .locator('text=Omaha Public Records & Provenance Notice')
        .count();
      await page.keyboard.press('Escape');
      const noticeClosed = await noticeBtn.getAttribute('aria-expanded');

      const pass =
        h1Text.includes('Omaha Public Property Records') &&
        freeRecordsBadge > 0 &&
        adminNavLinks === 0 &&
        hasSyntheticScore === 0 &&
        !isDarkMode &&
        noticeOpen === 'true' &&
        noticeContent > 0 &&
        noticeClosed === 'false';

      const ssPath = 'screenshots/11-dashboard-desktop-1440x900.png';
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath) });
      record(
        'D01',
        'Homepage Load, Light Theme, Public Nav & Contextual Provenance Popover',
        pass ? 'PASS' : 'FAIL',
        `h1: "${h1Text}", adminNav: ${adminNavLinks}, darkClass: ${isDarkMode}, syntheticScores: ${hasSyntheticScore}`,
        ssPath
      );
    }

    // D02: All 6 KPI cards render consistent real Neon DEV counts
    const kpiCounts: Record<string, number> = {};
    {
      const kpiLabels = [
        'Eligible Omaha Parcels',
        'Structures Recorded',
        'No Building Recorded',
        'Probable Business / Entity',
        'Likely Absentee Owners',
        'Unassigned Situs Parcels',
      ];

      for (const label of kpiLabels) {
        const card = page
          .locator(`section[aria-label="Omaha Parcel Summary Metrics"] a:has-text("${label}")`)
          .first();
        const numText = await card.locator('.text-2xl').innerText();
        kpiCounts[label] = parseFormattedNumber(numText);
      }

      const total = kpiCounts['Eligible Omaha Parcels'];
      const withBldg = kpiCounts['Structures Recorded'];
      const noBldg = kpiCounts['No Building Recorded'];

      const pass =
        total > 100000 &&
        withBldg > 0 &&
        noBldg > 0 &&
        withBldg + noBldg === total &&
        kpiCounts['Probable Business / Entity'] > 0 &&
        kpiCounts['Likely Absentee Owners'] > 0 &&
        kpiCounts['Unassigned Situs Parcels'] > 0;

      record(
        'D02',
        'All 6 Dashboard KPI Counts Render Real Reconciled Neon DEV Totals',
        pass ? 'PASS' : 'FAIL',
        `Total=${total.toLocaleString()}, Bldg=${withBldg.toLocaleString()}, NoBldg=${noBldg.toLocaleString()}`
      );
    }

    // D03-D07: Clicking KPI cards navigates to exact filtered /properties views matching counts
    const kpiRouteChecks = [
      {
        id: 'D03',
        label: 'Structures Recorded',
        param: 'hasBuilding=true',
      },
      {
        id: 'D04',
        label: 'No Building Recorded',
        param: 'hasBuilding=false',
      },
      {
        id: 'D05',
        label: 'Probable Business / Entity',
        param: 'corporateStatus=PROBABLE_CORPORATE_NAME',
      },
      {
        id: 'D06',
        label: 'Likely Absentee Owners',
        param: 'absenteeStatus=ABSENTEE',
      },
      {
        id: 'D07',
        label: 'Unassigned Situs Parcels',
        param: 'hasAuthoritativeAddress=false',
      },
    ];

    for (const check of kpiRouteChecks) {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await Promise.all([
        page.waitForURL(`**/properties?${check.param}`),
        page
          .locator(
            `section[aria-label="Omaha Parcel Summary Metrics"] a:has-text("${check.label}")`
          )
          .first()
          .click(),
      ]);
      await page.waitForLoadState('networkidle');

      const countText = await page.locator('div[aria-live="polite"]').first().innerText();
      const expectedStr = kpiCounts[check.label].toLocaleString();
      const pass =
        page.url().includes(check.param) && countText.includes(expectedStr);
      record(
        check.id,
        `KPI Click: ${check.label} -> /properties?${check.param}`,
        pass ? 'PASS' : 'FAIL',
        `Expected "${expectedStr}" in "${countText}"`
      );
    }

    // D08: Property Type Distribution click ("Commercial")
    {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      const commercialCard = page.locator('a[href="/properties?propertyType=COMMERCIAL"]').first();
      const commercialText = await commercialCard.innerText();
      await Promise.all([
        page.waitForURL('**/properties?propertyType=COMMERCIAL'),
        commercialCard.click(),
      ]);
      await page.waitForLoadState('networkidle');

      const countText = await page.locator('div[aria-live="polite"]').first().innerText();
      const pass =
        page.url().includes('propertyType=COMMERCIAL') &&
        countText.includes('parcels');
      record(
        'D08',
        'Distribution Click: Commercial -> /properties?propertyType=COMMERCIAL',
        pass ? 'PASS' : 'FAIL',
        `Card: "${commercialText.replace(/\n/g, ' ')}", Destination: "${countText}"`
      );
    }

    // D09: Hero Search Form & Preview Feed -> Real Property Detail Navigation
    {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await page.locator('form[role="search"] input[type="search"]').fill('0117360001');
      await Promise.all([
        page.waitForURL('**/properties?query=0117360001'),
        page.locator('form[role="search"] button:has-text("Search Records")').click(),
      ]);
      await page.waitForLoadState('networkidle');
      const foundAddress = await page.locator('text=4424 N 132 ST').count();

      // Also verify Preview Feed View Profile link
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await Promise.all([
        page.waitForURL('**/properties/*'),
        page.locator('article a:has-text("View Profile")').first().click(),
      ]);
      await page.waitForLoadState('networkidle');

      const detailUrl = page.url();
      const notFoundCount = await page.locator('h1:has-text("404")').count();
      const overviewCount = await page
        .locator('h2:has-text("Parcel & Building Information")')
        .count();

      const pass =
        foundAddress > 0 &&
        detailUrl.includes('/properties/') &&
        notFoundCount === 0 &&
        overviewCount > 0;
      const ssPath = 'screenshots/12-dashboard-preview-detail-desktop.png';
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath) });
      record(
        'D09',
        'Hero Search & Preview Feed to Real Property Profile Navigation',
        pass ? 'PASS' : 'FAIL',
        `Search matched 4424 N 132 ST (${foundAddress}), loaded ${detailUrl}`,
        ssPath
      );
    }

    // D10: /saved Page: Honest Disabled-Feature Notice (zero synthetic leads)
    {
      await page.goto(`${baseUrl}/saved`, { waitUntil: 'networkidle' });
      const heading = await page
        .locator('h2:has-text("Personal Saved Lists Are Planned for a Future Phase")')
        .count();
      const disabledBadge = await page
        .locator('text=Saving Not Yet Enabled')
        .count();
      const syntheticScore = await page.locator('text=Opportunity Score').count();
      const browseBtn = await page
        .locator('a:has-text("Explore Omaha Property Directory")')
        .count();

      const pass =
        heading > 0 &&
        disabledBadge > 0 &&
        syntheticScore === 0 &&
        browseBtn === 1;
      const ssPath = 'screenshots/13-saved-coming-soon-desktop.png';
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath) });
      record(
        'D10',
        '/saved Page Honest Disabled-State Notice (Zero Synthetic Leads)',
        pass ? 'PASS' : 'FAIL',
        `Heading=${heading}, DisabledBadge=${disabledBadge}, ExploreCTAs=${browseBtn}`,
        ssPath
      );
    }

    // D11: /admin fails closed in public production build
    {
      await page.goto(`${baseUrl}/admin`, { waitUntil: 'networkidle' });
      const restricted = await page
        .locator('h1:has-text("Administrator Access Restricted")')
        .count();
      const consoleVisible = await page
        .locator('text=Ingestion Runs Log')
        .count();
      const pass = restricted > 0 && consoleVisible === 0;
      record(
        'D11',
        '/admin Route Fails Closed for Public Sessions',
        pass ? 'PASS' : 'FAIL',
        `Restricted=${restricted}, ConsoleVisible=${consoleVisible}`
      );
    }

    await desktopContext.close();

    // -------------------------------------------------------------
    // Mobile Viewport (390 x 844) & Small Mobile (320 x 568)
    // -------------------------------------------------------------
    const mobileContext: BrowserContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const mobilePage: Page = await mobileContext.newPage();

    // D12: Mobile Dashboard Rendering & Zero Overflow
    {
      await mobilePage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      const ssPath = 'screenshots/14-dashboard-mobile-390x844.png';
      await mobilePage.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath) });

      const headingVisible = await mobilePage.locator('h1').isVisible();
      const kpisVisible = await mobilePage
        .locator('text=Eligible Omaha Parcels')
        .isVisible();
      const previewsVisible = await mobilePage
        .locator('text=Douglas County Parcel Previews')
        .isVisible();
      const mobileAdminTab = await mobilePage
        .locator('nav[aria-label="Mobile Navigation"] a[href="/admin"]')
        .count();
      const noOverflow = await mobilePage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      );

      const pass =
        headingVisible &&
        kpisVisible &&
        previewsVisible &&
        mobileAdminTab === 0 &&
        noOverflow;
      record(
        'D12',
        'Mobile Dashboard Layout (390x844) & Zero Horizontal Overflow',
        pass ? 'PASS' : 'FAIL',
        `noOverflow=${noOverflow}, mobileAdminTab=${mobileAdminTab}`,
        ssPath
      );
    }

    // D13: Mobile /saved Rendering
    {
      await mobilePage.goto(`${baseUrl}/saved`, { waitUntil: 'networkidle' });
      const ssPath = 'screenshots/15-saved-mobile-390x844.png';
      await mobilePage.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath) });

      const noticeVisible = await mobilePage
        .locator('h2:has-text("Personal Saved Lists Are Planned for a Future Phase")')
        .isVisible();
      const noOverflow = await mobilePage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      );
      record(
        'D13',
        'Mobile /saved Layout (390x844)',
        noticeVisible && noOverflow ? 'PASS' : 'FAIL',
        `noticeVisible=${noticeVisible}, noOverflow=${noOverflow}`,
        ssPath
      );
    }

    // D14: Ultra-narrow Mobile Dashboard (320x568)
    {
      await mobilePage.setViewportSize({ width: 320, height: 568 });
      await mobilePage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      const noOverflow = await mobilePage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      );
      record(
        'D14',
        'Ultra-Narrow Mobile Dashboard (320x568) Zero Overflow',
        noOverflow && consoleErrors.length === 0 ? 'PASS' : 'FAIL',
        `noOverflow=${noOverflow}, consoleErrors=${consoleErrors.length}`
      );
    }

    await mobileContext.close();
  } finally {
    await browser.close();
  }

  fs.writeFileSync(
    path.join(ARTIFACTS_DIR, 'stage18-dashboard-playwright-report.json'),
    JSON.stringify(report, null, 2),
    'utf-8'
  );

  console.log('\n======================================================');
  const passed = report.filter((r) => r.status === 'PASS').length;
  const failed = report.filter((r) => r.status === 'FAIL').length;
  console.log(`DASHBOARD ACCEPTANCE SUMMARY: ${passed}/${report.length} TESTS PASSED (${failed} FAILED)`);
  console.log(`SCREENSHOTS SAVED: ${SCREENSHOTS_DIR}`);
  console.log('======================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runDashboardAcceptanceSuite().catch((err) => {
  console.error('Dashboard acceptance tests failed:', err);
  process.exit(1);
});
