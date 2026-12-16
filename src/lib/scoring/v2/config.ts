import type { ScoreCategoryV2, ScoreTierV2 } from './types';

export interface ScoringRuleV2 {
  id: string;
  category: ScoreCategoryV2;
  label: string;
  points: number;
  description: string;
}

export interface ScoringConfigV2 {
  scoreVersion: string;
  maxScore: number;
  repeatViolationWindowDays: number;
  categories: {
    CODE_ENFORCEMENT: {
      maxPoints: number;
      rules: {
        CODE_ACTIVE_SEVERE_FRESH: ScoringRuleV2;
        CODE_ACTIVE_SEVERE_STALE: ScoringRuleV2;
        CODE_ACTIVE_CONFIRMED_FRESH: ScoringRuleV2;
        CODE_ACTIVE_CONFIRMED_STALE: ScoringRuleV2;
        CODE_ACTIVE_PENDING_FRESH: ScoringRuleV2;
        CODE_ACTIVE_PENDING_STALE: ScoringRuleV2;
        CODE_ABSENT_ACTIVE_SEVERE: ScoringRuleV2;
        CODE_ABSENT_ACTIVE_UNCONFIRMED: ScoringRuleV2;
        CODE_HISTORICAL_OPEN_SEVERE: ScoringRuleV2;
        CODE_HISTORICAL_OPEN_STANDARD: ScoringRuleV2;
        CODE_HISTORICAL_OPEN_PENDING: ScoringRuleV2;
        CODE_REPEAT_ACTIVE_24M_FRESH: ScoringRuleV2;
        CODE_REPEAT_ACTIVE_24M_STALE: ScoringRuleV2;
        CODE_REPEAT_HISTORICAL_24M: ScoringRuleV2;
        VACANCY_ACTIVE_FRESH: ScoringRuleV2;
        VACANCY_ACTIVE_STALE: ScoringRuleV2;
        VACANCY_SAME_CASE_CAPPED_FRESH: ScoringRuleV2;
        VACANCY_SAME_CASE_CAPPED_STALE: ScoringRuleV2;
        VACANCY_HISTORICAL_OPEN: ScoringRuleV2;
        VACANCY_HISTORICAL_SAME_CASE_CAPPED: ScoringRuleV2;
      };
    };
    TAX_SALE_HISTORY: {
      maxPoints: number;
      /** Configurable minimum certificate dollar amount for substantive weighting (default $100) */
      nominalCertificateThresholdDollars: number;
      /** Roll years <= this age relative to reference year receive recent-roll weight */
      recentRollMaxAgeYears: number;
      /** Roll years <= this age (and > recentRollMaxAgeYears) receive older-roll weight */
      olderRollMaxAgeYears: number;
      rules: {
        TAX_SALE_RECENT_ROLL: ScoringRuleV2;
        TAX_SALE_OLDER_ROLL: ScoringRuleV2;
        TAX_SALE_AGED_OR_UNSPECIFIED_ROLL: ScoringRuleV2;
        TAX_SALE_MULTI_YEAR_APPEARANCE: ScoringRuleV2;
        TAX_SALE_NOMINAL_CERTIFICATE_CAPPED: ScoringRuleV2;
      };
    };
    OWNERSHIP_AND_TENURE: {
      maxPoints: number;
      /** Lower cap when neither verified code enforcement nor tax-sale history is present */
      standaloneMaxPoints: number;
      longTenureMinYears: number;
      mediumTenureMinYears: number;
      rules: {
        OWNER_OUT_OF_STATE: ScoringRuleV2;
        OWNER_ABSENTEE_IN_STATE: ScoringRuleV2;
        TRANSFER_TENURE_LONG: ScoringRuleV2;
        TRANSFER_TENURE_MEDIUM: ScoringRuleV2;
      };
    };
    SIGNAL_RECENCY: {
      maxPoints: number;
      rules: {
        RECENCY_UNDER_30_DAYS: ScoringRuleV2;
        RECENCY_31_TO_90_DAYS: ScoringRuleV2;
        RECENCY_91_TO_180_DAYS: ScoringRuleV2;
      };
    };
    SIGNAL_CONVERGENCE: {
      maxPoints: number;
      rules: {
        CONVERGENCE_THREE_WAY: ScoringRuleV2;
        CONVERGENCE_TWO_WAY: ScoringRuleV2;
      };
    };
  };
  completenessRubric: {
    assessmentSnapshotPoints: number;
    validTransferDatePoints: number;
    resolvedAbsenteeStatusPoints: number;
    resolvedOutOfStateStatusPoints: number;
    highThreshold: number;
    mediumThreshold: number;
  };
  tiers: {
    highSignalMinScore: number;
    moderateSignalMinScore: number;
    mildSignalMinScore: number;
    labels: Record<ScoreTierV2, string>;
  };
  nonInvestablePropertyTypes: readonly string[];
  nonInvestableCountyClasses: readonly string[];
  disclaimer: string;
}

