import { describe, it, expect } from 'vitest';
import type { Article, Department, WorkCycle } from '@/types';
import {
  NO_CYCLE_VALUE,
  isValidRadixSelectChange,
  mapArticleToQuickEditForm,
  resolveArticleRoutingFieldsForSave,
  resolveCycleIdForSelect,
} from './article-quick-edit-utils';
import { NO_DEPARTMENT_VALUE } from './department-utils';

const sampleCycles: WorkCycle[] = [
  { id: 'cycle-std-cp', name: 'Ciclo Standard CP', description: '', phaseTemplateIds: ['p1', 'p2'] },
  { id: 'cycle-alt-cg', name: 'Ciclo Alternativo CG', description: '', phaseTemplateIds: ['p1', 'p3'] },
];

const sampleDepartments: Department[] = [
  { id: 'dept-cp-doc', code: 'CP', name: 'Connessioni Piccole', macroAreas: ['PRODUZIONE'] } as Department,
  { id: 'dept-cg-doc', code: 'CG', name: 'Connessioni Grandi', macroAreas: ['PRODUZIONE'] } as Department,
];

describe('FASE 121 — article-quick-edit-utils (idratazione & anti data-loss)', () => {
  it('round-trip completo: articolo salvato con Reparto, Ciclo Predefinito, Ciclo Secondario + BOM → ri-idratato → modifica 1 riga BOM → preserva tutti i campi', () => {
    const savedArticle: Article = {
      id: 'PJ240.350.32',
      code: 'PJ240.350.32',
      defaultDepartmentId: 'CP',
      defaultDepartmentCode: 'CP',
      department: 'CP',
      workCycleId: 'cycle-std-cp',
      secondaryWorkCycleId: 'cycle-alt-cg',
      billOfMaterials: [
        { component: 'TR-100', unit: 'mt', quantity: 2, lunghezzaTaglioMm: 350, note: '' },
      ],
      technicalNotes: 'Note di prova',
      technicalDrawingUrl: 'https://example.com/drawing.pdf',
      expectedMinutesDefault: 4.5,
      phaseTimes: { p1: { expectedMinutesPerPiece: 2.5, detectedMinutesPerPiece: 2.1, enabled: true } },
    };

    // 1. Ri-idratazione nel form
    const hydrated = mapArticleToQuickEditForm(savedArticle, sampleCycles, sampleDepartments);
    expect(hydrated.defaultDepartmentId).toBe('CP');
    expect(hydrated.workCycleId).toBe('cycle-std-cp');
    expect(hydrated.secondaryWorkCycleId).toBe('cycle-alt-cg');
    expect(hydrated.billOfMaterials).toHaveLength(1);

    // 2. Utente modifica SOLO una riga BOM (non tocca reparto né cicli)
    hydrated.billOfMaterials[0].quantity = 3;

    const routingPayload = resolveArticleRoutingFieldsForSave({
      formDepartment: hydrated.defaultDepartmentId,
      formWorkCycleId: hydrated.workCycleId,
      formSecondaryWorkCycleId: hydrated.secondaryWorkCycleId,
      sourceArticle: savedArticle,
      availableCycles: sampleCycles,
      availableDepartments: sampleDepartments,
      dirtyFields: {
        defaultDepartmentId: false,
        workCycleId: false,
        secondaryWorkCycleId: false,
      },
    });

    expect(routingPayload).toEqual({
      defaultDepartmentId: 'CP',
      defaultDepartmentCode: 'CP',
      department: 'CP',
      workCycleId: 'cycle-std-cp',
      secondaryWorkCycleId: 'cycle-alt-cg',
    });
  });

  it('protegge da data-loss se un campo non toccato dall\'utente risulta vuoto al momento del salvataggio BOM', () => {
    const savedArticle: Article = {
      id: 'PJ240.350.32',
      code: 'PJ240.350.32',
      defaultDepartmentId: 'CG',
      workCycleId: 'cycle-std-cp',
      secondaryWorkCycleId: 'cycle-alt-cg',
      billOfMaterials: [],
    };

    const routingPayload = resolveArticleRoutingFieldsForSave({
      formDepartment: '',
      formWorkCycleId: '',
      formSecondaryWorkCycleId: '',
      sourceArticle: savedArticle,
      availableCycles: sampleCycles,
      availableDepartments: sampleDepartments,
      dirtyFields: {
        defaultDepartmentId: false,
        workCycleId: false,
        secondaryWorkCycleId: false,
      },
    });

    expect(routingPayload.defaultDepartmentId).toBe('CG');
    expect(routingPayload.workCycleId).toBe('cycle-std-cp');
    expect(routingPayload.secondaryWorkCycleId).toBe('cycle-alt-cg');
  });

  it('permette la rimozione esplicita SOLO quando l\'utente seleziona volontariamente Nessuno / Manuale', () => {
    const savedArticle: Article = {
      id: 'PJ240.350.32',
      code: 'PJ240.350.32',
      defaultDepartmentId: 'CP',
      workCycleId: 'cycle-std-cp',
      secondaryWorkCycleId: 'cycle-alt-cg',
      billOfMaterials: [],
    };

    const routingPayload = resolveArticleRoutingFieldsForSave({
      formDepartment: NO_DEPARTMENT_VALUE,
      formWorkCycleId: NO_CYCLE_VALUE,
      formSecondaryWorkCycleId: NO_CYCLE_VALUE,
      sourceArticle: savedArticle,
      availableCycles: sampleCycles,
      availableDepartments: sampleDepartments,
      dirtyFields: {
        defaultDepartmentId: true,
        workCycleId: true,
        secondaryWorkCycleId: true,
      },
    });

    expect(routingPayload).toEqual({
      defaultDepartmentId: null,
      defaultDepartmentCode: null,
      department: '',
      workCycleId: 'manual',
      secondaryWorkCycleId: 'manual',
    });
  });

  it('supporta retrocompatibilità con nomi ciclo legacy e ID Firestore del reparto', () => {
    const legacyArticle = {
      id: 'LEGACY-01',
      code: 'LEGACY-01',
      defaultDepartmentId: 'dept-cp-doc',
      defaultCycleId: 'Ciclo Standard CP',
      secondaryCycleId: 'Ciclo Alternativo CG',
      billOfMaterials: [],
    };

    const mapped = mapArticleToQuickEditForm(legacyArticle, sampleCycles, sampleDepartments);
    expect(mapped.defaultDepartmentId).toBe('CP');
    expect(mapped.workCycleId).toBe('cycle-std-cp');
    expect(mapped.secondaryWorkCycleId).toBe('cycle-alt-cg');
  });

  it('blocca gli eventi spuri Radix Select onValueChange("") e preserva ID ciclo se lista cicli non ancora arrivata', () => {
    expect(isValidRadixSelectChange('')).toBe(false);
    expect(isValidRadixSelectChange('   ')).toBe(false);
    expect(isValidRadixSelectChange(undefined)).toBe(false);
    expect(isValidRadixSelectChange(NO_DEPARTMENT_VALUE)).toBe(true);
    expect(isValidRadixSelectChange(NO_CYCLE_VALUE)).toBe(true);
    expect(isValidRadixSelectChange('cycle-std-cp')).toBe(true);

    // Con lista cicli ancora vuota, preserva l'ID grezzo senza resettarlo a 'manual'
    expect(resolveCycleIdForSelect('cycle-std-cp', [])).toBe('cycle-std-cp');
  });
});
