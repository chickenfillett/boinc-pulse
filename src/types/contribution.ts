export type ContributionConfidence = "exact" | "approx" | "fallback";

export interface ContributionRule {
  id: string;
  name: string;
  hosts: string[];
  unitKey: string;
  unitsPerTask: number;
  confidence: ContributionConfidence;
  sourceUrl: string;
  verifiedAt: string;
}

export interface ContributionRulesFile {
  version: number;
  updatedAt: string;
  defaultRule: ContributionRule;
  rules: ContributionRule[];
}

export interface ProjectContribution {
  projectUrl: string;
  projectName: string;
  credit: number;
  tasks: number;
  amount: number;
  unitKey: string;
  ruleId: string;
  unitsPerTask: number;
  approx: boolean;
  fallback: boolean;
  sourceUrl: string;
  verifiedAt: string;
}
