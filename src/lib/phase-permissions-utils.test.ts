import { describe, it, expect } from 'vitest';
import type { Department, JobOrder, JobPhase, Operator, RawMaterial, WorkCycle, WorkPhaseTemplate } from '@/types';
import {
  resolvePhaseMacroArea,
  isPreparationPhase,
  isProductionPhase,
  isFinishingPhase,
  isExternalPhase,
  isPhaseAssignedToMag,
  isPhaseEffectivelyNonBlocking,
  phaseSupportsMaterialAssociation,
  resolveFinishingSubKind,
  resolveDepartmentDependsOnPreparation,
  updatePhasesMaterialReadiness,
  checkPhaseCompletionEligibility,
  type PhaseTypeConfig,
} from './phase-utils';
import { buildInitialJobPhasesFromMaster } from './article-cycle-sync';
import { getProductionHandoffBadge } from './mag-projection-utils';
import { isBOMItemPhaseCompleted, calculateMRPTimelines } from './mrp-utils';
import {
  expandOperatorDepartments,
  hasLogisticsDepartment,
  canAccessMaterialLoading,
  canAccessMaterialCheck,
  canAccessInventory,
  canAccessManualWithdrawal,
  canManagePackingList,
  canManageGlobalSessions,
  canFastForwardToFinishing,
  canWorkOnPhase,
} from './permissions-utils';
import { getDerivedJobStatus } from './job-status';

function makePhase(overrides: Partial<JobPhase> = {}): JobPhase {
  return {
    id: 'ph-1',
    name: 'Fase',
    status: 'pending',
    materialReady: false,
    workPeriods: [],
    sequence: 1,
    materialConsumptions: [],
    departmentCodes: ['CP'],
    type: 'production',
    ...overrides,
  };
}

const CUSTOM_PHASE_TYPES: PhaseTypeConfig[] = [
  { id: 'preparation', label: 'Preparazione', isExternalRouting: false, isTerminal: false, macroArea: 'PREPARAZIONE' },
  { id: 'production', label: 'Produzione', isExternalRouting: false, isTerminal: false, macroArea: 'PRODUZIONE' },
  { id: 'quality', label: 'Qualità', isExternalRouting: false, isTerminal: false, macroArea: 'QLTY_PACK' },
  { id: 'packaging', label: 'Imballaggio', isExternalRouting: false, isTerminal: true, macroArea: 'QLTY_PACK' },
  { id: 'quality_cl', label: 'Qualità per C.to Lav', isExternalRouting: false, isTerminal: false, macroArea: 'QLTY_PACK' },
  { id: 'packaging_cl', label: 'Imballaggio per C.to Lav', isExternalRouting: false, isTerminal: true, macroArea: 'QLTY_PACK' },
  { id: 'conto_lav', label: 'Conto Lavorazione', isExternalRouting: true, isTerminal: false, macroArea: 'ESTERNA' },
];

const DEPARTMENTS: Department[] = [
  { id: 'CP', code: 'CP', name: 'Connessioni Piccole', macroAreas: ['PRODUZIONE'], dependsOnPreparation: true },
  { id: 'CG', code: 'CG', name: 'Connessioni Grandi', macroAreas: ['PRODUZIONE'], dependsOnPreparation: true },
  { id: 'BF', code: 'BF', name: 'Reparto Barre', macroAreas: ['PRODUZIONE'], dependsOnPreparation: false },
  { id: 'MAG', code: 'MAG', name: 'Magazzino', macroAreas: ['PREPARAZIONE', 'QLTY_PACK'], dependsOnPreparation: false },
];

