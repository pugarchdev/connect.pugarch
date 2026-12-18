import { apiClient } from "./client";

export interface DashboardAnalyticsResponse {
  success: boolean;
  data: {
    grievances: {
      total: number;
      pending: number;
      resolved: number;
    };
    appointments: {
      total: number;
    };
    departments: number;
    users: number;
    activeUsers: number;
    deptCounts?: Array<{ _id: string | null; count: number }>;
    [key: string]: any;
  };
}

export interface CompanyMessageStat {
  _id: string;
  name: string;
  companyId: string;
  isActive: boolean;
  phoneNumber?: string | null;
  utility: number;
  service: number;
  authentication: number;
  marketing: number;
  total: number;
  lastMessageAt?: string | null;
}

export interface PlatformMessageTotals {
  utility: number;
  service: number;
  authentication: number;
  marketing: number;
  total: number;
}

export interface MessageAnalyticsResponse {
  success: boolean;
  data: {
    totals: PlatformMessageTotals;
    companies: CompanyMessageStat[];
  };
}

export interface MessageAnalyticsParams {
  period?: 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly' | 'all';
  startDate?: string;
  endDate?: string;
  companyId?: string;
}

export interface MetaPricingRates {
  serviceRate: number;
  utilityRate: number;
  authRate: number;
  marketingRate: number;
  freeQuota: number;
  baseMonthlyQuota: number;
  monthsFactor: number;
  effectiveSince?: string;
  gstPct: number;
  currency: string;
  currencySymbol: string;
}

export interface CompanyCostStat extends CompanyMessageStat {
  freeQuota: number;
  freeServiceUsed: number;
  billableService: number;
  serviceCost: number;
  utilityCost: number;
  authCost: number;
  marketingCost: number;
  subtotalCost: number;
  gstCost: number;
  totalCost: number;
  savings: number;
  effectiveCostPerMsg: number;
  monthsIncluded?: string[];
}

export interface MetaCostTotals extends PlatformMessageTotals {
  freeServiceUsed: number;
  billableService: number;
  serviceCost: number;
  utilityCost: number;
  authCost: number;
  marketingCost: number;
  subtotalCost: number;
  gstCost: number;
  totalCost: number;
  savings: number;
}

export interface MetaCostCalculatorResponse {
  success: boolean;
  data: {
    rates: MetaPricingRates;
    totals: MetaCostTotals;
    companies: CompanyCostStat[];
  };
}

export interface MetaCostCalculatorParams extends MessageAnalyticsParams {
  serviceRate?: number;
  utilityRate?: number;
  authRate?: number;
  marketingRate?: number;
  freeQuota?: number;
  gstRate?: number;
  applyOnlySinceEffectiveDate?: boolean;
}

export interface GrievanceReportParams {
  period?: 'all' | 'today' | 'week' | 'month' | 'quarter' | 'year' | 'custom';
  startDate?: string;
  endDate?: string;
  departmentId?: string;
  subDepartmentId?: string;
  category?: string;
}

export interface GrievanceReportSummary {
  total: number;
  resolved: number;
  rejected: number;
  pending: number;
  assigned: number;
  inProgress: number;
  inProgressCombined: number;
  reverted: number;
  activePendingTotal: number;
  overdue: number;
  unassignedCount: number;
  resolutionRate: number;
  rejectionRate: number;
  pendingRate: number;
  avgResolutionHours: number | null;
}

export interface DepartmentReportRow {
  rank?: number;
  departmentId: string | null;
  departmentName: string;
  departmentCode: string;
  total: number;
  pending: number;
  assigned: number;
  inProgress: number;
  inProgressCombined: number;
  reverted: number;
  activePending: number;
  resolved: number;
  rejected: number;
  overdue: number;
  resolutionRate: number;
  avgResolutionHours: number | null;
  shareOfTotalPct: number;
  shareOfPendingPct: number;
}

export interface CategoryReportRow {
  category: string;
  total: number;
  activePending: number;
  resolved: number;
  rejected: number;
  overdue: number;
  resolutionRate: number;
}

export interface MonthlyTrendRow {
  month: string;
  total: number;
  resolved: number;
  rejected: number;
  activePending: number;
}

export interface GrievanceReportData {
  generatedAt: string;
  company: {
    id: string;
    name: string;
    companyId?: string;
  };
  filters: {
    period: string;
    startDate: string | null;
    endDate: string | null;
    departmentId: string | null;
    category: string | null;
  };
  summary: GrievanceReportSummary;
  slaHealth: {
    onTrack: number;
    overdue: number;
    resolvedWithinSla: number;
    resolvedAfterSla: number;
  };
  departmentBreakdown: DepartmentReportRow[];
  pendingByDepartment: DepartmentReportRow[];
  topDepartments: DepartmentReportRow[];
  topCategories: CategoryReportRow[];
  monthlyTrend: MonthlyTrendRow[];
}

export interface GrievanceReportResponse {
  success: boolean;
  data: GrievanceReportData;
}

export const analyticsAPI = {
  dashboard: async (companyId: string): Promise<DashboardAnalyticsResponse> =>
    apiClient.get(`/analytics/dashboard?companyId=${companyId}`),
  getGrievanceReport: async (params?: GrievanceReportParams): Promise<GrievanceReportResponse> => {
    const query = new URLSearchParams();
    if (params?.period) query.set('period', params.period);
    if (params?.startDate) query.set('startDate', params.startDate);
    if (params?.endDate) query.set('endDate', params.endDate);
    if (params?.departmentId) query.set('departmentId', params.departmentId);
    if (params?.subDepartmentId) query.set('subDepartmentId', params.subDepartmentId);
    if (params?.category) query.set('category', params.category);
    const qStr = query.toString();
    return apiClient.get(`/analytics/reports/grievances${qStr ? `?${qStr}` : ''}`);
  },
  getMessageAnalytics: async (params?: MessageAnalyticsParams): Promise<MessageAnalyticsResponse> => {
    const query = new URLSearchParams();
    if (params?.period) query.set('period', params.period);
    if (params?.startDate) query.set('startDate', params.startDate);
    if (params?.endDate) query.set('endDate', params.endDate);
    if (params?.companyId) query.set('companyId', params.companyId);
    const qStr = query.toString();
    return apiClient.get(`/dashboard/superadmin/message-analytics${qStr ? `?${qStr}` : ''}`);
  },
  getMetaCostCalculator: async (params?: MetaCostCalculatorParams): Promise<MetaCostCalculatorResponse> => {
    const query = new URLSearchParams();
    if (params?.period) query.set('period', params.period);
    if (params?.startDate) query.set('startDate', params.startDate);
    if (params?.endDate) query.set('endDate', params.endDate);
    if (params?.companyId) query.set('companyId', params.companyId);
    if (params?.serviceRate !== undefined) query.set('serviceRate', String(params.serviceRate));
    if (params?.utilityRate !== undefined) query.set('utilityRate', String(params.utilityRate));
    if (params?.authRate !== undefined) query.set('authRate', String(params.authRate));
    if (params?.marketingRate !== undefined) query.set('marketingRate', String(params.marketingRate));
    if (params?.freeQuota !== undefined) query.set('freeQuota', String(params.freeQuota));
    if (params?.gstRate !== undefined) query.set('gstRate', String(params.gstRate));
    if (params?.applyOnlySinceEffectiveDate !== undefined) query.set('applyOnlySinceEffectiveDate', String(params.applyOnlySinceEffectiveDate));
    const qStr = query.toString();
    return apiClient.get(`/dashboard/superadmin/meta-cost-calculator${qStr ? `?${qStr}` : ''}`);
  },
};

