import type { Compound } from '../chemistry/types';

export interface CatalogEvidence {
  readonly fields: readonly string[];
  readonly provider: string;
  readonly record: string;
  readonly url: string;
  readonly licence: string;
  readonly verifiedOn: string;
}

export interface CatalogDensity {
  readonly value: number;
  readonly unit: 'g/mL';
  readonly temperatureC: number;
  readonly condition: string;
}

export interface CatalogRecord {
  readonly id: string;
  readonly nameZh: string;
  readonly nameEn: string;
  readonly aliases: readonly string[];
  readonly abbreviation: string | null;
  readonly cas: string | null;
  readonly formula: string | null;
  readonly mw: number;
  readonly smiles: string | null;
  readonly inchiKey: string | null;
  readonly pubChemCid: number | null;
  readonly categories: readonly string[];
  readonly uses: readonly string[];
  readonly physicalState: 'solid' | 'liquid' | 'gas' | null;
  readonly density: CatalogDensity | null;
  readonly form: {
    readonly kind: 'pure' | 'solution';
    readonly salt: string | null;
    readonly hydrate: string | null;
    readonly solvate: string | null;
    readonly stereochemistry: string | null;
    readonly concentration: { readonly value: number; readonly unit: 'mass-percent' | 'volume-percent' | 'mol/L' } | null;
  };
  readonly sources: readonly CatalogEvidence[];
}

export const regulationLabels = {
  hazardous: '危险化学品',
  'precursor-1': '易制毒第一类',
  'precursor-2': '易制毒第二类',
  'precursor-3': '易制毒第三类',
  'explosive-precursor': '易制爆危险化学品',
  'highly-toxic': '剧毒化学品',
  ghs: 'GHS',
} as const;

export interface RegulationRecord {
  readonly compoundId: string;
  readonly kind: keyof typeof regulationLabels;
  readonly region: 'CN';
  readonly authority: string;
  readonly edition: string;
  readonly condition: string;
  readonly verifiedOn: string;
  readonly source: string;
  readonly evidence: string;
  readonly classification?: string;
}

export interface CatalogEntry {
  readonly compound: Compound;
  readonly categories: readonly string[];
  readonly record?: CatalogRecord;
  readonly regulations: readonly RegulationRecord[];
}
