import mongoose from 'mongoose';
import Grievance from '../models/Grievance';
import Department from '../models/Department';
import Company from '../models/Company';
import { GrievanceStatus, SLA_CONFIG } from '../config/constants';
import { getDepartmentHierarchyIds } from '../utils/departmentUtils';

export interface GrievanceReportParams {
  companyId: string | mongoose.Types.ObjectId;
  period?: string;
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

const DEFAULT_SLA_HOURS = SLA_CONFIG[GrievanceStatus.PENDING] || 120;

export function parseReportDate(str: any, isEnd = false): Date | null {
  if (!str) return null;
  const s = String(str).trim();
  if (!s) return null;

  const dmyMatch = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmyMatch) {
    const day = parseInt(dmyMatch[1], 10);
    const month = parseInt(dmyMatch[2], 10) - 1;
    const year = parseInt(dmyMatch[3], 10);
    return isEnd
      ? new Date(year, month, day, 23, 59, 59, 999)
      : new Date(year, month, day, 0, 0, 0, 0);
  }

  const ymdMatch = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (ymdMatch) {
    const year = parseInt(ymdMatch[1], 10);
    const month = parseInt(ymdMatch[2], 10) - 1;
    const day = parseInt(ymdMatch[3], 10);
    return isEnd
      ? new Date(year, month, day, 23, 59, 59, 999)
      : new Date(year, month, day, 0, 0, 0, 0);
  }

  const d = new Date(s);
  if (!isNaN(d.getTime())) {
    if (isEnd) d.setHours(23, 59, 59, 999);
    else d.setHours(0, 0, 0, 0);
    return d;
  }
  return null;
}

function resolveDateRange(period = 'all', startDate?: string, endDate?: string) {
  const normalized = (period || 'all').toLowerCase();
  const now = new Date();
  let start: Date | null = null;
  let end: Date | null = null;

  if (normalized === 'custom') {
    start = parseReportDate(startDate, false);
    end = parseReportDate(endDate, true);
  } else if (normalized === 'today') {
    start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  } else if (normalized === 'week') {
    start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    end = now;
  } else if (normalized === 'month') {
    start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    end = now;
  } else if (normalized === 'quarter' || normalized === 'quarterly') {
    start = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    end = now;
  } else if (normalized === 'year' || normalized === 'yearly') {
    start = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
    end = now;
  }

  return { normalizedPeriod: normalized, start, end };
}

const round1 = (val: number) => Math.round(val * 10) / 10;

