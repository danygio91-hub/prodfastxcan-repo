import { describe, expect, it } from 'vitest';
import type { Article, JobOrder, JobPhase } from '@/types';
import type { DayCapacityConfigData, DefaultCapacityBaselineData } from './capacity-utils';
import {
  HOURS_PER_WORKER_DAY,
  calculateWeeklyAvailableHours,
} from './capacity-utils';
import type { CompanyClosure } from './company-calendar-utils';
import {
  computeRealCapacityForDateRange,
  simulateWorkloadReport,
} from './workload-simulator-utils';
import { buildWorkloadReportWorkbook } from './workload-report-excel-export';

function makePhase(overrides: Partial<JobPhase> = {}): JobPhase {
  return {
    id: overrides.id ?? 'p1',
    name: overrides.name ?? 'Fase',
    type: overrides.type ?? 'production',
    sequence: overrides.sequence ?? 1,
    status: overrides.status ?? 'pending',
    materialReady: overrides.materialReady ?? true,
    workPeriods: overrides.workPeriods ?? [],
    materialConsumptions: overrides.materialConsumptions ?? [],
    departmentCodes: overrides.departmentCodes ?? [],
    ...overrides,
  };
}

function makeJob(overrides: Partial<JobOrder> & { odlNumber?: string; articolo?: string } = {}): JobOrder {
  return {
    id: overrides.id ?? 'job-1',
    ordinePF: overrides.ordinePF ?? '100/PF',
    cliente: overrides.cliente ?? 'Cliente Test',
    details: overrides.details ?? 'ART-1',
    qta: overrides.qta ?? 10,
    department: overrides.department ?? 'CP',
    status: overrides.status ?? 'In Produzione',
    dataConsegnaFinale: overrides.dataConsegnaFinale ?? '2026-05-14',
    phases: overrides.phases ?? [],
    ...overrides,
  } as JobOrder;
}

