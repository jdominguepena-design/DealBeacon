import {
  PropertyEventDTO,
  OwnershipRecordDTO,
  TaxRecordDTO,
  CodeViolationDTO,
  CodeEnforcementPublisherContext,
  SignalDTO,
} from '@/types';
import { assessCodeViolation } from '../code-enforcement/freshness';

export interface TimelineSynthesisContext {
  propertyId: string;
  ownership?: OwnershipRecordDTO | null;
  taxRecords?: TaxRecordDTO[];
  codeViolations?: CodeViolationDTO[];
  signals?: SignalDTO[];
  codeEnforcementPublisherContext?: CodeEnforcementPublisherContext | null;
  referenceDate?: Date;
}

/**
 * Synthesizes chronological PropertyEvent objects from underlying records and signals.
 * Guardrail compliance: Timeline remains a derived presentation layer; SourceRecord/Signals are ground truth.
 */
export function synthesizePropertyTimeline(
  context: TimelineSynthesisContext
): PropertyEventDTO[] {
  const events: PropertyEventDTO[] = [];

  // 1. Ownership Events (Purchase / Transfer)
  if (context.ownership?.purchaseDate) {
    events.push({
      id: `evt-purchase-${context.propertyId}`,
      propertyId: context.propertyId,
      eventDate: new Date(context.ownership.purchaseDate).toISOString(),
      eventType: 'PURCHASE',
      title: 'Property Acquired',
      description: `Acquired by ${context.ownership.ownerName} for ${
        context.ownership.purchasePrice
          ? '$' + context.ownership.purchasePrice.toLocaleString()
          : 'an undisclosed consideration'
      }${context.ownership.deedType ? ` via ${context.ownership.deedType}` : ''}.`,
      severity: 'INFO',
      sourceRecordId: null,
      createdAt: new Date().toISOString(),
    });
  }

  // 2. Ownership Mailing Change / Absentee Detection Event
  if (context.ownership?.isAbsentee) {
    events.push({
      id: `evt-absentee-${context.propertyId}`,
      propertyId: context.propertyId,
      eventDate: context.ownership.createdAt || new Date().toISOString(),
      eventType: 'MAILING_CHANGE',
      title: 'Absentee Owner Designation (Inferred)',
      description: `Owner tax billing address recorded at ${context.ownership.mailingAddress}, ${context.ownership.mailingCity}, ${context.ownership.mailingState} ${context.ownership.mailingZip}.`,
      severity: 'WARNING',
      sourceRecordId: null,
      createdAt: new Date().toISOString(),
    });
  }

  // 3. Tax Records & Delinquencies
  if (context.taxRecords) {
    for (const tax of context.taxRecords) {
      if (tax.isDelinquent) {
        events.push({
          id: `evt-tax-${tax.id}`,
          propertyId: context.propertyId,
          eventDate: new Date(tax.createdAt).toISOString(),
          eventType: 'TAX_DELINQUENCY',
          title: `Douglas County Tax Delinquency (Tax Year ${tax.taxYear})`,
          description: `Unpaid tax balance of $${tax.amountDelinquent.toLocaleString()} reported by Douglas County Treasurer. Delinquent for ${
            tax.delinquentYears
          } tax year(s).`,
          severity: 'DANGER',
          sourceRecordId: null,
          createdAt: tax.createdAt,
        });
      }
    }
  }

  // 4. Code Enforcement Violations (provenance-aware; real municipal event dates only)
  if (context.codeViolations) {
    for (const code of context.codeViolations) {
      const assessment = assessCodeViolation(code, {
        publisherContext: context.codeEnforcementPublisherContext,
        referenceDate: context.referenceDate,
      });

      // Prefer official municipal dates; never substitute ingestion createdAt when an official date exists
      const officialDateSource =
        code.openedDate ||
        code.violationDate ||
        code.initialInspectionDate ||
        code.lastUpdatedSource;
      const eventDateIso = officialDateSource
        ? new Date(officialDateSource).toISOString()
        : new Date(code.createdAt).toISOString();

      let titlePrefix = 'City Code Case Filed';
      if (assessment.evidenceTier === 'OFFICIALLY_CLOSED') {
        titlePrefix = 'Historical City Code Case (Closed)';
      } else if (assessment.evidenceTier === 'HISTORICAL_UNCONFIRMED_STAGE') {
        titlePrefix = 'Historical City Code Case (2024 Extract Only)';
      } else if (assessment.evidenceTier === 'PREVIOUSLY_IN_ACTIVE_FEED_UNCONFIRMED') {
        titlePrefix = 'Prior Active-Feed Code Case (Closure Unconfirmed)';
      } else if (assessment.evidenceTier === 'LATEST_ACTIVE_FEED') {
        titlePrefix = 'City Code Case (In Latest Active Feed)';
      }

      let severity: PropertyEventDTO['severity'] = 'INFO';
      if (assessment.evidenceTier === 'LATEST_ACTIVE_FEED') {
        severity =
          assessment.isSevereCase || code.severity === 'CRITICAL'
            ? 'DANGER'
            : code.severity === 'HIGH'
            ? 'WARNING'
            : 'INFO';
      } else if (
        assessment.evidenceTier === 'PREVIOUSLY_IN_ACTIVE_FEED_UNCONFIRMED' ||
        assessment.evidenceTier === 'HISTORICAL_UNCONFIRMED_STAGE'
      ) {
        severity = 'WARNING';
      } else {
        severity = 'INFO';
      }

      events.push({
        id: `evt-code-${code.id}`,
        propertyId: context.propertyId,
        eventDate: eventDateIso,
        eventType: 'CODE_VIOLATION',
        title: `${titlePrefix} (#${code.caseNumber})`,
        description: `Source: ${assessment.sourceDisplayLabel}. ${assessment.feedBadgeLabel} | ${assessment.officialStageLabel}. Type: ${(
          code.caseType ||
          code.violationType ||
          'Housing Inspection'
        ).replace(/_/g, ' ')}.${code.description ? ` ${code.description}` : ''}${
          code.inspectorNotes ? ` — Notes: ${code.inspectorNotes}` : ''
        }`,
        severity,
        sourceRecordId: code.latestSourceRecordId ?? null,
        createdAt: code.createdAt,
      });
    }
  }

  // 5. Standalone Signals (e.g. Vacancy, Repeat Violator)
  if (context.signals) {
    for (const sig of context.signals) {
      if (
        sig.signalType === 'VACANCY_INDICATOR' ||
        sig.signalType === 'REPEAT_VIOLATOR'
      ) {
        events.push({
          id: `evt-sig-${sig.id}`,
          propertyId: context.propertyId,
          eventDate: new Date(sig.eventDate).toISOString(),
          eventType: sig.signalType,
          title:
            sig.signalType === 'VACANCY_INDICATOR'
              ? 'Property Vacancy Indicator Flagged'
              : 'Repeat Distress Pattern Flagged',
          description: `Signal score weight: +${sig.scoreContribution} pts. Source: ${sig.sourceType}.`,
          severity: sig.severity === 'HIGH' || sig.severity === 'CRITICAL' ? 'DANGER' : 'WARNING',
          sourceRecordId: sig.sourceRecordId,
          createdAt: sig.discoveredAt,
        });
      }
    }
  }

  // Sort descending by eventDate (most recent first)
  return events.sort(
    (a, b) => new Date(b.eventDate).getTime() - new Date(a.eventDate).getTime()
  );
}