export async function generateCompanyGrievanceReport(
  params: GrievanceReportParams
): Promise<GrievanceReportData> {
  const companyObjectId = new mongoose.Types.ObjectId(params.companyId.toString());
  const { normalizedPeriod, start, end } = resolveDateRange(
    params.period,
    params.startDate,
    params.endDate
  );

  const matchQuery: Record<string, any> = {
    companyId: companyObjectId,
  };

  if (start || end) {
    matchQuery.createdAt = {};
    if (start) matchQuery.createdAt.$gte = start;
    if (end) matchQuery.createdAt.$lte = end;
  }

  const targetDeptId =
    params.subDepartmentId && mongoose.Types.ObjectId.isValid(params.subDepartmentId)
      ? params.subDepartmentId
      : params.departmentId && mongoose.Types.ObjectId.isValid(params.departmentId)
      ? params.departmentId
      : null;

  if (targetDeptId) {
    const allDeptIds = await getDepartmentHierarchyIds(targetDeptId);
    const mongoIds = allDeptIds.map((id) => new mongoose.Types.ObjectId(id));
    matchQuery.$or = [
      { departmentId: { $in: mongoIds } },
      { subDepartmentId: { $in: mongoIds } },
    ];
  }

  if (params.category && params.category !== 'ALL') {
    matchQuery.category = params.category;
  }

  const now = new Date();
  const activeStatuses = [
    GrievanceStatus.PENDING,
    GrievanceStatus.ASSIGNED,
    GrievanceStatus.IN_PROGRESS,
    GrievanceStatus.REVERTED,
    'OPEN',
  ];
  const resolvedStatuses = [GrievanceStatus.RESOLVED, 'CLOSED'];
  const pendingStatuses = [GrievanceStatus.PENDING, 'OPEN'];

  const isOverdueExpr = {
    $and: [
      { $in: ['$status', activeStatuses] },
      {
        $gt: [
          { $subtract: [now, '$createdAt'] },
          { $multiply: [{ $ifNull: ['$slaHours', DEFAULT_SLA_HOURS] }, 3600000] },
        ],
      },
    ],
  };

  const resolutionHoursExpr = {
    $cond: [
      { $in: ['$status', resolvedStatuses] },
      {
        $divide: [
          { $subtract: [{ $ifNull: ['$resolvedAt', '$updatedAt'] }, '$createdAt'] },
          3600000,
        ],
      },
      null,
    ],
  };

  const [companyDoc, companyDepartments, aggResult] = await Promise.all([
    Company.findById(companyObjectId).select('_id name companyId').lean(),
    Department.find({ companyId: companyObjectId, isActive: { $ne: false } })
      .select('_id name departmentId')
      .lean(),
    Grievance.aggregate([
      { $match: matchQuery },
      {
        $facet: {
          summary: [
            {
              $group: {
                _id: null,
                total: { $sum: 1 },
                resolved: {
                  $sum: { $cond: [{ $in: ['$status', resolvedStatuses] }, 1, 0] },
                },
                rejected: {
                  $sum: { $cond: [{ $eq: ['$status', GrievanceStatus.REJECTED] }, 1, 0] },
                },
                pending: {
                  $sum: { $cond: [{ $in: ['$status', pendingStatuses] }, 1, 0] },
                },
                assigned: {
                  $sum: { $cond: [{ $eq: ['$status', GrievanceStatus.ASSIGNED] }, 1, 0] },
                },
                inProgress: {
                  $sum: { $cond: [{ $eq: ['$status', GrievanceStatus.IN_PROGRESS] }, 1, 0] },
                },
                reverted: {
                  $sum: { $cond: [{ $eq: ['$status', GrievanceStatus.REVERTED] }, 1, 0] },
                },
                overdue: {
                  $sum: { $cond: [isOverdueExpr, 1, 0] },
                },
                unassignedCount: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          { $in: ['$status', activeStatuses] },
                          { $eq: [{ $ifNull: ['$departmentId', null] }, null] },
                          { $eq: [{ $ifNull: ['$subDepartmentId', null] }, null] },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
                avgResolutionHours: { $avg: resolutionHoursExpr },
                resolvedWithinSla: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          { $in: ['$status', resolvedStatuses] },
                          {
                            $lte: [
                              {
                                $subtract: [
                                  { $ifNull: ['$resolvedAt', '$updatedAt'] },
                                  '$createdAt',
                                ],
                              },
                              {
                                $multiply: [
                                  { $ifNull: ['$slaHours', DEFAULT_SLA_HOURS] },
                                  3600000,
                                ],
                              },
                            ],
                          },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
                resolvedAfterSla: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          { $in: ['$status', resolvedStatuses] },
                          {
                            $gt: [
                              {
                                $subtract: [
                                  { $ifNull: ['$resolvedAt', '$updatedAt'] },
                                  '$createdAt',
                                ],
                              },
                              {
                                $multiply: [
                                  { $ifNull: ['$slaHours', DEFAULT_SLA_HOURS] },
                                  3600000,
                                ],
                              },
                            ],
                          },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
              },
            },
          ],
          byDepartment: [
            {
              $addFields: {
                effectiveDeptId: params.subDepartmentId
                  ? { $ifNull: ['$subDepartmentId', '$departmentId'] }
                  : { $ifNull: ['$departmentId', '$subDepartmentId'] },
              },
            },
            {
              $group: {
                _id: '$effectiveDeptId',
                total: { $sum: 1 },
                pending: {
                  $sum: { $cond: [{ $in: ['$status', pendingStatuses] }, 1, 0] },
                },
                assigned: {
                  $sum: { $cond: [{ $eq: ['$status', GrievanceStatus.ASSIGNED] }, 1, 0] },
                },
                inProgress: {
                  $sum: { $cond: [{ $eq: ['$status', GrievanceStatus.IN_PROGRESS] }, 1, 0] },
                },
                reverted: {
                  $sum: { $cond: [{ $eq: ['$status', GrievanceStatus.REVERTED] }, 1, 0] },
                },
                resolved: {
                  $sum: { $cond: [{ $in: ['$status', resolvedStatuses] }, 1, 0] },
                },
                rejected: {
                  $sum: { $cond: [{ $eq: ['$status', GrievanceStatus.REJECTED] }, 1, 0] },
                },
                overdue: {
                  $sum: { $cond: [isOverdueExpr, 1, 0] },
                },
                avgResolutionHours: { $avg: resolutionHoursExpr },
              },
            },
            {
              $lookup: {
                from: 'departments',
                localField: '_id',
                foreignField: '_id',
                as: 'dept',
              },
            },
            { $unwind: { path: '$dept', preserveNullAndEmptyArrays: true } },
            {
              $project: {
                departmentId: '$_id',
                departmentName: {
                  $cond: [
                    { $eq: ['$_id', null] },
                    'Unassigned / General',
                    { $ifNull: ['$dept.name', 'Unknown Department'] },
                  ],
                },
                departmentCode: {
                  $cond: [
                    { $eq: ['$_id', null] },
                    'UNASSIGNED',
                    { $ifNull: ['$dept.departmentId', 'DEPT'] },
                  ],
                },
                total: 1,
                pending: 1,
                assigned: 1,
                inProgress: 1,
                reverted: 1,
                resolved: 1,
                rejected: 1,
                overdue: 1,
                avgResolutionHours: 1,
              },
            },
            { $sort: { total: -1 } },
          ],
          byCategory: [
            {
              $group: {
                _id: { $ifNull: ['$category', 'Uncategorized'] },
                total: { $sum: 1 },
                activePending: {
                  $sum: { $cond: [{ $in: ['$status', activeStatuses] }, 1, 0] },
                },
                resolved: {
                  $sum: { $cond: [{ $in: ['$status', resolvedStatuses] }, 1, 0] },
                },
                rejected: {
                  $sum: { $cond: [{ $eq: ['$status', GrievanceStatus.REJECTED] }, 1, 0] },
                },
                overdue: {
                  $sum: { $cond: [isOverdueExpr, 1, 0] },
                },
              },
            },
            { $sort: { total: -1 } },
            { $limit: 15 },
          ],
          monthlyTrend: [
            {
              $group: {
                _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } },
                total: { $sum: 1 },
                resolved: {
                  $sum: { $cond: [{ $in: ['$status', resolvedStatuses] }, 1, 0] },
                },
                rejected: {
                  $sum: { $cond: [{ $eq: ['$status', GrievanceStatus.REJECTED] }, 1, 0] },
                },
                activePending: {
                  $sum: { $cond: [{ $in: ['$status', activeStatuses] }, 1, 0] },
                },
              },
            },
            { $sort: { _id: 1 } },
          ],
        },
      },
    ]).option({ maxTimeMS: 15000 }),
  ]);

  const rawFacet = aggResult?.[0] || {};
  const rawSummary = rawFacet.summary?.[0] || {};

  const total = rawSummary.total || 0;
  const resolved = rawSummary.resolved || 0;
  const rejected = rawSummary.rejected || 0;
  const pending = rawSummary.pending || 0;
  const assigned = rawSummary.assigned || 0;
  const inProgress = rawSummary.inProgress || 0;
  const reverted = rawSummary.reverted || 0;
  const inProgressCombined = assigned + inProgress;
  const activePendingTotal = pending + assigned + inProgress + reverted;
  const overdue = rawSummary.overdue || 0;

  const summary: GrievanceReportSummary = {
    total,
    resolved,
    rejected,
    pending,
    assigned,
    inProgress,
    inProgressCombined,
    reverted,
    activePendingTotal,
    overdue,
    unassignedCount: rawSummary.unassignedCount || 0,
    resolutionRate: total > 0 ? round1((resolved / total) * 100) : 0,
    rejectionRate: total > 0 ? round1((rejected / total) * 100) : 0,
    pendingRate: total > 0 ? round1((activePendingTotal / total) * 100) : 0,
    avgResolutionHours:
      typeof rawSummary.avgResolutionHours === 'number'
        ? round1(rawSummary.avgResolutionHours)
        : null,
  };

  const deptRowsMap = new Map<string, DepartmentReportRow>();

  for (const row of rawFacet.byDepartment || []) {
    const key = row.departmentId ? String(row.departmentId) : 'UNASSIGNED';
    const rowInProgressCombined = (row.assigned || 0) + (row.inProgress || 0);
    const rowActivePending =
      (row.pending || 0) + rowInProgressCombined + (row.reverted || 0);
    const rowTotal = row.total || 0;

    deptRowsMap.set(key, {
      departmentId: row.departmentId ? String(row.departmentId) : null,
      departmentName: row.departmentName || 'Unknown Department',
      departmentCode: row.departmentCode || 'DEPT',
      total: rowTotal,
      pending: row.pending || 0,
      assigned: row.assigned || 0,
      inProgress: row.inProgress || 0,
      inProgressCombined: rowInProgressCombined,
      reverted: row.reverted || 0,
      activePending: rowActivePending,
      resolved: row.resolved || 0,
      rejected: row.rejected || 0,
      overdue: row.overdue || 0,
      resolutionRate: rowTotal > 0 ? round1(((row.resolved || 0) / rowTotal) * 100) : 0,
      avgResolutionHours:
        typeof row.avgResolutionHours === 'number' ? round1(row.avgResolutionHours) : null,
      shareOfTotalPct: total > 0 ? round1((rowTotal / total) * 100) : 0,
      shareOfPendingPct:
        activePendingTotal > 0 ? round1((rowActivePending / activePendingTotal) * 100) : 0,
    });
  }

  // Include active departments with 0 grievances when not filtering to a single dept/category
  if (!targetDeptId && (!params.category || params.category === 'ALL')) {
    for (const dept of companyDepartments) {
      const key = String(dept._id);
      if (!deptRowsMap.has(key)) {
        deptRowsMap.set(key, {
          departmentId: key,
          departmentName: dept.name,
          departmentCode: dept.departmentId || 'DEPT',
          total: 0,
          pending: 0,
          assigned: 0,
          inProgress: 0,
          inProgressCombined: 0,
          reverted: 0,
          activePending: 0,
          resolved: 0,
          rejected: 0,
          overdue: 0,
          resolutionRate: 0,
          avgResolutionHours: null,
          shareOfTotalPct: 0,
          shareOfPendingPct: 0,
        });
      }
    }
  }

  const departmentBreakdown = Array.from(deptRowsMap.values()).sort(
    (a, b) => b.total - a.total || b.activePending - a.activePending || a.departmentName.localeCompare(b.departmentName)
  );

  const pendingByDepartment = departmentBreakdown
    .filter((d) => d.activePending > 0)
    .sort((a, b) => b.activePending - a.activePending || b.overdue - a.overdue)
    .map((d, idx) => ({ ...d, rank: idx + 1 }));

  const topDepartments = departmentBreakdown
    .filter((d) => d.total > 0)
    .slice(0, 10)
    .map((d, idx) => ({ ...d, rank: idx + 1 }));

  const topCategories: CategoryReportRow[] = (rawFacet.byCategory || []).map((c: any) => {
    const catTotal = c.total || 0;
    return {
      category: c._id || 'Uncategorized',
      total: catTotal,
      activePending: c.activePending || 0,
      resolved: c.resolved || 0,
      rejected: c.rejected || 0,
      overdue: c.overdue || 0,
      resolutionRate: catTotal > 0 ? round1(((c.resolved || 0) / catTotal) * 100) : 0,
    };
  });

  const monthlyTrend: MonthlyTrendRow[] = (rawFacet.monthlyTrend || []).map((m: any) => ({
    month: m._id,
    total: m.total || 0,
    resolved: m.resolved || 0,
    rejected: m.rejected || 0,
    activePending: m.activePending || 0,
  }));

  return {
    generatedAt: new Date().toISOString(),
    company: {
      id: String(companyObjectId),
      name: (companyDoc as any)?.name || 'Company',
      companyId: (companyDoc as any)?.companyId,
    },
    filters: {
      period: normalizedPeriod,
      startDate: start ? start.toISOString() : null,
      endDate: end ? end.toISOString() : null,
      departmentId: params.departmentId || null,
      category: params.category || null,
    },
    summary,
    slaHealth: {
      onTrack: Math.max(0, activePendingTotal - overdue),
      overdue,
      resolvedWithinSla: rawSummary.resolvedWithinSla || 0,
      resolvedAfterSla: rawSummary.resolvedAfterSla || 0,
    },
    departmentBreakdown,
    pendingByDepartment,
    topDepartments,
    topCategories,
    monthlyTrend,
  };
}
