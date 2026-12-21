import { useAuth as usePortalAuth } from '@portal/context/AuthContext';

export const EVIDENCE_BUCKET = 'compliance-evidence';
export const MAX_EVIDENCE_BYTES = 50 * 1024 * 1024; // matches the bucket limit

/** Company domain of the signed-in user — the first folder of every evidence key
 *  (the bucket's RLS only allows keys under the caller's own domain). */
export function useCompanyDomain(): string {
  const { user } = usePortalAuth() as any;
  return (user?.email ?? '').split('@')[1]?.toLowerCase() ?? '';
}

/** Storage keys allow a limited character set; keep the extension, drop the rest. */
export function safeStorageName(name: string): string {
  const cleaned = name
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+/, '');
  return (cleaned || 'file').slice(-120);
}

/** Unique per upload, so a replace never overwrites the object it is replacing. */
export function evidenceKey(companyDomain: string, documentId: string, rowKey: string, fileName: string): string {
  return `${companyDomain}/${safeStorageName(documentId)}/${safeStorageName(rowKey)}/${Date.now()}_${safeStorageName(fileName)}`;
}

export function validateEvidenceFile(file: File): string | null {
  if (file.size === 0) return 'That file is empty';
  if (file.size > MAX_EVIDENCE_BYTES) return `File is too large (max ${Math.round(MAX_EVIDENCE_BYTES / 1024 / 1024)} MB)`;
  return null;
}
