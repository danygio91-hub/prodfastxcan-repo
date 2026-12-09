import { describe, it, expect } from 'vitest';
import {
  operatorFormSchema,
  findDuplicateOperatorConflict,
} from './operator-validation-utils';
import {
  remapDepartmentCodeToMag,
  remapDepartmentCodeArrayToMag,
  consolidateArticleDepartments,
  consolidateJobOrGroupDepartments,
  isLegacyDepartmentDocument,
  parseLegacyCapacityDocTarget,
} from './department-consolidation-utils';
import {
  getOperatorSessionIdentityIds,
  isMaterialSessionOwnedByOperator,
} from './permissions-utils';

describe('FASE 130-BIS: operatori, consolidamento MAG & sessioni bobine', () => {
  it('consente 4+ reparti su operatorFormSchema (rimosso limite max 3)', () => {
    const parsed = operatorFormSchema.safeParse({
      nome: 'Jolly Officina',
      email: 'jolly@prodfastxcan.app',
      role: 'operator',
      reparto: ['CP', 'CG', 'BF', 'MAG'],
      canAccessInventory: true,
      canAccessMaterialWithdrawal: true,
      canManageMaterialSessions: false,
      canManagePackingList: true,
      isReal: true,
    });

    expect(parsed.success).toBe(true);
  });

  it('valida unicità di nome_normalized ed email escludendo lo stesso record in modifica', () => {
    const existing = [
      { id: 'op-1', nome: 'Mario Rossi', nome_normalized: 'mario rossi', email: 'm.rossi@prodfastxcan.app' },
      { id: 'op-2', nome: 'Luca Bianchi', nome_normalized: 'luca bianchi', email: 'l.bianchi@prodfastxcan.app' },
    ];

    // Stesso operatore in modifica -> nessun conflitto
    expect(
      findDuplicateOperatorConflict(existing, {
        id: 'op-1',
        nome: 'Mario Rossi',
        email: 'm.rossi@prodfastxcan.app',
      })
    ).toBeNull();

    // Omonimo case-insensitive su altro ID -> bloccato
    expect(
      findDuplicateOperatorConflict(existing, {
        id: 'op-3',
        nome: '  MARIO ROSSI ',
        email: 'altro@prodfastxcan.app',
      })
    ).toMatch(/nome/i);

    // Email duplicata case-insensitive -> bloccata
    expect(
      findDuplicateOperatorConflict(existing, {
        nome: 'Nuovo Operatore',
        email: 'L.BIANCHI@prodfastxcan.app',
      })
    ).toMatch(/email/i);
  });

  it('rimappa e deduplica QLTY/SUPPORT/Collaudo/Officina -> MAG senza toccare macroArea o status QLTY_PACK', () => {
    expect(remapDepartmentCodeToMag('QLTY')).toEqual({ next: 'MAG', changed: true });
    expect(remapDepartmentCodeToMag('SUPPORT')).toEqual({ next: 'MAG', changed: true });
    expect(remapDepartmentCodeToMag('Collaudo')).toEqual({ next: 'MAG', changed: true });
    expect(remapDepartmentCodeToMag('Officina')).toEqual({ next: 'MAG', changed: true });
    expect(remapDepartmentCodeToMag('QLTY_PACK')).toEqual({ next: 'QLTY_PACK', changed: false });
    expect(remapDepartmentCodeToMag('CP')).toEqual({ next: 'CP', changed: false });

    expect(remapDepartmentCodeArrayToMag(['MAG', 'QLTY', 'CP', 'SUPPORT'])).toEqual({
      next: ['MAG', 'CP'],
      changed: true,
    });

    expect(isLegacyDepartmentDocument({ id: 'QLTY', code: 'QLTY', name: 'Qualità' })).toBe(true);
    expect(isLegacyDepartmentDocument({ id: 'SUPPORT', code: 'SUPPORT', name: 'MAG+QLTY+PACK' })).toBe(true);
    expect(isLegacyDepartmentDocument({ id: 'MAG', code: 'MAG', name: 'Magazzino' })).toBe(false);

    const artRes = consolidateArticleDepartments({
      department: 'SUPPORT',
      defaultDepartmentId: 'SUPPORT',
      defaultDepartmentCode: 'QLTY',
    });
    expect(artRes.changed).toBe(true);
    expect(artRes.patch).toEqual({
      department: 'MAG',
      defaultDepartmentId: 'MAG',
      defaultDepartmentCode: 'MAG',
    });

    const jobRes = consolidateJobOrGroupDepartments({
      department: 'CP',
      status: 'QLTY_PACK',
      macroArea: 'QLTY_PACK',
      phases: [
        {
          id: 'ph-collaudo',
          name: 'Collaudo',
          status: 'pending',
          materialReady: true,
          workPeriods: [],
          sequence: 5,
          type: 'quality',
          materialConsumptions: [],
          departmentCodes: ['QLTY', 'SUPPORT', 'CP'],
        },
      ],
    });
    expect(jobRes.changed).toBe(true);
    expect(jobRes.patch.department).toBeUndefined();
    expect(jobRes.patch.phases?.[0].departmentCodes).toEqual(['MAG', 'CP']);
    // Verifica esplicita: status e macroArea non sono presenti nella patch (rimangono intatti su Firestore)
    expect((jobRes.patch as any).status).toBeUndefined();
    expect((jobRes.patch as any).macroArea).toBeUndefined();

    expect(parseLegacyCapacityDocTarget('QLTY_2026_W49')).toEqual({
      isLegacy: true,
      targetMagDocId: 'MAG_2026_W49',
    });
    expect(parseLegacyCapacityDocTarget('default_capacity_SUPPORT')).toEqual({
      isLegacy: true,
      targetMagDocId: 'default_capacity_MAG',
    });
    expect(parseLegacyCapacityDocTarget('MAG_2026_W49')).toEqual({
      isLegacy: false,
      targetMagDocId: null,
    });
  });

  it('risolve correttamente il match delle sessioni bobine tra operator.id (op-...) e Firebase user.uid', () => {
    const op = { id: 'op-1733740000', uid: 'firebase-uid-123', role: 'operator' as const };

    expect(getOperatorSessionIdentityIds(op, 'firebase-uid-123')).toEqual([
      'op-1733740000',
      'firebase-uid-123',
    ]);
    // Sessione salvata dal server con verifiedOp.id
    expect(isMaterialSessionOwnedByOperator('op-1733740000', op, 'firebase-uid-123')).toBe(true);
    // Sessione legacy salvata con user.uid
    expect(isMaterialSessionOwnedByOperator('firebase-uid-123', op, 'firebase-uid-123')).toBe(true);
    // Sessione di un altro operatore
    expect(isMaterialSessionOwnedByOperator('op-9999999999', op, 'firebase-uid-123')).toBe(false);
  });
});

