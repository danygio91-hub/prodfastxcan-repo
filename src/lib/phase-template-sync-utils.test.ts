import { describe, expect, it } from 'vitest';
import type { Article, Department, JobOrder, JobPhase, WorkCycle, WorkPhaseTemplate } from '@/types';
import { DEFAULT_GLOBAL_SETTINGS } from './settings-types';
import { computeJobPhasesTemplateSync } from './phase-template-sync-utils';
import { buildInitialJobPhasesFromMaster, computeArticleCycleSyncForJob } from './article-cycle-sync';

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
});

