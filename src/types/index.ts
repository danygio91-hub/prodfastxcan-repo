
import { Timestamp } from 'firebase/firestore';

export type UnitOfMeasure = 'n' | 'mt' | 'kg';
export type PhaseType = string; // Dynamically loaded from GlobalSettings
export type MacroArea = 'PREPARAZIONE' | 'PRODUZIONE' | 'QLTY_PACK';

export interface Department {
  id: string;
  code: string;
  name: string;
  macroAreas: MacroArea[];
  dependsOnPreparation?: boolean;
}

export interface Client {
  id: string;
  name: string;
  smartCodePrefix?: string; // Manual override for Smart Code System
}

export interface WorkPhaseTemplate {
  id: string;
  name: string;
  description: string;
  departmentCodes: string[];
  sequence?: number;
  type: PhaseType;
  tracksTime?: boolean;
  requiresMaterialScan?: boolean;
  requiresMaterialSearch?: boolean;
  requiresMaterialAssociation?: boolean;
  allowedMaterialTypes?: Array<string>;
  isIndependent?: boolean;
}

export interface Workstation {
  id: string;
  name: string;
  departmentCode: string;
}

export type RawMaterialType = string;

export interface WorkPeriod {
  start: Date | any; // Any for serializable versions
  end: Date | any | null;
  operatorId: string;
  reason?: string;
}

export interface MaterialConsumption {
  withdrawalId?: string;
  materialId: string;
  materialCode: string;
  grossOpeningWeight?: number;
  netOpeningWeight?: number;
  closingWeight?: number;
  pcs?: number;
  lottoBobina?: string;
  packagingId?: string;
  tareWeight?: number;
}

export interface JobPhase {
  id: string;
  name: string;
  status: 'pending' | 'in-progress' | 'paused' | 'completed' | 'skipped';
  materialReady: boolean;
  materialStatus?: 'available' | 'missing';
  workPeriods: WorkPeriod[];
  sequence: number;
  workstationScannedAndVerified?: boolean;
  type?: PhaseType;
  tracksTime?: boolean;
  requiresMaterialScan?: boolean;
  requiresMaterialSearch?: boolean;
  requiresMaterialAssociation?: boolean;
  materialConsumptions: MaterialConsumption[];
  allowedMaterialTypes?: Array<string>;
  qualityResult?: 'passed' | 'failed' | null;
  departmentCodes: string[];
  forced?: boolean;
  postponed?: boolean;
  isIndependent?: boolean;
  forcedBlockingByCycle?: boolean;
  pauseReason?: string;
  isSanatoria?: boolean;
  paper_tracked?: boolean;
  theoreticalWeight?: number;
  expectedMinutesPerPiece?: number;
  detectedMinutesPerPiece?: number;
  isEstimated?: boolean;
}

export interface JobBillOfMaterialsItem {
  component: string;
  unit: UnitOfMeasure;
  quantity: number;
  lunghezzaTaglioMm?: number;
  note?: string;
  scrapPercentage?: number | null;
  status: 'pending' | 'committed' | 'withdrawn';
  withdrawn?: boolean;
  isFromTemplate: boolean;
  fabbisognoTotale?: number;
  fabbisognoNetto?: number;
  pesoStimato?: number;
  pesoNettoStimato?: number;
}

