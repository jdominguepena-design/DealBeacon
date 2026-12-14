import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InvestorResearchPanel } from '@/components/research/InvestorResearchPanel';
import { QuickSaveButton } from '@/components/research/QuickSaveButton';
import { SavedPropertiesDashboard } from '@/components/research/SavedPropertiesDashboard';
import type { SavedPropertiesListResult } from '@/lib/repositories/investor-research-repository';
import {
  clearResearchSyncStore,
  getResearchSyncVersion,
  getSavedPropertySyncEntry,
  hasSavedListSyncDiscrepancy,
  recordPropertyNoteCountMutation,
  recordSavedPropertyMutation,
  subscribeResearchSync,
} from '@/lib/research/sync-store';

function runUiRegressionTests() {
  console.log('Running Stage 20b.2 Investor Research UI Regression Suite...');
  let passed = 0;

  // 1. InvestorResearchPanel — Guest View
  {
    const html = renderToStaticMarkup(
      React.createElement(InvestorResearchPanel, {
        propertyId: 'prop-omaha-1',
        isAuthenticated: false,
        initialSaved: null,
        initialNotes: [],
      })
    );
    assert.match(html, /Private Investor Research/);
    assert.match(html, /Your Account Only/);
    assert.match(html, /separate from Douglas County public records/i);
    assert.match(html, /\/login\?next=%2Fproperties%2Fprop-omaha-1/);
    assert.match(html, /\/register\?next=%2Fproperties%2Fprop-omaha-1/);
    assert.doesNotMatch(html, /detail-lead-status/, 'Guest view must not render private status controls');
    assert.doesNotMatch(html, /new-private-note/, 'Guest view must not render note composer');
    passed++;
    console.log('  [PASS] 1. InvestorResearchPanel guest view directs to login and hides private controls');
  }

  // 2. InvestorResearchPanel — Authenticated Unsaved with Preserved Notes + XSS Escaping + Unverified Notice
  {
    const xssPayload = '<script>alert("xss")</script> Check roof condition';
    const html = renderToStaticMarkup(
      React.createElement(InvestorResearchPanel, {
        propertyId: 'prop-omaha-1',
        isAuthenticated: true,
        emailVerified: false,
        initialSaved: null,
        initialNotes: [
          {
            id: 'note-1',
            propertyId: 'prop-omaha-1',
            content: xssPayload,
            createdAt: '2026-12-10T15:00:00.000Z',
            updatedAt: '2026-12-10T15:00:00.000Z',
          },
        ],
      })
    );
    assert.match(html, /Email verification pending/);
    assert.match(html, /Save Property/);
    assert.match(html, /Private Notes \(1\)/, 'Notes must remain accessible even when property is unsaved');
    assert.doesNotMatch(html, /<script>alert\("xss"\)<\/script>/, 'Must never inject raw HTML/script in notes');
    assert.match(html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/, 'Note text must be safely HTML-escaped');
    passed++;
    console.log('  [PASS] 2. InvestorResearchPanel preserves notes while unsaved, shows unverified banner, and escapes XSS');
  }

  // 3. InvestorResearchPanel — Authenticated Saved View (Lead Status & Priority Options)
  {
    const html = renderToStaticMarkup(
      React.createElement(InvestorResearchPanel, {
        propertyId: 'prop-omaha-1',
        isAuthenticated: true,
        emailVerified: true,
        initialSaved: {
          id: 'save-1',
          propertyId: 'prop-omaha-1',
          status: 'CONTACTING',
          priority: 'URGENT',
          createdAt: '2026-12-10T15:00:00.000Z',
          updatedAt: '2026-12-10T16:00:00.000Z',
        },
        initialNotes: [],
      })
    );
    assert.match(html, /Saved to Workspace \(Unsave\)/);
    assert.match(html, /detail-lead-status/);
    assert.match(html, /detail-priority/);
    assert.match(html, /Contacting/);
    assert.match(html, /Urgent/);
    assert.doesNotMatch(html, /Email verification pending/);
    assert.doesNotMatch(html, /userId/i, 'Must not expose internal userId in rendered HTML');
    passed++;
    console.log('  [PASS] 3. InvestorResearchPanel saved view renders LeadStatus/Priority controls cleanly');
  }

  // 4. QuickSaveButton — Guest Link vs Authenticated Saved/Unsaved Toggle
  {
    const guestHtml = renderToStaticMarkup(
      React.createElement(QuickSaveButton, {
        propertyId: 'prop-omaha-1',
        isAuthenticated: false,
        initialSaved: false,
        returnPath: '/properties?zip=68104',
      })
    );
    assert.match(guestHtml, /<a\b[^>]*href="\/login\?next=%2Fproperties%3Fzip%3D68104"/);
    assert.doesNotMatch(guestHtml, /<button/, 'Guest QuickSaveButton must redirect to login instead of mutating');

    const authedSavedHtml = renderToStaticMarkup(
      React.createElement(QuickSaveButton, {
        propertyId: 'prop-omaha-1',
        isAuthenticated: true,
        initialSaved: true,
        initialStatus: 'INTERESTED',
      })
    );
    assert.match(authedSavedHtml, /aria-pressed="true"/);
    assert.match(authedSavedHtml, /Interested/);

    const authedUnsavedHtml = renderToStaticMarkup(
      React.createElement(QuickSaveButton, {
        propertyId: 'prop-omaha-1',
        isAuthenticated: true,
        initialSaved: false,
      })
    );
    assert.match(authedUnsavedHtml, /aria-pressed="false"/);
    assert.match(authedUnsavedHtml, />Save</);
    passed++;
    console.log('  [PASS] 4. QuickSaveButton handles guest redirect and authenticated saved/unsaved states');
  }

  // 5. SavedPropertiesDashboard — Empty States & Populated Provenance/XSS Guardrails
  {
    const emptyResult: SavedPropertiesListResult = {
      items: [],
      meta: {
        page: 1,
        pageSize: 25,
        totalRecords: 0,
        totalPages: 0,
        hasPreviousPage: false,
        hasNextPage: false,
      },
      statusCounts: {
        NEW: 0,
        RESEARCHING: 0,
        CONTACTING: 0,
        FOLLOW_UP: 0,
        INTERESTED: 0,
        NOT_INTERESTED: 0,
        CLOSED_DEAL: 0,
      },
      totalSavedCount: 0,
    };
    const emptyHtml = renderToStaticMarkup(
      React.createElement(SavedPropertiesDashboard, { initialData: emptyResult })
    );
    assert.match(emptyHtml, /No Saved Properties Yet/);
    assert.match(emptyHtml, /Explore Omaha Property Directory/);
    assert.match(emptyHtml, /Private Investor Workspace/);

    const populatedResult: SavedPropertiesListResult = {
      items: [
        {
          id: 'sp-1',
          propertyId: 'prop-1',
          status: 'RESEARCHING',
          priority: 'HIGH',
          createdAt: '2026-12-10T15:00:00.000Z',
          updatedAt: '2026-12-11T15:00:00.000Z',
          noteCount: 2,
          latestNotePreview: '<img src=x onerror=alert(1)> Roof inspected',
          property: {
            id: 'prop-1',
            parcelId: '0123456789',
            address: '1234 DODGE ST',
            hasAuthoritativeAddress: true,
            city: 'OMAHA',
            state: 'NE',
            zip: '68102',
            propertyType: 'SINGLE_FAMILY',
            yearBuilt: 1954,
            squareFeet: 1850,
            ownerName: 'OMAHA OWNER LLC',
            assessment: {
              totalAssessedValue: 215000,
              assessmentYear: 2026,
              valuationState: 'ASSESSED_POSITIVE',
            },
          },
        },
        {
          id: 'sp-2',
          propertyId: 'prop-2',
          status: 'NEW',
          priority: 'NORMAL',
          createdAt: '2026-12-10T15:00:00.000Z',
          updatedAt: '2026-12-10T15:00:00.000Z',
          noteCount: 0,
          latestNotePreview: null,
          property: {
            id: 'prop-2',
            parcelId: '0987654321',
            address: '5678 MAPLE ST',
            hasAuthoritativeAddress: true,
            city: 'OMAHA',
            state: 'NE',
            zip: '68104',
            propertyType: 'VACANT_LOT',
            yearBuilt: null,
            squareFeet: null,
            ownerName: null,
            assessment: {
              totalAssessedValue: null,
              assessmentYear: null,
              valuationState: 'UNMATCHED',
            },
          },
        },
      ],
      meta: {
        page: 1,
        pageSize: 25,
        totalRecords: 2,
        totalPages: 1,
        hasPreviousPage: false,
        hasNextPage: false,
      },
      statusCounts: {
        NEW: 1,
        RESEARCHING: 1,
        CONTACTING: 0,
        FOLLOW_UP: 0,
        INTERESTED: 0,
        NOT_INTERESTED: 0,
        CLOSED_DEAL: 0,
      },
      totalSavedCount: 2,
    };

    const popHtml = renderToStaticMarkup(
      React.createElement(SavedPropertiesDashboard, { initialData: populatedResult })
    );
    assert.match(popHtml, /1234 DODGE ST/);
    assert.match(popHtml, /\$215,000/);
    assert.match(popHtml, /2026 assessed \(not market\)/);
    assert.match(popHtml, /Unmatched/);
    assert.match(popHtml, /2 notes/);
    assert.doesNotMatch(popHtml, /<img src=x onerror=alert\(1\)>/, 'Note preview must escape raw HTML');
    assert.match(popHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);
    passed++;
    console.log('  [PASS] 5. SavedPropertiesDashboard renders empty, populated, assessment provenance & escaped notes');

    // 6. SavedPropertiesDashboard — Accessibility Semantics (Group + aria-pressed + Mobile Label IDs)
    assert.match(
      popHtml,
      /role="group"[^>]*aria-label="Filter saved properties by lead status"/,
      'Lead-status filters must use role="group" with an accessible label'
    );
    assert.doesNotMatch(
      popHtml,
      /role="tablist"|role="tab"|aria-selected=/,
      'Lead-status filter buttons must not use invalid tablist/tab semantics without tabpanels'
    );
    assert.match(popHtml, /aria-pressed="true"/, 'Active lead-status filter button must expose aria-pressed="true"');
    assert.match(popHtml, /aria-pressed="false"/, 'Inactive lead-status filter buttons must expose aria-pressed="false"');
    assert.match(popHtml, /<label[^>]*for="saved-mobile-status-sp-1"[^>]*>Lead Status<\/label>/);
    assert.match(popHtml, /<select[^>]*id="saved-mobile-status-sp-1"/);
    assert.match(popHtml, /<label[^>]*for="saved-mobile-priority-sp-1"[^>]*>Priority<\/label>/);
    assert.match(popHtml, /<select[^>]*id="saved-mobile-priority-sp-1"/);
    assert.match(popHtml, /<label[^>]*for="saved-mobile-status-sp-2"[^>]*>Lead Status<\/label>/);
    assert.match(popHtml, /<select[^>]*id="saved-mobile-status-sp-2"/);
    passed++;
    console.log('  [PASS] 6. SavedPropertiesDashboard uses role="group"/aria-pressed and unique mobile label/select IDs');
  }

  // 7. Cross-Route Research Sync Store — Mutation Propagation, Discrepancy Detection & 401/Guest Clear
  {
    clearResearchSyncStore();
    let notifications = 0;
    const unsubscribe = subscribeResearchSync(() => {
      notifications += 1;
    });

    const v0 = getResearchSyncVersion();
    const v1 = recordSavedPropertyMutation('prop-sync-1', {
      isSaved: true,
      savedRecord: {
        id: 'sp-sync-1',
        propertyId: 'prop-sync-1',
        status: 'FOLLOW_UP',
        priority: 'HIGH',
        createdAt: '2026-12-14T10:00:00.000Z',
        updatedAt: '2026-12-14T10:05:00.000Z',
      },
    });
    assert.ok(v1 > v0, 'Version must monotonically increment on mutation');
    assert.equal(notifications, 1, 'Subscribers must be notified on mutation');

    const entry = getSavedPropertySyncEntry('prop-sync-1');
    assert.equal(entry?.isSaved, true);
    assert.equal(entry?.status, 'FOLLOW_UP');
    assert.equal(entry?.priority, 'HIGH');

    // Fresh server list matching sync store -> zero discrepancy (no redundant refetch)
    assert.equal(
      hasSavedListSyncDiscrepancy(
        [{ propertyId: 'prop-sync-1', status: 'FOLLOW_UP', priority: 'HIGH', noteCount: 0 }],
        { status: 'ALL', priority: 'ALL', q: '', page: 1 }
      ),
      false
    );

    // Stale cached list with old status -> discrepancy detected
    assert.equal(
      hasSavedListSyncDiscrepancy(
        [{ propertyId: 'prop-sync-1', status: 'NEW', priority: 'HIGH', noteCount: 0 }],
        { status: 'ALL', priority: 'ALL', q: '', page: 1 }
      ),
      true
    );

    // Note count mutation detected on stale cached list
    recordPropertyNoteCountMutation('prop-sync-1', 2);
    assert.equal(
      hasSavedListSyncDiscrepancy(
        [{ propertyId: 'prop-sync-1', status: 'FOLLOW_UP', priority: 'HIGH', noteCount: 0 }],
        { status: 'ALL', priority: 'ALL', q: '', page: 1 }
      ),
      true
    );

    // Unsave detected when cached list still holds property, and cleared once removed
    recordSavedPropertyMutation('prop-sync-1', { isSaved: false, savedRecord: null });
    assert.equal(
      hasSavedListSyncDiscrepancy(
        [{ propertyId: 'prop-sync-1', status: 'FOLLOW_UP', priority: 'HIGH', noteCount: 2 }],
        { status: 'ALL', priority: 'ALL', q: '', page: 1 }
      ),
      true
    );
    assert.equal(
      hasSavedListSyncDiscrepancy([], { status: 'ALL', priority: 'ALL', q: '', page: 1 }),
      false
    );

    // Clear resets store cleanly on 401 / unauthenticated view
    clearResearchSyncStore();
    assert.equal(getSavedPropertySyncEntry('prop-sync-1'), undefined);
    unsubscribe();
    passed++;
    console.log('  [PASS] 7. Cross-route sync store tracks mutations, detects stale snapshots, and clears cleanly');
  }

  console.log(`\nStage 20b.2 UI Regression Suite: ${passed}/7 passed.`);
}

runUiRegressionTests();
