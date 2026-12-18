import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { GrievanceReportData } from '@/lib/api/analytics';

interface PdfExportOptions {
  periodLabel: string;
  departmentLabel?: string;
  subDepartmentLabel?: string;
  categoryLabel?: string;
}

function formatHours(hours: number | null): string {
  if (hours === null || hours === undefined || isNaN(hours)) return 'N/A';
  if (hours < 24) return `${hours.toFixed(1)}h`;
  const days = Math.floor(hours / 24);
  const remHours = Math.round(hours % 24);
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function downloadGrievanceReportPdf(
  report: GrievanceReportData,
  options: PdfExportOptions
): void {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 12;
  const contentWidth = pageWidth - marginX * 2;
  const { summary, slaHealth } = report;

  // Header Banner
  doc.setFillColor(15, 23, 42); // slate-900
  doc.rect(0, 0, pageWidth, 24, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text('GRIEVANCE EXECUTIVE REPORT', marginX, 11);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(203, 213, 225); // slate-300
  doc.text(
    `${report.company.name}  |  Company Admin Report  |  Generated: ${new Date(
      report.generatedAt
    ).toLocaleString()}`,
    marginX,
    18
  );

  // Filter summary strip
  doc.setFillColor(248, 250, 252); // slate-50
  doc.setDrawColor(226, 232, 240); // slate-200
  doc.roundedRect(marginX, 28, contentWidth, 9, 1.5, 1.5, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  const filterText = [
    `Period: ${options.periodLabel}`,
    `Main Dept: ${options.departmentLabel || 'All Main Departments'}`,
    ...(options.subDepartmentLabel ? [`Sub-Dept: ${options.subDepartmentLabel}`] : []),
    `Category: ${options.categoryLabel || 'All Categories'}`,
    `Avg Resolution Time: ${formatHours(summary.avgResolutionHours)}`,
  ].join('    |    ');
  doc.text(filterText, marginX + 3, 33.8);

  // Executive KPI Cards (6 boxes across)
  const kpiTop = 41;
  const kpiGap = 3;
  const kpiWidth = (contentWidth - kpiGap * 5) / 6;
  const kpiHeight = 20;

  const kpis: Array<{
    label: string;
    value: string;
    sub: string;
    accent: [number, number, number];
  }> = [
    {
      label: 'TOTAL GRIEVANCES',
      value: String(summary.total),
      sub: `Unassigned active: ${summary.unassignedCount}`,
      accent: [30, 41, 59],
    },
    {
      label: 'RESOLVED',
      value: String(summary.resolved),
      sub: `${summary.resolutionRate}% of total`,
      accent: [5, 150, 105],
    },
    {
      label: 'REJECTED',
      value: String(summary.rejected),
      sub: `${summary.rejectionRate}% of total`,
      accent: [225, 29, 72],
    },
    {
      label: 'PENDING (NEW)',
      value: String(summary.pending),
      sub: `Reverted: ${summary.reverted}`,
      accent: [217, 119, 6],
    },
    {
      label: 'IN PROGRESS',
      value: String(summary.inProgressCombined),
      sub: `${summary.inProgress} active / ${summary.assigned} assigned`,
      accent: [37, 99, 235],
    },
    {
      label: 'OVERDUE (SLA)',
      value: String(summary.overdue),
      sub: `Active workload: ${summary.activePendingTotal}`,
      accent: [234, 88, 12],
    },
  ];

  kpis.forEach((kpi, idx) => {
    const x = marginX + idx * (kpiWidth + kpiGap);
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(x, kpiTop, kpiWidth, kpiHeight, 1.5, 1.5, 'FD');

    // Top accent bar
    doc.setFillColor(...kpi.accent);
    doc.rect(x, kpiTop, kpiWidth, 1.5, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(100, 116, 139);
    doc.text(kpi.label, x + 2.5, kpiTop + 5.5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(...kpi.accent);
    doc.text(kpi.value, x + 2.5, kpiTop + 12.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(100, 116, 139);
    doc.text(kpi.sub, x + 2.5, kpiTop + 17.5);
  });

  // SLA Health Strip
  let cursorY = kpiTop + kpiHeight + 6;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text('SLA & Workload Health Summary', marginX, cursorY);

  autoTable(doc, {
    startY: cursorY + 2,
    margin: { left: marginX, right: marginX },
    theme: 'grid',
    styles: { fontSize: 8, cellPadding: 2.2 },
    headStyles: { fillColor: [51, 65, 85], textColor: 255, fontStyle: 'bold' },
    head: [
      [
        'Active Pending Workload',
        'Active On-Track (Within SLA)',
        'Active Overdue (SLA Breached)',
        'Resolved Within SLA',
        'Resolved After SLA',
      ],
    ],
    body: [
      [
        `${summary.activePendingTotal} (${summary.pendingRate}%)`,
        String(slaHealth.onTrack),
        String(slaHealth.overdue),
        String(slaHealth.resolvedWithinSla),
        String(slaHealth.resolvedAfterSla),
      ],
    ],
  });

  cursorY = ((doc as any).lastAutoTable?.finalY || cursorY + 18) + 7;

  // Section: Pending Grievances by Department
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text('Pending Grievances by Department', marginX, cursorY);

  if (report.pendingByDepartment.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text('No pending grievances across any department.', marginX, cursorY + 5);
    cursorY += 11;
  } else {
    autoTable(doc, {
      startY: cursorY + 2,
      margin: { left: marginX, right: marginX, bottom: 14 },
      theme: 'striped',
      styles: { fontSize: 7.8, cellPadding: 2 },
      headStyles: { fillColor: [217, 119, 6], textColor: 255, fontStyle: 'bold' },
      columnStyles: {
        0: { halign: 'center', cellWidth: 12 },
        2: { halign: 'right', fontStyle: 'bold' },
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'right' },
        6: { halign: 'right' },
        7: { halign: 'right' },
        8: { halign: 'right' },
      },
      head: [
        [
          'Rank',
          'Department',
          'Active Pending',
          'Pending (New)',
          'Assigned',
          'In Progress',
          'Reverted',
          'Overdue (SLA)',
          '% of Pending',
        ],
      ],
      body: report.pendingByDepartment.map((d) => [
        `#${d.rank ?? '-'}`,
        d.departmentName,
        String(d.activePending),
        String(d.pending),
        String(d.assigned),
        String(d.inProgress),
        String(d.reverted),
        String(d.overdue),
        `${d.shareOfPendingPct}%`,
      ]),
    });
    cursorY = ((doc as any).lastAutoTable?.finalY || cursorY + 20) + 8;
  }

  // Section: Top Departments by Highest Grievance Count
  if (cursorY > pageHeight - 40) {
    doc.addPage();
    cursorY = 14;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text('Top Departments (Highest Grievance Count)', marginX, cursorY);

  if (report.topDepartments.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text('No grievance records available.', marginX, cursorY + 5);
    cursorY += 11;
  } else {
    autoTable(doc, {
      startY: cursorY + 2,
      margin: { left: marginX, right: marginX, bottom: 14 },
      theme: 'striped',
      styles: { fontSize: 7.8, cellPadding: 2 },
      headStyles: { fillColor: [79, 70, 229], textColor: 255, fontStyle: 'bold' },
      columnStyles: {
        0: { halign: 'center', cellWidth: 12 },
        2: { halign: 'right', fontStyle: 'bold' },
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'right' },
        6: { halign: 'right' },
        7: { halign: 'right' },
        8: { halign: 'right' },
      },
      head: [
        [
          'Rank',
          'Department',
          'Total Grievances',
          '% of Total',
          'Resolved',
          'Rejected',
          'Active Pending',
          'Overdue',
          'Resolution %',
        ],
      ],
      body: report.topDepartments.map((d) => [
        `#${d.rank ?? '-'}`,
        d.departmentName,
        String(d.total),
        `${d.shareOfTotalPct}%`,
        String(d.resolved),
        String(d.rejected),
        String(d.activePending),
        String(d.overdue),
        `${d.resolutionRate}%`,
      ]),
    });
    cursorY = ((doc as any).lastAutoTable?.finalY || cursorY + 20) + 8;
  }

  // Section: Complete Department-Wise Grievance Report
  if (cursorY > pageHeight - 40) {
    doc.addPage();
    cursorY = 14;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text('Complete Department-Wise Grievance Report', marginX, cursorY);

  autoTable(doc, {
    startY: cursorY + 2,
    margin: { left: marginX, right: marginX, bottom: 14 },
    theme: 'grid',
    styles: { fontSize: 7.4, cellPadding: 1.8 },
    headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: 'bold' },
    columnStyles: {
      0: { halign: 'center', cellWidth: 10 },
      2: { halign: 'right', fontStyle: 'bold' },
      3: { halign: 'right' },
      4: { halign: 'right' },
      5: { halign: 'right' },
      6: { halign: 'right' },
      7: { halign: 'right' },
      8: { halign: 'right' },
      9: { halign: 'right', fontStyle: 'bold' },
      10: { halign: 'right' },
      11: { halign: 'right' },
    },
    head: [
      [
        '#',
        'Department',
        'Total',
        'Resolved',
        'Rejected',
        'Pending',
        'Assigned',
        'In Prog.',
        'Reverted',
        'Active Pend.',
        'Overdue',
        'Res. %',
      ],
    ],
    body: report.departmentBreakdown.map((d, idx) => [
      String(idx + 1),
      d.departmentName,
      String(d.total),
      String(d.resolved),
      String(d.rejected),
      String(d.pending),
      String(d.assigned),
      String(d.inProgress),
      String(d.reverted),
      String(d.activePending),
      String(d.overdue),
      `${d.resolutionRate}%`,
    ]),
    foot: [
      [
        '',
        'COMPANY TOTAL',
        String(summary.total),
        String(summary.resolved),
        String(summary.rejected),
        String(summary.pending),
        String(summary.assigned),
        String(summary.inProgress),
        String(summary.reverted),
        String(summary.activePendingTotal),
        String(summary.overdue),
        `${summary.resolutionRate}%`,
      ],
    ],
  });

  cursorY = ((doc as any).lastAutoTable?.finalY || cursorY + 20) + 8;

  // Category Breakdown
  if (report.topCategories.length > 0) {
    if (cursorY > pageHeight - 40) {
      doc.addPage();
      cursorY = 14;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text('Category-Wise Grievance Breakdown', marginX, cursorY);

    autoTable(doc, {
      startY: cursorY + 2,
      margin: { left: marginX, right: marginX, bottom: 14 },
      theme: 'striped',
      styles: { fontSize: 7.8, cellPadding: 2 },
      headStyles: { fillColor: [51, 65, 85], textColor: 255, fontStyle: 'bold' },
      columnStyles: {
        1: { halign: 'right', fontStyle: 'bold' },
        2: { halign: 'right' },
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'right' },
        6: { halign: 'right' },
      },
      head: [['Category', 'Total', 'Active Pending', 'Resolved', 'Rejected', 'Overdue', 'Resolution %']],
      body: report.topCategories.map((c) => [
        c.category,
        String(c.total),
        String(c.activePending),
        String(c.resolved),
        String(c.rejected),
        String(c.overdue),
        `${c.resolutionRate}%`,
      ]),
    });
    cursorY = ((doc as any).lastAutoTable?.finalY || cursorY + 20) + 8;
  }

  // Monthly Trend
  if (report.monthlyTrend.length > 0) {
    if (cursorY > pageHeight - 40) {
      doc.addPage();
      cursorY = 14;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text('Monthly Grievance Trend', marginX, cursorY);

    autoTable(doc, {
      startY: cursorY + 2,
      margin: { left: marginX, right: marginX, bottom: 14 },
      theme: 'striped',
      styles: { fontSize: 7.8, cellPadding: 2 },
      headStyles: { fillColor: [51, 65, 85], textColor: 255, fontStyle: 'bold' },
      columnStyles: {
        1: { halign: 'right', fontStyle: 'bold' },
        2: { halign: 'right' },
        3: { halign: 'right' },
        4: { halign: 'right' },
      },
      head: [['Month', 'Total', 'Resolved', 'Active Pending', 'Rejected']],
      body: report.monthlyTrend.map((m) => [
        m.month,
        String(m.total),
        String(m.resolved),
        String(m.activePending),
        String(m.rejected),
      ]),
    });
  }

  // Page numbers & footer on every page
  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.line(marginX, pageHeight - 10, pageWidth - marginX, pageHeight - 10);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `${report.company.name} — Grievance Executive Report (Company Admin)`,
      marginX,
      pageHeight - 5.5
    );
    doc.text(`Page ${i} of ${totalPages}`, pageWidth - marginX, pageHeight - 5.5, {
      align: 'right',
    });
  }

  const dateSlug = new Date().toISOString().split('T')[0];
  doc.save(`grievance-report-${dateSlug}.pdf`);
}