export interface JobOrder {
  id: string;
  cliente: string;
  qta: number;
  qtaRichiesta?: number;
  orePreviste?: number;
  parentJobId?: string;
  department: string;
  details: string;
  ordinePF: string;
  annoCompetenza?: number;
  numeroODL?: string | null;
  dataConsegnaFinale: string;
  postazioneLavoro: string;
  phases: JobPhase[];
  overallStartTime?: Date | any | null;
  overallEndTime?: Date | any | null;
  isProblemReported?: boolean;
  problemType?: string;
  problemNotes?: string;
  problemReportedBy?: string;
  status: OverallStatus | 'DA_INIZIARE' | 'IN_PREPARAZIONE' | 'PRONTO_PROD' | 'IN_PRODUZIONE' | 'FINE_PRODUZIONE' | 'QLTY_PACK' | 'CHIUSO' | 'suspended' | 'paused' | 'planned' | 'production' | 'completed' | 'in-progress' | 'shipped' | 'IN_ATTESA' | string;
  workCycleId?: string;
  billOfMaterials?: JobBillOfMaterialsItem[];
  numeroODLInterno?: string | null;
  odlCounter?: number;
  odlCreationDate?: Date | any;
  workGroupId?: string | null;
  forcedCompletion?: boolean;
  isSanatoria?: boolean;
  jobOrderIds?: string[];
  jobOrderPFs?: string[];
  isPrinted?: boolean;
  odlPrinted?: boolean;
  assignedDate?: string;
  isManualWeekOverride?: boolean;
  isPriority?: boolean;
  sortIndex?: number;
  isCarryover?: boolean;
  packingListId?: string;
  excludedFromPackingList?: boolean;
  isNcOrder?: boolean;
  sourceNcId?: string;
  sourceNcCode?: string;
  ncShippingReason?: string;
  technicalNotes?: string;
  technicalDrawingUrl?: string;
  /** @deprecated Usa technicalNotes e technicalDrawingUrl */
  attachments?: { name: string, url: string }[];
  actualWeightKg?: number;
  numberOfPackages?: number;
  hasAnomaly?: boolean;
  isoWeek?: number | null;
  weekYear?: number | null;
  targetWeek?: string | null;
  originalDeliveryDate?: string | null;
  originalPlannedWeek?: string | null;
  anomalyType?: string;
  anomalyNote?: string;
  dataFinePreparazione?: string;
  macroArea?: MacroArea;
  isSmartJob?: boolean;
  smartCodeParams?: Record<string, string>;
  expectedMinutesDefault?: number;
  createdAt?: any;
  updatedAt?: any;
  isSuspended?: boolean;
  hasMaterialShortage?: boolean;
  dailySequence?: number;
  mutedMaterials?: string[]; // FASE 44: Array di codici articolo silenziati per la singola commessa
  externalizedMaterials?: string[]; // FASE 45: Array di codici articolo inviati a terzisti (C.to Lavoro) per la singola commessa
  note?: string; // FASE 93: Nota rapida associata alla commessa (attese materiale, solleciti, alert)
  // FASE 154: Snapshot opzionale Articolo KIT BF (multi-posizione)
  isKit?: boolean;
  kitPositions?: KitPosition[];
}

export type StatoOperatore = 'attivo' | 'inattivo' | 'in pausa';
export type OperatorRole = 'admin' | 'supervisor' | 'operator';

export interface OperatorSkill {
  phaseId: string;
  isHardSkill: boolean;
  efficiencyPercent: number;
}

export interface Operator {
  id: string;
  uid?: string;
  nome: string;
  reparto: string[];
  stato: StatoOperatore;
  password?: string;
  role: OperatorRole;
  privacySigned?: boolean;
  privacyVersion?: number;
  nome_normalized?: string;
  email?: string;
  canAccessInventory?: boolean;
  canAccessMaterialWithdrawal?: boolean;
  isReal?: boolean;
  activeJobId?: string | null;
  activeJobDocId?: string | null;
  activePhaseName?: string | null;
  activeSessionStart?: string | null;
  syncPulse?: number;
  activeMaterialSessions?: ActiveMaterialSessionData[];
  skills?: OperatorSkill[];
  canManageMaterialSessions?: boolean;
  canManagePackingList?: boolean;
  isArchived?: boolean;
  archivedAt?: string | null;
}

export interface OperatorAssignment {
  id: string;
  operatorId: string;
  departmentCode: string;
  startDate: string;
  endDate: string;
  type: 'base' | 'loan';
  notes?: string;
  createdAt?: string;
}

