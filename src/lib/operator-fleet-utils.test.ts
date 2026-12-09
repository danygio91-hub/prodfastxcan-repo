import { describe, it, expect } from 'vitest';
import type { Operator } from '@/types';
import {
  isOperatorTimerRunning,
  getOperatorFleetStatus,
  getSessionAnomalyLevel,
  filterAndSortFleetOperators,
  isoToLocalDateTimeInput,
  localDateTimeInputToIso,
  validateWorkPeriodTimeRange,
  getDefaultForcedCloseLocalInput,
} from './operator-fleet-utils';

function makeOp(overrides: Partial<Operator> & { id: string; nome: string }): Operator {
  return {
    reparto: ['CP'],
    stato: 'inattivo',
    role: 'operator',
    isReal: true,
    ...overrides,
  };
}

describe('operator-fleet-utils', () => {
  it('elimina il falso ATTIVO con trattino vuoto (stato attivo ma activePhaseName null)', () => {
    const ghostOp = makeOp({
      id: 'op-erik',
      nome: 'Erik',
      stato: 'attivo',
      activeJobId: '563/PF.2',
      activePhaseName: null,
    });

    expect(isOperatorTimerRunning(ghostOp)).toBe(false);
    expect(getOperatorFleetStatus(ghostOp)).toBe('INACTIVE');

    const whitespacePhaseOp = makeOp({
      id: 'op-ws',
      nome: 'Marco',
      stato: 'attivo',
      activeJobId: '563/PF.2',
      activePhaseName: '   ',
    });
    expect(isOperatorTimerRunning(whitespacePhaseOp)).toBe(false);

    const runningOp = makeOp({
      id: 'op-run',
      nome: 'Luca',
      stato: 'attivo',
      activeJobId: '563/PF.2',
      activePhaseName: 'Saldatura',
    });
    expect(isOperatorTimerRunning(runningOp)).toBe(true);
    expect(getOperatorFleetStatus(runningOp)).toBe('RUNNING');
  });

  it('ordina per priorità CRITICAL -> RUNNING (più vecchi prima) -> PAUSED -> INACTIVE ed esclude admin/test di default', () => {
    const now = new Date(2026, 11, 9, 12, 0, 0, 0); // 2026-12-09 12:00 locale

    const adminOp = makeOp({ id: 'admin-1', nome: 'Daniel', role: 'admin', stato: 'attivo', activePhaseName: 'Test' });
    const supervisorOp = makeOp({ id: 'sup-1', nome: 'Supervisor', role: 'supervisor' });
    const testOp = makeOp({ id: 'test-1', nome: 'Operatore Test', isReal: false });

    const inactiveOp = makeOp({ id: 'op-inact', nome: 'Alberto', stato: 'inattivo' });
    const pausedOp = makeOp({ id: 'op-paused', nome: 'Bruno', stato: 'in pausa', activeJobId: '100/PF' });
    const runningRecent = makeOp({
      id: 'op-run-new',
      nome: 'Carlo',
      stato: 'attivo',
      activeJobId: '200/PF',
      activePhaseName: 'Taglio',
      activeSessionStart: new Date(2026, 11, 9, 11, 0, 0, 0).toISOString(),
    });
    const runningOlder = makeOp({
      id: 'op-run-old',
      nome: 'Davide',
      stato: 'attivo',
      activeJobId: '201/PF',
      activePhaseName: 'Piegatura',
      activeSessionStart: new Date(2026, 11, 9, 9, 0, 0, 0).toISOString(),
    });
    const criticalOp = makeOp({
      id: 'op-crit',
      nome: 'Zeno',
      stato: 'attivo',
      activeJobId: '202/PF',
      activePhaseName: 'Cablaggio',
      activeSessionStart: new Date(2026, 11, 8, 16, 0, 0, 0).toISOString(), // Ieri!
    });

    const sortedDefault = filterAndSortFleetOperators(
      [inactiveOp, adminOp, runningRecent, pausedOp, testOp, supervisorOp, criticalOp, runningOlder],
      { now }
    );

    expect(sortedDefault.map((i) => i.operator.id)).toEqual([
      'op-crit',
      'op-run-old',
      'op-run-new',
      'op-paused',
      'op-inact',
    ]);

    const withAdminAndTest = filterAndSortFleetOperators(
      [inactiveOp, adminOp, testOp, supervisorOp],
      { includeAdminAndTest: true, now }
    );
    expect(withAdminAndTest.map((i) => i.operator.id)).toEqual([
      'admin-1',
      'op-inact',
      'test-1',
      'sup-1',
    ]);
  });

  it('filtra correttamente per reparto MAG (inclusi alias storici QLTY/SUPPORT) vs CP/CG/BF', () => {
    const now = new Date(2026, 11, 9, 12, 0, 0, 0);
    const ops = [
      makeOp({ id: 'op-cp', nome: 'Anna', reparto: ['CP'] }),
      makeOp({ id: 'op-cg', nome: 'Biagio', reparto: ['CG'] }),
      makeOp({ id: 'op-mag', nome: 'Chiara', reparto: ['MAG'] }),
      makeOp({ id: 'op-qlty', nome: 'Dario', reparto: ['QLTY'] }),
      makeOp({ id: 'op-supp', nome: 'Elena', reparto: ['SUPPORT'] }),
      makeOp({ id: 'op-bf', nome: 'Fabio', reparto: ['BF'] }),
    ];

    const magFiltered = filterAndSortFleetOperators(ops, { deptFilter: 'MAG', now });
    expect(magFiltered.map((i) => i.operator.id)).toEqual(['op-mag', 'op-qlty', 'op-supp']);
    expect(magFiltered.every((i) => i.displayDepartments.includes('MAG'))).toBe(true);

    const cpFiltered = filterAndSortFleetOperators(ops, { deptFilter: 'CP', now });
    expect(cpFiltered.map((i) => i.operator.id)).toEqual(['op-cp']);

    const cgFiltered = filterAndSortFleetOperators(ops, { deptFilter: 'CG', now });
    expect(cgFiltered.map((i) => i.operator.id)).toEqual(['op-cg']);
  });

  it('classifica le anomalie sessione (< 4h NONE, >= 4h LONG, >= 8h o giorno precedente CRITICAL)', () => {
    const now = new Date(2026, 11, 9, 16, 0, 0, 0);

    const under4h = getSessionAnomalyLevel(new Date(2026, 11, 9, 13, 30, 0, 0).toISOString(), now);
    expect(under4h.level).toBe('NONE');
    expect(under4h.formattedDuration).toBe('2h 30m');

    const fiveHours = getSessionAnomalyLevel(new Date(2026, 11, 9, 11, 0, 0, 0).toISOString(), now);
    expect(fiveHours.level).toBe('LONG');
    expect(fiveHours.formattedDuration).toBe('5h 0m');

    const nineHours = getSessionAnomalyLevel(new Date(2026, 11, 9, 7, 0, 0, 0).toISOString(), now);
    expect(nineHours.level).toBe('CRITICAL');
    expect(nineHours.startedPreviousDay).toBe(false);

    // Anche solo 2 ore ma iniziato ieri prima di mezzanotte -> CRITICAL
    const earlyMorningNow = new Date(2026, 11, 9, 1, 0, 0, 0);
    const yesterdayNight = getSessionAnomalyLevel(new Date(2026, 11, 8, 23, 0, 0, 0).toISOString(), earlyMorningNow);
    expect(yesterdayNight.level).toBe('CRITICAL');
    expect(yesterdayNight.startedPreviousDay).toBe(true);
    expect(yesterdayNight.formattedDuration).toBe('2h 0m');
  });

  it('esegue round-trip corretto isoToLocalDateTimeInput / localDateTimeInputToIso e valida end >= start', () => {
    const localRef = new Date(2026, 6, 15, 14, 45, 0, 0); // Luglio (ora legale locale)
    const iso = localRef.toISOString();

    const inputStr = isoToLocalDateTimeInput(iso);
    expect(inputStr).toBe('2026-07-15T14:45');

    const backToIso = localDateTimeInputToIso(inputStr);
    expect(backToIso).toBe(iso);

    expect(localDateTimeInputToIso('2026-02-31T10:00')).toBeNull();
    expect(localDateTimeInputToIso('invalid')).toBeNull();

    const invalidRange = validateWorkPeriodTimeRange('2026-12-09T15:00', '2026-12-09T14:00');
    expect(invalidRange.valid).toBe(false);

    const validRange = validateWorkPeriodTimeRange('2026-12-09T08:30', '2026-12-09T17:30');
    expect(validRange.valid).toBe(true);
    expect(validRange.startIso).toBe(new Date(2026, 11, 9, 8, 30, 0, 0).toISOString());
    expect(validRange.endIso).toBe(new Date(2026, 11, 9, 17, 30, 0, 0).toISOString());

    // Precompilazione 17:30 del giorno di avvio se iniziato ieri
    const now = new Date(2026, 11, 9, 9, 0, 0, 0);
    const startedYesterday = new Date(2026, 11, 8, 10, 15, 0, 0).toISOString();
    expect(getDefaultForcedCloseLocalInput(startedYesterday, now)).toBe('2026-12-08T17:30');
  });

  it('esclude sempre gli operatori dismessi (isArchived: true) dalla Flotta Operatori anche con includeAdminAndTest: true (FASE 131)', () => {
    const now = new Date(2026, 11, 9, 12, 0, 0, 0);
    const activeOp = makeOp({ id: 'op-active', nome: 'Giulia', stato: 'inattivo' });
    const archivedOp = makeOp({
      id: 'op-arch',
      nome: 'Ex Operatore',
      stato: 'attivo',
      activePhaseName: 'Taglio',
      isArchived: true,
      archivedAt: '2026-12-01T10:00:00.000Z',
    });
    const archivedAdmin = makeOp({
      id: 'adm-arch',
      nome: 'Ex Admin',
      role: 'admin',
      isArchived: true,
    });
    const activeTest = makeOp({
      id: 'test-active',
      nome: 'Tester',
      isReal: false,
    });

    const defaultList = filterAndSortFleetOperators(
      [activeOp, archivedOp, archivedAdmin, activeTest],
      { now }
    );
    expect(defaultList.map((i) => i.operator.id)).toEqual(['op-active']);

    const fullList = filterAndSortFleetOperators(
      [activeOp, archivedOp, archivedAdmin, activeTest],
      { includeAdminAndTest: true, now }
    );
    expect(fullList.map((i) => i.operator.id)).toEqual(['op-active', 'test-active']);
  });
});