describe('workload-simulator-utils', () => {
  it('zeroes out holidays & closures and prorates overtime without mutating saved buckets', () => {
    const buckets: Record<string, DayCapacityConfigData> = {
      CP_2025_W52: { L: 2, M: 2, Me: 2, G: 2, V: 2, overtime: 9 },
    };
    const snapshotBefore = JSON.stringify(buckets);

    // Sett. 52/2025: 22-24 Dic lavorativi (3 gg), 25-26 Dic Natale/S.Stefano (0h)
    const res = computeRealCapacityForDateRange({
      startDate: '2025-12-22',
      endDate: '2025-12-28',
      depts: ['CP'],
      hoursPerDayPerOperator: 8,
      capacityBuckets: buckets,
      whatIfByDept: {
        CP: { deltaOperators: 1, extraHours: 5 },
      },
    });

    expect(res.workingDaysCount).toBe(3);
    // Reale: (2+2+2)*8 = 48h ordinarie + 9h straordinario (3/3 gg effettivi della settimana) = 57h
    expect(res.byDept.CP.realCapacity).toBe(57);
    // Simulata: 57 + (+1 addetto * 8h * 3 gg lav.) + 5h extra = 57 + 24 + 5 = 86h
    expect(res.byDept.CP.simulatedCapacity).toBe(86);
    expect(JSON.stringify(buckets)).toBe(snapshotBefore);
  });

  it('prorates partial week capacity and falls back to baseline default capacity', () => {
    const defaultCapacities: Partial<Record<'CP', DefaultCapacityBaselineData>> = {
      CP: {
        L: 1,
        M: 1,
        Me: 2,
        G: 2,
        V: 2,
        overtime: 10,
        effectiveFromYear: 2026,
        effectiveFromWeek: 1,
      },
    };

    // Mer 13 -> Ven 15 Maggio 2026 (3 giorni lavorativi su 5 nella settimana ISO 20/2026)
    const res = computeRealCapacityForDateRange({
      startDate: '2026-05-13',
      endDate: '2026-05-15',
      depts: ['CP'],
      hoursPerDayPerOperator: 8,
      capacityBuckets: {},
      defaultCapacities,
    });

    // (Me:2 + G:2 + V:2)*8 = 48h + (10 * 3/5 = 6h) = 54h
    expect(res.workingDaysCount).toBe(3);
    expect(res.byDept.CP.realCapacity).toBe(54);
  });

  it('distinguishes RESIDUAL vs TOTAL hours and handles completed phase exclusion', () => {
    const jobs: JobOrder[] = [
      makeJob({
        id: 'j-cp',
        ordinePF: '201/PF',
        department: 'CP',
        qta: 60,
        dataConsegnaFinale: '2026-05-14',
        phases: [
          makePhase({
            id: 'p1',
            name: 'Taglio',
            type: 'production',
            sequence: 1,
            status: 'completed',
            expectedMinutesPerPiece: 2, // 60 * 2 / 60 = 2h completate
          }),
          makePhase({
            id: 'p2',
            name: 'Cablaggio',
            type: 'production',
            sequence: 2,
            status: 'pending',
            expectedMinutesPerPiece: 3, // 60 * 3 / 60 = 3h residue
          }),
        ],
      }),
    ];

    const residualRes = simulateWorkloadReport({
      startDate: '2026-05-11',
      endDate: '2026-05-17',
      selectedProductionDepts: ['CP'],
      hoursMode: 'RESIDUAL',
      jobs,
      capacityBuckets: { CP_2026_W20: { L: 1, M: 1, Me: 1, G: 1, V: 1, overtime: 0 } },
    });

    const totalRes = simulateWorkloadReport({
      startDate: '2026-05-11',
      endDate: '2026-05-17',
      selectedProductionDepts: ['CP'],
      hoursMode: 'TOTAL',
      jobs,
      capacityBuckets: { CP_2026_W20: { L: 1, M: 1, Me: 1, G: 1, V: 1, overtime: 0 } },
    });

    expect(residualRes.productionSubtotal.totalLoadHours).toBe(3);
    expect(totalRes.productionSubtotal.totalLoadHours).toBe(5);
  });

  it('separates overdue backlog, respects includeOverdue toggle, filters depts and calculates shortage verdict', () => {
    const jobs: JobOrder[] = [
      makeJob({
        id: 'overdue-cp',
        ordinePF: '301/PF',
        department: 'CP',
        qta: 60,
        dataConsegnaFinale: '2026-05-05', // precedente a startDate
        phases: [makePhase({ id: 'p1', name: 'Prod', expectedMinutesPerPiece: 20 })], // 20h
      }),
      makeJob({
        id: 'inrange-cp',
        ordinePF: '302/PF',
        department: 'CP',
        qta: 60,
        dataConsegnaFinale: '2026-05-14',
        phases: [makePhase({ id: 'p1', name: 'Prod', expectedMinutesPerPiece: 30 })], // 30h
      }),
      makeJob({
        id: 'inrange-bf',
        ordinePF: '303/PF',
        department: 'BF',
        qta: 60,
        dataConsegnaFinale: '2026-05-14',
        phases: [makePhase({ id: 'p1', name: 'Prod', expectedMinutesPerPiece: 10 })], // 10h
      }),
      makeJob({
        id: 'shipped-cp',
        ordinePF: '304/PF',
        department: 'CP',
        status: 'Spedito',
        qta: 60,
        dataConsegnaFinale: '2026-05-14',
        phases: [makePhase({ id: 'p1', name: 'Prod', status: 'completed', expectedMinutesPerPiece: 15 })],
      }),
    ];

    const withOverdue = simulateWorkloadReport({
      startDate: '2026-05-11',
      endDate: '2026-05-15',
      selectedProductionDepts: ['CP'],
      includeOverdue: true,
      hoursPerDayPerOperator: 8,
      jobs,
      capacityBuckets: { CP_2026_W20: { L: 1, M: 1, Me: 1, G: 1, V: 1, overtime: 0 } }, // 40h
    });

    expect(withOverdue.productionSubtotal.overdueHours).toBe(20);
    expect(withOverdue.productionSubtotal.inRangeHours).toBe(30);
    expect(withOverdue.productionSubtotal.totalLoadHours).toBe(50);
    expect(withOverdue.productionSubtotal.realCapacity).toBe(40);
    expect(withOverdue.productionSubtotal.balanceSimulated).toBe(-10);
    // 10h deficit con 8h/gg = 1.25 gg/uomo -> su 5 gg lavorativi = 10 / 40 = 0.25 addetti extra
    expect(withOverdue.productionSubtotal.extraManDaysNeeded).toBe(1.25);
    expect(withOverdue.productionSubtotal.extraOperatorsNeeded).toBe(0.25);
    expect(withOverdue.includedJobs.map((j) => j.ordinePF)).toEqual(['301/PF', '302/PF']);

    const withoutOverdue = simulateWorkloadReport({
      startDate: '2026-05-11',
      endDate: '2026-05-15',
      selectedProductionDepts: ['CP'],
      includeOverdue: false,
      hoursPerDayPerOperator: 8,
      jobs,
      capacityBuckets: { CP_2026_W20: { L: 1, M: 1, Me: 1, G: 1, V: 1, overtime: 0 } },
    });
    expect(withoutOverdue.productionSubtotal.overdueHours).toBe(0);
    expect(withoutOverdue.productionSubtotal.totalLoadHours).toBe(30);
    expect(withoutOverdue.productionSubtotal.balanceSimulated).toBe(10);
  });

  it('keeps MAG completely separate from production subtotal and never uses total article fallback for MAG', () => {
    const articles: Article[] = [
      {
        id: 'art-mag',
        code: 'ART-MAG',
        description: 'Articolo Test',
        billOfMaterials: [],
        expectedMinutesDefault: 600, // 10h/pz produttive: NON devono mai entrare nel carico MAG!
        historicalTimes: {
          averageMinutesPerPiece: 600,
          averagePhaseTimes: [
            { name: 'Taglio Treccia', averageMinutesPerPiece: 1.5, type: 'preparation' },
          ],
          lastUpdate: '2026-05-01',
        },
        phaseTimes: {
          ph_pack: {
            phaseId: 'ph_pack',
            phaseName: 'Imballo',
            expectedMinutesPerPiece: 0.5,
            detectedMinutesPerPiece: 0,
          },
        },
      } as Article,
    ];

    const jobs: JobOrder[] = [
      makeJob({
        id: 'job-mag-1',
        ordinePF: '401/PF',
        department: 'CP',
        details: 'ART-MAG',
        articolo: 'ART-MAG',
        qta: 60,
        dataFinePreparazione: '2026-05-12',
        dataConsegnaFinale: '2026-05-14',
        phases: [
          makePhase({
            id: 'ph_prep',
            name: 'Taglio Treccia',
            type: 'preparation',
            sequence: 1,
            departmentCodes: ['MAG'],
          }),
          makePhase({
            id: 'ph_prod',
            name: 'Crimpatura',
            type: 'production',
            sequence: 2,
            departmentCodes: ['CP'],
            expectedMinutesPerPiece: 4, // 4h CP
          }),
          makePhase({
            id: 'ph_pack',
            name: 'Imballo',
            type: 'packaging',
            sequence: 3,
            departmentCodes: ['MAG'],
          }),
        ],
      }),
    ];

    const res = simulateWorkloadReport({
      startDate: '2026-05-11',
      endDate: '2026-05-15',
      selectedProductionDepts: ['CP'],
      includeMag: true,
      jobs,
      articles,
      capacityBuckets: {
        CP_2026_W20: { L: 1, M: 1, Me: 1, G: 1, V: 1, overtime: 0 }, // 38h (5 * 7.6)
        MAG_2026_W20: { L: 1, M: 1, Me: 1, G: 1, V: 1, overtime: 0 }, // 38h (5 * 7.6)
      },
    });

    // Produzione CP usa calculateJobHours (expectedMinutesDefault 600 * 60 / 60 = 600h, separato dal MAG)
    expect(res.productionSubtotal.totalLoadHours).toBe(600);
    expect(res.productionSubtotal.realCapacity).toBe(38);

    // MAG ignora expectedMinutesDefault (600) e usa SOLO i tempi granulari Prep (1.5h) + Imballo (0.5h) = 2h
    const magRow = res.departments.find((d) => d.dept === 'MAG');
    expect(magRow?.totalLoadHours).toBe(2);
    expect(magRow?.missingTimeCount).toBe(0);
    expect(res.totalWithMag?.totalLoadHours).toBe(602);
    expect(res.totalWithMag?.realCapacity).toBe(76);

    // Verifica ulteriore: senza tempi granulari MAG, anche con expectedMinutesDefault = 600 il carico MAG resta 0 e segnala missingTime
    const missingMagRes = simulateWorkloadReport({
      startDate: '2026-05-11',
      endDate: '2026-05-15',
      selectedProductionDepts: ['CP'],
      includeMag: true,
      jobs: [
        makeJob({
          id: 'job-mag-missing',
          ordinePF: '402/PF',
          department: 'CP',
          details: 'ART-MAG-EMPTY',
          qta: 60,
          dataFinePreparazione: '2026-05-12',
          dataConsegnaFinale: '2026-05-14',
          phases: [
            makePhase({
              id: 'ph_prep_empty',
              name: 'Taglio Senza Tempo',
              type: 'preparation',
              sequence: 1,
              departmentCodes: ['MAG'],
            }),
          ],
        }),
      ],
      articles: [
        {
          id: 'art-mag-empty',
          code: 'ART-MAG-EMPTY',
          description: 'Senza tempi MAG',
          billOfMaterials: [],
          expectedMinutesDefault: 600,
        } as Article,
      ],
      capacityBuckets: {
        CP_2026_W20: { L: 1, M: 1, Me: 1, G: 1, V: 1, overtime: 0 },
        MAG_2026_W20: { L: 1, M: 1, Me: 1, G: 1, V: 1, overtime: 0 },
      },
    });
    const missingMagRow = missingMagRes.departments.find((d) => d.dept === 'MAG');
    expect(missingMagRow?.totalLoadHours).toBe(0);
    expect(missingMagRow?.missingTimeCount).toBe(1);
  });

  it('builds a 3-sheet ExcelJS workbook with true numeric cells', () => {
    const sim = simulateWorkloadReport({
      startDate: '2026-05-11',
      endDate: '2026-05-15',
      selectedProductionDepts: ['CP'],
      jobs: [
        makeJob({
          ordinePF: '501/PF',
          department: 'CP',
          qta: 12,
          dataConsegnaFinale: '2026-05-13',
          phases: [
            makePhase({
              id: 'p1',
              name: 'Fase',
              type: 'production',
              sequence: 1,
              expectedMinutesPerPiece: 5,
            }),
          ],
        }),
      ],
      capacityBuckets: {
        CP_2026_W20: { L: 1, M: 1, Me: 1, G: 1, V: 1, overtime: 0 },
      },
    });

    const wb = buildWorkloadReportWorkbook(sim, new Date(2026, 4, 11, 9, 0));
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      'Riepilogo & Simulazione',
      'Spaccato Settimanale',
      'Commesse nel Carico',
    ]);

    const wsJobs = wb.getWorksheet('Commesse nel Carico');
    const firstDataRow = wsJobs?.getRow(2);
    expect(firstDataRow?.getCell(7).value).toBe(12);
    expect(typeof firstDataRow?.getCell(11).value).toBe('number');
    expect(firstDataRow?.getCell(11).value).toBe(1);
  });

  it('matches Programmazione weekly capacity at 7.6 h/day (5 operators x 3 days = 114.0 h prod, 342.0 h total, 91.2 h MAG)', () => {
    expect(HOURS_PER_WORKER_DAY).toBe(7.6);

    const buckets: Record<string, DayCapacityConfigData> = {
      CP_2026_W50: { L: 5, M: 0, Me: 5, G: 5, V: 5, overtime: 0 },
      CG_2026_W50: { L: 5, M: 0, Me: 5, G: 5, V: 5, overtime: 0 },
      BF_2026_W50: { L: 5, M: 0, Me: 5, G: 5, V: 5, overtime: 0 },
      MAG_2026_W50: { L: 4, M: 0, Me: 4, G: 4, V: 4, overtime: 0 },
    };

    // Mercoledì 09/12/2026 -> Venerdì 11/12/2026 (3 giorni lavorativi residui nella Sett. 50/2026)
    const wedDec9 = new Date(2026, 11, 9, 12, 0, 0);
    const progCp = calculateWeeklyAvailableHours(buckets.CP_2026_W50, 2026, 50, wedDec9, []);
    const progMag = calculateWeeklyAvailableHours(buckets.MAG_2026_W50, 2026, 50, wedDec9, []);

    expect(progCp.remainingHours).toBe(114);
    expect(progMag.remainingHours).toBe(91.2);

    // Report senza specificare hoursPerDayPerOperator -> usa default 7.6 h/gg identico a Programmazione
    const reportSim = simulateWorkloadReport({
      startDate: '2026-12-09',
      endDate: '2026-12-13',
      selectedProductionDepts: ['CP', 'CG', 'BF'],
      includeMag: true,
      jobs: [],
      capacityBuckets: buckets,
    });

    expect(reportSim.hoursPerDayPerOperator).toBe(7.6);
    expect(reportSim.workingDaysCount).toBe(3);

    const cpRow = reportSim.departments.find((d) => d.dept === 'CP');
    const magRow = reportSim.departments.find((d) => d.dept === 'MAG');
    expect(cpRow?.realCapacity).toBe(progCp.remainingHours); // 114.0 h
    expect(magRow?.realCapacity).toBe(progMag.remainingHours); // 91.2 h
    expect(reportSim.productionSubtotal.realCapacity).toBe(342); // 114 * 3
  });

  it('applies simulatedClosures in memory without mutating officialClosures or realCapacity, marks [Simulazione What-If], and resets cleanly', () => {
    const buckets: Record<string, DayCapacityConfigData> = {
      CP_2026_W50: { L: 5, M: 0, Me: 5, G: 5, V: 5, overtime: 0 },
    };
    const officialClosures: CompanyClosure[] = [];
    const officialBefore = JSON.stringify(officialClosures);

    const simulatedClosures: CompanyClosure[] = [
      {
        id: 'sim-ponte',
        label: 'Ponte 11/12 (Ipotesi)',
        startDate: '2026-12-11',
        endDate: '2026-12-11',
        type: 'COMPANY_CLOSURE',
        isSimulated: true,
      },
    ];

    const withSimClosure = simulateWorkloadReport({
      startDate: '2026-12-09',
      endDate: '2026-12-13',
      selectedProductionDepts: ['CP'],
      jobs: [],
      capacityBuckets: buckets,
      companyClosures: officialClosures,
      simulatedClosures,
    });

    // Official closures intatte, Capacità Reale intatta (114.0 h), Capacità Simulata ridotta a 2 gg = 76.0 h
    expect(JSON.stringify(officialClosures)).toBe(officialBefore);
    expect(withSimClosure.workingDaysCount).toBe(2);
    expect(withSimClosure.productionSubtotal.realCapacity).toBe(114);
    expect(withSimClosure.productionSubtotal.simulatedCapacity).toBe(76);
    expect(withSimClosure.excludedHolidays).toEqual([
      {
        date: '2026-12-11',
        label: 'Ponte 11/12 (Ipotesi)',
        source: 'COMPANY',
        isSimulated: true,
      },
    ]);
    expect(withSimClosure.weeklyBreakdown[0].excludedHolidaysLabels[0]).toContain('[Simulazione What-If]');

    // Export Excel contrassegna [Simulazione What-If]
    const wb = buildWorkloadReportWorkbook(withSimClosure, new Date(2026, 11, 9, 9, 0));
    const wsSummary = wb.getWorksheet('Riepilogo & Simulazione');
    const summaryText = JSON.stringify(wsSummary?.getSheetValues());
    expect(summaryText).toContain('[Simulazione What-If]');

    // Reset What-If (Ripristina Reali)
    const afterReset = simulateWorkloadReport({
      startDate: '2026-12-09',
      endDate: '2026-12-13',
      selectedProductionDepts: ['CP'],
      jobs: [],
      capacityBuckets: buckets,
      companyClosures: officialClosures,
      simulatedClosures: [],
      whatIfByDept: {},
    });
    expect(afterReset.workingDaysCount).toBe(3);
    expect(afterReset.productionSubtotal.simulatedCapacity).toBe(
      afterReset.productionSubtotal.realCapacity
    );
  });
});
