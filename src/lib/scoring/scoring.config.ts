export interface ScoringRuleDefinition {
  id: string;
  category: 'FINANCIAL' | 'PROPERTY' | 'OWNERSHIP' | 'RECENCY' | 'COMPOUND';
  label: string;
  points: number;
  description: string;
  threshold?: number;
  thresholdYears?: number;
}

export interface ScoringConfiguration {
  maxScore: number;
  categories: {
    FINANCIAL_DISTRESS: {
      maxPoints: number;
      rules: {
        TAX_DELINQUENT_MULTI_YEAR: ScoringRuleDefinition;
        TAX_DELINQUENT_SINGLE_YEAR: ScoringRuleDefinition;
        HIGH_DELINQUENT_BALANCE: ScoringRuleDefinition;
      };
    };
    PROPERTY_DISTRESS: {
      maxPoints: number;
      rules: {
        CODE_VIOLATION_STRUCTURAL: ScoringRuleDefinition;
        CODE_VIOLATION_EXTERIOR: ScoringRuleDefinition;
        CODE_VIOLATION_REPEAT: ScoringRuleDefinition;
        VACANCY_INDICATOR: ScoringRuleDefinition;
        CODE_ACTIVE_FEED_SEVERE: ScoringRuleDefinition;
        CODE_ACTIVE_FEED_SEVERE_STALE: ScoringRuleDefinition;
        CODE_ACTIVE_FEED_CONFIRMED: ScoringRuleDefinition;
        CODE_ACTIVE_FEED_CONFIRMED_STALE: ScoringRuleDefinition;
        CODE_ACTIVE_FEED_PENDING: ScoringRuleDefinition;
        CODE_ACTIVE_FEED_PENDING_STALE: ScoringRuleDefinition;
        CODE_ABSENT_ACTIVE_UNCONFIRMED: ScoringRuleDefinition;
        CODE_HISTORICAL_UNCONFIRMED_SEVERE: ScoringRuleDefinition;
        CODE_HISTORICAL_UNCONFIRMED_STANDARD: ScoringRuleDefinition;
        CODE_HISTORICAL_UNCONFIRMED_PENDING: ScoringRuleDefinition;
        CODE_HISTORICAL_CLOSED_REPEAT: ScoringRuleDefinition;
        CODE_REPEAT_ACTIVE_24M: ScoringRuleDefinition;
        CODE_REPEAT_ACTIVE_24M_STALE: ScoringRuleDefinition;
        CODE_REPEAT_HISTORICAL_24M: ScoringRuleDefinition;
        VACANCY_LATEST_ACTIVE_FEED: ScoringRuleDefinition;
        VACANCY_LATEST_ACTIVE_FEED_STALE: ScoringRuleDefinition;
        VACANCY_SAME_CASE_CAPPED_FRESH: ScoringRuleDefinition;
        VACANCY_SAME_CASE_CAPPED_STALE: ScoringRuleDefinition;
        VACANCY_HISTORICAL_RISK: ScoringRuleDefinition;
        VACANCY_HISTORICAL_SAME_CASE_CAPPED: ScoringRuleDefinition;
      };
    };
    OWNERSHIP_SIGNALS: {
      maxPoints: number;
      rules: {
        ABSENTEE_OUT_OF_STATE: ScoringRuleDefinition;
        ABSENTEE_IN_STATE: ScoringRuleDefinition;
        LONG_TERM_OWNERSHIP: ScoringRuleDefinition;
        MEDIUM_TERM_OWNERSHIP: ScoringRuleDefinition;
      };
    };
    RECENCY_BONUS: {
      maxPoints: number;
      rules: {
        SIGNAL_UNDER_30_DAYS: ScoringRuleDefinition;
        SIGNAL_UNDER_90_DAYS: ScoringRuleDefinition;
      };
    };
    COMPOUND_BONUS: {
      points: number;
      minDistinctCategories: number;
      rule: ScoringRuleDefinition;
    };
  };
}