describe('FASE 125: dependsOnPreparation + isIndependent (CP/CG vs BF)', () => {
  it('CP/CG (dependsOnPreparation: true) con 2 prep obbligatorie + 1 Taglio Guaina (isIndependent: true)', () => {
    const basePhases: JobPhase[] = [
      // Deliberatamente inserite fuori ordine di sequence per verificare l'ordinamento
      makePhase({ id: 'prod-1', name: 'Crimpatura', type: 'production', sequence: 4, departmentCodes: ['CP'] }),
      makePhase({ id: 'prep-guaina', name: 'Taglio Guaina', type: 'preparation', sequence: 3, isIndependent: true, departmentCodes: ['MAG'] }),
      makePhase({ id: 'prep-2', name: 'Taglio Tubo', type: 'preparation', sequence: 2, isIndependent: false, departmentCodes: ['MAG'] }),
      makePhase({ id: 'prep-1', name: 'Taglio Treccia', type: 'preparation', sequence: 1, isIndependent: false, departmentCodes: ['MAG'] }),
    ];

    expect(resolveDepartmentDependsOnPreparation('CP', DEPARTMENTS)).toBe(true);
    expect(resolveDepartmentDependsOnPreparation('CG', DEPARTMENTS)).toBe(true);
    expect(resolveDepartmentDependsOnPreparation('CP', [])).toBe(true);
    expect(resolveDepartmentDependsOnPreparation('CG', [])).toBe(true);

    // 1. Con 2 prep obbligatorie aperte (anche una completata e una pending) -> produzione bloccata
    const withOnePrepDone = basePhases.map((p) =>
      p.id === 'prep-1' ? { ...p, status: 'completed' as const } : p
    );
    const readinessStep1 = updatePhasesMaterialReadiness(withOnePrepDone, {
      dependsOnPreparation: true,
      phaseTypes: CUSTOM_PHASE_TYPES,
    });
    expect(readinessStep1.find((p) => p.id === 'prod-1')?.materialReady).toBe(false);
    expect(readinessStep1.find((p) => p.id === 'prep-guaina')?.materialReady).toBe(true);

    // Taglio Guaina (isIndependent: true) è completabile in qualsiasi momento anche con prep-2 pending
    const guainaCompleteCheck = checkPhaseCompletionEligibility(withOnePrepDone, 'prep-guaina', {
      dependsOnPreparation: true,
      phaseTypes: CUSTOM_PHASE_TYPES,
    });
    expect(guainaCompleteCheck.canComplete).toBe(true);
    expect(guainaCompleteCheck.blockingPhase).toBeNull();

    // Crimpatura non indipendente con prep-2 ancora pending non può completare
    const prodBlockedCheck = checkPhaseCompletionEligibility(withOnePrepDone, 'prod-1', {
      dependsOnPreparation: true,
      phaseTypes: CUSTOM_PHASE_TYPES,
    });
    expect(prodBlockedCheck.canComplete).toBe(false);
    expect(prodBlockedCheck.blockingPhase?.id).toBe('prep-2');

    // 2. Appena entrambe le prep obbligatorie sono chiuse (completed / skipped),
    // la produzione si sblocca anche se Taglio Guaina (isIndependent) è ancora pending!
    const bothMandatoryDone = basePhases.map((p) => {
      if (p.id === 'prep-1') return { ...p, status: 'completed' as const };
      if (p.id === 'prep-2') return { ...p, status: 'skipped' as const };
      return p; // prep-guaina resta pending!
    });

    const readinessStep2 = updatePhasesMaterialReadiness(bothMandatoryDone, {
      dependsOnPreparation: true,
      phaseTypes: CUSTOM_PHASE_TYPES,
    });
    expect(readinessStep2.find((p) => p.id === 'prod-1')?.materialReady).toBe(true);

    // Verifica ciclo di stato commessa: Taglio Guaina pending non blocca PRONTO_PROD / IN_PRODUZIONE,
    // ma impedisce CHIUSO finché non viene chiusa anche lei!
    expect(
      getDerivedJobStatus({ id: 'j1', status: 'IN_PREPARAZIONE', phases: readinessStep2 } as any, CUSTOM_PHASE_TYPES)
    ).toBe('PRONTO_PROD');

    const prodDoneButGuainaOpen = readinessStep2.map((p) =>
      p.id === 'prod-1' ? { ...p, status: 'completed' as const } : p
    );
    expect(
      getDerivedJobStatus({ id: 'j1', status: 'FINE_PRODUZIONE', phases: prodDoneButGuainaOpen } as any, CUSTOM_PHASE_TYPES)
    ).toBe('FINE_PRODUZIONE');

    const allDoneIncludingGuaina = prodDoneButGuainaOpen.map((p) =>
      p.id === 'prep-guaina' ? { ...p, status: 'completed' as const } : p
    );
    expect(
      getDerivedJobStatus({ id: 'j1', status: '', phases: allDoneIncludingGuaina } as any, CUSTOM_PHASE_TYPES)
    ).toBe('CHIUSO');
  });

  it('BF (dependsOnPreparation: false): produzione avviabile e completabile anche con preparazione aperta, mantenendo sequenza interna', () => {
    expect(resolveDepartmentDependsOnPreparation('BF', DEPARTMENTS)).toBe(false);
    expect(resolveDepartmentDependsOnPreparation('BF', [])).toBe(false);

    const bfPhases: JobPhase[] = [
      makePhase({ id: 'prep-1', name: 'Preparazione Barra', type: 'preparation', sequence: 1, status: 'pending', departmentCodes: ['MAG'] }),
      makePhase({ id: 'prod-1', name: 'Taglio Barra', type: 'production', sequence: 2, status: 'pending', departmentCodes: ['BF'] }),
      makePhase({ id: 'prod-2', name: 'Piegatura', type: 'production', sequence: 3, status: 'pending', departmentCodes: ['BF'] }),
    ];

    const readiness = updatePhasesMaterialReadiness(bfPhases, {
      dependsOnPreparation: false,
      phaseTypes: CUSTOM_PHASE_TYPES,
    });
    // La prima fase produttiva è subito pronta anche con prep-1 pending
    expect(readiness.find((p) => p.id === 'prod-1')?.materialReady).toBe(true);
    // La seconda fase produttiva rispetta comunque la sequenza su prod-1
    expect(readiness.find((p) => p.id === 'prod-2')?.materialReady).toBe(false);

    // prod-1 può completare anche con prep-1 ancora pending
    const prod1Complete = checkPhaseCompletionEligibility(readiness, 'prod-1', {
      dependsOnPreparation: false,
      phaseTypes: CUSTOM_PHASE_TYPES,
    });
    expect(prod1Complete.canComplete).toBe(true);

    // prod-2 resta invece bloccata da prod-1
    const prod2Blocked = checkPhaseCompletionEligibility(readiness, 'prod-2', {
      dependsOnPreparation: false,
      phaseTypes: CUSTOM_PHASE_TYPES,
    });
    expect(prod2Blocked.canComplete).toBe(false);
    expect(prod2Blocked.blockingPhase?.id).toBe('prod-1');
  });
});

