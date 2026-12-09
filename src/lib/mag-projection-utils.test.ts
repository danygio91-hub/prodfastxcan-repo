import { describe, it, expect } from 'vitest';
import type { Department, JobOrder, JobPhase } from '@/types';
import type { PhaseTypeConfig } from '@/lib/phase-utils';
import { resolveJobWeekAndYear } from '@/lib/job-week-utils';
import {
  computeMagDashboardSummary,
  countActiveMagJobs,
  getMagFinishingStageInfo,
  getMagPrepStageInfo,
  getProductionHandoffBadge,
} from '@/lib/mag-projection-utils';

const PHASE_TYPES: PhaseTypeConfig[] = [
  { id: 'preparation', label: 'Preparazione', isExternalRouting: false, isTerminal: false, macroArea: 'PREPARAZIONE' },
  { id: 'production', label: 'Produzione', isExternalRouting: false, isTerminal: false, macroArea: 'PRODUZIONE' },
  { id: 'quality', label: 'Qualità', isExternalRouting: false, isTerminal: false, macroArea: 'QLTY_PACK' },
  { id: 'packaging', label: 'Imballaggio', isExternalRouting: false, isTerminal: true, macroArea: 'QLTY_PACK' },
];

const DEPARTMENTS: Department[] = [
  { id: 'CP', code: 'CP', name: 'Connessioni Piccole', macroAreas: ['PRODUZIONE'], dependsOnPreparation: true },
  { id: 'CG', code: 'CG', name: 'Connessioni Grandi', macroAreas: ['PRODUZIONE'], dependsOnPreparation: true },
  { id: 'BF', code: 'BF', name: 'Connessioni Barre', macroAreas: ['PRODUZIONE'], dependsOnPreparation: false },
  { id: 'MAG', code: 'MAG', name: 'Magazzino', macroAreas: ['PREPARAZIONE', 'QLTY_PACK'], dependsOnPreparation: false },
];

function makePhase(overrides: Partial<JobPhase> = {}): JobPhase {
  return {
    id: 'ph-1',
    name: 'Fase',
    type: 'production',
    sequence: 1,
    status: 'pending',
    materialReady: false,
    workPeriods: [],
    materialConsumptions: [],
    departmentCodes: [],
    ...overrides,
  };
}

function makeJob(overrides: Partial<JobOrder>): JobOrder {
  return {
    id: 'job-1',
    ordinePF: '964/PF',
    cliente: 'CLIENTE TEST',
    details: 'ART-001',
    postazioneLavoro: '',
    qta: 100,
    department: 'CG',
    dataConsegnaFinale: '2026-12-18',
    status: 'DA_INIZIARE',
    phases: [],
    createdAt: '2026-11-01T08:00:00Z',
    ...overrides,
  };
}