export const SCORING_CONFIG: ScoringConfiguration = {
  maxScore: 100,
  categories: {
    FINANCIAL_DISTRESS: {
      maxPoints: 35,
      rules: {
        TAX_DELINQUENT_MULTI_YEAR: {
          id: 'TAX_DELINQUENT_MULTI_YEAR',
          category: 'FINANCIAL',
          label: 'Douglas County Tax Delinquent (2+ Years)',
          points: 25,
          description: 'Property taxes are past due for multiple consecutive tax years.',
        },
        TAX_DELINQUENT_SINGLE_YEAR: {
          id: 'TAX_DELINQUENT_SINGLE_YEAR',
          category: 'FINANCIAL',
          label: 'Douglas County Tax Delinquent (1 Year)',
          points: 15,
          description: 'Property taxes are past due for the most recent tax year.',
        },
        HIGH_DELINQUENT_BALANCE: {
          id: 'HIGH_DELINQUENT_BALANCE',
          category: 'FINANCIAL',
          label: 'Delinquent Balance > $3,000',
          points: 10,
          threshold: 3000,
          description: 'Total unpaid county property taxes exceed $3,000 threshold.',
        },
      },
    },
    PROPERTY_DISTRESS: {
      maxPoints: 35,
      rules: {
        CODE_VIOLATION_STRUCTURAL: {
          id: 'CODE_VIOLATION_STRUCTURAL',
          category: 'PROPERTY',
          label: 'Structural / Demolition / Critical Code Case (Latest Active Feed)',
          points: 25,
          description: 'City of Omaha latest active code snapshot reports a demolition order, condemnation, or critical structural/safety case.',
        },
        CODE_VIOLATION_EXTERIOR: {
          id: 'CODE_VIOLATION_EXTERIOR',
          category: 'PROPERTY',
          label: 'Confirmed Code Violation (Latest Active Feed)',
          points: 15,
          description: 'City of Omaha latest active code snapshot reports an open housing/exterior code violation or citation.',
        },
        CODE_VIOLATION_REPEAT: {
          id: 'CODE_VIOLATION_REPEAT',
          category: 'PROPERTY',
          label: 'Repeat Code Violations (2+ non-unfounded cases in 24 months)',
          points: 8,
          description: 'Multiple non-unfounded code enforcement cases opened within 24 months.',
        },
        VACANCY_INDICATOR: {
          id: 'VACANCY_INDICATOR',
          category: 'PROPERTY',
          label: 'Documented Vacancy / Board-Up Indicator',
          points: 12,
          description: 'City or municipal inspection reports unoccupied or boarded structure.',
        },
        CODE_ACTIVE_FEED_SEVERE: {
          id: 'CODE_ACTIVE_FEED_SEVERE',
          category: 'PROPERTY',
          label: 'Severe / Demolition Code Case in Latest Active Feed',
          points: 25,
          description: 'Case with demolition order, condemnation, or critical structural severity present in latest city active-feed snapshot (fresh publisher update).',
        },
        CODE_ACTIVE_FEED_SEVERE_STALE: {
          id: 'CODE_ACTIVE_FEED_SEVERE_STALE',
          category: 'PROPERTY',
          label: 'Severe / Demolition Code Case in Latest Active Feed (Stale Publisher)',
          points: 20,
          description: 'Case with demolition order, condemnation, or critical severity present in latest city active-feed snapshot, discounted because publisher data is >30 days old.',
        },
        CODE_ACTIVE_FEED_CONFIRMED: {
          id: 'CODE_ACTIVE_FEED_CONFIRMED',
          category: 'PROPERTY',
          label: 'Confirmed Code Case in Latest Active Feed',
          points: 18,
          description: 'Confirmed housing violation or legal citation present in latest city active-feed snapshot (fresh publisher update).',
        },
        CODE_ACTIVE_FEED_CONFIRMED_STALE: {
          id: 'CODE_ACTIVE_FEED_CONFIRMED_STALE',
          category: 'PROPERTY',
          label: 'Confirmed Code Case in Latest Active Feed (Stale Publisher)',
          points: 14,
          description: 'Confirmed housing violation or legal citation present in latest city active-feed snapshot, discounted because publisher data is >30 days old.',
        },
        CODE_ACTIVE_FEED_PENDING: {
          id: 'CODE_ACTIVE_FEED_PENDING',
          category: 'PROPERTY',
          label: 'Pending Inspection Case in Latest Active Feed',
          points: 8,
          description: 'Inspection-pending case present in latest city active-feed snapshot (violation not yet confirmed).',
        },
        CODE_ACTIVE_FEED_PENDING_STALE: {
          id: 'CODE_ACTIVE_FEED_PENDING_STALE',
          category: 'PROPERTY',
          label: 'Pending Inspection Case in Latest Active Feed (Stale Publisher)',
          points: 6,
          description: 'Inspection-pending case present in latest city active-feed snapshot, discounted because publisher data is >30 days old.',
        },
        CODE_ABSENT_ACTIVE_UNCONFIRMED: {
          id: 'CODE_ABSENT_ACTIVE_UNCONFIRMED',
          category: 'PROPERTY',
          label: 'Prior Active-Feed Code Case (Absent From Latest Snapshot — Closure Unconfirmed)',
          points: 6,
          description: 'Previously observed in Omaha active code feed and absent from a later snapshot; absence does not confirm official closure, so reduced historical risk weight is applied.',
        },
        CODE_HISTORICAL_UNCONFIRMED_SEVERE: {
          id: 'CODE_HISTORICAL_UNCONFIRMED_SEVERE',
          category: 'PROPERTY',
          label: 'Historical Baseline Severe / Demolition Code Record (2024 Extract Only)',
          points: 7,
          description: 'Historical 2024 extract shows a severe/demolition case never observed in Omaha active feed; contributes reduced historical risk only.',
        },
        CODE_HISTORICAL_UNCONFIRMED_STANDARD: {
          id: 'CODE_HISTORICAL_UNCONFIRMED_STANDARD',
          category: 'PROPERTY',
          label: 'Historical Baseline Open Code Record (2024 Extract Only)',
          points: 4,
          description: 'Historical 2024 extract shows an open violation/citation never observed in Omaha active feed; contributes reduced historical risk only.',
        },
        CODE_HISTORICAL_UNCONFIRMED_PENDING: {
          id: 'CODE_HISTORICAL_UNCONFIRMED_PENDING',
          category: 'PROPERTY',
          label: 'Historical Baseline Pending Inspection Record (2024 Extract Only)',
          points: 2,
          description: 'Historical 2024 extract shows a pending inspection never observed in Omaha active feed; contributes minimal historical context weight.',
        },
        CODE_HISTORICAL_CLOSED_REPEAT: {
          id: 'CODE_HISTORICAL_CLOSED_REPEAT',
          category: 'PROPERTY',
          label: 'Prior Closed Code Enforcement History (0 pts — Informational Only)',
          points: 0,
          description: 'Officially closed non-unfounded municipal cases remain documented on the property profile but contribute 0 distress points.',
        },
        CODE_REPEAT_ACTIVE_24M: {
          id: 'CODE_REPEAT_ACTIVE_24M',
          category: 'PROPERTY',
          label: 'Repeat Code Enforcement Cases (2+ in 24 Months, Active Feed)',
          points: 8,
          description: 'Multiple non-unfounded municipal code cases filed within 24 months including a latest-active-feed case.',
        },
        CODE_REPEAT_ACTIVE_24M_STALE: {
          id: 'CODE_REPEAT_ACTIVE_24M_STALE',
          category: 'PROPERTY',
          label: 'Repeat Code Enforcement Cases (2+ in 24 Months, Stale Active Feed)',
          points: 6,
          description: 'Multiple non-unfounded municipal code cases filed within 24 months including a latest-active-feed case (publisher data >30 days old).',
        },
        CODE_REPEAT_HISTORICAL_24M: {
          id: 'CODE_REPEAT_HISTORICAL_24M',
          category: 'PROPERTY',
          label: 'Historical Repeat Code Cases (2+ in 24 Months, Historical Only)',
          points: 3,
          description: 'Multiple historical non-unfounded code cases filed within 24 months with no current active-feed membership.',
        },
        VACANCY_LATEST_ACTIVE_FEED: {
          id: 'VACANCY_LATEST_ACTIVE_FEED',
          category: 'PROPERTY',
          label: 'Vacancy Flag in Latest City Active Feed',
          points: 12,
          description: 'City inspector vacancy flag present in latest active code-violations snapshot (fresh publisher update).',
        },
        VACANCY_LATEST_ACTIVE_FEED_STALE: {
          id: 'VACANCY_LATEST_ACTIVE_FEED_STALE',
          category: 'PROPERTY',
          label: 'Vacancy Flag in Latest City Active Feed (Stale Publisher)',
          points: 9,
          description: 'City inspector vacancy flag present in latest active code-violations snapshot, discounted because publisher data is >30 days old.',
        },
        VACANCY_SAME_CASE_CAPPED_FRESH: {
          id: 'VACANCY_SAME_CASE_CAPPED_FRESH',
          category: 'PROPERTY',
          label: 'Vacancy Flag on Same Severe/Demolition Case (Same-Case Cap Applied)',
          points: 6,
          description: 'Vacancy flag appears on the same case that already triggered severe/demolition scoring; capped at +6 (vs +12 uncapped) to prevent single-case double-counting.',
        },
        VACANCY_SAME_CASE_CAPPED_STALE: {
          id: 'VACANCY_SAME_CASE_CAPPED_STALE',
          category: 'PROPERTY',
          label: 'Vacancy Flag on Same Severe/Demolition Case (Stale Publisher, Same-Case Cap Applied)',
          points: 4,
          description: 'Vacancy flag appears on the same stale active-feed case that already triggered severe/demolition scoring; capped at +4 (vs +9 uncapped) to prevent single-case double-counting.',
        },
        VACANCY_HISTORICAL_RISK: {
          id: 'VACANCY_HISTORICAL_RISK',
          category: 'PROPERTY',
          label: 'Historical Vacancy Evidence (Not Verified in Latest Active Feed)',
          points: 3,
          description: 'Historical 2024 extract or prior active-feed record noted vacancy; not present in latest active snapshot so reduced historical risk weight applies.',
        },
        VACANCY_HISTORICAL_SAME_CASE_CAPPED: {
          id: 'VACANCY_HISTORICAL_SAME_CASE_CAPPED',
          category: 'PROPERTY',
          label: 'Historical Vacancy on Same Severe Case (Same-Case Cap Applied)',
          points: 1,
          description: 'Historical vacancy flag appears on the same 2024 baseline case that already triggered historical severe/demolition scoring; capped at +1 (vs +3 uncapped) to prevent single-case double-counting.',
        },
      },
    },
    OWNERSHIP_SIGNALS: {
      maxPoints: 25,
      rules: {
        ABSENTEE_OUT_OF_STATE: {
          id: 'ABSENTEE_OUT_OF_STATE',
          category: 'OWNERSHIP',
          label: 'Absentee Owner (Out-of-State Mailing)',
          points: 20,
          description: 'Owner mailing address is located outside Nebraska (inferred motivation signal).',
        },
        ABSENTEE_IN_STATE: {
          id: 'ABSENTEE_IN_STATE',
          category: 'OWNERSHIP',
          label: 'Absentee Owner (Different In-State Address)',
          points: 12,
          description: 'Owner mailing address differs from the property situs address.',
        },
        LONG_TERM_OWNERSHIP: {
          id: 'LONG_TERM_OWNERSHIP',
          category: 'OWNERSHIP',
          label: 'Long-Term Ownership (>15 Years / High Estimated Equity)',
          points: 10,
          thresholdYears: 15,
          description: 'Owned for over 15 years, indicating substantial mortgage paydown/equity.',
        },
        MEDIUM_TERM_OWNERSHIP: {
          id: 'MEDIUM_TERM_OWNERSHIP',
          category: 'OWNERSHIP',
          label: 'Moderate Ownership (8-15 Years)',
          points: 5,
          thresholdYears: 8,
          description: 'Owned between 8 and 15 years.',
        },
      },
    },
    RECENCY_BONUS: {
      maxPoints: 10,
      rules: {
        SIGNAL_UNDER_30_DAYS: {
          id: 'SIGNAL_UNDER_30_DAYS',
          category: 'RECENCY',
          label: 'New Distress Signal Recorded (< 30 Days)',
          points: 10,
          description: 'A fresh code violation or tax delinquency event occurred within the past 30 days.',
        },
        SIGNAL_UNDER_90_DAYS: {
          id: 'SIGNAL_UNDER_90_DAYS',
          category: 'RECENCY',
          label: 'Recent Distress Signal (< 90 Days)',
          points: 5,
          description: 'A distress event was recorded within the past 90 days.',
        },
      },
    },
    COMPOUND_BONUS: {
      points: 10,
      minDistinctCategories: 3,
      rule: {
        id: 'COMPOUND_DISTRESS_BONUS',
        category: 'COMPOUND',
        label: 'Multi-Distress Convergence Bonus (3+ Categories)',
        points: 10,
        description: 'Property exhibits concurrent distress across financial, property, and absentee ownership dimensions.',
      },
    },
  },
};
