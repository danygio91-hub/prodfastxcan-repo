import { describe, expect, it } from 'vitest';
import type { Article, Department, JobOrder, JobPhase, WorkCycle, WorkPhaseTemplate } from '@/types';
import { DEFAULT_GLOBAL_SETTINGS } from './settings-types';
import {
  computeJobPhasesTemplateSync,
  getForcedBlockingPrepPhaseItems,
  getForcedBlockingPrepPhases,
} from './phase-template-sync-utils';
import { buildInitialJobPhasesFromMaster, computeArticleCycleSyncForJob } from './article-cycle-sync';
import { isPhaseEffectivelyNonBlocking, updatePhasesMaterialReadiness } from './phase-utils';

const phaseTypes = DEFAULT_GLOBAL_SETTINGS.phaseTypes;

function makePhase(overrides: Partial<JobPhase> = {}): JobPhase {
  return {
    id: overrides.id ?? 'p1',
    name: overrides.name ?? 'Fase',
    status: overrides.status ?? 'pending',
    materialReady: overrides.materialReady ?? false,
    workPeriods: overrides.workPeriods ?? [],
    sequence: overrides.sequence ?? 1,
    type: overrides.type ?? 'production',
    tracksTime: overrides.tracksTime ?? true,
    materialConsumptions: overrides.materialConsumptions ?? [],
    departmentCodes: overrides.departmentCodes ?? ['CG'],
    isIndependent: overrides.isIndependent ?? false,
    ...overrides,
  };
}

function makeJob(overrides: Partial<JobOrder> = {}): JobOrder {
  return {
    id: overrides.id ?? 'job-1038',
    ordinePF: overrides.ordinePF ?? '1038/PF.2',
    cliente: 'Cliente Test',
    qta: 100,
    department: overrides.department ?? 'CG',
    details: '25-P008920L640',
    dataConsegnaFinale: '2026-12-18',
    postazioneLavoro: 'Da Assegnare',
    status: overrides.status ?? 'Pianificata',
    phases: overrides.phases ?? [],
    ...overrides,
  };
}