export interface RawMaterialBatch {
  id: string;
  inventoryRecordId?: string;
  date: string;
  ddt: string;
  netQuantity: number; // Original Load (Immutable)
  grossWeight: number; // Original Gross (Immutable)
  tareWeight: number;
  tareName?: string;
  packagingId?: string;
  lotto?: string | null;
  purchaseOrderId?: string;
  isExhausted?: boolean;
  activeSessionId?: string | null;
  currentQuantity?: number; // Live Residual (Hydrated in memory)
  currentWeightKg?: number; // Live Residual Weight (Hydrated in memory)
  isReturn?: boolean; // Flag per carichi di rientro (Conto Lavoro / Rettifica)
  type?: 'CARICO' | 'CARICO_RIENTRO' | 'RETTIFICA' | 'RETTIFICA_INVENTARIO' | string;
  notes?: string;
  idempotencyKey?: string;
  createdAt?: string;
}

export interface RawMaterial {
  id: string;
  type: string;
  code: string;
  code_normalized?: string;
  description: string;
  details: {
    sezione?: string;
    filo_el?: string;
    larghezza?: string;
    tipologia?: string;
  };
  unitOfMeasure: UnitOfMeasure;
  conversionFactor?: number | null;
  rapportoKgMt?: number | null;
  currentStockUnits: number;
  currentWeightKg: number;
  batches: RawMaterialBatch[];
  stock?: number;
  minStockLevel?: number;
  reorderLot?: number;
  leadTimeDays?: number;
  lotNotes?: Record<string, string>; // FASE 153: Note operative/magazzino per lotto (chiave = lotto.trim().toUpperCase())
}

export interface BillOfMaterialsItem {
  component: string;
  unit: UnitOfMeasure;
  quantity: number;
  lunghezzaTaglioMm?: number;
  note?: string;
  scrapPercentage?: number | null;
}

export interface KitPosition {
  id: string;
  positionCode: string; // es. "1", "2", "01", "A1" — riferimento sequenziale del PDF cliente
  figureRef?: string; // es. "Fig. 1", "Tav. 2"
  component: string; // codice materia prima da rawMaterials
  unit: UnitOfMeasure; // 'n' | 'mt' | 'kg'
  quantityPerKit: number; // pezzi/unità per 1 singolo KIT
  lunghezzaTaglioMm?: number; // obbligatorio se la materia prima richiede taglio
  drillingSame?: boolean; // default true: SX = DX
  drillingSx?: string; // usato come valore unico quando drillingSame !== false
  drillingDx?: string; // usato solo quando drillingSame === false
  markingSame?: boolean; // default true: SX = DX
  markingSx?: string; // usato come valore unico quando markingSame !== false
  markingDx?: string; // usato solo quando markingSame === false
  note?: string; // note / lavorazioni personalizzate di posizione
  scrapPercentage?: number | null;
  drawingUrl?: string; // opzionale: link PDF/immagine specifica di quella figura/posizione
}

export interface ArticlePhaseTime {
  expectedMinutesPerPiece: number;
  detectedMinutesPerPiece: number;
  enabled?: boolean;
}

export interface Article {
  id: string;
  code: string;
  description?: string;
  department?: string;
  defaultDepartmentId?: string | null;
  defaultDepartmentCode?: string | null;
  billOfMaterials: BillOfMaterialsItem[];
  phaseTimes?: Record<string, ArticlePhaseTime>;
  phaseTimesSecondary?: Record<string, ArticlePhaseTime>;
  workCycleId?: string;
  secondaryWorkCycleId?: string;
  expectedMinutesDefault?: number;
  expectedMinutesSecondary?: number;
  technicalNotes?: string;
  technicalDrawingUrl?: string;
  /** @deprecated Usa technicalNotes e technicalDrawingUrl */
  attachments?: { name: string, url: string }[];
  packagingType?: string;
  packingInstructions?: string;
  unitWeightKg?: number;
  packagingTareWeightKg?: number;
  historicalTimes?: {
    averageMinutesPerPiece: number;
    averagePhaseTimes: Array<{ name: string; averageMinutesPerPiece: number; type: PhaseType }>;
    lastUpdate: any;
  };
  timesStatus?: 'GREEN' | 'AMBER' | 'RED';
  // FASE 154: Articolo KIT BF (multi-posizione)
  isKit?: boolean;
  kitPositions?: KitPosition[];
}