export const SCORING_CONFIG_V2: ScoringConfigV2 = {
  scoreVersion: '2.0.0',
  maxScore: 100,
  repeatViolationWindowDays: 730, // 24 months
  categories: {
    CODE_ENFORCEMENT: {
      maxPoints: 45,
      rules: {
        CODE_ACTIVE_SEVERE_FRESH: {
          id: 'CODE_ACTIVE_SEVERE_FRESH',
          category: 'CODE_ENFORCEMENT',
          label: 'Severe / Demolition Code Case (Latest Active Feed — Fresh Publisher)',
          points: 28,
          description:
            'Demolition order, condemnation, or critical structural code case present in a fresh City of Omaha active-feed snapshot.',
        },
        CODE_ACTIVE_SEVERE_STALE: {
          id: 'CODE_ACTIVE_SEVERE_STALE',
          category: 'CODE_ENFORCEMENT',
          label: 'Severe / Demolition Code Case (Latest Active Feed — Stale Publisher)',
          points: 22,
          description:
            'Demolition order, condemnation, or critical structural code case in the latest imported active snapshot, discounted because municipal publisher data is >30 days old or unverified.',
        },
        CODE_ACTIVE_CONFIRMED_FRESH: {
          id: 'CODE_ACTIVE_CONFIRMED_FRESH',
          category: 'CODE_ENFORCEMENT',
          label: 'Confirmed Code Violation (Latest Active Feed — Fresh Publisher)',
          points: 20,
          description:
            'Confirmed municipal housing violation or legal citation present in a fresh City of Omaha active-feed snapshot.',
        },
        CODE_ACTIVE_CONFIRMED_STALE: {
          id: 'CODE_ACTIVE_CONFIRMED_STALE',
          category: 'CODE_ENFORCEMENT',
          label: 'Confirmed Code Violation (Latest Active Feed — Stale Publisher)',
          points: 15,
          description:
            'Confirmed municipal housing violation or legal citation in the latest imported active snapshot, discounted because municipal publisher data is >30 days old or unverified.',
        },
        CODE_ACTIVE_PENDING_FRESH: {
          id: 'CODE_ACTIVE_PENDING_FRESH',
          category: 'CODE_ENFORCEMENT',
          label: 'Pending Inspection Case (Latest Active Feed — Fresh Publisher)',
          points: 7,
          description:
            'Inspection-pending municipal case in a fresh active-feed snapshot (violation not yet confirmed; does not unlock convergence bonus).',
        },
        CODE_ACTIVE_PENDING_STALE: {
          id: 'CODE_ACTIVE_PENDING_STALE',
          category: 'CODE_ENFORCEMENT',
          label: 'Pending Inspection Case (Latest Active Feed — Stale Publisher)',
          points: 5,
          description:
            'Inspection-pending municipal case in the latest imported active snapshot with stale or unverified publisher freshness (violation not yet confirmed).',
        },
        CODE_ABSENT_ACTIVE_SEVERE: {
          id: 'CODE_ABSENT_ACTIVE_SEVERE',
          category: 'CODE_ENFORCEMENT',
          label: 'Prior Active-Feed Severe Case (Absent From Latest Snapshot — Closure Unconfirmed)',
          points: 6,
          description:
            'Previously observed severe/demolition case absent from a later active snapshot; absence does not prove official closure.',
        },
        CODE_ABSENT_ACTIVE_UNCONFIRMED: {
          id: 'CODE_ABSENT_ACTIVE_UNCONFIRMED',
          category: 'CODE_ENFORCEMENT',
          label: 'Prior Active-Feed Case (Absent From Latest Snapshot — Closure Unconfirmed)',
          points: 5,
          description:
            'Previously observed active-feed code case absent from a later snapshot; absence does not confirm compliance or official closure.',
        },
        CODE_HISTORICAL_OPEN_SEVERE: {
          id: 'CODE_HISTORICAL_OPEN_SEVERE',
          category: 'CODE_ENFORCEMENT',
          label: 'Historical 2024 Extract Severe / Demolition Record (Not in Active Feed)',
          points: 5,
          description:
            'Static 2024 historical Accela extract records a severe/demolition open stage never observed in Omaha active feed.',
        },
        CODE_HISTORICAL_OPEN_STANDARD: {
          id: 'CODE_HISTORICAL_OPEN_STANDARD',
          category: 'CODE_ENFORCEMENT',
          label: 'Historical 2024 Extract Open Violation Record (Not in Active Feed)',
          points: 3,
          description:
            'Static 2024 historical Accela extract records an open violation stage never observed in Omaha active feed.',
        },
        CODE_HISTORICAL_OPEN_PENDING: {
          id: 'CODE_HISTORICAL_OPEN_PENDING',
          category: 'CODE_ENFORCEMENT',
          label: 'Historical 2024 Extract Pending Inspection Record (Not in Active Feed)',
          points: 1,
          description:
            'Static 2024 historical Accela extract records a pending inspection never observed in Omaha active feed.',
        },
        CODE_REPEAT_ACTIVE_24M_FRESH: {
          id: 'CODE_REPEAT_ACTIVE_24M_FRESH',
          category: 'CODE_ENFORCEMENT',
          label: 'Repeat Open Code Cases (2+ Distinct Cases in 24 Months — Fresh Active Feed)',
          points: 7,
          description:
            'Multiple distinct non-closed, non-unfounded municipal code cases opened within 24 months including a fresh active-feed case.',
        },
        CODE_REPEAT_ACTIVE_24M_STALE: {
          id: 'CODE_REPEAT_ACTIVE_24M_STALE',
          category: 'CODE_ENFORCEMENT',
          label: 'Repeat Open Code Cases (2+ Distinct Cases in 24 Months — Stale Active Feed)',
          points: 5,
          description:
            'Multiple distinct non-closed, non-unfounded municipal code cases opened within 24 months including a stale/unverified active-feed case.',
        },
        CODE_REPEAT_HISTORICAL_24M: {
          id: 'CODE_REPEAT_HISTORICAL_24M',
          category: 'CODE_ENFORCEMENT',
          label: 'Repeat Historical Open Code Cases (2+ Distinct Cases in 24 Months)',
          points: 2,
          description:
            'Multiple distinct non-closed historical/unconfirmed code cases opened within 24 months with none in the latest active feed.',
        },
        VACANCY_ACTIVE_FRESH: {
          id: 'VACANCY_ACTIVE_FRESH',
          category: 'CODE_ENFORCEMENT',
          label: 'Municipal Vacancy Flag (Latest Active Feed — Fresh Publisher)',
          points: 12,
          description:
            'Municipal inspector vacancy flag present in a fresh City of Omaha active-feed snapshot.',
        },
        VACANCY_ACTIVE_STALE: {
          id: 'VACANCY_ACTIVE_STALE',
          category: 'CODE_ENFORCEMENT',
          label: 'Municipal Vacancy Flag (Latest Active Feed — Stale Publisher)',
          points: 9,
          description:
            'Municipal inspector vacancy flag in the latest imported active snapshot, discounted because publisher data is >30 days old or unverified.',
        },
        VACANCY_SAME_CASE_CAPPED_FRESH: {
          id: 'VACANCY_SAME_CASE_CAPPED_FRESH',
          category: 'CODE_ENFORCEMENT',
          label: 'Municipal Vacancy Flag on Same Severe Case (Same-Case Cap Applied — Fresh)',
          points: 6,
          description:
            'Vacancy flag appears on the same case that triggered severe/demolition scoring; capped to prevent single-case double-counting.',
        },
        VACANCY_SAME_CASE_CAPPED_STALE: {
          id: 'VACANCY_SAME_CASE_CAPPED_STALE',
          category: 'CODE_ENFORCEMENT',
          label: 'Municipal Vacancy Flag on Same Severe Case (Same-Case Cap Applied — Stale)',
          points: 4,
          description:
            'Vacancy flag appears on the same stale active-feed case that triggered severe/demolition scoring; capped to prevent single-case double-counting.',
        },
        VACANCY_HISTORICAL_OPEN: {
          id: 'VACANCY_HISTORICAL_OPEN',
          category: 'CODE_ENFORCEMENT',
          label: 'Historical Municipal Vacancy Evidence (Not in Latest Active Feed)',
          points: 3,
          description:
            'Historical non-closed record noted vacancy, but is not present in the latest active code snapshot.',
        },
        VACANCY_HISTORICAL_SAME_CASE_CAPPED: {
          id: 'VACANCY_HISTORICAL_SAME_CASE_CAPPED',
          category: 'CODE_ENFORCEMENT',
          label: 'Historical Vacancy on Same Severe Case (Same-Case Cap Applied)',
          points: 1,
          description:
            'Historical vacancy flag appears on the same severe historical case; capped to prevent single-case double-counting.',
        },
      },
    },
    TAX_SALE_HISTORY: {
      maxPoints: 20,
      nominalCertificateThresholdDollars: 100,
      recentRollMaxAgeYears: 2,
      olderRollMaxAgeYears: 5,
      rules: {
        TAX_SALE_RECENT_ROLL: {
          id: 'TAX_SALE_RECENT_ROLL',
          category: 'TAX_SALE_HISTORY',
          label: 'Recent Historical Tax-Sale Snapshot',
          points: 14,
          description:
            'Parcel appears in a recent Douglas County annual tax-sale snapshot with a substantive certificate amount. Does not confirm current unpaid delinquency or foreclosure.',
        },
        TAX_SALE_OLDER_ROLL: {
          id: 'TAX_SALE_OLDER_ROLL',
          category: 'TAX_SALE_HISTORY',
          label: 'Older Historical Tax-Sale Snapshot',
          points: 8,
          description:
            'Parcel appears in an older Douglas County annual tax-sale snapshot (3-5 roll years prior) with a substantive certificate amount.',
        },
        TAX_SALE_AGED_OR_UNSPECIFIED_ROLL: {
          id: 'TAX_SALE_AGED_OR_UNSPECIFIED_ROLL',
          category: 'TAX_SALE_HISTORY',
          label: 'Historical Tax-Sale Snapshot (Aged or Year Unspecified)',
          points: 4,
          description:
            'Parcel has a matched historical tax-sale certificate older than 5 roll years or without a published roll year.',
        },
        TAX_SALE_MULTI_YEAR_APPEARANCE: {
          id: 'TAX_SALE_MULTI_YEAR_APPEARANCE',
          category: 'TAX_SALE_HISTORY',
          label: 'Multi-Year Tax-Sale Roll Appearances (2+ Distinct Roll Years)',
          points: 4,
          description:
            'Parcel appears in two or more distinct Douglas County tax-sale roll years with substantive certificate amounts.',
        },
        TAX_SALE_NOMINAL_CERTIFICATE_CAPPED: {
          id: 'TAX_SALE_NOMINAL_CERTIFICATE_CAPPED',
          category: 'TAX_SALE_HISTORY',
          label: 'Nominal Historical Tax-Sale Certificate (Sliver-Lot Cap Applied)',
          points: 4,
          description:
            'Tax-sale certificate amount is below the configurable substantive threshold; capped to avoid inflating sliver-lot or nominal-fee parcels and excluded from convergence.',
        },
      },
    },
    OWNERSHIP_AND_TENURE: {
      maxPoints: 16,
      standaloneMaxPoints: 14,
      longTenureMinYears: 15,
      mediumTenureMinYears: 10,
      rules: {
        OWNER_OUT_OF_STATE: {
          id: 'OWNER_OUT_OF_STATE',
          category: 'OWNERSHIP_AND_TENURE',
          label: 'Out-of-State Owner Mailing Address (Estimated)',
          points: 8,
          description:
            'Corrected Douglas County owner mailing record indicates an out-of-state mailing address (contextual indicator; not verified occupancy).',
        },
        OWNER_ABSENTEE_IN_STATE: {
          id: 'OWNER_ABSENTEE_IN_STATE',
          category: 'OWNERSHIP_AND_TENURE',
          label: 'In-State Likely Absentee Owner Mailing (Estimated)',
          points: 5,
          description:
            'Corrected Douglas County owner mailing address differs from property situs within Nebraska (estimated; not verified occupancy).',
        },
        TRANSFER_TENURE_LONG: {
          id: 'TRANSFER_TENURE_LONG',
          category: 'OWNERSHIP_AND_TENURE',
          label: 'Long Recorded Transfer Tenure (15+ Years Since Valid Transfer)',
          points: 6,
          description:
            'Last valid NebraskaMAP recorded transfer date is 15 or more years before the evaluation date. Does not confirm current ownership duration or equity.',
        },
        TRANSFER_TENURE_MEDIUM: {
          id: 'TRANSFER_TENURE_MEDIUM',
          category: 'OWNERSHIP_AND_TENURE',
          label: 'Medium Recorded Transfer Tenure (10-14 Years Since Valid Transfer)',
          points: 3,
          description:
            'Last valid NebraskaMAP recorded transfer date is 10 to 14 years before the evaluation date. Does not confirm current ownership duration or equity.',
        },
      },
    },
    SIGNAL_RECENCY: {
      maxPoints: 9,
      rules: {
        RECENCY_UNDER_30_DAYS: {
          id: 'RECENCY_UNDER_30_DAYS',
          category: 'SIGNAL_RECENCY',
          label: 'Recent Authoritative Municipal Event (<= 30 Days)',
          points: 9,
          description:
            'Confirmed active-feed municipal code event date is within 30 days of the evaluation date (DealBeacon retrieval timestamps excluded).',
        },
        RECENCY_31_TO_90_DAYS: {
          id: 'RECENCY_31_TO_90_DAYS',
          category: 'SIGNAL_RECENCY',
          label: 'Recent Authoritative Municipal Event (31-90 Days)',
          points: 5,
          description:
            'Confirmed active-feed municipal code event date is 31 to 90 days before the evaluation date (DealBeacon retrieval timestamps excluded).',
        },
        RECENCY_91_TO_180_DAYS: {
          id: 'RECENCY_91_TO_180_DAYS',
          category: 'SIGNAL_RECENCY',
          label: 'Authoritative Municipal Event Within 180 Days (91-180 Days)',
          points: 2,
          description:
            'Confirmed active-feed municipal code event date is 91 to 180 days before the evaluation date (DealBeacon retrieval timestamps excluded).',
        },
      },
    },
    SIGNAL_CONVERGENCE: {
      maxPoints: 10,
      rules: {
        CONVERGENCE_THREE_WAY: {
          id: 'CONVERGENCE_THREE_WAY',
          category: 'SIGNAL_CONVERGENCE',
          label: '3-Way Independent Signal Convergence',
          points: 10,
          description:
            'Concurrent presence of confirmed active-feed code enforcement, substantive historical tax-sale record, and ownership/transfer-tenure context.',
        },
        CONVERGENCE_TWO_WAY: {
          id: 'CONVERGENCE_TWO_WAY',
          category: 'SIGNAL_CONVERGENCE',
          label: '2-Way Independent Signal Convergence',
          points: 5,
          description:
            'Concurrent presence of at least one verified distress pillar (confirmed active-feed code or substantive tax-sale) plus a second independent signal pillar.',
        },
      },
    },
  },
  completenessRubric: {
    assessmentSnapshotPoints: 30,
    validTransferDatePoints: 25,
    resolvedAbsenteeStatusPoints: 25,
    resolvedOutOfStateStatusPoints: 20,
    highThreshold: 80,
    mediumThreshold: 55,
  },
  tiers: {
    highSignalMinScore: 50,
    moderateSignalMinScore: 30,
    mildSignalMinScore: 15,
    labels: {
      HIGH_SIGNAL_CLUSTER: 'High Signal Cluster',
      MODERATE_SIGNAL_CLUSTER: 'Moderate Signal Cluster',
      MILD_SIGNAL_CLUSTER: 'Mild Signal Cluster',
      LOW_CONTEXT_ONLY: 'Low / Context Signals Only',
      EXCLUDED_NON_INVESTABLE: 'Excluded (Public / Exempt / Utility Parcel)',
      EXCLUDED_OUTSIDE_OMAHA: 'Excluded (Outside Omaha Municipal Limits)',
    },
  },
  nonInvestablePropertyTypes: [
    'TAX_EXEMPT',
    'UTILITY',
    'GOVERNMENT',
    'GOVERNMENT_OR_PUBLIC',
    'EXEMPT',
  ],
  nonInvestableCountyClasses: ['E'],
  disclaimer:
    'This score summarizes verifiable public-record signal clustering only. It is not an appraisal, market valuation, or confirmation of vacancy, current unpaid tax delinquency, active foreclosure, or property availability for sale. Independently verify current municipal and county records before acting.',
};
