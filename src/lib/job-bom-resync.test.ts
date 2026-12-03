import { describe, it, expect } from 'vitest';
import type { Article, JobOrder, RawMaterial } from '@/types';
import type { GlobalSettings } from '@/lib/settings-types';
import {
  buildResyncedJobBom,
  extractJobArticleCandidateCodes,
  extractJobArticleCode,
  isJobEligibleForBomResync,
} from './job-bom-resync';

const mockMaterials: RawMaterial[] = [
  {
    id: 'TRECCIA-150',
    code: 'TRECCIA-150',
    description: 'Treccia Rame 150',
    type: 'TRECCIA',
    unitOfMeasure: 'mt',
    conversionFactor: 0.4,
    rapportoKgMt: 0.4,
    safetyStock: 0,
    batches: [],
  } as unknown as RawMaterial,
  {
    id: 'TUBO-CU-22',
    code: 'TUBO-CU-22',
    description: 'Tubo Rame 22',
    type: 'TUBI',
    unitOfMeasure: 'n',
    conversionFactor: 0.15,
    rapportoKgMt: 0,
    safetyStock: 0,
    batches: [],
  } as unknown as RawMaterial,
  {
    id: 'GUAINA-18',
    code: 'GUAINA-18',
    description: 'Guaina Termorestringente 18',
    type: 'GUAINA',
    unitOfMeasure: 'mt',
    conversionFactor: 0.05,
    rapportoKgMt: 0.05,
    safetyStock: 0,
    batches: [],
  } as unknown as RawMaterial,
];

const mockGlobalSettings: Partial<GlobalSettings> = {
  rawMaterialTypes: [
    {
      id: 'TRECCIA',
      label: 'Treccia',
      defaultUnit: 'mt',
      requiresCutLength: true,
      hasConversion: true,
      conversionType: 'kg/mt',
      enableScrap: true,
    },
    {
      id: 'TUBI',
      label: 'Tubi',
      defaultUnit: 'n',
      requiresCutLength: false,
      hasConversion: true,
      conversionType: 'kg/unit',
      enableScrap: false,
    },
    {
      id: 'GUAINA',
      label: 'Guaina',
      defaultUnit: 'mt',
      requiresCutLength: true,
      hasConversion: true,
      conversionType: 'kg/mt',
      enableScrap: false,
    },
  ],
};

function makeJob(overrides: Partial<JobOrder> = {}): JobOrder {
  return {
    id: overrides.id || 'job-1',
    ordinePF: overrides.ordinePF || '100-PF',
    cliente: 'ACME',
    details: overrides.details || 'ART-100',
    qta: overrides.qta ?? 10,
    department: 'CP',
    dataConsegnaFinale: '2026-12-15',
    postazioneLavoro: '',
    status: overrides.status || 'IN_PRODUZIONE',
    phases: overrides.phases || [
      {
        id: 'p1',
        name: 'Taglio',
        status: 'in-progress',
        type: 'production',
        sequence: 1,
        departmentCodes: ['CP'],
      } as any,
    ],
    billOfMaterials: overrides.billOfMaterials || [],
    ...overrides,
  } as JobOrder;
}