export interface WorkGroup {
  id: string;
  jobOrderIds: string[];
  jobOrderPFs: string[];
  status: 'production' | 'paused' | 'completed' | 'suspended';
  createdAt: Date | any;
  createdBy: string;
  totalQuantity: number;
  workCycleId: string;
  department: string;
  cliente: string;
  phases: JobPhase[];
  details: string;
  numeroODLInterno?: string;
  numeroODL?: string;
  dataConsegnaFinale?: string;
  dataFinePreparazione?: string;
  isProblemReported?: boolean;
  problemType?: string;
  problemNotes?: string;
  problemReportedBy?: string;
  overallStartTime?: Date | any | null;
  overallEndTime?: Date | any | null;
  qta?: number;
  ordinePF?: string;
  forcedCompletion?: boolean;
  isSanatoria?: boolean;
  hasAnomaly?: boolean;
  anomalyType?: string;
  anomalyNote?: string;
  isSuspended?: boolean;
  hasMaterialShortage?: boolean;
}

export interface WorkingShift {
  id: string;
  name: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
}

export interface WorkingHoursConfig {
  workingDays: number[];
  shifts: WorkingShift[];
  efficiencyPercentage: number;
}

export interface ProductionSettings {
  capacityBufferPercent: number;
  autoUpdateGanttIntervalHours: number;
  prioritizeActualTime: boolean;
}

export type OverallStatus = 'DA_INIZIARE' | 'IN_PREPARAZIONE' | 'PRONTO_PROD' | 'IN_PRODUZIONE' | 'FINE_PRODUZIONE' | 'QLTY_PACK' | 'CHIUSO';


export interface PackingListItem {
  jobId: string;
  orderPF: string;
  odl: string;
  articleCode: string;
  client: string;
  quantity: number;
  weight?: number;
  packages?: number;
  previousStatus: string;
}

export interface PackingList {
  id: string; // Formato PL-GGMMAAAA-XXX
  createdAt: any;
  operatorId: string;
  operatorName: string;
  items: PackingListItem[];
  status: 'active' | 'cancelled';
  cancelledAt?: any;
}

export interface ManualCommitment {
  id: string;
  jobOrderCode: string;
  articleCode: string;
  quantity: number;
  deliveryDate: string; // ISO Date String
  status: 'pending' | 'fulfilled' | 'cancelled' | 'cancelled_sanatoria';
  createdAt: any; // Firestore Timestamp
  fulfilledAt?: any; // Firestore Timestamp
  fulfilledBy?: string; // Operator UID
  cancelledAt?: any; // Firestore Timestamp
  cancellationReason?: string;
}

export interface PurchaseOrder {
  id: string;
  orderNumber: string;
  orderDate?: string; // ISO string (data emissione/creazione ordine)
  orderYear?: number; // Anno di competenza (es. 2026, 2027)
  supplierName: string;
  materialCode: string;
  materialType?: string;
  description?: string;
  quantity: number;
  receivedQuantity?: number; // Tracks how much has been loaded
  unitOfMeasure: UnitOfMeasure; // 'n' | 'mt' | 'kg'
  expectedDeliveryDate: string; // ISO string
  status: 'pending' | 'received' | 'partially_received' | 'cancelled';
  createdAt: any; // Timestamp
  notes?: string;
}

