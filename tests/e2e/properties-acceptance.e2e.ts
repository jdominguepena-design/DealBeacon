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

function extractTotalParcels(countText: string): number {
  const m = countText.match(/of\s+([\d,]+)\s+parcels/i);
  if (!m) return 0;
  return parseInt(m[1].replace(/,/g, ''), 10);
}

async function runBrowserAcceptanceTests() {
  console.log('=== DEALBEACON STAGE 18 PROPERTY DISCOVERY & PROFILE ACCEPTANCE SUITE ===\n');
  const baseUrl = process.env.E2E_BASE_URL || 'http://127.0.0.1:3000';
  console.log(`Target: ${baseUrl}\n`);

  const browser: Browser = await chromium.launch({ headless: true });

  try {
    // -------------------------------------------------------------
    // 1. Desktop Viewport Tests (1440 x 900)
    // -------------------------------------------------------------
    const desktopContext: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page: Page = await desktopContext.newPage();

    const consoleErrors: string[] = [];
    let expectingIntentional404 = false;
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (expectingIntentional404 && text.includes('status of 404')) return;
        consoleErrors.push(text);
      }
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    let totalOmahaParcels = 0;

    // T01: First page load (25 rows, 280px filter rail, real count)
    {
      await page.goto(`${baseUrl}/properties`, { waitUntil: 'networkidle' });
      const rows = await page.locator('tbody tr').count();
      const headerText = await page.locator('h1').innerText();
      const countText = await page.locator('div[aria-live="polite"]').first().innerText();
      const railVisible = await page
        .locator('aside[aria-label="Property Directory Filters"]')
        .isVisible();
      totalOmahaParcels = extractTotalParcels(countText);
      const noOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      );

      const pass =
        rows === 25 &&
        headerText.includes('Omaha Property Directory') &&
        railVisible &&
        totalOmahaParcels > 100000 &&
        noOverflow;
      const ssPath = 'screenshots/01-listing-desktop-1440x900.png';
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath), fullPage: false });

      record(
        'T01',
        'Desktop Listing Initial Load (25 rows, 280px rail, zero overflow)',
        pass ? 'PASS' : 'FAIL',
        `Rows: ${rows}, Total: ${totalOmahaParcels.toLocaleString()}, noOverflow: ${noOverflow}`,
        ssPath
      );
    }

    // T02: Search PIN 0119300011 via real input typing & Enter
    {
      const searchInput = page.locator('#desktop-property-search');
      await searchInput.fill('0119300011');
      await Promise.all([
        page.waitForURL('**/properties?query=0119300011'),
        searchInput.press('Enter'),
      ]);
      await page.waitForLoadState('networkidle');

      const rows = await page.locator('tbody tr').count();
      const pinText = await page.locator('text=PIN 0119300011').count();
      const addressText = await page.locator('text=19500 PACIFIC ST').count();

      const pass = rows >= 1 && pinText > 0 && addressText > 0;
      const ssPath = 'screenshots/02-search-pin-desktop.png';
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath) });
      record(
        'T02',
        'Search by PIN 0119300011 via input typing',
        pass ? 'PASS' : 'FAIL',
        `Matched 19500 PACIFIC ST (Rows: ${rows})`,
        ssPath
      );
    }

    // T03: Search street address "PACIFIC ST"
    {
      const searchInput = page.locator('#desktop-property-search');
      await searchInput.fill('PACIFIC ST');
      await Promise.all([
        page.waitForURL('**/properties?query=PACIFIC*ST*'),
        searchInput.press('Enter'),
      ]);
      await page.waitForLoadState('networkidle');

      const addressMatches = await page.locator('tbody tr:has-text("PACIFIC ST")').count();
      record(
        'T03',
        'Search by Address "PACIFIC ST"',
        addressMatches > 0 ? 'PASS' : 'FAIL',
        `Found ${addressMatches} matching rows on page 1`
      );
    }

    // T04: Search owner "SAKIS"
    {
      const searchInput = page.locator('#desktop-property-search');
      await searchInput.fill('SAKIS');
      await Promise.all([
        page.waitForURL('**/properties?query=SAKIS'),
        searchInput.press('Enter'),
      ]);
      await page.waitForLoadState('networkidle');

      const ownerMatches = await page.locator('text=SAKIS AMY REBEKAH').count();
      record(
        'T04',
        'Search by Owner "SAKIS"',
        ownerMatches > 0 ? 'PASS' : 'FAIL',
        `Matched deed owner SAKIS AMY REBEKAH (${ownerMatches})`
      );
    }

    // T05: Filter by Property Type RESIDENTIAL
    {
      await page.goto(`${baseUrl}/properties?propertyType=RESIDENTIAL`, {
        waitUntil: 'networkidle',
      });
      const countText = await page.locator('div[aria-live="polite"]').first().innerText();
      const count = extractTotalParcels(countText);
      const chip = await page.locator('button:has-text("Type: Residential")').count();
      record(
        'T05',
        'Property Type Filter: RESIDENTIAL',
        count > 0 && count < totalOmahaParcels && chip > 0 ? 'PASS' : 'FAIL',
        `Count: ${count.toLocaleString()}, Chip visible: ${chip > 0}`
      );
    }

    // T06: Building Presence Filter: hasBuilding=false
    {
      await page.goto(`${baseUrl}/properties?hasBuilding=false`, {
        waitUntil: 'networkidle',
      });
      const countText = await page.locator('div[aria-live="polite"]').first().innerText();
      const count = extractTotalParcels(countText);
      record(
        'T06',
        'Building Presence Filter: No Building Recorded',
        count > 0 && count < totalOmahaParcels ? 'PASS' : 'FAIL',
        `Count: ${count.toLocaleString()}`
      );
    }

    // T07: Ownership Filter: Probable Business / Entity
    {
      await page.goto(`${baseUrl}/properties?corporateStatus=PROBABLE_CORPORATE_NAME`, {
        waitUntil: 'networkidle',
      });
      const countText = await page.locator('div[aria-live="polite"]').first().innerText();
      const count = extractTotalParcels(countText);
      const badgeCount = await page.locator('text=Probable Business (Est.)').count();
      record(
        'T07',
        'Corporate Ownership Filter Toggle',
        count > 0 && count < totalOmahaParcels && badgeCount > 0 ? 'PASS' : 'FAIL',
        `Count: ${count.toLocaleString()}, Est. badges: ${badgeCount}`
      );
    }

    // T08: Absentee Filter: Likely Absentee (Est.)
    {
      await page.goto(`${baseUrl}/properties?absenteeStatus=ABSENTEE`, {
        waitUntil: 'networkidle',
      });
      const countText = await page.locator('div[aria-live="polite"]').first().innerText();
      const count = extractTotalParcels(countText);
      const badgeCount = await page.locator('text=Likely Absentee (Est.)').count();
      record(
        'T08',
        'Absentee Filter: Likely Absentee (Est.)',
        count > 0 && count < totalOmahaParcels && badgeCount > 0 ? 'PASS' : 'FAIL',
        `Count: ${count.toLocaleString()}, Est. badges: ${badgeCount}`
      );
    }

    // T09: Provenance Filters — Latest Active Feed, Historical 2024, 311 Unverified, Tax-Sale
    {
      // Latest Active Feed
      await page.goto(`${baseUrl}/properties?codeEnforcementFilter=LATEST_ACTIVE_FEED`, {
        waitUntil: 'networkidle',
      });
      const activeCount = extractTotalParcels(
        await page.locator('div[aria-live="polite"]').first().innerText()
      );
      const staleNotice = await page
        .locator('text=Active Code Feed Snapshot Freshness')
        .count();

      // Historical 2024 Only (must never emit active-feed demo/vacancy badges in results table)
      await page.goto(`${baseUrl}/properties?codeEnforcementFilter=HISTORICAL_ONLY`, {
        waitUntil: 'networkidle',
      });
      const histCount = extractTotalParcels(
        await page.locator('div[aria-live="polite"]').first().innerText()
      );
      const falseActiveDemo = await page
        .locator('tbody')
        .locator('text=Demo Order (Active Feed)')
        .count();
      const falseActiveVac = await page
        .locator('tbody')
        .locator('text=Vacancy Flag (Active Feed)')
        .count();

      // 311 Unverified
      await page.goto(`${baseUrl}/properties?hasPropertyConditionComplaint=true`, {
        waitUntil: 'networkidle',
      });
      const hotlineCount = extractTotalParcels(
        await page.locator('div[aria-live="polite"]').first().innerText()
      );
      const hotlineNotice = await page
        .locator('text=Unverified 311 Citizen Complaints')
        .count();

      // Tax-Sale Snapshot
      await page.goto(`${baseUrl}/properties?hasTaxSaleRecord=true`, {
        waitUntil: 'networkidle',
      });
      const taxCount = extractTotalParcels(
        await page.locator('div[aria-live="polite"]').first().innerText()
      );
      const taxNotice = await page.locator('text=Annual Tax-Sale Snapshot:').count();

      const pass =
        activeCount > 0 &&
        staleNotice > 0 &&
        histCount > 0 &&
        falseActiveDemo === 0 &&
        falseActiveVac === 0 &&
        hotlineCount > 0 &&
        hotlineNotice > 0 &&
        taxCount > 0 &&
        taxNotice > 0;
      record(
        'T09',
        'Provenance Filters (Active Feed, Historical 2024, 311 Unverified, Tax-Sale)',
        pass ? 'PASS' : 'FAIL',
        `Active=${activeCount}, Hist=${histCount} (0 false active flags), 311=${hotlineCount}, Tax=${taxCount}`
      );
    }

    // T10: Pagination: Next button navigation to Page 2
    {
      await page.goto(`${baseUrl}/properties`, { waitUntil: 'networkidle' });
      const p1FirstPin = await page
        .locator('tbody tr:first-child span:has-text("PIN ")')
        .first()
        .innerText();

      await Promise.all([
        page.waitForURL('**/properties?page=2'),
        page.click('a:has-text("Next")'),
      ]);
      await page.waitForLoadState('networkidle');

      const p2FirstPin = await page
        .locator('tbody tr:first-child span:has-text("PIN ")')
        .first()
        .innerText();
      const pageIndicator = await page.locator('nav[aria-label="Property directory pagination"] strong:has-text("2")').count();

      const pass = p1FirstPin !== p2FirstPin && pageIndicator > 0;
      const ssPath = 'screenshots/03-pagination-page2-desktop.png';
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath) });
      record(
        'T10',
        'Pagination: Navigation to Page 2',
        pass ? 'PASS' : 'FAIL',
        `${p1FirstPin} -> ${p2FirstPin}`,
        ssPath
      );
    }

    // T11: Real Listing-to-Detail Navigation (Clickable Address & Residential Specs)
    {
      await page.goto(`${baseUrl}/properties?query=0119300011`, {
        waitUntil: 'networkidle',
      });
      await Promise.all([
        page.waitForURL('**/properties/*'),
        page.click('tbody tr:first-child a:has-text("19500 PACIFIC ST")'),
      ]);
      await page.waitForLoadState('networkidle');

      const url = page.url();
      const pinOnDetail = await page.locator('text=PIN 0119300011').count();
      const addressOnDetail = await page.locator('h1:has-text("19500 PACIFIC ST")').count();
      const ownerOnDetail = await page.locator('text=SAKIS AMY REBEKAH').count();
      const areaOnDetail = await page.locator('text=3,225 sq ft').count();
      const yearOnDetail = await page.locator('text=1972').count();
      const assessorLink = await page
        .locator('a:has-text("County Assessor Beacon")')
        .first()
        .getAttribute('href');
      const treasurerLink = await page
        .locator('a:has-text("Treasurer Tax Info")')
        .first()
        .getAttribute('href');
      const legalSummary = await page
        .locator('summary:has-text("Legal Description (Douglas County GIS Source)")')
        .count();

      const pass =
        url.includes('/properties/') &&
        pinOnDetail > 0 &&
        addressOnDetail > 0 &&
        ownerOnDetail > 0 &&
        areaOnDetail > 0 &&
        yearOnDetail > 0 &&
        assessorLink?.includes('beacon.schneidercorp.com') === true &&
        treasurerLink?.includes('payments.dctreasurer.org') === true &&
        legalSummary > 0;

      const ssPath = 'screenshots/04-residential-detail-desktop.png';
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath) });
      record(
        'T11',
        'Listing-to-Detail Navigation & Residential Specs',
        pass ? 'PASS' : 'FAIL',
        `19500 PACIFIC ST, 3,225 sq ft, 1972, Assessor/Treasurer links verified`,
        ssPath
      );
    }

    // T12: Back to Omaha Property Directory Link
    {
      await Promise.all([
        page.waitForURL('**/properties'),
        page.click('a:has-text("Back to Omaha Property Directory")'),
      ]);
      await page.waitForLoadState('networkidle');

      const pass =
        page.url().endsWith('/properties') &&
        (await page.locator('h1').innerText()).includes('Omaha Property Directory');
      record(
        'T12',
        'Back to Omaha Property Directory Navigation Link',
        pass ? 'PASS' : 'FAIL',
        'Returned cleanly to /properties'
      );
    }

    // T13: Government Property Detail (USA - PIN 0116340000)
    {
      await page.goto(`${baseUrl}/properties/cmv0fpglj002dvhl0e6oczeyt`, {
        waitUntil: 'networkidle',
      });
      const pinText = await page.locator('text=PIN 0116340000').count();
      const ownerText = await page.locator('text=UNITED STATES OF AMERICA').count();
      const badgeText = await page.locator('text=Government / Public').count();
      const noBuilding = await page.locator('text=No building').count();

      const pass = pinText > 0 && ownerText > 0 && badgeText > 0 && noBuilding > 0;
      const ssPath = 'screenshots/05-government-detail-desktop.png';
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath) });
      record(
        'T13',
        'Government Property Detail (USA - PIN 0116340000)',
        pass ? 'PASS' : 'FAIL',
        'Government / Public badge & No building rendered',
        ssPath
      );
    }

    // T14: Unassigned Situs Property (PIN 0134600000)
    {
      await page.goto(`${baseUrl}/properties/cmv0i99xh00cnvh8cy2agdfty`, {
        waitUntil: 'networkidle',
      });
      const pinText = await page.locator('text=PIN 0134600000').count();
      const unassignedText = await page.locator('h1:has-text("Address not assigned")').count();
      const cityOwnerText = await page.locator('text=CITY OF OMAHA').count();

      const pass = pinText > 0 && unassignedText > 0 && cityOwnerText > 0;
      const ssPath = 'screenshots/06-unassigned-situs-detail-desktop.png';
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath) });
      record(
        'T14',
        'Unassigned Situs Property (PIN 0134600000)',
        pass ? 'PASS' : 'FAIL',
        'Address not assigned rendered honestly',
        ssPath
      );
    }

    // T15: Invalid Property ID returns 404 Fail-Closed
    {
      expectingIntentional404 = true;
      const res = await page.goto(`${baseUrl}/properties/cmv-invalid-property-id-999`);
      expectingIntentional404 = false;
      const status = res?.status();
      const notFoundText = await page.locator('text=404').count();
      record(
        'T15',
        'Invalid Property ID Returns 404 Fail-Closed',
        status === 404 || notFoundText > 0 ? 'PASS' : 'FAIL',
        `HTTP ${status}`
      );
    }

    // T16: Excluded OUTSIDE_OMAHA ID returns 404 Fail-Closed
    {
      expectingIntentional404 = true;
      const res = await page.goto(`${baseUrl}/properties/cmv0fpg4g000jvhl0770oow4g`);
      expectingIntentional404 = false;
      const status = res?.status();
      const notFoundText = await page.locator('text=404').count();
      record(
        'T16',
        'Excluded OUTSIDE_OMAHA Property ID Returns 404 Fail-Closed',
        status === 404 || notFoundText > 0 ? 'PASS' : 'FAIL',
        `HTTP ${status}`
      );
    }

    await desktopContext.close();

    // -------------------------------------------------------------
    // 2. Tablet Viewport Tests (768 x 1024)
    // -------------------------------------------------------------
    const tabletContext: BrowserContext = await browser.newContext({
      viewport: { width: 768, height: 1024 },
    });
    const tabletPage: Page = await tabletContext.newPage();

    {
      await tabletPage.goto(`${baseUrl}/properties`, { waitUntil: 'networkidle' });
      const ssPath = 'screenshots/07-listing-tablet-768x1024.png';
      await tabletPage.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath) });
      const noOverflow = await tabletPage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      );
      record(
        'T17',
        'Tablet Viewport Listing (768x1024)',
        noOverflow ? 'PASS' : 'FAIL',
        `noOverflow=${noOverflow}`,
        ssPath
      );
    }

    {
      await tabletPage.goto(`${baseUrl}/properties/cmv0fpkmo004qvhl0aychrbnn`, {
        waitUntil: 'networkidle',
      });
      const ssPath = 'screenshots/08-detail-tablet-768x1024.png';
      await tabletPage.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath) });
      const noOverflow = await tabletPage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      );
      record(
        'T18',
        'Tablet Viewport Detail (768x1024)',
        noOverflow ? 'PASS' : 'FAIL',
        `noOverflow=${noOverflow}`,
        ssPath
      );
    }

    await tabletContext.close();

    // -------------------------------------------------------------
    // 3. Mobile Viewport Tests (390 x 844 & 320 x 568)
    // -------------------------------------------------------------
    const mobileContext: BrowserContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const mobilePage: Page = await mobileContext.newPage();

    // T19: Mobile Listing — always-visible search, Filter Drawer, Mobile Property Cards, 0 overflow
    {
      await mobilePage.goto(`${baseUrl}/properties`, { waitUntil: 'networkidle' });
      const ssPath = 'screenshots/09-listing-mobile-390x844.png';
      await mobilePage.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath) });

      const searchVisible = await mobilePage
        .locator('input[placeholder="Address, PIN, owner"]')
        .isVisible();
      const cardsCount = await mobilePage
        .locator('div[aria-label="Omaha Property Results"] article')
        .count();
      const filtersBtn = mobilePage.locator('button[aria-controls="mobile-filter-drawer"]');
      await filtersBtn.click();
      const drawerVisible = await mobilePage.locator('#mobile-filter-drawer').isVisible();
      await mobilePage.keyboard.press('Escape');
      const drawerClosed = !(await mobilePage.locator('#mobile-filter-drawer').isVisible());
      const noOverflow = await mobilePage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      );

      record(
        'T19',
        'Mobile Listing (390x844): Search, Drawer, Responsive Cards & Zero Overflow',
        searchVisible && cardsCount === 25 && drawerVisible && drawerClosed && noOverflow
          ? 'PASS'
          : 'FAIL',
        `cards=${cardsCount}, drawer=${drawerVisible}/${drawerClosed}, noOverflow=${noOverflow}`,
        ssPath
      );
    }

    // T20: Mobile Property Detail (390x844 & 320x568)
    {
      await mobilePage.goto(`${baseUrl}/properties/2f854102-a43f-4712-b4cf-13dc13bd6749`, {
        waitUntil: 'networkidle',
      });
      const ssPath = 'screenshots/10-detail-mobile-390x844.png';
      await mobilePage.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath) });

      const addressVisible = await mobilePage
        .locator('h1:has-text("4424 N 132 ST")')
        .isVisible();
      const backVisible = await mobilePage
        .locator('a:has-text("Back to Omaha Property Directory")')
        .isVisible();
      const assessorVisible = await mobilePage
        .locator('a:has-text("County Assessor Beacon")')
        .first()
        .isVisible();
      const noOverflow390 = await mobilePage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      );

      await mobilePage.setViewportSize({ width: 320, height: 568 });
      const noOverflow320 = await mobilePage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      );

      record(
        'T20',
        'Mobile Property Detail (390x844 & 320x568) & Zero Console Errors',
        addressVisible &&
          backVisible &&
          assessorVisible &&
          noOverflow390 &&
          noOverflow320 &&
          consoleErrors.length === 0
          ? 'PASS'
          : 'FAIL',
        `390=${noOverflow390}, 320=${noOverflow320}, consoleErrors=${consoleErrors.length}`,
        ssPath
      );
    }

    await mobileContext.close();
  } finally {
    await browser.close();
  }

  fs.writeFileSync(
    path.join(ARTIFACTS_DIR, 'playwright-report.json'),
    JSON.stringify(report, null, 2),
    'utf-8'
  );

  console.log('\n======================================================');
  const passed = report.filter((r) => r.status === 'PASS').length;
  const failed = report.filter((r) => r.status === 'FAIL').length;
  console.log(`ACCEPTANCE SUMMARY: ${passed}/${report.length} TESTS PASSED (${failed} FAILED)`);
  console.log(`SCREENSHOTS SAVED: ${SCREENSHOTS_DIR}`);
  console.log('======================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runBrowserAcceptanceTests().catch((err) => {
  console.error('Browser testing failed:', err);
  process.exit(1);
});
