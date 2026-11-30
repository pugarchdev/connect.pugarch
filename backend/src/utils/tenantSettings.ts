import mongoose from 'mongoose';
import { UserRole } from '../config/constants';

const LEGACY_JHARSUGUDA_COMPANY_ID = process.env.JHARSUGUDA_COMPANY_ID || '69ad4c6eb1ad8e405e6c0858';

const LEGACY_JHARSUGUDA_BRAND_NAMES: Record<string, string> = {
  en: 'SAHAJ - Swift Access & Help by Administration, Jharsuguda',
  hi: 'सहज - प्रशासन द्वारा त्वरित पहुंच एवं सहायता, झारसुगुड़ा',
  or: 'ସହଜ - ପ୍ରଶାସନ ଦ୍ୱାରା ସ୍ୱିଫ୍ଟ ଆକ୍ସେସ ଏବଂ ସହାୟତା, ଝାରସୁଗୁଡା',
};

export interface TenantCompanyLike {
  _id?: string | mongoose.Types.ObjectId;
  name?: string;
  branding?: {
    brandTitle?: string;
    brandSubtitle?: string;
    adminTitle?: string;
    localizedBrandNames?: Record<string, string | undefined>;
  };
  settings?: {
    allowAdminOverrideFrozenGrievances?: boolean;
    preferLocalizedGrievanceConfirmation?: boolean;
    allowOverdueReminder?: boolean;
  };
}

function extractCompanyId(companyOrId?: TenantCompanyLike | string | mongoose.Types.ObjectId | null): string {
  if (!companyOrId) return '';
  if (typeof companyOrId === 'string') return companyOrId;
  if (companyOrId instanceof mongoose.Types.ObjectId) return companyOrId.toString();
  return companyOrId._id ? String(companyOrId._id) : '';
}

function isLegacyJharsuguda(companyOrId?: TenantCompanyLike | string | mongoose.Types.ObjectId | null, companyName?: string): boolean {
  const id = extractCompanyId(companyOrId);
  if (id && id === LEGACY_JHARSUGUDA_COMPANY_ID) return true;
  if (!id && companyName && companyName.toLowerCase().includes('jharsuguda')) return true;
  return false;
}

/**
 * Resolves whether a company's Company Admin can override (reopen/reassign) resolved or rejected grievances.
 * Reads `company.settings.allowAdminOverrideFrozenGrievances`, falling back to legacy env/ID for backwards compatibility.
 */
export function canCompanyAdminOverrideFrozenGrievance(
  currentUser: any,
  grievanceOrCompany: any,
): boolean {
  if (currentUser?.isSuperAdmin) return true;

  const role = String(currentUser?.role || '').toUpperCase();
  const isCompanyAdmin =
    role.includes(UserRole.COMPANY_ADMIN) ||
    currentUser?.level === 1 ||
    !currentUser?.departmentId;

  if (!isCompanyAdmin) return false;

  const companyObj: TenantCompanyLike | undefined =
    grievanceOrCompany?.companyId && typeof grievanceOrCompany.companyId === 'object'
      ? grievanceOrCompany.companyId
      : (grievanceOrCompany && typeof grievanceOrCompany === 'object' && 'settings' in grievanceOrCompany)
        ? grievanceOrCompany
        : undefined;

  if (typeof companyObj?.settings?.allowAdminOverrideFrozenGrievances === 'boolean') {
    return companyObj.settings.allowAdminOverrideFrozenGrievances;
  }

  const companyId = companyObj?._id || grievanceOrCompany?.companyId || grievanceOrCompany;
  return isLegacyJharsuguda(companyId, companyObj?.name);
}

/**
 * Resolves the localized WhatsApp brand name for a company.
 * Prefers `company.branding.localizedBrandNames[lang]` -> `en` -> `company.name`.
 */
export function resolveLocalizedWhatsAppBrandName(
  company: TenantCompanyLike | null | undefined,
  lang: string,
  fallbackCompanyName?: string,
  fallbackCompanyId?: string | mongoose.Types.ObjectId,
): string {
  const normalizedLang = String(lang || 'en').toLowerCase();
  const localizedMap = company?.branding?.localizedBrandNames;

  if (localizedMap) {
    const exact = localizedMap[normalizedLang]?.trim();
    if (exact) return exact;
    const enFallback = localizedMap.en?.trim();
    if (enFallback) return enFallback;
  }

  const resolvedName = String(company?.name || fallbackCompanyName || '').trim();
  const companyId = company?._id || fallbackCompanyId;

  if (isLegacyJharsuguda(companyId, resolvedName)) {
    return LEGACY_JHARSUGUDA_BRAND_NAMES[normalizedLang] || LEGACY_JHARSUGUDA_BRAND_NAMES.en;
  }

  return resolvedName || 'Government Digital Portal';
}

/**
 * Determines whether localized DB templates should take precedence for grievance confirmations.
 */
export function shouldPreferLocalizedGrievanceConfirmationForCompany(
  company: TenantCompanyLike | null | undefined,
  companyId: string | mongoose.Types.ObjectId,
  type: 'grievance' | 'appointment',
  normalizedAction: string,
  lang: string,
): boolean {
  const normalizedLang = String(lang || 'en').toLowerCase();
  if (type !== 'grievance' || normalizedAction !== 'confirmation' || !['hi', 'or', 'mr'].includes(normalizedLang)) {
    return false;
  }

  if (typeof company?.settings?.preferLocalizedGrievanceConfirmation === 'boolean') {
    return company.settings.preferLocalizedGrievanceConfirmation;
  }

  return ['hi', 'or'].includes(normalizedLang) && isLegacyJharsuguda(companyId, company?.name);
}