export interface MaterialWithdrawal {
  id: string;
  jobIds: string[];
  associatedJobIds?: string[];
  jobOrderPFs: string[];
  materialId: string;
  materialCode: string;
  consumedWeight: number;
  consumedUnits?: number | null;
  operatorId: string;
  operatorName?: string;
  withdrawalDate: Date | any;
  notes?: string;
  lotto?: string | null;
  commitmentId?: string;
  isDeclared?: boolean;
  declaredAt?: string;
  status?: 'pending' | 'completed' | 'cancelled';
  sessionId?: string;
  source?: 'manual' | 'session' | 'production' | 'inventory_reconciliation' | string;
  type?: 'RETTIFICA_INVENTARIO' | string;
  inventoryRecordId?: string;
  cancelledAt?: Date | any;
  cancelledBy?: string;
  cancelledReason?: string;
}

export type ProductionProblemType = string;

export interface WorkCycle {
  id: string;
  name: string;
  description: string;
  phaseTemplateIds: string[];
  phaseWeights?: number[]; // Parallel array for weights (safe extension)
  /** FASE 136-BIS: Override per ciclo per forzare fasi di preparazione a bloccanti (es. Taglio Guaina nei cicli speciali) */
  blockingPrepPhaseIds?: string[];
  /** FASE 136: Override per ciclo sulle fasi di preparazione non bloccanti (es. Taglio Guaina tagliabile dopo) */
  nonBlockingPrepPhaseIds?: string[];
}

export type MaterialSessionCategory = string;

export interface ActiveMaterialSessionData {
  materialId: string;
  materialCode: string;
  grossOpeningWeight: number;
  netOpeningWeight: number;
  originatorJobId: string | null;
  associatedJobs: { jobId: string; jobOrderPF: string }[];
  category: MaterialSessionCategory;
  packagingId?: string;
  tareWeight?: number;
  lotto?: string | null;
}
export interface IndependentMaterialSession {
  id: string;
  materialId: string;
  materialCode: string;
  lotto: string | null;
  operatorId: string;
  operatorName: string;
  startedAt: Date | any;
  status: 'open' | 'closed';
  linkedJobOrderIds: string[];
  linkedJobOrderPFs?: string[];
  grossOpeningWeight: number;
  netOpeningWeight: number;
  tareWeight?: number;
  packagingId?: string;
}

export interface NonConformityReport {
  id: string;
  materialId: string;
  materialCode: string;
  lotto: string;
  quantity: number;
  reason: string;
  notes?: string;
  operatorId: string;
  operatorName: string;
  reportDate: Date | string;
  status: 'pending' | 'approved' | 'returned';
  purchaseOrderId?: string;
  purchaseOrderNumber?: string;
  supplierName?: string;
  approvedAt?: Date | string;
  approvedBy?: string;
  returnedAt?: Date | string;
  returnedBy?: string;
}

export interface ProductionProblemReport {
  id: string;
  jobId: string;
  jobOrderPF: string;
  phaseId: string;
  phaseName: string;
  problemType: string;
  notes?: string;
  operatorId: string;
  operatorName: string;
  reportDate: Date | string;
  status: 'open' | 'resolved';
  resolvedAt?: Date | string;
  resolvedBy?: string;
  resolutionNotes?: string;
  source?: 'standalone' | 'phase_pause';
  isSanatoria?: boolean;
}

export interface NonConformityCase {
  id: string;
  ncCode: string;
  year: number;
  sequenceNumber: number;
  origin: 'client' | 'internal' | 'incoming';
  status: 'open' | 'in_production' | 'resolved';
  customerName?: string;
  articleId?: string;
  articleCode?: string;
  quantity?: number;
  reason?: string;
  notes?: string;
  originalJobId?: string;
  originalOrderPF?: string;
  resolutionType?: 'administrative' | 'production_order';
  adminResolutionReason?: string;
  resolutionNotes?: string;
  shippingReason?: string;
  linkedJobId?: string;
  linkedOrderPF?: string;
  linkedJobStatus?: string;
  sourceProductionProblemId?: string;
  createdAt: Date | string;
  createdBy: string;
  resolvedAt?: Date | string;
  resolvedBy?: string;
}

