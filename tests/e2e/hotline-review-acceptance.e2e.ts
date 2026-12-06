import { chromium, Browser, BrowserContext } from '@playwright/test';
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

async function runHotlineReviewBrowserSuite() {
  console.log('=== DEALBEACON STAGE 18 HOTLINE REVIEW WORKSPACE BROWSER ACCEPTANCE SUITE ===\n');
  const baseUrl = process.env.E2E_BASE_URL || 'http://127.0.0.1:3000';
  const cookieDomain = new URL(baseUrl).hostname;
  console.log(`Target: ${baseUrl}\n`);

  const browser: Browser = await chromium.launch({ headless: true });

  try {
    // -------------------------------------------------------------
    // Test Set A: Unauthorized User Access Control (Fail-Closed)
    // -------------------------------------------------------------
    {
      const investorContext: BrowserContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      await investorContext.addCookies([
        {
          name: 'dealbeacon_role',
          value: 'INVESTOR',
          domain: cookieDomain,
          path: '/',
        },
      ]);
      const page = await investorContext.newPage();
      await page.goto(`${baseUrl}/admin/hotline-review`, { waitUntil: 'networkidle' });

      const lockTitleCount = await page
        .locator('h1:has-text("Administrator Access Restricted")')
        .count();
      const candidateListCount = await page
        .locator('text=Candidate Association Audit')
        .count();
      const hasRestrictedNotice = lockTitleCount > 0 && candidateListCount === 0;

      const ssPath = 'screenshots/21-hotline-review-unauthorized-desktop.png';
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath) });
      record(
        'R01',
        'Unauthorized Access Fails Closed (INVESTOR role cannot view candidates)',
        hasRestrictedNotice ? 'PASS' : 'FAIL',
        `Restricted notice: ${lockTitleCount}, Candidate inspector: ${candidateListCount}`,
        ssPath
      );
      await investorContext.close();
    }

    // -------------------------------------------------------------
    // Test Set B: Admin Cookie Behavior (Production Fail-Closed vs. Local Dev Workspace)
    // -------------------------------------------------------------
    const adminContext: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    await adminContext.addCookies([
      {
        name: 'dealbeacon_role',
        value: 'ADMIN',
        domain: cookieDomain,
        path: '/',
      },
    ]);
    const page = await adminContext.newPage();

    const startTime = performance.now();
    await page.goto(`${baseUrl}/admin/hotline-review`, { waitUntil: 'networkidle' });
    const loadTimeMs = Math.round(performance.now() - startTime);

    const h1Text = await page.locator('h1').innerText();
    const isProductionFailClosed = h1Text.includes('Administrator Access Restricted');

    if (isProductionFailClosed) {
      // Production build MUST reject cookie-based ADMIN escalation (security invariant)
      const prodCopy = await page
        .locator('text=In production environments, this administrative route fails closed')
        .count();
      const candidateListCount = await page
        .locator('text=Candidate Association Audit')
        .count();

      const ssPath = 'screenshots/22-hotline-review-prod-failclosed-desktop.png';
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath) });
      record(
        'R02',
        'Production Build Fail-Closed Security Check (ADMIN cookie rejected outside dev)',
        prodCopy > 0 && candidateListCount === 0 ? 'PASS' : 'FAIL',
        `h1: "${h1Text}", prodCopy: ${prodCopy}, leakedInspector: ${candidateListCount}`,
        ssPath
      );
    } else {
      // Local development workspace full verification
      const isWorkspaceLoaded = h1Text.includes('Hotline Candidate Review Workspace');
      const ssPath = 'screenshots/22-hotline-review-authorized-desktop.png';
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, ssPath) });
      record(
        'R02',
        'Authorized Local Dev Admin Workspace Cold-Load',
        isWorkspaceLoaded ? 'PASS' : 'FAIL',
        `h1: "${h1Text}", loadTime: ${loadTimeMs}ms`,
        ssPath
      );

      // R03: 50-Record Validation Sample Loaded by Default
      const showingText = await page.locator('text=/Showing \\d+ of \\d+ records/').innerText();
      const sampleBadges = await page.locator('text=50-Sample').count();
      record(
        'R03',
        '50-Record Stratified Validation Sample Loaded by Default',
        showingText.startsWith('Showing 50 of') && sampleBadges >= 1 ? 'PASS' : 'FAIL',
        `"${showingText}", 50-Sample badges: ${sampleBadges}`
      );

      // R04: Filter Switching (Dual Evidence Filter)
      await page.locator('button:has-text("Dual Evidence")').click();
      await page.waitForTimeout(200);
      const dualBadges = await page.locator('text=DUAL_EVIDENCE').count();
      record(
        'R04',
        'Classification Filter Switching (Dual Evidence)',
        dualBadges >= 1 ? 'PASS' : 'FAIL',
        `Dual badges visible: ${dualBadges}`
      );

      // R05: No Approval or Mutation Actions Exist
      const approveButtons = await page.locator('button:has-text("Approve")').count();
      const saveButtons = await page.locator('button:has-text("Save Match")').count();
      const linkButtons = await page.locator('button:has-text("Link Parcel")').count();
      const deleteButtons = await page.locator('button:has-text("Delete")').count();
      record(
        'R05',
        'Strict No-Write Invariant in UI (Zero approve/link/mutate actions)',
        approveButtons === 0 && saveButtons === 0 && linkButtons === 0 && deleteButtons === 0
          ? 'PASS'
          : 'FAIL',
        `Approve=${approveButtons}, Save=${saveButtons}, Link=${linkButtons}, Delete=${deleteButtons}`
      );
    }

    await adminContext.close();

    console.log('\n======================================================');
    const passed = report.filter((r) => r.status === 'PASS').length;
    const failed = report.filter((r) => r.status === 'FAIL').length;
    console.log(
      `HOTLINE REVIEW BROWSER SUITE SUMMARY: ${passed}/${report.length} TESTS PASSED (${failed} FAILED)`
    );
    console.log(`SCREENSHOTS SAVED: ${SCREENSHOTS_DIR}`);
    console.log('======================================================\n');

    if (failed > 0) {
      process.exit(1);
    }
  } finally {
    await browser.close();
  }
}

runHotlineReviewBrowserSuite().catch((err) => {
  console.error('Browser suite failed:', err);
  process.exit(1);
});
