'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  FileBarChart2,
  RefreshCw,
  FileText,
  FileSpreadsheet,
  CheckCircle2,
  XCircle,
  Clock,
  AlertCircle,
  Activity,
  RotateCcw,
  Building2,
  Trophy,
  Hourglass,
  Search,
  Filter,
  ShieldCheck,
  TrendingUp,
  ArrowUpDown,
  Layers,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import {
  analyticsAPI,
  GrievanceReportData,
  GrievanceReportParams,
  DepartmentReportRow,
} from '@/lib/api/analytics';
import { exportAPI } from '@/lib/api/export';
import { departmentAPI, Department } from '@/lib/api/department';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Pagination } from '@/components/ui/Pagination';
import { LoadingDots } from '@/components/dashboard/DashboardPrimitives';
import { downloadGrievanceReportPdf } from '@/lib/utils/grievanceReportPdf';
import toast from 'react-hot-toast';

interface CompanyAdminReportsViewProps {
  isCompanyAdmin: boolean;
  onDrilldownDepartment?: (departmentId: string, statusFilter?: string) => void;
}

type PeriodOption = 'all' | 'today' | 'week' | 'month' | 'quarter' | 'year' | 'custom';
type SortField =
  | 'departmentName'
  | 'total'
  | 'resolved'
  | 'rejected'
  | 'pending'
  | 'inProgressCombined'
  | 'activePending'
  | 'overdue'
  | 'resolutionRate';

const PERIOD_LABELS: Record<PeriodOption, string> = {
  all: 'All Time',
  today: 'Today',
  week: 'Last 7 Days',
  month: 'Last 30 Days',
  quarter: 'Last 90 Days',
  year: 'Last 12 Months',
  custom: 'Custom Range',
};