export interface PreviousBatchPackagingSnapshot {
  batchId: string;
  packagingId?: string;
  tareWeight: number;
  tareName?: string;
  grossWeight: number;
}

export interface InventoryRecord {
  id: string;
  materialId: string;
  materialCode: string;
  lotto: string;
  grossWeight: number;
  tareWeight: number;
  tareName?: string;
  netWeight: number;
  packagingId?: string;
  operatorId: string;
  operatorName: string;
  recordedAt: Date | any;
  status: 'pending' | 'approved' | 'rejected';
  approvedBy?: string;
  approvedAt?: Date | any;
  inputUnit: UnitOfMeasure;
  inputQuantity: number;
  conversionFactor?: number;
  rapportoKgMt?: number;
  materialUnitOfMeasure?: UnitOfMeasure;
  // FASE 74: SSoT Ledger Reconciliation Fields
  uom?: UnitOfMeasure;
  countedUnits?: number;
  theoreticalUnitsAtScan?: number;
  deltaUnits?: number | null;
  theoreticalUnitsAtApproval?: number;
  deltaApplied?: number;
  ledgerRefId?: string | null;
  ledgerActionType?: 'NONE' | 'ADD_BATCH' | 'WITHDRAWAL' | 'WRITE_OFF';
  missingConversionFactor?: boolean;
  isDirectCount?: boolean;
  hasWeightEstimate?: boolean;
  // FASE 77: Inventory Counting Session Fields
  sessionId?: string | null;
  sessionName?: string | null;
  // FASE 153: Nota opzionale operatore su segnalazioni magazzino
  operatorNote?: string;
  // FASE 138: Lot Packaging / Tare Change Tracking & Revert Snapshot
  packagingChanged?: boolean;
  previousPackagingId?: string;
  previousTareName?: string;
  previousTareWeight?: number;
  previousBatchPackagings?: PreviousBatchPackagingSnapshot[];
}

export type InventorySessionCanonicalStatus = 'OPEN' | 'REVIEW' | 'CLOSED';
export type InventorySessionStatus = InventorySessionCanonicalStatus | 'open' | 'closed';
export type InventorySessionScope = 'FULL' | 'PARTIAL';

export interface InventoryCountingSession {
  id: string;
  name: string;
  year: number;
  status: InventorySessionStatus;
  scope?: InventorySessionScope;
  openedAt: string;
  openedBy?: string;
  countingClosedAt?: string | null;
  reopenedAt?: string | null;
  closedAt: string | null;
  notes?: string;
  createdBy?: string;
  closedBy?: string;
  isVirtual?: boolean;
  recordCount?: number;
}

export interface ScrapRecord {
  id: string;
  commitmentId: string;
  jobOrderCode: string;
  articleCode: string;
  materialId: string;
  materialCode: string;
  scrappedQuantity: number;
  scrappedWeightKg: number;
  declaredAt: any;
  operatorId: string;
  operatorName: string;
}

export interface CalendarException {
  id: string;
  resourceType: 'operator' | 'machine' | 'company';
  targetId: string;
  targetName: string;
  exceptionType: 'sick' | 'vacation' | 'permit' | 'maintenance' | 'other';
  startDate: string;
  endDate: string;
  hoursLost?: number;
  notes?: string;
  createdAt: any;
  createdBy: string;
}

export type PackagingAssociation = string | 'PRODOTTO';

export interface Packaging {
  id: string;
  name: string;
  description?: string;
  weightKg: number;
  associatedTypes?: PackagingAssociation[];
}

export interface ProductionTimeData {
  estimatedTotalMinutes: number;
  detectedTotalMinutes: number;
  efficiency: number;
  remainingMinutes: number;
  isIpothesis: boolean;
}

export interface DraftJobOrder {
  id: string;
  articleCode: string;
  quantity: number;
  deliveryDate: string; // ISO String
  jobOrderNumber?: string; // Optional user-provided number
  status: 'draft';
  createdAt: any;
  createdBy?: string;
}
