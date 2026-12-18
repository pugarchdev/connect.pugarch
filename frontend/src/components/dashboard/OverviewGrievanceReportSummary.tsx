'use client';

import React, { useEffect, useState } from 'react';
import {
  FileBarChart2,
  ArrowRight,
  FileSpreadsheet,
  Trophy,
  Hourglass,
  CheckCircle2,
  XCircle,
  Clock,
  Activity,
  AlertCircle,
} from 'lucide-react';
import { analyticsAPI, GrievanceReportData } from '@/lib/api/analytics';
import { exportAPI } from '@/lib/api/export';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { LoadingDots } from '@/components/dashboard/DashboardPrimitives';
import toast from 'react-hot-toast';

interface OverviewGrievanceReportSummaryProps {
  visible: boolean;
  onOpenReports: () => void;
}

export function OverviewGrievanceReportSummary({
  visible,
  onOpenReports,
}: OverviewGrievanceReportSummaryProps) {
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [report, setReport] = useState<GrievanceReportData | null>(null);

  useEffect(() => {
    if (!visible) return;
    let mounted = true;
    setLoading(true);
    analyticsAPI
      .getGrievanceReport({ period: 'all' })
      .then((res) => {
        if (mounted && res.success && res.data) {
          setReport(res.data);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [visible]);

  if (!visible) return null;

  const handleQuickExport = async () => {
    try {
      setExporting(true);
      await exportAPI.exportGrievanceReport({ period: 'all' });
      toast.success('Grievance report exported');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to export report');
    } finally {
      setExporting(false);
    }
  };

  const summary = report?.summary;

  return (
    <Card className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
      <CardHeader className="border-b border-slate-100 bg-slate-50/70 px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0">
            <FileBarChart2 className="w-4 h-4" />
          </div>
          <div>
            <CardTitle className="text-sm sm:text-base font-black text-slate-900 uppercase tracking-tight">
              Company Grievance Report Snapshot
            </CardTitle>
            <p className="text-xs text-slate-500 font-medium">
              Status breakdown, department pending workload, and top grievance departments
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleQuickExport}
            disabled={loading || exporting || !report}
            className="h-8 rounded-xl text-xs font-bold"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 mr-1.5 text-emerald-600" />
            {exporting ? 'Exporting...' : 'Export Excel'}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={onOpenReports}
            className="h-8 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold"
          >
            Open Reports Page
            <ArrowRight className="w-3.5 h-3.5 ml-1.5" />
          </Button>
        </div>
      </CardHeader>

      <CardContent className="p-4 sm:p-6">
        {loading ? (
          <div className="py-8 flex justify-center">
            <LoadingDots />
          </div>
        ) : !report || !summary ? (
          <p className="text-xs text-slate-500 text-center py-6">
            Unable to load grievance report snapshot.
          </p>
        ) : (
          <div className="space-y-5">
            {/* Compact Status Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                <div className="text-[11px] font-bold uppercase text-slate-500">Total</div>
                <div className="text-xl font-black text-slate-900 tabular-nums mt-0.5">
                  {summary.total}
                </div>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-3">
                <div className="text-[11px] font-bold uppercase text-emerald-700 flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3" /> Resolved
                </div>
                <div className="text-xl font-black text-emerald-700 tabular-nums mt-0.5">
                  {summary.resolved}{' '}
                  <span className="text-xs font-bold">({summary.resolutionRate}%)</span>
                </div>
              </div>
              <div className="rounded-xl border border-rose-200 bg-rose-50/40 p-3">
                <div className="text-[11px] font-bold uppercase text-rose-700 flex items-center gap-1">
                  <XCircle className="w-3 h-3" /> Rejected
                </div>
                <div className="text-xl font-black text-rose-700 tabular-nums mt-0.5">
                  {summary.rejected}{' '}
                  <span className="text-xs font-bold">({summary.rejectionRate}%)</span>
                </div>
              </div>
              <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-3">
                <div className="text-[11px] font-bold uppercase text-amber-700 flex items-center gap-1">
                  <AlertCircle className="w-3 h-3" /> Pending
                </div>
                <div className="text-xl font-black text-amber-700 tabular-nums mt-0.5">
                  {summary.pending}
                </div>
              </div>
              <div className="rounded-xl border border-blue-200 bg-blue-50/40 p-3">
                <div className="text-[11px] font-bold uppercase text-blue-700 flex items-center gap-1">
                  <Activity className="w-3 h-3" /> In Progress
                </div>
                <div className="text-xl font-black text-blue-700 tabular-nums mt-0.5">
                  {summary.inProgressCombined}
                </div>
              </div>
              <div className="rounded-xl border border-orange-200 bg-orange-50/40 p-3">
                <div className="text-[11px] font-bold uppercase text-orange-700 flex items-center gap-1">
                  <Clock className="w-3 h-3" /> Overdue SLA
                </div>
                <div className="text-xl font-black text-orange-700 tabular-nums mt-0.5">
                  {summary.overdue}
                </div>
              </div>
            </div>

            {/* Two Mini Leaderboards */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Pending with Departments */}
              <div className="rounded-xl border border-slate-200 p-3.5 bg-slate-50/40">
                <div className="flex items-center justify-between mb-2.5">
                  <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                    <Hourglass className="w-3.5 h-3.5 text-amber-600" />
                    Pending by Department (Top 5)
                  </h4>
                  <span className="text-[11px] font-bold text-amber-700">
                    {summary.activePendingTotal} active
                  </span>
                </div>
                {report.pendingByDepartment.length === 0 ? (
                  <p className="text-xs text-slate-500 py-3">No pending grievances.</p>
                ) : (
                  <div className="space-y-2">
                    {report.pendingByDepartment.slice(0, 5).map((d) => (
                      <div
                        key={d.departmentId || d.departmentName}
                        className="flex items-center justify-between text-xs bg-white rounded-lg border border-slate-100 px-3 py-2"
                      >
                        <span className="font-bold text-slate-800 truncate pr-2">
                          #{d.rank} {d.departmentName}
                        </span>
                        <span className="font-black text-amber-700 tabular-nums shrink-0">
                          {d.activePending} pending
                          {d.overdue > 0 ? ` (${d.overdue} overdue)` : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Top Departments by Highest Grievance Count */}
              <div className="rounded-xl border border-slate-200 p-3.5 bg-slate-50/40">
                <div className="flex items-center justify-between mb-2.5">
                  <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                    <Trophy className="w-3.5 h-3.5 text-indigo-600" />
                    Top Departments by Volume (Top 5)
                  </h4>
                  <span className="text-[11px] font-bold text-indigo-700">
                    {summary.total} total
                  </span>
                </div>
                {report.topDepartments.length === 0 ? (
                  <p className="text-xs text-slate-500 py-3">No grievance records.</p>
                ) : (
                  <div className="space-y-2">
                    {report.topDepartments.slice(0, 5).map((d) => (
                      <div
                        key={d.departmentId || d.departmentName}
                        className="flex items-center justify-between text-xs bg-white rounded-lg border border-slate-100 px-3 py-2"
                      >
                        <span className="font-bold text-slate-800 truncate pr-2">
                          #{d.rank} {d.departmentName}
                        </span>
                        <span className="font-black text-indigo-700 tabular-nums shrink-0">
                          {d.total} ({d.shareOfTotalPct}%)
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