describe('phase-template-sync-utils (FASE 134)', () => {
  it('realigns CG job (0/8) when live preparation template changes isIndependent true -> false and resets production materialReady to false (Attesa MAG)', () => {
    const frozenPrep = makePhase({
      id: 'tpl-prep-taglio',
      name: 'Taglio Treccia',
      type: 'preparation',
      sequence: 1,
      status: 'pending',
      isIndependent: true, // vecchio flag congelato
      materialReady: true,
      departmentCodes: ['MAG'],
      allowedMaterialTypes: ['TRECCIA'],
    });
    const frozenProd = makePhase({
      id: 'tpl-prod-pressatura',
      name: 'Pressatura CG',
      type: 'production',
      sequence: 2,
      status: 'pending',
      isIndependent: false,
      materialReady: true, // erroneamente sbloccata finché la prep era indipendente
      departmentCodes: ['CG'],
    });
    const frozenPack = makePhase({
      id: 'tpl-pack',
      name: 'Imballo',
      type: 'packaging',
      sequence: 3,
      status: 'pending',
      isIndependent: false,
      materialReady: false,
      departmentCodes: ['MAG'],
    });

    const job = makeJob({
      ordinePF: '1038/PF.2',
      department: 'CG',
      status: 'Pianificata',
      phases: [frozenPrep, frozenProd, frozenPack],
    });

    const liveTemplates: WorkPhaseTemplate[] = [
      {
        id: 'tpl-prep-taglio',
        name: 'Taglio Treccia',
        description: 'Taglio materiale',
        type: 'preparation',
        departmentCodes: ['MAG'],
        isIndependent: false, // aggiornato sul template live
        tracksTime: true,
        allowedMaterialTypes: ['TRECCIA'],
      },
      {
        id: 'tpl-prod-pressatura',
        name: 'Pressatura CG',
        description: 'Produzione CG',
        type: 'production',
        departmentCodes: ['CG'],
        isIndependent: false,
        tracksTime: true,
      },
      {
        id: 'tpl-pack',
        name: 'Imballo',
        description: 'Imballaggio finale',
        type: 'packaging',
        departmentCodes: ['MAG'],
        isIndependent: false,
        tracksTime: true,
      },
    ];

    const res = computeJobPhasesTemplateSync(job, liveTemplates, phaseTypes, true);

    expect(res.changed).toBe(true);
    expect(res.changedFields).toContain('isIndependent');
    expect(res.changedFields).toContain('materialReady');
    expect(res.prevBadgeHint).toBe('Pronta Prod.');
    expect(res.nextBadgeHint).toBe('Attesa MAG');

    expect(res.updatedPhases[0].isIndependent).toBe(false);
    expect(res.updatedPhases[0].materialReady).toBe(true); // prep obbligatoria resta pronta per il MAG
    expect(res.updatedPhases[1].materialReady).toBe(false); // produzione ora attende il MAG
    expect(res.updatedPhases[2].materialReady).toBe(false);

    // Idempotenza totale al secondo passaggio
    const secondPass = computeJobPhasesTemplateSync(
      { ...job, phases: res.updatedPhases },
      liveTemplates,
      phaseTypes,
      true
    );
    expect(secondPass.changed).toBe(false);
    expect(secondPass.changedFields).toEqual([]);
  });

  it('never touches already completed or skipped phases and their workPeriods', () => {
    const completedWorkPeriods = [
      {
        start: '2026-12-08T08:00:00.000Z',
        end: '2026-12-08T09:15:00.000Z',
        operatorId: 'op-mario',
      },
    ];

    const completedPrep = makePhase({
      id: 'tpl-prep-taglio',
      name: 'Taglio Treccia',
      type: 'preparation',
      sequence: 1,
      status: 'completed',
      isIndependent: true, // diverso dal template attuale, ma già completata -> intoccabile
      materialReady: true,
      departmentCodes: ['QLTY'], // vecchio reparto -> intoccabile su fase completata
      allowedMaterialTypes: ['OLD_MAT'],
      tracksTime: false,
      expectedMinutesPerPiece: 1.75,
      workPeriods: completedWorkPeriods,
    });
    const pendingProd = makePhase({
      id: 'tpl-prod',
      name: 'Assemblaggio',
      type: 'production',
      sequence: 2,
      status: 'pending',
      isIndependent: false,
      materialReady: true,
      departmentCodes: ['CP'], // verrà riallineato a ['CP', 'CG']
    });

    const job = makeJob({
      department: 'CG',
      phases: [completedPrep, pendingProd],
    });

    const liveTemplates: WorkPhaseTemplate[] = [
      {
        id: 'tpl-prep-taglio',
        name: 'Taglio Treccia',
        description: 'Taglio materiale',
        type: 'production', // cambiato rispetto alla fase completata
        departmentCodes: ['MAG'],
        isIndependent: false,
        tracksTime: true,
        allowedMaterialTypes: ['TRECCIA'],
      },
      {
        id: 'tpl-prod',
        name: 'Assemblaggio',
        description: 'Assemblaggio',
        type: 'production',
        departmentCodes: ['CP', 'CG'],
        isIndependent: false,
        tracksTime: true,
      },
    ];

    const res = computeJobPhasesTemplateSync(job, liveTemplates, phaseTypes, true);

    expect(res.changed).toBe(true);
    expect(res.changedFields).toEqual(['departmentCodes']);

    // Fase completata identica al 100%
    expect(res.updatedPhases[0]).toEqual(completedPrep);
    expect(res.updatedPhases[0].workPeriods).toEqual(completedWorkPeriods);
    expect(res.updatedPhases[0].departmentCodes).toEqual(['QLTY']);
    expect(res.updatedPhases[0].type).toBe('preparation');
    expect(res.updatedPhases[0].isIndependent).toBe(true);

    // Fase aperta aggiornata
    expect(res.updatedPhases[1].departmentCodes).toEqual(['CP', 'CG']);
    expect(res.updatedPhases[1].materialReady).toBe(true);
  });

  it('returns changed=false on already aligned open jobs and skips closed/shipped/cancelled/archived jobs', () => {
    const templates: WorkPhaseTemplate[] = [
      {
        id: 'tpl-prep',
        name: 'Preparazione',
        description: 'Prep',
        type: 'preparation',
        departmentCodes: ['MAG'],
        isIndependent: false,
        tracksTime: true,
        allowedMaterialTypes: [],
      },
      {
        id: 'tpl-prod',
        name: 'Produzione',
        description: 'Prod',
        type: 'production',
        departmentCodes: ['CG'],
        isIndependent: false,
        tracksTime: true,
        allowedMaterialTypes: [],
      },
    ];

    const alignedJob = makeJob({
      department: 'CG',
      status: 'Pianificata',
      phases: [
        makePhase({
          id: 'tpl-prep',
          name: 'Preparazione',
          type: 'preparation',
          sequence: 1,
          isIndependent: false,
          materialReady: true,
          departmentCodes: ['MAG'],
          allowedMaterialTypes: [],
          tracksTime: true,
        }),
        makePhase({
          id: 'tpl-prod',
          name: 'Produzione',
          type: 'production',
          sequence: 2,
          isIndependent: false,
          materialReady: false,
          departmentCodes: ['CG'],
          allowedMaterialTypes: [],
          tracksTime: true,
        }),
      ],
    });

    const alignedRes = computeJobPhasesTemplateSync(alignedJob, templates, phaseTypes, true);
    expect(alignedRes.changed).toBe(false);
    expect(alignedRes.changedFields).toEqual([]);

    for (const closedStatus of ['CHIUSO', 'SPEDITA', 'Spedito', 'ANNULLATO', 'Archiviato']) {
      const closedJobWithDrift = makeJob({
        status: closedStatus,
        phases: [
          makePhase({
            id: 'tpl-prep',
            name: 'Preparazione',
            type: 'preparation',
            sequence: 1,
            isIndependent: true,
            materialReady: true,
            departmentCodes: ['OLD'],
          }),
        ],
      });
      const res = computeJobPhasesTemplateSync(closedJobWithDrift, templates, phaseTypes, true);
      expect(res.changed).toBe(false);
    }
  });

  it('builds consistent initial phases and computes materialReady via SSoT on new jobs and article cycle sync', () => {
    const departments: Department[] = [
      { id: 'CG', code: 'CG', name: 'Connessioni Grandi', macroAreas: ['PRODUZIONE'], dependsOnPreparation: true },
      { id: 'BF', code: 'BF', name: 'Barre Flessibili', macroAreas: ['PRODUZIONE'], dependsOnPreparation: false },
    ];
    const templates: WorkPhaseTemplate[] = [
      {
        id: 'tpl-prep',
        name: 'Taglio Prep',
        description: 'Prep',
        type: 'preparation',
        departmentCodes: ['MAG'],
        isIndependent: false,
        tracksTime: true,
      },
      {
        id: 'tpl-prod',
        name: 'Lavorazione',
        description: 'Prod',
        type: 'production',
        departmentCodes: ['CG', 'BF'],
        isIndependent: false,
        tracksTime: true,
      },
    ];
    const cycle: WorkCycle = {
      id: 'cyc-1',
      name: 'Ciclo Std',
      description: 'Prep + Prod',
      phaseTemplateIds: ['tpl-prep', 'tpl-prod'],
      phaseWeights: [1, 3],
    };

    const cgPhases = buildInitialJobPhasesFromMaster({
      cycle,
      phaseTemplates: templates,
      departmentCode: 'CG',
      departments,
      phaseTypes,
    });
    expect(cgPhases[0].materialReady).toBe(true);
    expect(cgPhases[1].materialReady).toBe(false); // Attesa MAG immediata in CG

    const bfPhases = buildInitialJobPhasesFromMaster({
      cycle,
      phaseTemplates: templates,
      departmentCode: 'BF',
      departments,
      phaseTypes,
    });
    expect(bfPhases[0].materialReady).toBe(true);
    expect(bfPhases[1].materialReady).toBe(true); // BF non dipende da preparazione

    // computeArticleCycleSyncForJob non congela stale materialReady: true sulle fasi produttive CG
    const staleJob = makeJob({
      department: 'CG',
      workCycleId: 'cyc-1',
      phases: [
        makePhase({ id: 'tpl-prep', name: 'Taglio Prep', type: 'preparation', isIndependent: true, materialReady: true, sequence: 1 }),
        makePhase({ id: 'tpl-prod', name: 'Lavorazione', type: 'production', isIndependent: false, materialReady: true, sequence: 2 }),
      ],
    });
    const article: Partial<Article> = {
      id: '25-P008920L640',
      code: '25-P008920L640',
      workCycleId: 'cyc-1',
      defaultDepartmentCode: 'CG',
    };
    const syncRes = computeArticleCycleSyncForJob({
      job: staleJob,
      article,
      workCycles: [cycle],
      phaseTemplates: templates,
      departments,
      phaseTypes,
    });
    expect(syncRes.phases[0].isIndependent).toBe(false);
    expect(syncRes.phases[1].materialReady).toBe(false);
  });

  it('FASE 136: computeJobPhasesTemplateSync e computeArticleCycleSyncForJob applicano override nonBlockingPrepPhaseIds del ciclo senza toccare fasi completate né workPeriods', () => {
    const completedWorkPeriods = [
      {
        start: '2026-12-10T08:00:00.000Z',
        end: '2026-12-10T08:30:00.000Z',
        operatorId: 'op-mag-1',
      },
    ];

    const templates: WorkPhaseTemplate[] = [
      {
        id: 'tpl-treccia',
        name: 'Taglio Treccia',
        description: 'Treccia',
        type: 'preparation',
        departmentCodes: ['MAG'],
        isIndependent: false,
        tracksTime: true,
      },
      {
        id: 'tpl-tubi',
        name: 'Preparazione Tubi',
        description: 'Tubi',
        type: 'preparation',
        departmentCodes: ['MAG'],
        isIndependent: false,
        tracksTime: true,
      },
      {
        id: 'tpl-guaina',
        name: 'Taglio Guaina',
        description: 'Guaina',
        type: 'preparation',
        departmentCodes: ['MAG'],
        isIndependent: false, // template globale resta bloccante
        tracksTime: true,
      },
      {
        id: 'tpl-prod',
        name: 'Crimpatura',
        description: 'Prod',
        type: 'production',
        departmentCodes: ['CP'],
        isIndependent: false,
        tracksTime: true,
      },
    ];

    const cycleWithGuainaOverride: WorkCycle = {
      id: 'cyc-guaina-override',
      name: 'Ciclo Guaina Dopo',
      description: 'Override Guaina non bloccante',
      phaseTemplateIds: ['tpl-treccia', 'tpl-tubi', 'tpl-guaina', 'tpl-prod'],
      phaseWeights: [1, 1, 1, 7],
      nonBlockingPrepPhaseIds: ['tpl-guaina'],
    };

    const cycleSpecialeNoOverride: WorkCycle = {
      id: 'cyc-speciale',
      name: 'Ciclo Speciale 3 Prep',
      description: 'Tutte e 3 le preparazioni bloccanti',
      phaseTemplateIds: ['tpl-treccia', 'tpl-tubi', 'tpl-guaina', 'tpl-prod'],
      phaseWeights: [1, 1, 1, 7],
      nonBlockingPrepPhaseIds: [],
    };

    // Commessa aperta con Treccia + Tubi completate (workPeriods presenti) e Guaina ancora pending (ex isIndependent=false -> Attesa MAG)
    const baseOpenJob = makeJob({
      id: 'job-cp-guaina',
      ordinePF: '1100/PF',
      department: 'CP',
      workCycleId: 'cyc-guaina-override',
      status: 'IN_PREPARAZIONE',
      phases: [
        makePhase({
          id: 'tpl-treccia',
          name: 'Taglio Treccia',
          type: 'preparation',
          sequence: 1,
          status: 'completed',
          isIndependent: false,
          materialReady: true,
          departmentCodes: ['MAG'],
          workPeriods: completedWorkPeriods,
        }),
        makePhase({
          id: 'tpl-tubi',
          name: 'Preparazione Tubi',
          type: 'preparation',
          sequence: 2,
          status: 'completed',
          isIndependent: false,
          materialReady: true,
          departmentCodes: ['MAG'],
        }),
        makePhase({
          id: 'tpl-guaina',
          name: 'Taglio Guaina',
          type: 'preparation',
          sequence: 3,
          status: 'pending',
          isIndependent: false, // ancora congelata prima dell'override ciclo
          materialReady: true,
          departmentCodes: ['MAG'],
        }),
        makePhase({
          id: 'tpl-prod',
          name: 'Crimpatura',
          type: 'production',
          sequence: 4,
          status: 'pending',
          isIndependent: false,
          materialReady: false, // era in Attesa MAG
          departmentCodes: ['CP'],
        }),
      ],
    });

    const syncRes = computeJobPhasesTemplateSync(
      baseOpenJob,
      templates,
      phaseTypes,
      true,
      [cycleWithGuainaOverride, cycleSpecialeNoOverride]
    );

    expect(syncRes.changed).toBe(true);
    expect(syncRes.changedFields).toContain('isIndependent');
    expect(syncRes.changedFields).toContain('materialReady');
    expect(syncRes.prevBadgeHint).toBe('Attesa MAG');
    expect(syncRes.nextBadgeHint).toBe('Pronta Prod.');

    // Fasi completate e workPeriods intatti
    expect(syncRes.updatedPhases[0].status).toBe('completed');
    expect(syncRes.updatedPhases[0].workPeriods).toEqual(completedWorkPeriods);
    expect(syncRes.updatedPhases[1].status).toBe('completed');

    // Guaina diventa isIndependent=true per override ciclo -> Crimpatura sbloccata!
    expect(syncRes.updatedPhases[2].isIndependent).toBe(true);
    expect(syncRes.updatedPhases[2].materialReady).toBe(true);
    expect(syncRes.updatedPhases[3].materialReady).toBe(true);

    // Commessa sul ciclo speciale SENZA override: Guaina resta bloccante (isIndependent: false) -> Attesa MAG
    const specialJob = { ...baseOpenJob, workCycleId: 'cyc-speciale' };
    const specialRes = computeJobPhasesTemplateSync(
      specialJob,
      templates,
      phaseTypes,
      true,
      [cycleWithGuainaOverride, cycleSpecialeNoOverride]
    );
    expect(specialRes.changed).toBe(false);
    expect(specialRes.updatedPhases[2].isIndependent).toBe(false);
    expect(specialRes.updatedPhases[3].materialReady).toBe(false);

    // Anche computeArticleCycleSyncForJob eredita nonBlockingPrepPhaseIds dal ciclo dell'articolo
    const articleSync = computeArticleCycleSyncForJob({
      job: baseOpenJob,
      article: {
        id: 'ART-GUAINA',
        code: 'ART-GUAINA',
        workCycleId: 'cyc-guaina-override',
        defaultDepartmentCode: 'CP',
      },
      workCycles: [cycleWithGuainaOverride, cycleSpecialeNoOverride],
      phaseTemplates: templates,
      departments: [{ id: 'CP', code: 'CP', name: 'CP', macroAreas: ['PRODUZIONE'], dependsOnPreparation: true }],
      phaseTypes,
    });
    expect(articleSync.phases[0].workPeriods).toEqual(completedWorkPeriods);
    expect(articleSync.phases[2].isIndependent).toBe(true);
    expect(articleSync.phases[3].materialReady).toBe(true);
  });

  it('FASE 136-BIS: override bidirezionale per ciclo — Taglio Guaina (default Non blocca Prod.) forzata a Blocca Prod. nei cicli speciali via blockingPrepPhaseIds', () => {
    const completedWorkPeriods = [
      {
        start: '2026-12-10T09:00:00.000Z',
        end: '2026-12-10T09:20:00.000Z',
        operatorId: 'op-mag-2',
      },
    ];
    const cpDepartments: Department[] = [
      { id: 'CP', code: 'CP', name: 'Connessioni Piccole', macroAreas: ['PRODUZIONE'], dependsOnPreparation: true },
    ];

    const templates: WorkPhaseTemplate[] = [
      {
        id: 'tpl-treccia',
        name: 'Taglio Treccia',
        description: 'Treccia',
        type: 'preparation',
        departmentCodes: ['MAG'],
        isIndependent: false, // Default Blocca Prod.
        tracksTime: true,
      },
      {
        id: 'tpl-tubi',
        name: 'Preparazione Tubi',
        description: 'Tubi',
        type: 'preparation',
        departmentCodes: ['MAG'],
        isIndependent: false, // Default Blocca Prod.
        tracksTime: true,
      },
      {
        id: 'tpl-guaina',
        name: 'Taglio Guaina',
        description: 'Guaina',
        type: 'preparation',
        departmentCodes: ['MAG'],
        isIndependent: true, // Default template: Non blocca Prod.
        tracksTime: true,
      },
      {
        id: 'tpl-prod',
        name: 'Crimpatura',
        description: 'Produzione CP',
        type: 'production',
        departmentCodes: ['CP'],
        isIndependent: false,
        tracksTime: true,
      },
    ];

    const normalCycle: WorkCycle = {
      id: 'cyc-normale',
      name: 'Ciclo Normale',
      description: 'Default template per Guaina',
      phaseTemplateIds: ['tpl-treccia', 'tpl-tubi', 'tpl-guaina', 'tpl-prod'],
      phaseWeights: [1, 1, 1, 7],
    };

    const specialCycleByName: WorkCycle = {
      id: 'cyc-speciale-tubo-guaina-tubo',
      name: 'Ciclo Speciale Tubo+Guaina+Tubo',
      description: 'Forza Taglio Guaina bloccante',
      phaseTemplateIds: ['tpl-treccia', 'tpl-tubi', 'tpl-guaina', 'tpl-prod'],
      phaseWeights: [1, 1, 1, 7],
      blockingPrepPhaseIds: ['Taglio Guaina'],
    };

    const priorityCycle: WorkCycle = {
      ...specialCycleByName,
      id: 'cyc-precedenza',
      blockingPrepPhaseIds: ['tpl-guaina'],
      nonBlockingPrepPhaseIds: ['tpl-guaina'],
    };

    // 1. Verifica risoluzione bidirezionale pura + priorità blocking > nonBlocking > default
    expect(isPhaseEffectivelyNonBlocking(templates[2], normalCycle, phaseTypes)).toBe(true);
    expect(isPhaseEffectivelyNonBlocking(templates[2], specialCycleByName, phaseTypes)).toBe(false);
    expect(isPhaseEffectivelyNonBlocking(templates[2], priorityCycle, phaseTypes)).toBe(false);

    // 2. Ciclo normale: completate Treccia + Tubi -> Produzione pronta anche con Guaina aperta
    const normalPhases = buildInitialJobPhasesFromMaster({
      cycle: normalCycle,
      phaseTemplates: templates,
      departmentCode: 'CP',
      departments: cpDepartments,
      phaseTypes,
    });
    expect(normalPhases.find((p) => p.id === 'tpl-guaina')?.isIndependent).toBe(true);
    const normalAfter2 = updatePhasesMaterialReadiness(
      normalPhases.map((p) =>
        p.id === 'tpl-treccia' || p.id === 'tpl-tubi' ? { ...p, status: 'completed' } : p
      ),
      { dependsOnPreparation: true, phaseTypes }
    );
    expect(normalAfter2.find((p) => p.id === 'tpl-prod')?.materialReady).toBe(true);

    // 3. Ciclo speciale con blockingPrepPhaseIds: ['Taglio Guaina'] -> Guaina diventa isIndependent=false
    const specialPhases = buildInitialJobPhasesFromMaster({
      cycle: specialCycleByName,
      phaseTemplates: templates,
      departmentCode: 'CP',
      departments: cpDepartments,
      phaseTypes,
    });
    expect(specialPhases.find((p) => p.id === 'tpl-guaina')?.isIndependent).toBe(false);

    const specialAfter2 = updatePhasesMaterialReadiness(
      specialPhases.map((p) =>
        p.id === 'tpl-treccia' || p.id === 'tpl-tubi' ? { ...p, status: 'completed' } : p
      ),
      { dependsOnPreparation: true, phaseTypes }
    );
    expect(specialAfter2.find((p) => p.id === 'tpl-prod')?.materialReady).toBe(false); // resta Attesa MAG

    const specialAfter3 = updatePhasesMaterialReadiness(
      specialAfter2.map((p) => (p.id === 'tpl-guaina' ? { ...p, status: 'completed' } : p)),
      { dependsOnPreparation: true, phaseTypes }
    );
    expect(specialAfter3.find((p) => p.id === 'tpl-prod')?.materialReady).toBe(true); // ora sblocca Produzione

    // 4. Riallineamento commessa aperta (computeJobPhasesTemplateSync) su ciclo speciale senza toccare fasi completate
    const openJobToRealign = makeJob({
      id: 'job-special-realign',
      ordinePF: '1150/PF',
      department: 'CP',
      workCycleId: 'cyc-speciale-tubo-guaina-tubo',
      status: 'IN_PREPARAZIONE',
      phases: [
        makePhase({
          id: 'tpl-treccia',
          name: 'Taglio Treccia',
          type: 'preparation',
          sequence: 1,
          status: 'completed',
          isIndependent: false,
          materialReady: true,
          departmentCodes: ['MAG'],
          workPeriods: completedWorkPeriods,
        }),
        makePhase({
          id: 'tpl-tubi',
          name: 'Preparazione Tubi',
          type: 'preparation',
          sequence: 2,
          status: 'completed',
          isIndependent: false,
          materialReady: true,
          departmentCodes: ['MAG'],
        }),
        makePhase({
          id: 'tpl-guaina',
          name: 'Taglio Guaina',
          type: 'preparation',
          sequence: 3,
          status: 'pending',
          isIndependent: true, // prima seguiva il default non bloccante
          materialReady: true,
          departmentCodes: ['MAG'],
        }),
        makePhase({
          id: 'tpl-prod',
          name: 'Crimpatura',
          type: 'production',
          sequence: 4,
          status: 'pending',
          isIndependent: false,
          materialReady: true, // risultava Pronta Prod.
          departmentCodes: ['CP'],
        }),
      ],
    });

    const syncRes = computeJobPhasesTemplateSync(
      openJobToRealign,
      templates,
      phaseTypes,
      true,
      [normalCycle, specialCycleByName]
    );
    expect(syncRes.changed).toBe(true);
    expect(syncRes.changedFields).toContain('isIndependent');
    expect(syncRes.changedFields).toContain('materialReady');
    expect(syncRes.prevBadgeHint).toBe('Pronta Prod.');
    expect(syncRes.nextBadgeHint).toBe('Attesa MAG');
    expect(syncRes.updatedPhases[0].status).toBe('completed');
    expect(syncRes.updatedPhases[0].workPeriods).toEqual(completedWorkPeriods);
    expect(syncRes.updatedPhases[2].isIndependent).toBe(false);
    expect(syncRes.updatedPhases[3].materialReady).toBe(false);

    // 5. Anche computeArticleCycleSyncForJob rispetta blockingPrepPhaseIds
    const articleSync = computeArticleCycleSyncForJob({
      job: openJobToRealign,
      article: {
        id: 'ART-SPEC',
        code: 'ART-SPEC',
        workCycleId: 'cyc-speciale-tubo-guaina-tubo',
        defaultDepartmentCode: 'CP',
      },
      workCycles: [normalCycle, specialCycleByName],
      phaseTemplates: templates,
      departments: cpDepartments,
      phaseTypes,
    });
    expect(articleSync.phases[0].workPeriods).toEqual(completedWorkPeriods);
    expect(articleSync.phases[2].isIndependent).toBe(false);
    expect(articleSync.phases[3].materialReady).toBe(false);
    expect(articleSync.phases[2].forcedBlockingByCycle).toBe(true);
    expect(articleSync.phases[0].forcedBlockingByCycle).toBeUndefined();
  });

  it('FASE 136-QUATER: getForcedBlockingPrepPhases rileva fasi forzate dal ciclo (STANDARD_M+G), ignora cicli normali/fasi skipped e supporta fallback via template', () => {
    const templates: WorkPhaseTemplate[] = [
      {
        id: 'tpl-treccia',
        name: 'Taglio Treccia',
        description: 'Treccia',
        type: 'preparation',
        departmentCodes: ['MAG'],
        isIndependent: false, // Default Blocca Prod.
        tracksTime: true,
        allowedMaterialTypes: ['TRECCIA'],
      },
      {
        id: 'tpl-tubi',
        name: 'Preparazione Tubi',
        description: 'Tubi',
        type: 'preparation',
        departmentCodes: ['MAG'],
        isIndependent: false, // Default Blocca Prod.
        tracksTime: true,
        allowedMaterialTypes: ['TUBI'],
      },
      {
        id: 'tpl-guaina',
        name: 'Taglio Guaina',
        description: 'Guaina',
        type: 'preparation',
        departmentCodes: ['MAG'],
        isIndependent: true, // Default template Non blocca Prod.
        tracksTime: true,
        allowedMaterialTypes: ['GUAINA'],
      },
      {
        id: 'tpl-prod',
        name: 'Crimpatura',
        description: 'Produzione CP',
        type: 'production',
        departmentCodes: ['CP'],
        isIndependent: false,
        tracksTime: true,
      },
    ];

    const cpDepartments: Department[] = [
      { id: 'CP', code: 'CP', name: 'CP', macroAreas: ['PRODUZIONE'], dependsOnPreparation: true },
    ];

    const normalCycle: WorkCycle = {
      id: 'cyc-std',
      name: 'STANDARD',
      description: 'Normale',
      phaseTemplateIds: ['tpl-treccia', 'tpl-tubi', 'tpl-guaina', 'tpl-prod'],
      phaseWeights: [1, 1, 1, 7],
    };

    const forcedCycle: WorkCycle = {
      id: 'cyc-std-mg',
      name: 'STANDARD_M+G',
      description: 'Forza Guaina prima della produzione',
      phaseTemplateIds: ['tpl-treccia', 'tpl-tubi', 'tpl-guaina', 'tpl-prod'],
      phaseWeights: [1, 1, 1, 7],
      blockingPrepPhaseIds: ['tpl-guaina'],
    };

    // 1. Commessa STANDARD_M+G costruita dal ciclo con forcedBlockingByCycle: true su Taglio Guaina -> ['Taglio Guaina']
    const forcedPhases = buildInitialJobPhasesFromMaster({
      cycle: forcedCycle,
      phaseTemplates: templates,
      departmentCode: 'CP',
      departments: cpDepartments,
      phaseTypes,
    });
    expect(forcedPhases.find((p) => p.id === 'tpl-treccia')?.forcedBlockingByCycle).toBeUndefined();
    expect(forcedPhases.find((p) => p.id === 'tpl-tubi')?.forcedBlockingByCycle).toBeUndefined();
    expect(forcedPhases.find((p) => p.id === 'tpl-guaina')?.forcedBlockingByCycle).toBe(true);

    const jobStandardMg = makeJob({
      id: 'job-std-mg',
      ordinePF: '1200/PF',
      workCycleId: 'cyc-std-mg',
      phases: forcedPhases,
    });
    expect(getForcedBlockingPrepPhases(jobStandardMg)).toEqual(['Taglio Guaina']);
    expect(getForcedBlockingPrepPhaseItems(jobStandardMg).map((p) => p.id)).toEqual(['tpl-guaina']);

    // 2. Commessa su ciclo normale (Taglio Treccia & Preparazione Tubi bloccanti di default, nessuna fase forzata) -> []
    const normalPhases = buildInitialJobPhasesFromMaster({
      cycle: normalCycle,
      phaseTemplates: templates,
      departmentCode: 'CP',
      departments: cpDepartments,
      phaseTypes,
    });
    const jobNormal = makeJob({
      id: 'job-std-norm',
      ordinePF: '1201/PF',
      workCycleId: 'cyc-std',
      phases: normalPhases,
    });
    expect(getForcedBlockingPrepPhases(jobNormal)).toEqual([]);
    expect(getForcedBlockingPrepPhases(jobNormal, templates, phaseTypes)).toEqual([]);

    // 3. Fallback tramite templatesByIdOrName su commessa storica non ancora riallineata (senza flag forcedBlockingByCycle)
    // dove template.isIndependent === true e phase.isIndependent === false -> ['Taglio Guaina']
    const legacyUnrealignedJob = makeJob({
      id: 'job-legacy-mg',
      ordinePF: '1202/PF',
      workCycleId: 'cyc-std-mg',
      phases: [
        makePhase({
          id: 'tpl-treccia',
          name: 'Taglio Treccia',
          type: 'preparation',
          sequence: 1,
          isIndependent: false,
          materialReady: true,
          departmentCodes: ['MAG'],
        }),
        makePhase({
          id: 'tpl-tubi',
          name: 'Preparazione Tubi',
          type: 'preparation',
          sequence: 2,
          isIndependent: false,
          materialReady: true,
          departmentCodes: ['MAG'],
        }),
        makePhase({
          id: 'tpl-guaina',
          name: 'Taglio Guaina',
          type: 'preparation',
          sequence: 3,
          isIndependent: false, // forzata ma senza forcedBlockingByCycle salvato
          materialReady: true,
          departmentCodes: ['MAG'],
        }),
        makePhase({
          id: 'tpl-prod',
          name: 'Crimpatura',
          type: 'production',
          sequence: 4,
          isIndependent: false,
          materialReady: false,
          departmentCodes: ['CP'],
        }),
      ],
    });
    expect(getForcedBlockingPrepPhases(legacyUnrealignedJob)).toEqual([]);
    expect(getForcedBlockingPrepPhases(legacyUnrealignedJob, templates, phaseTypes)).toEqual([
      'Taglio Guaina',
    ]);

    // 4. Fase forzata ma già marcata status: 'skipped' -> esclusa sia da flag che da fallback template
    const skippedJobStandardMg = makeJob({
      ...jobStandardMg,
      phases: jobStandardMg.phases.map((p) =>
        p.id === 'tpl-guaina' ? { ...p, status: 'skipped' } : p
      ),
    });
    expect(getForcedBlockingPrepPhases(skippedJobStandardMg, templates, phaseTypes)).toEqual([]);

    // 5. Verifica che computeJobPhasesTemplateSync imposti forcedBlockingByCycle su fasi aperte
    const syncedLegacy = computeJobPhasesTemplateSync(
      makeJob({
        ...legacyUnrealignedJob,
        phases: legacyUnrealignedJob.phases.map((p) =>
          p.id === 'tpl-guaina' ? { ...p, isIndependent: true } : p
        ),
      }),
      templates,
      phaseTypes,
      true,
      [normalCycle, forcedCycle]
    );
    expect(syncedLegacy.changed).toBe(true);
    expect(syncedLegacy.changedFields).toContain('forcedBlockingByCycle');
    expect(syncedLegacy.updatedPhases.find((p) => p.id === 'tpl-guaina')?.forcedBlockingByCycle).toBe(
      true
    );
  });
});