describe('FASE 125: Unificazione macroArea Fasi & tipi custom GlobalSettings', () => {
  it('risolve correttamente i 4 ID standard e i tipi custom configurati in GlobalSettings.phaseTypes', () => {
    expect(resolvePhaseMacroArea('preparation')).toBe('PREPARAZIONE');
    expect(resolvePhaseMacroArea('production')).toBe('PRODUZIONE');
    expect(resolvePhaseMacroArea('quality')).toBe('QLTY_PACK');
    expect(resolvePhaseMacroArea('packaging')).toBe('QLTY_PACK');

    // Tipi custom da Parametri Globali
    expect(resolvePhaseMacroArea('quality_cl', CUSTOM_PHASE_TYPES)).toBe('QLTY_PACK');
    expect(resolvePhaseMacroArea('Qualità per C.to Lav', CUSTOM_PHASE_TYPES)).toBe('QLTY_PACK');
    expect(resolvePhaseMacroArea('packaging_cl', CUSTOM_PHASE_TYPES)).toBe('QLTY_PACK');
    expect(resolvePhaseMacroArea('conto_lav', CUSTOM_PHASE_TYPES)).toBe('ESTERNA');

    expect(isPreparationPhase('preparation', CUSTOM_PHASE_TYPES)).toBe(true);
    expect(isProductionPhase('production', CUSTOM_PHASE_TYPES)).toBe(true);
    expect(isFinishingPhase('quality_cl', CUSTOM_PHASE_TYPES)).toBe(true);
    expect(isFinishingPhase('packaging_cl', CUSTOM_PHASE_TYPES)).toBe(true);
    expect(isExternalPhase('conto_lav', CUSTOM_PHASE_TYPES)).toBe(true);

    expect(resolveFinishingSubKind({ id: 'q1', name: 'Collaudo C.to Lav', type: 'quality_cl' }, CUSTOM_PHASE_TYPES)).toBe('quality');
    expect(resolveFinishingSubKind({ id: 'p1', name: 'Imballaggio C.to Lav', type: 'packaging_cl' }, CUSTOM_PHASE_TYPES)).toBe('packaging');

    // Salta Produzione (fastForward): fasi produzione skipped + fase custom QLTY_PACK pending -> FINE_PRODUZIONE
    const fastForwardedPhases: JobPhase[] = [
      makePhase({ id: 'prep', type: 'preparation', status: 'completed', sequence: 1 }),
      makePhase({ id: 'prod', type: 'production', status: 'skipped', forced: true, sequence: 2 }),
      makePhase({ id: 'qlty', type: 'quality_cl', status: 'pending', sequence: 3 }),
    ];
    expect(
      getDerivedJobStatus({ id: 'j-ff', status: '', phases: fastForwardedPhases } as any, CUSTOM_PHASE_TYPES)
    ).toBe('FINE_PRODUZIONE');
  });
});

