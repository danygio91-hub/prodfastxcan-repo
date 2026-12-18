export type NcOrigin = 'client' | 'internal' | 'incoming';

export type NcStatus = 'open' | 'in_production' | 'resolved';

export type NcResolutionType = 'administrative' | 'production_order';

export type NcShippingReason =
  | 'RESO_GARANZIA'
  | 'REINTEGRO_NC'
  | 'SOSTITUZIONE_NC'
  | 'ALTRO';

export type NcAdminResolutionReason =
  | 'STORNO_FATTURA'
  | 'NOTA_CREDITO'
  | 'ACCETTATA_DEROGA'
  | 'GESTIONE_ESTERNA'
  | 'INFONDATA'
  | 'ALTRO';

export const NC_ORIGIN_LABELS: Record<NcOrigin, string> = {
  client: 'Ritorno Cliente',
  internal: 'NC Interna',
  incoming: 'Ingresso Fornitore',
};

export const NC_STATUS_LABELS: Record<NcStatus, string> = {
  open: 'Aperta',
  in_production: 'In Produzione',
  resolved: 'Risolta',
};

export const NC_SHIPPING_REASON_LABELS: Record<NcShippingReason, string> = {
  RESO_GARANZIA: 'Reso in Garanzia',
  REINTEGRO_NC: 'Reintegro NC',
  SOSTITUZIONE_NC: 'Sostituzione NC',
  ALTRO: 'Altro',
};

export const NC_SHIPPING_REASON_OPTIONS: Array<{ value: NcShippingReason; label: string }> = [
  { value: 'RESO_GARANZIA', label: NC_SHIPPING_REASON_LABELS.RESO_GARANZIA },
  { value: 'REINTEGRO_NC', label: NC_SHIPPING_REASON_LABELS.REINTEGRO_NC },
  { value: 'SOSTITUZIONE_NC', label: NC_SHIPPING_REASON_LABELS.SOSTITUZIONE_NC },
  { value: 'ALTRO', label: NC_SHIPPING_REASON_LABELS.ALTRO },
];

export const NC_ADMIN_RESOLUTION_LABELS: Record<NcAdminResolutionReason, string> = {
  STORNO_FATTURA: 'Storno Fattura',
  NOTA_CREDITO: 'Nota di Credito',
  ACCETTATA_DEROGA: 'Accettata in Deroga',
  GESTIONE_ESTERNA: 'Gestione Esterna',
  INFONDATA: 'Infondata / Archiviata',
  ALTRO: 'Altro',
};

export const NC_ADMIN_RESOLUTION_OPTIONS: Array<{ value: NcAdminResolutionReason; label: string }> = [
  { value: 'STORNO_FATTURA', label: NC_ADMIN_RESOLUTION_LABELS.STORNO_FATTURA },
  { value: 'NOTA_CREDITO', label: NC_ADMIN_RESOLUTION_LABELS.NOTA_CREDITO },
  { value: 'ACCETTATA_DEROGA', label: NC_ADMIN_RESOLUTION_LABELS.ACCETTATA_DEROGA },
  { value: 'GESTIONE_ESTERNA', label: NC_ADMIN_RESOLUTION_LABELS.GESTIONE_ESTERNA },
  { value: 'INFONDATA', label: NC_ADMIN_RESOLUTION_LABELS.INFONDATA },
  { value: 'ALTRO', label: NC_ADMIN_RESOLUTION_LABELS.ALTRO },
];

/**
 * Chiave documento contatore progressivo annuale su Firestore (`counters/nc_register_${year}`).
 * Al 1° gennaio di ogni anno solare cambia chiave e riparte automaticamente da 1.
 */
export function getNcCounterDocId(date: Date = new Date()): string {
  const safeDate = date instanceof Date && !isNaN(date.getTime()) ? date : new Date();
  const year = safeDate.getFullYear();
  return `nc_register_${year}`;
}

/**
 * Formatta il codice univoco progressivo annuale NC (es. `NC-001/26`, `NC-012/26`, `NC-1000/26`).
 */
export function formatNcCode(seq: number, year: number): string {
  const safeSeq = Number.isFinite(seq) && seq > 0 ? Math.floor(seq) : 1;
  const safeYear = Number.isFinite(year) && year > 0 ? Math.floor(year) : new Date().getFullYear();
  const paddedSeq = String(safeSeq).padStart(3, '0');
  const shortYear = String(safeYear).slice(-2).padStart(2, '0');
  return `NC-${paddedSeq}/${shortYear}`;
}

export function getNcShippingReasonLabel(reason?: string | null): string {
  if (!reason) return '';
  const key = reason.trim().toUpperCase() as NcShippingReason;
  return NC_SHIPPING_REASON_LABELS[key] || reason;
}

export function getNcAdminResolutionLabel(reason?: string | null): string {
  if (!reason) return '';
  const key = reason.trim().toUpperCase() as NcAdminResolutionReason;
  return NC_ADMIN_RESOLUTION_LABELS[key] || reason;
}