describe('FASE 116: job-bom-resync SSoT', () => {
  it('1. consente il riallineamento su commesse Pianificate e In Produzione e blocca Completato Prod., Spedito e Annullata', () => {
    expect(isJobEligibleForBomResync(makeJob({ status: 'IN_PIANIFICAZIONE', phases: [{ id: 'p1', name: 'Taglio', status: 'pending' } as any] }))).toBe(true);
    expect(isJobEligibleForBomResync(makeJob({ status: 'DA_INIZIARE' }))).toBe(true);
    expect(isJobEligibleForBomResync(makeJob({ status: 'IN_PRODUZIONE' }))).toBe(true);

    expect(isJobEligibleForBomResync(makeJob({ status: 'completed', forcedCompletion: true }))).toBe(false);
    expect(isJobEligibleForBomResync(makeJob({ status: 'SPEDITA' }))).toBe(false);
    expect(isJobEligibleForBomResync(makeJob({ status: 'IN_PRODUZIONE', packingListId: 'PL-99' }))).toBe(false);
    expect(isJobEligibleForBomResync(makeJob({ status: 'Annullata' }))).toBe(false);
  });

  it('2. estrae i codici articolo candidati in ordine di priorità senza duplicati', () => {
    const job = makeJob({
      details: 'art-100',
      ...( { articleCode: ' ART-100 ', articolo: 'ART-ALT' } as any ),
    });
    expect(extractJobArticleCandidateCodes(job)).toEqual(['ART-100', 'ART-ALT']);
    expect(extractJobArticleCode(job)).toBe('ART-100');
  });

  it('3. aggiorna quantità, tagli, note e scarti dall anagrafica preservando lo stato withdrawn in produzione', () => {
    const job = makeJob({
      status: 'IN_PRODUZIONE',
      qta: 10,
      billOfMaterials: [
        {
          component: 'TRECCIA-150',
          unit: 'mt',
          quantity: 1,
          lunghezzaTaglioMm: 200,
          status: 'withdrawn',
          withdrawn: true,
          isFromTemplate: true,
          fabbisognoTotale: 2,
          fabbisognoNetto: 2,
        },
        {
          // Componente legacy rimosso dal catalogo (senza isFromTemplate esplicito)
          component: 'COMP-OBSOLETO',
          unit: 'n',
          quantity: 4,
          status: 'pending',
          isFromTemplate: undefined as any,
        },
      ],
    });

    const article: Partial<Article> = {
      id: 'ART-100',
      code: 'ART-100',
      billOfMaterials: [
        {
          component: 'TRECCIA-150',
          unit: 'mt',
          quantity: 2,
          lunghezzaTaglioMm: 250,
          scrapPercentage: 10,
          note: 'Taglio aggiornato',
        },
        {
          component: 'TUBO-CU-22',
          unit: 'n',
          quantity: 2,
          note: 'Nuovo terminale',
        },
      ],
    };

    const result = buildResyncedJobBom({
      job,
      article,
      rawMaterials: mockMaterials,
      globalSettings: mockGlobalSettings,
    });

    expect(result.eligible).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.addedCount).toBe(1);
    expect(result.updatedCount).toBe(1);
    expect(result.removedCount).toBe(1);
    expect(result.nextBom).toHaveLength(2);

    // TRECCIA-150 aggiornata a 2 pz * 10 * 250mm = 5m netti, +10% scarto = 5.5m lordi, status withdrawn preservato!
    expect(result.nextBom[0]).toMatchObject({
      component: 'TRECCIA-150',
      unit: 'mt',
      quantity: 2,
      lunghezzaTaglioMm: 250,
      scrapPercentage: 10,
      note: 'Taglio aggiornato',
      status: 'withdrawn',
      withdrawn: true,
      isFromTemplate: true,
    });
    expect(result.nextBom[0].fabbisognoNetto).toBeCloseTo(5, 4);
    expect(result.nextBom[0].fabbisognoTotale).toBeCloseTo(5.5, 4);

    // TUBO-CU-22 aggiunto con 20 pz
    expect(result.nextBom[1]).toMatchObject({
      component: 'TUBO-CU-22',
      unit: 'n',
      quantity: 2,
      status: 'pending',
      withdrawn: false,
      isFromTemplate: true,
      fabbisognoTotale: 20,
      fabbisognoNetto: 20,
    });
    expect('lunghezzaTaglioMm' in result.nextBom[1]).toBe(false);
  });

  it('4. preserva righe manuali esplicite (isFromTemplate === false) e righe rimosse ma già prelevate (withdrawn)', () => {
    const job = makeJob({
      status: 'IN_PRODUZIONE',
      qta: 5,
      billOfMaterials: [
        {
          component: 'GUAINA-18',
          unit: 'mt',
          quantity: 1,
          lunghezzaTaglioMm: 100,
          status: 'withdrawn',
          withdrawn: true,
          isFromTemplate: true,
        },
        {
          component: 'EXTRA-MANUALE',
          unit: 'n',
          quantity: 3,
          status: 'pending',
          withdrawn: false,
          isFromTemplate: false,
        },
      ],
    });

    const article: Partial<Article> = {
      id: 'ART-100',
      code: 'ART-100',
      billOfMaterials: [
        {
          component: 'TUBO-CU-22',
          unit: 'n',
          quantity: 2,
        },
      ],
    };

    const result = buildResyncedJobBom({
      job,
      article,
      rawMaterials: mockMaterials,
      globalSettings: mockGlobalSettings,
    });

    expect(result.eligible).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.preservedWithdrawnCount).toBe(1);
    expect(result.preservedManualCount).toBe(1);
    expect(result.nextBom.map((i) => i.component)).toEqual([
      'TUBO-CU-22',
      'GUAINA-18',
      'EXTRA-MANUALE',
    ]);
  });

  it('5. rileva changed: false se la BOM della commessa è già identica a quella calcolata dall anagrafica', () => {
    const article: Partial<Article> = {
      id: 'ART-100',
      code: 'ART-100',
      billOfMaterials: [
        {
          component: 'TUBO-CU-22',
          unit: 'n',
          quantity: 2,
          note: 'Standard',
        },
      ],
    };

    const first = buildResyncedJobBom({
      job: makeJob({ qta: 10, billOfMaterials: [] }),
      article,
      rawMaterials: mockMaterials,
      globalSettings: mockGlobalSettings,
    });
    expect(first.changed).toBe(true);

    const second = buildResyncedJobBom({
      job: makeJob({ qta: 10, billOfMaterials: first.nextBom }),
      article,
      rawMaterials: mockMaterials,
      globalSettings: mockGlobalSettings,
    });
    expect(second.eligible).toBe(true);
    expect(second.changed).toBe(false);
    expect(second.addedCount).toBe(0);
    expect(second.updatedCount).toBe(0);
    expect(second.removedCount).toBe(0);
  });

  it('6. salta con skipReason corretto per commessa chiusa, articolo mancante o BOM anagrafica vuota', () => {
    const closed = buildResyncedJobBom({
      job: makeJob({ status: 'SPEDITA' }),
      article: { code: 'ART-100', billOfMaterials: [{ component: 'TUBO-CU-22', unit: 'n', quantity: 1 }] },
      rawMaterials: mockMaterials,
    });
    expect(closed.eligible).toBe(false);
    expect(closed.skipReason).toBe('job_closed');

    const missingArt = buildResyncedJobBom({
      job: makeJob({ status: 'IN_PRODUZIONE' }),
      article: null,
      rawMaterials: mockMaterials,
    });
    expect(missingArt.eligible).toBe(false);
    expect(missingArt.skipReason).toBe('article_not_found');

    const emptyBom = buildResyncedJobBom({
      job: makeJob({ status: 'IN_PRODUZIONE' }),
      article: { code: 'ART-100', billOfMaterials: [] },
      rawMaterials: mockMaterials,
    });
    expect(emptyBom.eligible).toBe(false);
    expect(emptyBom.skipReason).toBe('empty_article_bom');
  });
});