describe('mag-projection-utils (FASE 126)', () => {
  it('1) Commessa CG con dataFinePreparazione Sett. 49 e dataConsegnaFinale Sett. 51 proietta Prep in 49 e Finitura in 51 mentre CG resta in 51', () => {
    const nowWeek49 = new Date('2026-11-30T10:00:00Z'); // ISO Week 49 / 2026
    const job = makeJob({
      department: 'CG',
      dataFinePreparazione: '2026-12-04', // Sett. 49
      dataConsegnaFinale: '2026-12-18', // Sett. 51
      isoWeek: 51,
      weekYear: 2026,
      targetWeek: '2026-W51',
      phases: [
        makePhase({ id: 'p1', name: 'Taglio Cavo', type: 'preparation', sequence: 1, status: 'pending' }),
        makePhase({ id: 'p2', name: 'Cablaggio', type: 'production', sequence: 2, status: 'pending' }),
        makePhase({ id: 'p3', name: 'Imballo', type: 'packaging', sequence: 3, status: 'pending' }),
      ],
    });

    const prepInfo = getMagPrepStageInfo(job, PHASE_TYPES, nowWeek49);
    const finInfo = getMagFinishingStageInfo(job, PHASE_TYPES, nowWeek49);
    const prodWeek = resolveJobWeekAndYear(job);

    expect(prepInfo.includedInMagPrep).toBe(true);
    expect(prepInfo.isMissingPrepDate).toBe(false);
    expect(prepInfo.plannedWeek).toEqual({ week: 49, year: 2026 });
    expect(prepInfo.effectiveWeek).toEqual({ week: 49, year: 2026, isRolledOver: false });
    expect(prepInfo.prepStatus).toBe('DA_PREPARARE');

    expect(finInfo.includedInMagFinishing).toBe(true);
    expect(finInfo.plannedWeek).toEqual({ week: 51, year: 2026 });
    expect(finInfo.effectiveWeek).toEqual({ week: 51, year: 2026, isRolledOver: false });
    expect(finInfo.finishingStatus).toBe('IN_ATTESA_PROD');

    // CG nei tab produttivi resta ancorata alla Consegna Finale (Sett. 51)
    expect(prodWeek).toEqual({ week: 51, year: 2026 });
  });

  it('2) Commessa BF senza fasi PREPARAZIONE e esclusa da MAG Preparazione, inclusa in Finitura e su BF non mostra mai Attesa MAG', () => {
    const nowWeek49 = new Date('2026-11-30T10:00:00Z');
    const bfNoPrepJob = makeJob({
      id: 'bf-1',
      department: 'BF',
      phases: [
        makePhase({ id: 'p1', name: 'Piegatura Barra', type: 'production', sequence: 1, status: 'pending' }),
        makePhase({ id: 'p2', name: 'Collaudo', type: 'quality', sequence: 2, status: 'pending' }),
      ],
    });

    const prepInfo = getMagPrepStageInfo(bfNoPrepJob, PHASE_TYPES, nowWeek49);
    const finInfo = getMagFinishingStageInfo(bfNoPrepJob, PHASE_TYPES, nowWeek49);
    const badge = getProductionHandoffBadge(bfNoPrepJob, DEPARTMENTS, PHASE_TYPES);

    expect(prepInfo.includedInMagPrep).toBe(false);
    expect(finInfo.includedInMagFinishing).toBe(true);
    expect(badge).toBeNull();

    // Anche se BF avesse una fase preparazione aperta, dependsOnPreparation=false non deve mai bloccare/mostrare Attesa MAG
    const bfWithPrepOpen = makeJob({
      id: 'bf-2',
      department: 'BF',
      phases: [
        makePhase({ id: 'p0', name: 'Taglio Guaina', type: 'preparation', sequence: 1, status: 'pending' }),
        makePhase({ id: 'p1', name: 'Lavorazione Barra', type: 'production', sequence: 2, status: 'pending' }),
      ],
    });
    expect(getProductionHandoffBadge(bfWithPrepOpen, DEPARTMENTS, PHASE_TYPES)?.code).not.toBe('ATTESA_MAG');
  });

  it('3) Commessa CP con 2 prep obbligatorie completate + 1 prep isIndependent pending risulta PREP_PARZIALE_INDIP in MAG e Pronta Prod. su CP', () => {
    const nowWeek49 = new Date('2026-11-30T10:00:00Z');
    const job = makeJob({
      id: 'cp-1',
      department: 'CP',
      dataFinePreparazione: '2026-12-03',
      phases: [
        makePhase({ id: 'p1', name: 'Prelievo', type: 'preparation', sequence: 1, status: 'completed', isIndependent: false }),
        makePhase({ id: 'p2', name: 'Taglio Cavo', type: 'preparation', sequence: 2, status: 'completed', isIndependent: false }),
        makePhase({ id: 'p3', name: 'Taglio Guaina', type: 'preparation', sequence: 3, status: 'pending', isIndependent: true }),
        makePhase({ id: 'p4', name: 'Crimpatura', type: 'production', sequence: 4, status: 'pending', isIndependent: false }),
        makePhase({ id: 'p5', name: 'Imballo', type: 'packaging', sequence: 5, status: 'pending', isIndependent: false }),
      ],
    });

    const prepInfo = getMagPrepStageInfo(job, PHASE_TYPES, nowWeek49);
    const badge = getProductionHandoffBadge(job, DEPARTMENTS, PHASE_TYPES);

    expect(prepInfo.includedInMagPrep).toBe(true);
    expect(prepInfo.mandatoryPrepDone).toBe(true);
    expect(prepInfo.openIndependentPrepCount).toBe(1);
    expect(prepInfo.completedPrep).toBe(2);
    expect(prepInfo.totalPrep).toBe(3);
    expect(prepInfo.prepStatus).toBe('PREP_PARZIALE_INDIP');

    expect(badge).not.toBeNull();
    expect(badge?.code).toBe('PRONTA_PROD');
    expect(badge?.label).toBe('Pronta Prod.');
  });

  it('4) Commessa passata via fastForwardToPackaging / forceFinishProduction (FINE_PRODUZIONE) diventa PRONTA_FINITURA in MAG Finitura', () => {
    const nowWeek49 = new Date('2026-11-30T10:00:00Z');
    const job = makeJob({
      id: 'ff-1',
      department: 'CG',
      status: 'FINE_PRODUZIONE',
      phases: [
        makePhase({ id: 'p1', name: 'Prep', type: 'preparation', sequence: 1, status: 'completed' }),
        makePhase({ id: 'p2', name: 'Prod', type: 'production', sequence: 2, status: 'skipped', forced: true }),
        makePhase({ id: 'p3', name: 'Qualita', type: 'quality', sequence: 3, status: 'pending' }),
        makePhase({ id: 'p4', name: 'Imballo', type: 'packaging', sequence: 4, status: 'pending' }),
      ],
    });

    const prepInfo = getMagPrepStageInfo(job, PHASE_TYPES, nowWeek49);
    const finInfo = getMagFinishingStageInfo(job, PHASE_TYPES, nowWeek49);
    const badge = getProductionHandoffBadge(job, DEPARTMENTS, PHASE_TYPES);

    expect(prepInfo.prepStatus).toBe('PREPARATA');
    expect(finInfo.finishingStatus).toBe('PRONTA_FINITURA');
    expect(badge?.code).toBe('IN_FINITURA_MAG');
    expect(badge?.label).toBe('In Finitura MAG');
  });

  it('5) Commessa priva di dataFinePreparazione cade nel secchiello di dataConsegnaFinale con isMissingPrepDate: true', () => {
    const nowWeek49 = new Date('2026-11-30T10:00:00Z');
    const job = makeJob({
      id: 'noprepdate-1',
      department: 'CP',
      dataFinePreparazione: '',
      dataConsegnaFinale: '2026-12-18', // Sett. 51
      isoWeek: 51,
      weekYear: 2026,
      phases: [
        makePhase({ id: 'p1', name: 'Prep', type: 'preparation', sequence: 1, status: 'pending' }),
        makePhase({ id: 'p2', name: 'Prod', type: 'production', sequence: 2, status: 'pending' }),
      ],
    });

    const prepInfo = getMagPrepStageInfo(job, PHASE_TYPES, nowWeek49);

    expect(prepInfo.isMissingPrepDate).toBe(true);
    expect(prepInfo.fallbackDeliveryWeekUsed).toBe(true);
    expect(prepInfo.plannedWeek).toEqual({ week: 51, year: 2026 });
    expect(prepInfo.effectiveWeek).toEqual({ week: 51, year: 2026, isRolledOver: false });
  });

  it('6) Commessa marcata Spedito in settimana passata risulta COMPLETATA_SPEDITA e resta congelata senza rollover', () => {
    const nowWeek50 = new Date('2026-12-09T10:00:00Z'); // ISO Week 50 / 2026
    const shippedJob = makeJob({
      id: 'shipped-1',
      department: 'CG',
      status: 'Spedito',
      dataFinePreparazione: '2026-11-04', // Sett. 45
      dataConsegnaFinale: '2026-11-06', // Sett. 45
      isoWeek: 45,
      weekYear: 2026,
      targetWeek: '2026-W45',
      phases: [
        makePhase({ id: 'p1', name: 'Prep', type: 'preparation', sequence: 1, status: 'completed' }),
        makePhase({ id: 'p2', name: 'Prod', type: 'production', sequence: 2, status: 'completed' }),
        makePhase({ id: 'p3', name: 'Imballo', type: 'packaging', sequence: 3, status: 'completed' }),
      ],
    });

    const finInfo = getMagFinishingStageInfo(shippedJob, PHASE_TYPES, nowWeek50);
    const badge = getProductionHandoffBadge(shippedJob, DEPARTMENTS, PHASE_TYPES);

    expect(finInfo.finishingStatus).toBe('COMPLETATA_SPEDITA');
    expect(finInfo.plannedWeek).toEqual({ week: 45, year: 2026 });
    expect(finInfo.effectiveWeek).toEqual({ week: 45, year: 2026, isRolledOver: false });
    expect(badge).toBeNull();
  });

  it('countActiveMagJobs e computeMagDashboardSummary calcolano conteggi coerenti senza duplicati', () => {
    const nowWeek50 = new Date('2026-12-09T10:00:00Z');
    const j1 = makeJob({
      id: 'j1',
      department: 'CP',
      status: 'DA_INIZIARE',
      phases: [
        makePhase({ id: 'p1', name: 'Prep', type: 'preparation', sequence: 1, status: 'pending' }),
        makePhase({ id: 'p2', name: 'Prod', type: 'production', sequence: 2, status: 'pending' }),
        makePhase({ id: 'p3', name: 'Imballo', type: 'packaging', sequence: 3, status: 'pending' }),
      ],
    });
    const j2 = makeJob({
      id: 'j2',
      department: 'CG',
      status: 'FINE_PRODUZIONE',
      phases: [
        makePhase({ id: 'p1', name: 'Prep', type: 'preparation', sequence: 1, status: 'completed' }),
        makePhase({ id: 'p2', name: 'Prod', type: 'production', sequence: 2, status: 'completed' }),
        makePhase({ id: 'p3', name: 'Qualita', type: 'quality', sequence: 3, status: 'pending' }),
      ],
    });
    const j3Shipped = makeJob({
      id: 'j3',
      department: 'BF',
      status: 'Spedito',
      phases: [
        makePhase({ id: 'p1', name: 'Prod', type: 'production', sequence: 1, status: 'completed' }),
        makePhase({ id: 'p2', name: 'Imballo', type: 'packaging', sequence: 2, status: 'completed' }),
      ],
    });

    expect(countActiveMagJobs([j1, j2, j3Shipped], PHASE_TYPES, nowWeek50)).toBe(2);

    const summary = computeMagDashboardSummary([j1, j2], [j1, j2, j3Shipped], PHASE_TYPES, nowWeek50);
    expect(summary.prepTabCount).toBe(2);
    expect(summary.prepCounts.DA_PREPARARE).toBe(1);
    expect(summary.prepCounts.PREPARATA).toBe(1);
    expect(summary.finishingTabCount).toBe(3);
    expect(summary.readyForFinishingCount).toBe(1);
    expect(summary.finishingCounts.COMPLETATA_SPEDITA).toBe(1);
  });

  it('7) Cintura MAG (FASE 127-BIS): Taglio Barra BF/CG esclusa da MAG Prep; Isolamento misto MAG+CP+CG+BF inclusa in MAG Finitura', () => {
    const nowWeek49 = new Date('2026-11-30T10:00:00Z');
    const jobWithTaglioBarraAndIsolamento = makeJob({
      id: 'bf-taglio-1',
      department: 'BF',
      dataFinePreparazione: '2026-12-04',
      dataConsegnaFinale: '2026-12-18',
      phases: [
        makePhase({
          id: 'taglio-barra',
          name: 'Taglio Barra',
          type: 'production',
          sequence: 1,
          departmentCodes: ['BF', 'CG'],
          allowedMaterialTypes: ['BARRA'],
          status: 'pending',
        }),
        makePhase({
          id: 'prep-solo-bf',
          name: 'Prep Solo BF',
          type: 'preparation',
          sequence: 2,
          departmentCodes: ['BF'],
          status: 'pending',
        }),
        makePhase({
          id: 'isolamento',
          name: 'Isolamento',
          type: 'packaging',
          sequence: 3,
          departmentCodes: ['MAG', 'CP', 'CG', 'BF'],
          status: 'pending',
        }),
      ],
    });

    const prepInfo = getMagPrepStageInfo(jobWithTaglioBarraAndIsolamento, PHASE_TYPES, nowWeek49);
    const finInfo = getMagFinishingStageInfo(jobWithTaglioBarraAndIsolamento, PHASE_TYPES, nowWeek49);
    const badge = getProductionHandoffBadge(jobWithTaglioBarraAndIsolamento, DEPARTMENTS, PHASE_TYPES);

    // Taglio Barra (production) + fase prep solo BF -> nessuna fase entra in MAG Preparazione
    expect(prepInfo.hasPrepPhases).toBe(false);
    expect(prepInfo.includedInMagPrep).toBe(false);
    expect(badge).toBeNull();

    // Isolamento (MAG + CP + CG + BF) resta regolarmente inclusa in MAG Finitura & Imballo
    expect(finInfo.hasFinishingPhases).toBe(true);
    expect(finInfo.includedInMagFinishing).toBe(true);
    expect(finInfo.totalFinishing).toBe(1);
    expect(finInfo.finishingStatus).toBe('IN_ATTESA_PROD');
  });
});