describe('FASE 125: Alias simmetrico MAG e SSoT Permessi', () => {
  it('espande simmetricamente MAG <-> QLTY <-> SUPPORT (case-insensitive)', () => {
    const fromMag = expandOperatorDepartments(['MAG']);
    expect(fromMag).toContain('MAG');
    expect(fromMag).toContain('QLTY');
    expect(fromMag).toContain('SUPPORT');
    expect(fromMag).toContain('COLLAUDO');
    expect(fromMag).toContain('IMBALLO');
    expect(fromMag).toContain('QLTY_PACK');

    const fromQltyLower = expandOperatorDepartments(['qlty']);
    expect(fromQltyLower).toContain('MAG');
    expect(fromQltyLower).toContain('SUPPORT');

    const fromSupport = expandOperatorDepartments(['Support']);
    expect(fromSupport).toContain('MAG');
    expect(fromSupport).toContain('QLTY');

    expect(hasLogisticsDepartment(['MAG'])).toBe(true);
    expect(hasLogisticsDepartment(['qlty'])).toBe(true);
    expect(hasLogisticsDepartment(['CP'])).toBe(false);
  });

  it('consente a un operatore solo MAG di lavorare fasi storiche QLTY / SUPPORT, accedere a Carico/Check e Fast-Forward', () => {
    const magOp: Partial<Operator> = {
      id: 'op-mag',
      role: 'operator',
      reparto: ['MAG'],
      canAccessInventory: false,
      canAccessMaterialWithdrawal: false,
      canManagePackingList: false,
      canManageMaterialSessions: false,
    };

    const cpOp: Partial<Operator> = {
      id: 'op-cp',
      role: 'operator',
      reparto: ['CP'],
      canManagePackingList: true,
    };

    // Fasi storiche marcate QLTY o SUPPORT
    expect(canWorkOnPhase(magOp, { type: 'quality', departmentCodes: ['QLTY'] }, CUSTOM_PHASE_TYPES)).toBe(true);
    expect(canWorkOnPhase(magOp, { type: 'packaging', departmentCodes: ['SUPPORT'] }, CUSTOM_PHASE_TYPES)).toBe(true);
    expect(canWorkOnPhase(magOp, { type: 'production', departmentCodes: ['CP'] }, CUSTOM_PHASE_TYPES)).toBe(false);

    // Fase esterna aperta anche a CP
    expect(canWorkOnPhase(cpOp, { type: 'conto_lav', departmentCodes: [] }, CUSTOM_PHASE_TYPES)).toBe(true);

    // Accessi operativi
    expect(canAccessMaterialLoading(magOp)).toBe(true);
    expect(canAccessMaterialCheck(magOp)).toBe(true);
    expect(canFastForwardToFinishing(magOp)).toBe(true);

    expect(canAccessMaterialLoading(cpOp)).toBe(false);
    expect(canAccessMaterialCheck(cpOp)).toBe(false);
    expect(canFastForwardToFinishing(cpOp)).toBe(false);

    // Flag dedicati (rispetto rigoroso di canManagePackingList)
    expect(canManagePackingList(magOp)).toBe(false);
    expect(canManagePackingList({ ...magOp, canManagePackingList: true })).toBe(true);
    expect(canManagePackingList(cpOp)).toBe(true);
    expect(canManagePackingList({ role: 'admin', reparto: [] })).toBe(true);
    expect(canManagePackingList({ role: 'supervisor', reparto: [] })).toBe(true);

    expect(canAccessInventory(magOp)).toBe(false);
    expect(canAccessManualWithdrawal(magOp)).toBe(false);
    expect(canManageGlobalSessions(magOp)).toBe(false);
    expect(canManageGlobalSessions({ role: 'supervisor', reparto: [] })).toBe(true);
  });

  it('FASE 127-BIS: Taglio Barra (PRODUZIONE + allowedMaterialTypes BARRA) supporta associazione/estinzione MRP ma non e fase MAG; Isolamento resta MAG + produttivi', () => {
    const taglioBarra = makePhase({
      id: 'taglio-barra',
      name: 'Taglio Barra',
      type: 'production',
      departmentCodes: ['BF', 'CG'],
      allowedMaterialTypes: ['BARRA'],
      status: 'pending',
    });
    const crimpatura = makePhase({
      id: 'crimpatura',
      name: 'Crimpatura',
      type: 'production',
      departmentCodes: ['CP', 'CG'],
      allowedMaterialTypes: [],
      status: 'pending',
    });
    const isolamentoMisto = makePhase({
      id: 'isolamento',
      name: 'Isolamento',
      type: 'packaging',
      departmentCodes: ['MAG', 'CP', 'CG', 'BF'],
      status: 'pending',
    });
    const legacyNoDepts = makePhase({
      id: 'legacy-prep',
      name: 'Taglio Cavo',
      type: 'preparation',
      departmentCodes: [],
    });

    expect(phaseSupportsMaterialAssociation(taglioBarra, CUSTOM_PHASE_TYPES)).toBe(true);
    expect(phaseSupportsMaterialAssociation(crimpatura, CUSTOM_PHASE_TYPES)).toBe(false);
    expect(phaseSupportsMaterialAssociation(legacyNoDepts, CUSTOM_PHASE_TYPES)).toBe(true);

    expect(isPhaseAssignedToMag(taglioBarra)).toBe(false);
    expect(isPhaseAssignedToMag(isolamentoMisto)).toBe(true);
    expect(isPhaseAssignedToMag(legacyNoDepts)).toBe(true);

    const barraMat: RawMaterial = {
      id: 'mat-barra-1',
      code: 'BARRA-30X5',
      description: 'Barra Rame 30x5',
      details: {},
      type: 'BARRA',
      unitOfMeasure: 'mt',
      batches: [],
      stock: 0,
      currentStockUnits: 0,
      currentWeightKg: 0,
    };

    const jobPending: JobOrder = {
      id: 'job-bf-barra',
      ordinePF: '101/PF',
      cliente: 'TEST',
      details: 'ART-BF',
      postazioneLavoro: '',
      qta: 10,
      department: 'BF',
      dataConsegnaFinale: '2026-12-20',
      status: 'DA_INIZIARE',
      createdAt: '2026-12-01T08:00:00Z',
      billOfMaterials: [
        {
          component: 'BARRA-30X5',
          unit: 'mt',
          quantity: 1,
          lunghezzaTaglioMm: 500,
          fabbisognoTotale: 5,
          fabbisognoNetto: 5,
          status: 'pending',
          isFromTemplate: true,
        },
      ],
      phases: [taglioBarra, isolamentoMisto],
    };

    // Finche Taglio Barra (PRODUZIONE) e pending, BARRA resta visibile nelle timeline MRP
    expect(isBOMItemPhaseCompleted(jobPending, jobPending.billOfMaterials![0], barraMat).completed).toBe(false);
    const timelinesPending = calculateMRPTimelines([jobPending], [barraMat], []);
    expect(timelinesPending.get('BARRA-30X5')?.some((e) => e.jobId === 'job-bf-barra')).toBe(true);

    // Quando Taglio Barra viene completata, estingue il fabbisogno BARRA in MRP
    const jobDone: JobOrder = {
      ...jobPending,
      phases: [{ ...taglioBarra, status: 'completed' }, isolamentoMisto],
    };
    const resDone = isBOMItemPhaseCompleted(jobDone, jobDone.billOfMaterials![0], barraMat);
    expect(resDone).toEqual({ completed: true, phaseName: 'Taglio Barra' });

    const timelinesDone = calculateMRPTimelines([jobDone], [barraMat], []);
    expect(timelinesDone.get('BARRA-30X5')?.some((e) => e.jobId === 'job-bf-barra')).toBe(false);
  });
});