function formatHours(hours: number | null): string {
  if (hours === null || hours === undefined || isNaN(hours)) return 'N/A';
  if (hours < 24) return `${hours.toFixed(1)}h`;
  const days = Math.floor(hours / 24);
  const remHours = Math.round(hours % 24);
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export default function CompanyAdminReportsView({
  isCompanyAdmin,
  onDrilldownDepartment,
}: CompanyAdminReportsViewProps) {
  const [loading, setLoading] = useState(true);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [report, setReport] = useState<GrievanceReportData | null>(null);
  const [departments, setDepartments] = useState<Department[]>([]);

  // Filter state
  const [period, setPeriod] = useState<PeriodOption>('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [selectedMainDepartment, setSelectedMainDepartment] = useState<string>('ALL');
  const [selectedSubDepartment, setSelectedSubDepartment] = useState<string>('ALL');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');

  // Table search, sort & pagination
  const [deptSearch, setDeptSearch] = useState('');
  const [sortField, setSortField] = useState<SortField>('total');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [deptPage, setDeptPage] = useState(1);
  const [deptItemsPerPage, setDeptItemsPerPage] = useState(10);
  const [pendingDeptPage, setPendingDeptPage] = useState(1);
  const [topDeptPage, setTopDeptPage] = useState(1);
  const [categoryPage, setCategoryPage] = useState(1);
  const [trendPage, setTrendPage] = useState(1);
  const [exportingPdf, setExportingPdf] = useState(false);

  useEffect(() => {
    if (!isCompanyAdmin) return;
    departmentAPI
      .getAll({ listAll: true })
      .then((res) => {
        if (res.success && res.data) {
          const list = (res.data.departments || res.data) as Department[];
          if (Array.isArray(list)) setDepartments(list);
        }
      })
      .catch(() => {});
  }, [isCompanyAdmin]);

  const getParentDeptId = useCallback((dept: Department): string | null => {
    if (!dept.parentDepartmentId) return null;
    if (typeof dept.parentDepartmentId === 'string') return dept.parentDepartmentId || null;
    return dept.parentDepartmentId._id || null;
  }, []);

  const mainDepartments = useMemo(
    () => departments.filter((d) => !getParentDeptId(d)),
    [departments, getParentDeptId]
  );

  const subDepartments = useMemo(() => {
    if (selectedMainDepartment === 'ALL') return [];
    return departments.filter((d) => getParentDeptId(d) === selectedMainDepartment);
  }, [departments, selectedMainDepartment, getParentDeptId]);

  const buildParams = useCallback((): GrievanceReportParams => {
    const params: GrievanceReportParams = { period };
    if (period === 'custom') {
      if (startDate) params.startDate = startDate;
      if (endDate) params.endDate = endDate;
    }
    if (selectedMainDepartment && selectedMainDepartment !== 'ALL') {
      params.departmentId = selectedMainDepartment;
    }
    if (selectedSubDepartment && selectedSubDepartment !== 'ALL') {
      params.subDepartmentId = selectedSubDepartment;
    }
    if (selectedCategory && selectedCategory !== 'ALL') {
      params.category = selectedCategory;
    }
    return params;
  }, [period, startDate, endDate, selectedMainDepartment, selectedSubDepartment, selectedCategory]);

  const fetchReport = useCallback(async () => {
    if (!isCompanyAdmin) {
      setLoading(false);
      return;
    }
    if (period === 'custom' && (!startDate || !endDate)) {
      toast.error('Please select both start date and end date for custom range');
      return;
    }
    try {
      setLoading(true);
      const res = await analyticsAPI.getGrievanceReport(buildParams());
      if (res.success && res.data) {
        setReport(res.data);
      } else {
        toast.error('Failed to generate grievance report');
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err?.message || 'Failed to load grievance report');
    } finally {
      setLoading(false);
    }
  }, [isCompanyAdmin, period, startDate, endDate, buildParams]);

  useEffect(() => {
    if (period !== 'custom') {
      fetchReport();
    }
  }, [period, selectedMainDepartment, selectedSubDepartment, selectedCategory, fetchReport]);

  const handleExportExcel = async () => {
    try {
      setExportingExcel(true);
      await exportAPI.exportGrievanceReport(buildParams());
      toast.success('Excel report downloaded');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to export Excel report');
    } finally {
      setExportingExcel(false);
    }
  };

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir(field === 'departmentName' ? 'asc' : 'desc');
    }
  };

  const filteredDepartmentRows = useMemo(() => {
    if (!report) return [];
    const q = deptSearch.trim().toLowerCase();
    const list = q
      ? report.departmentBreakdown.filter(
          (d) =>
            d.departmentName.toLowerCase().includes(q) ||
            d.departmentCode.toLowerCase().includes(q)
        )
      : [...report.departmentBreakdown];

    list.sort((a, b) => {
      const aVal = a[sortField];
      const bVal = b[sortField];
      if (typeof aVal === 'string' && typeof bVal === 'string') {
        return sortDir === 'asc' ? aVal.localeCompare(bVal) : bVal.localeCompare(aVal);
      }
      const numA = Number(aVal || 0);
      const numB = Number(bVal || 0);
      return sortDir === 'asc' ? numA - numB : numB - numA;
    });
    return list;
  }, [report, deptSearch, sortField, sortDir]);

  // Reset pagination when filters/search/sort/report update
  useEffect(() => {
    setDeptPage(1);
  }, [deptSearch, sortField, sortDir, deptItemsPerPage, report]);

  useEffect(() => {
    setPendingDeptPage(1);
    setTopDeptPage(1);
    setCategoryPage(1);
    setTrendPage(1);
  }, [report]);

  const deptTotalPages = Math.max(1, Math.ceil(filteredDepartmentRows.length / deptItemsPerPage));
  const paginatedDepartmentRows = useMemo(() => {
    const start = (deptPage - 1) * deptItemsPerPage;
    return filteredDepartmentRows.slice(start, start + deptItemsPerPage);
  }, [filteredDepartmentRows, deptPage, deptItemsPerPage]);

  const PENDING_PER_PAGE = 5;
  const pendingDeptList = report?.pendingByDepartment || [];
  const pendingDeptTotalPages = Math.max(1, Math.ceil(pendingDeptList.length / PENDING_PER_PAGE));
  const paginatedPendingDepts = pendingDeptList.slice(
    (pendingDeptPage - 1) * PENDING_PER_PAGE,
    pendingDeptPage * PENDING_PER_PAGE
  );

  const TOP_DEPT_PER_PAGE = 5;
  const topDeptList = report?.topDepartments || [];
  const topDeptTotalPages = Math.max(1, Math.ceil(topDeptList.length / TOP_DEPT_PER_PAGE));
  const paginatedTopDepts = topDeptList.slice(
    (topDeptPage - 1) * TOP_DEPT_PER_PAGE,
    topDeptPage * TOP_DEPT_PER_PAGE
  );

  const SUB_TABLE_PER_PAGE = 6;
  const categoryList = report?.topCategories || [];
  const categoryTotalPages = Math.max(1, Math.ceil(categoryList.length / SUB_TABLE_PER_PAGE));
  const paginatedCategories = categoryList.slice(
    (categoryPage - 1) * SUB_TABLE_PER_PAGE,
    categoryPage * SUB_TABLE_PER_PAGE
  );

  const trendList = report?.monthlyTrend || [];
  const trendTotalPages = Math.max(1, Math.ceil(trendList.length / SUB_TABLE_PER_PAGE));
  const paginatedTrends = trendList.slice(
    (trendPage - 1) * SUB_TABLE_PER_PAGE,
    trendPage * SUB_TABLE_PER_PAGE
  );

  const handleExportPdf = () => {
    if (!report) return;
    try {
      setExportingPdf(true);
      const selectedMainObj = mainDepartments.find((d) => d._id === selectedMainDepartment);
      const selectedSubObj = subDepartments.find((d) => d._id === selectedSubDepartment);
      downloadGrievanceReportPdf(report, {
        periodLabel: PERIOD_LABELS[period] || period,
        departmentLabel:
          selectedMainDepartment === 'ALL'
            ? 'All Main Departments'
            : selectedMainObj?.name || selectedMainDepartment,
        subDepartmentLabel:
          selectedSubDepartment !== 'ALL'
            ? selectedSubObj?.name || selectedSubDepartment
            : undefined,
        categoryLabel: selectedCategory === 'ALL' ? 'All Categories' : selectedCategory,
      });
      toast.success('Formatted PDF report downloaded');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to generate PDF report');
    } finally {
      setExportingPdf(false);
    }
  };

  if (!isCompanyAdmin) {
    return (
      <Card className="border-rose-200 bg-rose-50/60">
        <CardContent className="flex flex-col items-center justify-center py-12 text-center">
          <ShieldCheck className="w-10 h-10 text-rose-500 mb-3" />
          <h3 className="text-base font-black text-slate-900 uppercase tracking-tight">
            Company Admin Access Only
          </h3>
          <p className="text-sm text-slate-600 mt-1 max-w-md">
            Grievance executive reports can only be generated and viewed by a Company Administrator.
          </p>
        </CardContent>
      </Card>
    );
  }

  const summary = report?.summary;
  const total = summary?.total || 0;

  return (
    <div className="space-y-5 print:space-y-4">
      {/* Header Banner */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0 shadow-sm">
            <FileBarChart2 className="w-5 h-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight">
                Grievance Executive Reports
              </h2>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider bg-indigo-50 text-indigo-700 border border-indigo-200">
                <ShieldCheck className="w-3 h-3" />
                Company Admin Only
              </span>
            </div>
            <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
              {report
                ? `${report.company.name} • Generated ${new Date(report.generatedAt).toLocaleString()}`
                : 'Comprehensive grievance status, department pending workload, and top-department rankings'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={fetchReport}
            disabled={loading}
            className="h-9 rounded-xl font-bold text-xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleExportPdf}
            disabled={loading || exportingPdf || !report}
            className="h-9 rounded-xl font-bold text-xs border-indigo-200 text-indigo-700 hover:bg-indigo-50"
          >
            <FileText className="w-3.5 h-3.5 mr-1.5" />
            {exportingPdf ? 'Generating PDF...' : 'Download PDF'}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={handleExportExcel}
            disabled={loading || exportingExcel || !report}
            className="h-9 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 mr-1.5" />
            {exportingExcel ? 'Exporting...' : 'Download Excel (.xlsx)'}
          </Button>
        </div>
      </div>

      {/* Top KPI Cards */}
      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <Card className="rounded-xl border-slate-200 shadow-sm">
            <CardHeader className="pb-1.5 pt-3 px-3.5 border-t-[3px] border-slate-800 bg-slate-50/50 flex flex-row items-center justify-between space-y-0">
              <CardTitle className="text-[11px] font-black uppercase tracking-wider text-slate-500">
                Total Grievances
              </CardTitle>
              <Layers className="w-3.5 h-3.5 text-slate-600" />
            </CardHeader>
            <CardContent className="px-3.5 py-2.5">
              <div className="text-2xl font-black tabular-nums text-slate-900">
                {summary.total}
              </div>
              <p className="text-[11px] font-semibold text-slate-500 mt-0.5">
                Avg resolution: {formatHours(summary.avgResolutionHours)}
              </p>
            </CardContent>
          </Card>

          <Card className="rounded-xl border-slate-200 shadow-sm">
            <CardHeader className="pb-1.5 pt-3 px-3.5 border-t-[3px] border-emerald-500 bg-emerald-50/30 flex flex-row items-center justify-between space-y-0">
              <CardTitle className="text-[11px] font-black uppercase tracking-wider text-slate-500">
                Resolved
              </CardTitle>
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
            </CardHeader>
            <CardContent className="px-3.5 py-2.5">
              <div className="text-2xl font-black tabular-nums text-emerald-600">
                {summary.resolved}
              </div>
              <p className="text-[11px] font-semibold text-emerald-700 mt-0.5">
                {summary.resolutionRate}% of total
              </p>
            </CardContent>
          </Card>

          <Card className="rounded-xl border-slate-200 shadow-sm">
            <CardHeader className="pb-1.5 pt-3 px-3.5 border-t-[3px] border-rose-500 bg-rose-50/30 flex flex-row items-center justify-between space-y-0">
              <CardTitle className="text-[11px] font-black uppercase tracking-wider text-slate-500">
                Rejected
              </CardTitle>
              <XCircle className="w-3.5 h-3.5 text-rose-600" />
            </CardHeader>
            <CardContent className="px-3.5 py-2.5">
              <div className="text-2xl font-black tabular-nums text-rose-600">
                {summary.rejected}
              </div>
              <p className="text-[11px] font-semibold text-rose-700 mt-0.5">
                {summary.rejectionRate}% of total
              </p>
            </CardContent>
          </Card>

          <Card className="rounded-xl border-slate-200 shadow-sm">
            <CardHeader className="pb-1.5 pt-3 px-3.5 border-t-[3px] border-amber-500 bg-amber-50/30 flex flex-row items-center justify-between space-y-0">
              <CardTitle className="text-[11px] font-black uppercase tracking-wider text-slate-500">
                Pending (New)
              </CardTitle>
              <AlertCircle className="w-3.5 h-3.5 text-amber-600" />
            </CardHeader>
            <CardContent className="px-3.5 py-2.5">
              <div className="text-2xl font-black tabular-nums text-amber-600">
                {summary.pending}
              </div>
              <p className="text-[11px] font-semibold text-slate-500 mt-0.5">
                Unassigned active: {summary.unassignedCount}
              </p>
            </CardContent>
          </Card>

          <Card className="rounded-xl border-slate-200 shadow-sm">
            <CardHeader className="pb-1.5 pt-3 px-3.5 border-t-[3px] border-blue-500 bg-blue-50/30 flex flex-row items-center justify-between space-y-0">
              <CardTitle className="text-[11px] font-black uppercase tracking-wider text-slate-500">
                In Progress
              </CardTitle>
              <Activity className="w-3.5 h-3.5 text-blue-600" />
            </CardHeader>
            <CardContent className="px-3.5 py-2.5">
              <div className="text-2xl font-black tabular-nums text-blue-600">
                {summary.inProgressCombined}
              </div>
              <p className="text-[11px] font-semibold text-slate-500 mt-0.5">
                {summary.inProgress} active • {summary.assigned} assigned
              </p>
            </CardContent>
          </Card>

          <Card className="rounded-xl border-slate-200 shadow-sm">
            <CardHeader className="pb-1.5 pt-3 px-3.5 border-t-[3px] border-orange-500 bg-orange-50/30 flex flex-row items-center justify-between space-y-0">
              <CardTitle className="text-[11px] font-black uppercase tracking-wider text-slate-500">
                Overdue / Reverted
              </CardTitle>
              <Clock className="w-3.5 h-3.5 text-orange-600" />
            </CardHeader>
            <CardContent className="px-3.5 py-2.5">
              <div className="text-2xl font-black tabular-nums text-orange-600">
                {summary.overdue}
              </div>
              <p className="text-[11px] font-semibold text-slate-500 mt-0.5">
                Reverted: {summary.reverted} • Total active: {summary.activePendingTotal}
              </p>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Report Filter & Generator Bar */}
      <Card className="border-slate-200 rounded-2xl shadow-sm print:hidden">
        <CardContent className="p-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1 min-w-[160px]">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                <Filter className="w-3 h-3" /> Report Period
              </label>
              <select
                value={period}
                onChange={(e) => setPeriod(e.target.value as PeriodOption)}
                className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900"
              >
                {(Object.keys(PERIOD_LABELS) as PeriodOption[]).map((key) => (
                  <option key={key} value={key}>
                    {PERIOD_LABELS[key]}
                  </option>
                ))}
              </select>
            </div>

            {period === 'custom' && (
              <>
                <div className="flex flex-col gap-1">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Start Date
                  </label>
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    End Date
                  </label>
                  <input
                    type="date"
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800"
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  onClick={fetchReport}
                  disabled={loading}
                  className="h-9 rounded-xl bg-slate-900 text-white text-xs font-bold"
                >
                  Generate Report
                </Button>
              </>
            )}

            <div className="flex flex-col gap-1 min-w-[190px]">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Main Department
              </label>
              <select
                value={selectedMainDepartment}
                onChange={(e) => {
                  setSelectedMainDepartment(e.target.value);
                  setSelectedSubDepartment('ALL');
                }}
                className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900"
              >
                <option value="ALL">All Main Departments</option>
                {mainDepartments.map((dept) => (
                  <option key={dept._id} value={dept._id}>
                    {dept.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1 min-w-[190px]">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Sub-Department
              </label>
              <select
                value={selectedSubDepartment}
                onChange={(e) => setSelectedSubDepartment(e.target.value)}
                disabled={selectedMainDepartment === 'ALL' || subDepartments.length === 0}
                className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
              >
                {selectedMainDepartment === 'ALL' ? (
                  <option value="ALL">Select Main Dept First</option>
                ) : subDepartments.length === 0 ? (
                  <option value="ALL">No Sub-Departments</option>
                ) : (
                  <>
                    <option value="ALL">All Sub-Departments</option>
                    {subDepartments.map((sub) => (
                      <option key={sub._id} value={sub._id}>
                        {sub.name}
                      </option>
                    ))}
                  </>
                )}
              </select>
            </div>

            {report && report.topCategories.length > 0 && (
              <div className="flex flex-col gap-1 min-w-[170px]">
                <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Category
                </label>
                <select
                  value={selectedCategory}
                  onChange={(e) => setSelectedCategory(e.target.value)}
                  className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900"
                >
                  <option value="ALL">All Categories</option>
                  {report.topCategories.map((c) => (
                    <option key={c.category} value={c.category}>
                      {c.category} ({c.total})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {loading && !report ? (
        <Card className="rounded-2xl border-slate-200">
          <CardContent className="py-16 flex flex-col items-center justify-center">
            <LoadingDots />
            <p className="text-xs font-semibold text-slate-500 mt-3">
              Aggregating grievance report...
            </p>
          </CardContent>
        </Card>
      ) : report && summary ? (
        <>
          {/* Status Distribution & SLA Health */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card className="lg:col-span-2 rounded-2xl border-slate-200 shadow-sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-black uppercase tracking-wider text-slate-700 flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-indigo-600" />
                  Overall Status Distribution
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {total > 0 ? (
                  <>
                    <div className="w-full h-4 rounded-full overflow-hidden bg-slate-100 flex">
                      <div
                        style={{ width: `${(summary.resolved / total) * 100}%` }}
                        className="bg-emerald-500 transition-all"
                        title={`Resolved: ${summary.resolved}`}
                      />
                      <div
                        style={{ width: `${(summary.inProgressCombined / total) * 100}%` }}
                        className="bg-blue-500 transition-all"
                        title={`In Progress + Assigned: ${summary.inProgressCombined}`}
                      />
                      <div
                        style={{ width: `${(summary.pending / total) * 100}%` }}
                        className="bg-amber-400 transition-all"
                        title={`Pending: ${summary.pending}`}
                      />
                      <div
                        style={{ width: `${(summary.reverted / total) * 100}%` }}
                        className="bg-sky-400 transition-all"
                        title={`Reverted: ${summary.reverted}`}
                      />
                      <div
                        style={{ width: `${(summary.rejected / total) * 100}%` }}
                        className="bg-rose-500 transition-all"
                        title={`Rejected: ${summary.rejected}`}
                      />
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                      <div className="flex items-center gap-2 bg-emerald-50/70 border border-emerald-100 rounded-lg px-2.5 py-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
                        <div>
                          <div className="font-bold text-slate-800">{summary.resolved}</div>
                          <div className="text-[11px] text-slate-500">Resolved</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 bg-blue-50/70 border border-blue-100 rounded-lg px-2.5 py-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-blue-500 shrink-0" />
                        <div>
                          <div className="font-bold text-slate-800">
                            {summary.inProgressCombined}
                          </div>
                          <div className="text-[11px] text-slate-500">In Progress / Assigned</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 bg-amber-50/70 border border-amber-100 rounded-lg px-2.5 py-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-amber-400 shrink-0" />
                        <div>
                          <div className="font-bold text-slate-800">{summary.pending}</div>
                          <div className="text-[11px] text-slate-500">Pending (New)</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 bg-sky-50/70 border border-sky-100 rounded-lg px-2.5 py-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-sky-400 shrink-0" />
                        <div>
                          <div className="font-bold text-slate-800">{summary.reverted}</div>
                          <div className="text-[11px] text-slate-500">Reverted</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 bg-rose-50/70 border border-rose-100 rounded-lg px-2.5 py-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-rose-500 shrink-0" />
                        <div>
                          <div className="font-bold text-slate-800">{summary.rejected}</div>
                          <div className="text-[11px] text-slate-500">Rejected</div>
                        </div>
                      </div>
                    </div>
                  </>
                ) : (
                  <p className="text-sm text-slate-500 py-4 text-center">
                    No grievances found for the selected filters.
                  </p>
                )}
              </CardContent>
            </Card>

            <Card className="rounded-2xl border-slate-200 shadow-sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-black uppercase tracking-wider text-slate-700 flex items-center gap-2">
                  <RotateCcw className="w-4 h-4 text-orange-600" />
                  SLA & Workload Health
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
                  <span className="text-slate-600 font-medium">Active Pending Workload</span>
                  <span className="font-black text-slate-900">
                    {summary.activePendingTotal} ({summary.pendingRate}%)
                  </span>
                </div>
                <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
                  <span className="text-slate-600 font-medium">Active On-Track (Within SLA)</span>
                  <span className="font-black text-emerald-600">{report.slaHealth.onTrack}</span>
                </div>
                <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
                  <span className="text-slate-600 font-medium">Active Overdue (SLA Breached)</span>
                  <span className="font-black text-rose-600">{report.slaHealth.overdue}</span>
                </div>
                <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
                  <span className="text-slate-600 font-medium">Resolved Within SLA</span>
                  <span className="font-black text-emerald-700">
                    {report.slaHealth.resolvedWithinSla}
                  </span>
                </div>
                <div className="flex items-center justify-between py-1.5">
                  <span className="text-slate-600 font-medium">Resolved After SLA</span>
                  <span className="font-black text-amber-600">
                    {report.slaHealth.resolvedAfterSla}
                  </span>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Highlight Panels: Pending by Department & Top Departments by Grievance Count */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* Pending by Department */}
            <Card className="rounded-2xl border-slate-200 shadow-sm">
              <CardHeader className="pb-3 border-b border-slate-100">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm font-black uppercase tracking-wider text-slate-800 flex items-center gap-2">
                    <Hourglass className="w-4 h-4 text-amber-600" />
                    Pending Grievances by Department
                  </CardTitle>
                  <span className="text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2.5 py-0.5 rounded-full">
                    {summary.activePendingTotal} Active Pending
                  </span>
                </div>
              </CardHeader>
              <CardContent className="pt-4">
                {pendingDeptList.length === 0 ? (
                  <p className="text-sm text-slate-500 text-center py-6">
                    No pending grievances across any department.
                  </p>
                ) : (
                  <>
                    <div className="space-y-3">
                      {paginatedPendingDepts.map((dept) => (
                      <div
                        key={dept.departmentId || dept.departmentName}
                        className="p-3 rounded-xl border border-slate-100 bg-slate-50/60 hover:bg-slate-50 transition-colors"
                      >
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="w-6 h-6 rounded-lg bg-amber-100 text-amber-800 text-xs font-black flex items-center justify-center shrink-0">
                              #{dept.rank}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                dept.departmentId &&
                                onDrilldownDepartment?.(
                                  dept.departmentId,
                                  'PENDING,IN_PROGRESS,ASSIGNED,REVERTED'
                                )
                              }
                              className="text-sm font-bold text-slate-900 truncate hover:text-indigo-600 text-left"
                            >
                              {dept.departmentName}
                            </button>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            {dept.overdue > 0 && (
                              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700">
                                {dept.overdue} overdue
                              </span>
                            )}
                            <span className="text-sm font-black text-amber-700 tabular-nums">
                              {dept.activePending}
                            </span>
                            <span className="text-[11px] font-semibold text-slate-400">
                              ({dept.shareOfPendingPct}%)
                            </span>
                          </div>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden mb-1.5">
                          <div
                            className="h-full bg-amber-500 rounded-full"
                            style={{ width: `${Math.min(100, dept.shareOfPendingPct)}%` }}
                          />
                        </div>
                        <div className="flex flex-wrap gap-3 text-[11px] text-slate-600 font-medium">
                          <span>Pending: {dept.pending}</span>
                          <span>Assigned: {dept.assigned}</span>
                          <span>In Progress: {dept.inProgress}</span>
                          {dept.reverted > 0 && <span>Reverted: {dept.reverted}</span>}
                        </div>
                      </div>
                    ))}
                    </div>
                    {pendingDeptTotalPages > 1 && (
                      <div className="flex items-center justify-between pt-3 mt-3 border-t border-slate-100 text-xs">
                        <span className="text-slate-500 font-medium">
                          Showing {(pendingDeptPage - 1) * PENDING_PER_PAGE + 1}–
                          {Math.min(pendingDeptPage * PENDING_PER_PAGE, pendingDeptList.length)} of{' '}
                          {pendingDeptList.length} departments
                        </span>
                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={pendingDeptPage <= 1}
                            onClick={() => setPendingDeptPage((p) => Math.max(1, p - 1))}
                            className="h-7 px-2 rounded-lg text-xs"
                          >
                            <ChevronLeft className="w-3.5 h-3.5" />
                          </Button>
                          <span className="font-bold text-slate-700 px-1.5">
                            {pendingDeptPage} / {pendingDeptTotalPages}
                          </span>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={pendingDeptPage >= pendingDeptTotalPages}
                            onClick={() =>
                              setPendingDeptPage((p) => Math.min(pendingDeptTotalPages, p + 1))
                            }
                            className="h-7 px-2 rounded-lg text-xs"
                          >
                            <ChevronRight className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </CardContent>
            </Card>

            {/* Top Departments by Highest Grievance Count */}
            <Card className="rounded-2xl border-slate-200 shadow-sm">
              <CardHeader className="pb-3 border-b border-slate-100">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm font-black uppercase tracking-wider text-slate-800 flex items-center gap-2">
                    <Trophy className="w-4 h-4 text-indigo-600" />
                    Top Departments (Highest Grievance Count)
                  </CardTitle>
                  <span className="text-xs font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 rounded-full">
                    Top {report.topDepartments.length}
                  </span>
                </div>
              </CardHeader>
              <CardContent className="pt-4">
                {topDeptList.length === 0 ? (
                  <p className="text-sm text-slate-500 text-center py-6">
                    No grievance data available.
                  </p>
                ) : (
                  <>
                    <div className="space-y-3">
                      {paginatedTopDepts.map((dept) => (
                      <div
                        key={dept.departmentId || dept.departmentName}
                        className="p-3 rounded-xl border border-slate-100 bg-slate-50/60 hover:bg-slate-50 transition-colors"
                      >
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`w-6 h-6 rounded-lg text-xs font-black flex items-center justify-center shrink-0 ${
                                dept.rank === 1
                                  ? 'bg-indigo-600 text-white'
                                  : dept.rank === 2
                                  ? 'bg-indigo-100 text-indigo-800'
                                  : dept.rank === 3
                                  ? 'bg-slate-200 text-slate-800'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              #{dept.rank}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                dept.departmentId && onDrilldownDepartment?.(dept.departmentId, 'ALL')
                              }
                              className="text-sm font-bold text-slate-900 truncate hover:text-indigo-600 text-left"
                            >
                              {dept.departmentName}
                            </button>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-sm font-black text-slate-900 tabular-nums">
                              {dept.total}
                            </span>
                            <span className="text-[11px] font-semibold text-slate-400">
                              ({dept.shareOfTotalPct}%)
                            </span>
                          </div>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden mb-1.5">
                          <div
                            className="h-full bg-indigo-600 rounded-full"
                            style={{ width: `${Math.min(100, dept.shareOfTotalPct)}%` }}
                          />
                        </div>
                        <div className="flex flex-wrap gap-3 text-[11px] font-medium">
                          <span className="text-emerald-700">Resolved: {dept.resolved}</span>
                          <span className="text-amber-700">Active Pending: {dept.activePending}</span>
                          <span className="text-rose-600">Rejected: {dept.rejected}</span>
                          <span className="text-slate-500">
                            Resolution Rate: {dept.resolutionRate}%
                          </span>
                        </div>
                      </div>
                    ))}
                    </div>
                    {topDeptTotalPages > 1 && (
                      <div className="flex items-center justify-between pt-3 mt-3 border-t border-slate-100 text-xs">
                        <span className="text-slate-500 font-medium">
                          Showing {(topDeptPage - 1) * TOP_DEPT_PER_PAGE + 1}–
                          {Math.min(topDeptPage * TOP_DEPT_PER_PAGE, topDeptList.length)} of{' '}
                          {topDeptList.length} departments
                        </span>
                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={topDeptPage <= 1}
                            onClick={() => setTopDeptPage((p) => Math.max(1, p - 1))}
                            className="h-7 px-2 rounded-lg text-xs"
                          >
                            <ChevronLeft className="w-3.5 h-3.5" />
                          </Button>
                          <span className="font-bold text-slate-700 px-1.5">
                            {topDeptPage} / {topDeptTotalPages}
                          </span>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={topDeptPage >= topDeptTotalPages}
                            onClick={() => setTopDeptPage((p) => Math.min(topDeptTotalPages, p + 1))}
                            className="h-7 px-2 rounded-lg text-xs"
                          >
                            <ChevronRight className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </CardContent>
            </Card>
          </div>

          {/* Complete Department-Wise Breakdown Table */}
          <Card className="rounded-2xl border-slate-200 shadow-sm">
            <CardHeader className="pb-3 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <CardTitle className="text-sm font-black uppercase tracking-wider text-slate-800 flex items-center gap-2">
                <Building2 className="w-4 h-4 text-slate-700" />
                Complete Department-Wise Grievance Report
              </CardTitle>
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto print:hidden">
                <select
                  value={deptItemsPerPage}
                  onChange={(e) => setDeptItemsPerPage(Number(e.target.value))}
                  aria-label="Rows per page"
                  className="h-8 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-slate-900"
                >
                  <option value={10}>10 / page</option>
                  <option value={20}>20 / page</option>
                  <option value={50}>50 / page</option>
                </select>
                <div className="relative flex-1 sm:w-64">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={deptSearch}
                    onChange={(e) => setDeptSearch(e.target.value)}
                    placeholder="Search department..."
                    className="w-full h-8 pl-8 pr-3 rounded-xl border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-black uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="py-3 px-4">#</th>
                      <th
                        className="py-3 px-4 cursor-pointer hover:text-slate-900"
                        onClick={() => toggleSort('departmentName')}
                      >
                        <span className="inline-flex items-center gap-1">
                          Department <ArrowUpDown className="w-3 h-3" />
                        </span>
                      </th>
                      <th
                        className="py-3 px-3 text-right cursor-pointer hover:text-slate-900"
                        onClick={() => toggleSort('total')}
                      >
                        <span className="inline-flex items-center gap-1 justify-end">
                          Total <ArrowUpDown className="w-3 h-3" />
                        </span>
                      </th>
                      <th
                        className="py-3 px-3 text-right cursor-pointer hover:text-emerald-700"
                        onClick={() => toggleSort('resolved')}
                      >
                        Resolved
                      </th>
                      <th
                        className="py-3 px-3 text-right cursor-pointer hover:text-rose-700"
                        onClick={() => toggleSort('rejected')}
                      >
                        Rejected
                      </th>
                      <th
                        className="py-3 px-3 text-right cursor-pointer hover:text-amber-700"
                        onClick={() => toggleSort('pending')}
                      >
                        Pending
                      </th>
                      <th
                        className="py-3 px-3 text-right cursor-pointer hover:text-blue-700"
                        onClick={() => toggleSort('inProgressCombined')}
                      >
                        In Progress
                      </th>
                      <th className="py-3 px-3 text-right">Reverted</th>
                      <th
                        className="py-3 px-3 text-right cursor-pointer hover:text-amber-800"
                        onClick={() => toggleSort('activePending')}
                      >
                        Active Pending
                      </th>
                      <th
                        className="py-3 px-3 text-right cursor-pointer hover:text-rose-700"
                        onClick={() => toggleSort('overdue')}
                      >
                        Overdue
                      </th>
                      <th
                        className="py-3 px-4 text-right cursor-pointer hover:text-slate-900"
                        onClick={() => toggleSort('resolutionRate')}
                      >
                        Resolution %
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {paginatedDepartmentRows.length === 0 ? (
                      <tr>
                        <td colSpan={11} className="py-8 text-center text-slate-500">
                          No departments match your search.
                        </td>
                      </tr>
                    ) : (
                      paginatedDepartmentRows.map((dept, idx) => (
                        <tr
                          key={dept.departmentId || dept.departmentName}
                          className="hover:bg-slate-50/80 transition-colors"
                        >
                          <td className="py-2.5 px-4 font-bold text-slate-400">
                            {(deptPage - 1) * deptItemsPerPage + idx + 1}
                          </td>
                          <td className="py-2.5 px-4">
                            <div className="font-bold text-slate-900">{dept.departmentName}</div>
                            <div className="text-[10px] font-semibold text-slate-400 uppercase">
                              {dept.departmentCode}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-black text-slate-900 tabular-nums">
                            {dept.total}
                          </td>
                          <td className="py-2.5 px-3 text-right font-bold text-emerald-600 tabular-nums">
                            {dept.resolved}
                          </td>
                          <td className="py-2.5 px-3 text-right font-bold text-rose-600 tabular-nums">
                            {dept.rejected}
                          </td>
                          <td className="py-2.5 px-3 text-right font-bold text-amber-600 tabular-nums">
                            {dept.pending}
                          </td>
                          <td className="py-2.5 px-3 text-right font-bold text-blue-600 tabular-nums">
                            {dept.inProgressCombined}
                          </td>
                          <td className="py-2.5 px-3 text-right font-semibold text-sky-600 tabular-nums">
                            {dept.reverted}
                          </td>
                          <td className="py-2.5 px-3 text-right font-black text-amber-700 tabular-nums">
                            {dept.activePending}
                          </td>
                          <td className="py-2.5 px-3 text-right font-bold text-rose-600 tabular-nums">
                            {dept.overdue}
                          </td>
                          <td className="py-2.5 px-4 text-right font-bold text-slate-700 tabular-nums">
                            {dept.resolutionRate}%
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                  <tfoot className="bg-slate-900 text-white font-black text-xs">
                    <tr>
                      <td className="py-3 px-4" colSpan={2}>
                        COMPANY TOTAL
                      </td>
                      <td className="py-3 px-3 text-right tabular-nums">{summary.total}</td>
                      <td className="py-3 px-3 text-right tabular-nums text-emerald-300">
                        {summary.resolved}
                      </td>
                      <td className="py-3 px-3 text-right tabular-nums text-rose-300">
                        {summary.rejected}
                      </td>
                      <td className="py-3 px-3 text-right tabular-nums text-amber-300">
                        {summary.pending}
                      </td>
                      <td className="py-3 px-3 text-right tabular-nums text-blue-300">
                        {summary.inProgressCombined}
                      </td>
                      <td className="py-3 px-3 text-right tabular-nums text-sky-300">
                        {summary.reverted}
                      </td>
                      <td className="py-3 px-3 text-right tabular-nums text-amber-300">
                        {summary.activePendingTotal}
                      </td>
                      <td className="py-3 px-3 text-right tabular-nums text-rose-300">
                        {summary.overdue}
                      </td>
                      <td className="py-3 px-4 text-right tabular-nums">
                        {summary.resolutionRate}%
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              {filteredDepartmentRows.length > 0 && (
                <div className="p-3 border-t border-slate-100 print:hidden">
                  <Pagination
                    currentPage={deptPage}
                    totalPages={deptTotalPages}
                    totalItems={filteredDepartmentRows.length}
                    itemsPerPage={deptItemsPerPage}
                    onPageChange={setDeptPage}
                  />
                </div>
              )}
            </CardContent>
          </Card>

          {/* Category & Monthly Trend */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card className="rounded-2xl border-slate-200 shadow-sm">
              <CardHeader className="pb-2 border-b border-slate-100">
                <CardTitle className="text-sm font-black uppercase tracking-wider text-slate-800">
                  Category-Wise Breakdown
                </CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-black uppercase text-slate-500">
                      <tr>
                        <th className="py-2.5 px-4">Category</th>
                        <th className="py-2.5 px-3 text-right">Total</th>
                        <th className="py-2.5 px-3 text-right">Active</th>
                        <th className="py-2.5 px-3 text-right">Resolved</th>
                        <th className="py-2.5 px-3 text-right">Rejected</th>
                        <th className="py-2.5 px-4 text-right">Rate</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {paginatedCategories.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-6 text-center text-slate-500">
                            No category data available.
                          </td>
                        </tr>
                      ) : (
                        paginatedCategories.map((cat) => (
                          <tr key={cat.category} className="hover:bg-slate-50">
                            <td className="py-2 px-4 font-bold text-slate-800">{cat.category}</td>
                            <td className="py-2 px-3 text-right font-black tabular-nums">
                              {cat.total}
                            </td>
                            <td className="py-2 px-3 text-right font-bold text-amber-600 tabular-nums">
                              {cat.activePending}
                            </td>
                            <td className="py-2 px-3 text-right font-bold text-emerald-600 tabular-nums">
                              {cat.resolved}
                            </td>
                            <td className="py-2 px-3 text-right font-bold text-rose-600 tabular-nums">
                              {cat.rejected}
                            </td>
                            <td className="py-2 px-4 text-right font-semibold text-slate-600 tabular-nums">
                              {cat.resolutionRate}%
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                {categoryTotalPages > 1 && (
                  <div className="flex items-center justify-between px-4 py-2.5 border-t border-slate-100 text-xs">
                    <span className="text-slate-500 font-medium">
                      Page {categoryPage} of {categoryTotalPages} ({categoryList.length} categories)
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={categoryPage <= 1}
                        onClick={() => setCategoryPage((p) => Math.max(1, p - 1))}
                        className="h-7 px-2 rounded-lg"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={categoryPage >= categoryTotalPages}
                        onClick={() => setCategoryPage((p) => Math.min(categoryTotalPages, p + 1))}
                        className="h-7 px-2 rounded-lg"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card className="rounded-2xl border-slate-200 shadow-sm">
              <CardHeader className="pb-2 border-b border-slate-100">
                <CardTitle className="text-sm font-black uppercase tracking-wider text-slate-800">
                  Monthly Grievance Trend
                </CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-black uppercase text-slate-500">
                      <tr>
                        <th className="py-2.5 px-4">Month</th>
                        <th className="py-2.5 px-3 text-right">Total</th>
                        <th className="py-2.5 px-3 text-right">Resolved</th>
                        <th className="py-2.5 px-3 text-right">Active</th>
                        <th className="py-2.5 px-4 text-right">Rejected</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {paginatedTrends.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-6 text-center text-slate-500">
                            No monthly trend data available.
                          </td>
                        </tr>
                      ) : (
                        paginatedTrends.map((m) => (
                          <tr key={m.month} className="hover:bg-slate-50">
                            <td className="py-2 px-4 font-bold text-slate-800">{m.month}</td>
                            <td className="py-2 px-3 text-right font-black tabular-nums">
                              {m.total}
                            </td>
                            <td className="py-2 px-3 text-right font-bold text-emerald-600 tabular-nums">
                              {m.resolved}
                            </td>
                            <td className="py-2 px-3 text-right font-bold text-amber-600 tabular-nums">
                              {m.activePending}
                            </td>
                            <td className="py-2 px-4 text-right font-bold text-rose-600 tabular-nums">
                              {m.rejected}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                {trendTotalPages > 1 && (
                  <div className="flex items-center justify-between px-4 py-2.5 border-t border-slate-100 text-xs">
                    <span className="text-slate-500 font-medium">
                      Page {trendPage} of {trendTotalPages} ({trendList.length} months)
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={trendPage <= 1}
                        onClick={() => setTrendPage((p) => Math.max(1, p - 1))}
                        className="h-7 px-2 rounded-lg"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={trendPage >= trendTotalPages}
                        onClick={() => setTrendPage((p) => Math.min(trendTotalPages, p + 1))}
                        className="h-7 px-2 rounded-lg"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}