describe('FASE 136: Preparazione sempre parallela + Override Blocca Produzione per Ciclo', () => {
  const TEMPLATES: WorkPhaseTemplate[] = [
    {
      id: 'tpl-treccia',
      name: 'Taglio Treccia',
      description: 'Taglio materiale',
      type: 'preparation',
      departmentCodes: ['MAG'],
      isIndependent: false, // Default SÌ = Blocca Prod.
      tracksTime: true,
    },
    {
      id: 'tpl-tubi',
      name: 'Preparazione Tubi',
      description: 'Taglio tubi',
      type: 'preparation',
      departmentCodes: ['MAG'],
      isIndependent: false, // Default SÌ = Blocca Prod.
      tracksTime: true,
    },
    {
      id: 'tpl-guaina',
      name: 'Taglio Guaina',
      description: 'Taglio guaina',
      type: 'preparation',
      departmentCodes: ['MAG'],
      isIndependent: false, // Default SÌ = Blocca Prod. sul template globale
      tracksTime: true,
    },
    {
      id: 'tpl-prod',
      name: 'Assemblaggio CP',
      description: 'Produzione',
      type: 'production',
      departmentCodes: ['CP'],
      isIndependent: false,
      tracksTime: true,
    },
    {
      id: 'tpl-pack',
      name: 'Imballaggio',
      description: 'Imballo',
      type: 'packaging',
      departmentCodes: ['MAG'],
      isIndependent: false,
      tracksTime: true,
    },
  ];

  it('Scenario 1: due preparazioni entrambe bloccanti sono subito avviabili e completabili in qualsiasi ordine, ma Produzione resta Attesa MAG finché non chiudono entrambe', () => {
    const cycle2Prep: WorkCycle = {
      id: 'cyc-2prep',
      name: 'Ciclo 2 Prep',
      description: 'Treccia + Tubi + Prod + Pack',
      phaseTemplateIds: ['tpl-treccia', 'tpl-tubi', 'tpl-prod', 'tpl-pack'],
      phaseWeights: [1, 1, 5, 1],
    };

    const initialPhases = buildInitialJobPhasesFromMaster({
      cycle: cycle2Prep,
      phaseTemplates: TEMPLATES,
      departmentCode: 'CP',
      departments: DEPARTMENTS,
      phaseTypes: CUSTOM_PHASE_TYPES,
    });

    // Entrambe le prep immediatamente avviabili in parallelo, Produzione bloccata
    expect(initialPhases.find((p) => p.id === 'tpl-treccia')?.materialReady).toBe(true);
    expect(initialPhases.find((p) => p.id === 'tpl-tubi')?.materialReady).toBe(true);
    expect(initialPhases.find((p) => p.id === 'tpl-prod')?.materialReady).toBe(false);

    // L'operatore MAG può avviare e completare prima 'Preparazione Tubi' (seq 2) anche con 'Taglio Treccia' (seq 1) pending!
    const tubiFirst = checkPhaseCompletionEligibility(initialPhases, 'tpl-tubi', {
      dependsOnPreparation: true,
      phaseTypes: CUSTOM_PHASE_TYPES,
    });
    expect(tubiFirst.canComplete).toBe(true);
    expect(tubiFirst.blockingPhase).toBeNull();

    // Completa Preparazione Tubi per prima -> Treccia resta completabile, ma Produzione resta Attesa MAG!
    const afterTubiOnly = updatePhasesMaterialReadiness(
      initialPhases.map((p) => (p.id === 'tpl-tubi' ? { ...p, status: 'completed' } : p)),
      { dependsOnPreparation: true, phaseTypes: CUSTOM_PHASE_TYPES }
    );
    expect(afterTubiOnly.find((p) => p.id === 'tpl-treccia')?.materialReady).toBe(true);
    expect(afterTubiOnly.find((p) => p.id === 'tpl-prod')?.materialReady).toBe(false);
    expect(
      checkPhaseCompletionEligibility(afterTubiOnly, 'tpl-prod', {
        dependsOnPreparation: true,
        phaseTypes: CUSTOM_PHASE_TYPES,
      })
    ).toEqual({
      canComplete: false,
      blockingPhase: expect.objectContaining({ id: 'tpl-treccia' }),
    });
    expect(
      getProductionHandoffBadge(
        { id: 'j-1', status: 'IN_PREPARAZIONE', department: 'CP', phases: afterTubiOnly } as JobOrder,
        DEPARTMENTS,
        CUSTOM_PHASE_TYPES
      )?.label
    ).toBe('Attesa MAG');

    // Chiusa anche Taglio Treccia -> Produzione passa a Pronta Prod.
    const afterBothPrep = updatePhasesMaterialReadiness(
      afterTubiOnly.map((p) => (p.id === 'tpl-treccia' ? { ...p, status: 'completed' } : p)),
      { dependsOnPreparation: true, phaseTypes: CUSTOM_PHASE_TYPES }
    );
    expect(afterBothPrep.find((p) => p.id === 'tpl-prod')?.materialReady).toBe(true);
    expect(
      getProductionHandoffBadge(
        { id: 'j-1', status: 'IN_PREPARAZIONE', department: 'CP', phases: afterBothPrep } as JobOrder,
        DEPARTMENTS,
        CUSTOM_PHASE_TYPES
      )?.label
    ).toBe('Pronta Prod.');
  });

  it('Scenario 2: ciclo con override Taglio Guaina nonBlocking -> tutte e 3 avviabili subito, Treccia+Tubi sbloccano Produzione (Guaina resta aperta fino a chiusura)', () => {
    const cycleGuainaDopo: WorkCycle = {
      id: 'cyc-guaina-dopo',
      name: 'Ciclo Standard Guaina Posticipabile',
      description: 'Treccia + Tubi + Guaina tagliabile dopo',
      phaseTemplateIds: ['tpl-treccia', 'tpl-tubi', 'tpl-guaina', 'tpl-prod', 'tpl-pack'],
      phaseWeights: [1, 1, 1, 5, 1],
      nonBlockingPrepPhaseIds: ['tpl-guaina'],
    };

    expect(isPhaseEffectivelyNonBlocking(TEMPLATES[0], cycleGuainaDopo, CUSTOM_PHASE_TYPES)).toBe(false);
    expect(isPhaseEffectivelyNonBlocking(TEMPLATES[2], cycleGuainaDopo, CUSTOM_PHASE_TYPES)).toBe(true);

    const phases = buildInitialJobPhasesFromMaster({
      cycle: cycleGuainaDopo,
      phaseTemplates: TEMPLATES,
      departmentCode: 'CP',
      departments: DEPARTMENTS,
      phaseTypes: CUSTOM_PHASE_TYPES,
    });

    // Tutte e 3 le preparazioni sono subito avviabili in MAG; solo Guaina ha isIndependent=true
    expect(phases.find((p) => p.id === 'tpl-treccia')?.materialReady).toBe(true);
    expect(phases.find((p) => p.id === 'tpl-tubi')?.materialReady).toBe(true);
    expect(phases.find((p) => p.id === 'tpl-guaina')?.materialReady).toBe(true);
    expect(phases.find((p) => p.id === 'tpl-guaina')?.isIndependent).toBe(true);
    expect(phases.find((p) => p.id === 'tpl-prod')?.materialReady).toBe(false);

    // Chiudendo Treccia + Tubi e lasciando Taglio Guaina ancora aperta -> Produzione passa a Pronta Prod.
    const afterTrecciaTubi = updatePhasesMaterialReadiness(
      phases.map((p) =>
        p.id === 'tpl-treccia' || p.id === 'tpl-tubi' ? { ...p, status: 'completed' } : p
      ),
      { dependsOnPreparation: true, phaseTypes: CUSTOM_PHASE_TYPES }
    );
    expect(afterTrecciaTubi.find((p) => p.id === 'tpl-prod')?.materialReady).toBe(true);
    expect(
      getProductionHandoffBadge(
        { id: 'j-2', status: 'IN_PREPARAZIONE', department: 'CP', phases: afterTrecciaTubi } as JobOrder,
        DEPARTMENTS,
        CUSTOM_PHASE_TYPES
      )?.label
    ).toBe('Pronta Prod.');

    // Anche completando Produzione e Imballaggio, finché Taglio Guaina è aperta la commessa non diventa CHIUSO (resta conteggiata nel progresso)
    const beforeGuainaClosed = afterTrecciaTubi.map((p) =>
      p.id === 'tpl-prod' || p.id === 'tpl-pack' ? { ...p, status: 'completed' as const } : p
    );
    expect(
      getDerivedJobStatus({ id: 'j-2', status: 'IN_PRODUZIONE', phases: beforeGuainaClosed } as JobOrder, CUSTOM_PHASE_TYPES)
    ).not.toBe('CHIUSO');

    const withGuainaClosed = beforeGuainaClosed.map((p) =>
      p.id === 'tpl-guaina' ? { ...p, status: 'completed' as const } : p
    );
    expect(
      getDerivedJobStatus({ id: 'j-2', status: 'FINE_PRODUZIONE', phases: withGuainaClosed } as JobOrder, CUSTOM_PHASE_TYPES)
    ).toBe('CHIUSO');
  });

  it('Scenario 3: ciclo speciale (tubo + guaina + tubo) senza override -> chiuse Treccia+Tubi, Produzione resta Attesa MAG finché non chiude anche Taglio Guaina', () => {
    const cycleSpeciale: WorkCycle = {
      id: 'cyc-speciale-tubo-guaina-tubo',
      name: 'Ciclo Speciale Tubo+Guaina+Tubo',
      description: 'Tutte le 3 preparazioni bloccanti',
      phaseTemplateIds: ['tpl-treccia', 'tpl-tubi', 'tpl-guaina', 'tpl-prod', 'tpl-pack'],
      phaseWeights: [1, 1, 1, 5, 1],
      nonBlockingPrepPhaseIds: [],
    };

    const phases = buildInitialJobPhasesFromMaster({
      cycle: cycleSpeciale,
      phaseTemplates: TEMPLATES,
      departmentCode: 'CG',
      departments: DEPARTMENTS,
      phaseTypes: CUSTOM_PHASE_TYPES,
    });

    expect(phases.find((p) => p.id === 'tpl-guaina')?.isIndependent).toBe(false);

    const afterTrecciaTubi = updatePhasesMaterialReadiness(
      phases.map((p) =>
        p.id === 'tpl-treccia' || p.id === 'tpl-tubi' ? { ...p, status: 'completed' } : p
      ),
      { dependsOnPreparation: true, phaseTypes: CUSTOM_PHASE_TYPES }
    );
    expect(afterTrecciaTubi.find((p) => p.id === 'tpl-prod')?.materialReady).toBe(false);
    expect(
      getProductionHandoffBadge(
        { id: 'j-3', status: 'IN_PREPARAZIONE', department: 'CG', phases: afterTrecciaTubi } as JobOrder,
        DEPARTMENTS,
        CUSTOM_PHASE_TYPES
      )?.label
    ).toBe('Attesa MAG');

    // Chiusa anche Taglio Guaina -> sblocca Produzione
    const afterAllPrep = updatePhasesMaterialReadiness(
      afterTrecciaTubi.map((p) => (p.id === 'tpl-guaina' ? { ...p, status: 'completed' } : p)),
      { dependsOnPreparation: true, phaseTypes: CUSTOM_PHASE_TYPES }
    );
    expect(afterAllPrep.find((p) => p.id === 'tpl-prod')?.materialReady).toBe(true);
    expect(
      getProductionHandoffBadge(
        { id: 'j-3', status: 'IN_PREPARAZIONE', department: 'CG', phases: afterAllPrep } as JobOrder,
        DEPARTMENTS,
        CUSTOM_PHASE_TYPES
      )?.label
    ).toBe('Pronta Prod.');
  });
});
