import express, { Request, Response } from 'express';
import * as XLSX from 'xlsx';
import { authenticate } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { requireDatabaseConnection } from '../middleware/dbConnection';
import { logUserAction } from '../utils/auditLogger';
import { AuditAction, Permission, UserRole } from '../config/constants';
import { resolveUserHierarchyLevel } from '../utils/accessControl';
import { generateCompanyGrievanceReport } from '../services/grievanceReport.service';
import Company from '../models/Company';
import Department from '../models/Department';
import User from '../models/User';
import Grievance from '../models/Grievance';
import Appointment from '../models/Appointment';

const router = express.Router();

// All routes require database connection and authentication
router.use(requireDatabaseConnection);
router.use(authenticate);

// @route   GET /api/export/companies
// @desc    Export companies to Excel (SuperAdmin only)
// @access  Private/SuperAdmin
router.get('/companies', requirePermission(Permission.EXPORT_ALL_DATA), async (req: Request, res: Response): Promise<void> => {
  try {
    const currentUser = req.user!;

    if (!currentUser.isSuperAdmin) {
      res.status(403).json({
        success: false,
        message: 'Only SuperAdmin can export companies'
      });
    }

    const companies = await Company.find({}).select('-whatsappConfig');

    const data = companies.map(company => ({
      companyId: company.companyId,
      name: company.name,
      companyType: company.companyType,
      contactEmail: company.contactEmail,
      contactPhone: company.contactPhone,
      address: company.address,
      enabledModules: company.enabledModules.join(','),
      primaryColor: company.theme.primaryColor,
      secondaryColor: company.theme.secondaryColor,
      isActive: company.isActive,
      isSuspended: company.isSuspended,
      createdAt: company.createdAt
    }));

    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.json_to_sheet(data);
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Companies');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

    await logUserAction(req, AuditAction.EXPORT, 'Company', 'bulk', { count: companies.length });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=companies-export.xlsx');
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Failed to export companies',
      error: error.message
    });
  }
});

// @route   GET /api/export/departments
// @desc    Export departments to Excel
// @access  Private
router.get('/departments', requirePermission(Permission.EXPORT_DATA), async (req: Request, res: Response) => {
  try {
    const currentUser = req.user!;
    const { companyId } = req.query;

    const query: any = {};

    if (currentUser.isSuperAdmin) {
      if (companyId) query.companyId = companyId;
    } else {
      query.companyId = currentUser.companyId;
    }

    const departments = await Department.find(query).populate('companyId', 'name companyId');

    const data = departments.map(dept => ({
      departmentId: dept.departmentId,
      companyId: (dept.companyId as any)?._id,
      companyName: (dept.companyId as any)?.name,
      name: dept.name,
      description: dept.description,
      contactPerson: dept.contactPerson,
      contactEmail: dept.contactEmail,
      contactPhone: dept.contactPhone,
      isActive: dept.isActive,
      createdAt: dept.createdAt
    }));

    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.json_to_sheet(data);
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Departments');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

    await logUserAction(req, AuditAction.EXPORT, 'Department', 'bulk', { count: departments.length });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=departments-export.xlsx');
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Failed to export departments',
      error: error.message
    });
  }
});

// @route   GET /api/export/users
// @desc    Export users to Excel
// @access  Private
router.get('/users', requirePermission(Permission.EXPORT_DATA), async (req: Request, res: Response): Promise<void> => {
  try {
    const currentUser = req.user!;
    const { companyId, departmentId } = req.query;

    const query: any = {};

    if (currentUser.isSuperAdmin) {
      if (companyId) query.companyId = companyId;
      if (departmentId) query.departmentId = departmentId;
    } else {
      query.companyId = currentUser.companyId;
      if (currentUser.departmentId) {
        query.departmentId = currentUser.departmentId;
      } else if (departmentId) {
        query.departmentId = departmentId;
      }
    }

    const users = await User.find(query)
      .populate('companyId', 'name companyId')
      .populate('departmentId', 'name departmentId')
      .select('-password');

    const data = users.map(user => ({
      userId: user.userId,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      phone: user.phone,
      role: user.isSuperAdmin ? UserRole.SUPER_ADMIN : 'CUSTOM',
      companyId: (user.companyId as any)?._id,
      companyName: (user.companyId as any)?.name,
      departmentId: (user.departmentId as any)?._id,
      departmentName: (user.departmentId as any)?.name,
      isActive: user.isActive,
      createdAt: user.createdAt
    }));

    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.json_to_sheet(data);
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Users');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

    await logUserAction(req, AuditAction.EXPORT, 'User', 'bulk', { count: users.length });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=users-export.xlsx');
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Failed to export users',
      error: error.message
    });
  }
});

// @route   GET /api/export/grievances
// @desc    Export grievances to Excel
// @access  Private
router.get('/grievances', requirePermission(Permission.EXPORT_DATA), async (req: Request, res: Response) => {
  try {
    const currentUser = req.user!;
    const { companyId, departmentId, status } = req.query;

    const query: any = {};

    if (currentUser.isSuperAdmin) {
      if (companyId) query.companyId = companyId;
      if (departmentId) query.departmentId = departmentId;
    } else {
      query.companyId = currentUser.companyId;
      if (currentUser.departmentId) {
        // Dynamic check: Users without assignment permission (like basic Operators) only export their own items
        const canAssign = req.checkPermission(Permission.ASSIGN_GRIEVANCE);
        if (!canAssign) {
          query.assignedTo = currentUser._id;
        } else {
          query.departmentId = currentUser.departmentId;
        }
      } else if (departmentId) {
        query.departmentId = departmentId;
      }
    }

    if (status) query.status = status;

    const grievances = await Grievance.find(query)
      .populate('companyId', 'name companyId')
      .populate('departmentId', 'name departmentId')
      .populate('assignedTo', 'firstName lastName email');

    const data = grievances.map(g => ({
      grievanceId: g.grievanceId,
      companyName: (g.companyId as any)?.name,
      departmentName: (g.departmentId as any)?.name,
      citizenName: g.citizenName,
      citizenPhone: g.citizenPhone,
      citizenWhatsApp: g.citizenWhatsApp,
      description: g.description,
      category: g.category,
      status: g.status,
      assignedTo: g.assignedTo ? `${(g.assignedTo as any).firstName} ${(g.assignedTo as any).lastName}` : '',
      assignedAt: g.assignedAt,
      resolvedAt: g.resolvedAt,
      closedAt: g.closedAt,
      createdAt: g.createdAt
    }));

    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.json_to_sheet(data);
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Grievances');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

    await logUserAction(req, AuditAction.EXPORT, 'Grievance', 'bulk', { count: grievances.length });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=grievances-export.xlsx');
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Failed to export grievances',
      error: error.message
    });
  }
});

// @route   GET /api/export/appointments
// @desc    Export appointments to Excel
// @access  Private
router.get('/appointments', requirePermission(Permission.EXPORT_DATA), async (req: Request, res: Response) => {
  try {
    const currentUser = req.user!;
    const { companyId, departmentId, status } = req.query;

    const query: any = {};

    if (currentUser.isSuperAdmin) {
      if (companyId) query.companyId = companyId;
      if (departmentId) query.departmentId = departmentId;
    } else {
      query.companyId = currentUser.companyId;
      if (currentUser.departmentId) {
        // Dynamic check: restricted to assigned items if lacks high-level management rights
        const canManage = req.checkPermission(Permission.STATUS_CHANGE_APPOINTMENT);
        if (!canManage) {
          query.assignedTo = currentUser._id;
        } else {
          query.departmentId = currentUser.departmentId;
        }
      } else if (departmentId) {
        query.departmentId = departmentId;
      }
    }

    if (status) query.status = status;

    const appointments = await Appointment.find(query)
      .populate('companyId', 'name companyId')
      .populate('departmentId', 'name departmentId')
      .populate('assignedTo', 'firstName lastName email');

    const data = appointments.map(a => ({
      appointmentId: a.appointmentId,
      companyName: (a.companyId as any)?.name,
      departmentName: (a.departmentId as any)?.name,
      citizenName: a.citizenName,
      citizenPhone: a.citizenPhone,
      citizenEmail: a.citizenEmail,
      purpose: a.purpose,
      appointmentDate: a.appointmentDate,
      appointmentTime: a.appointmentTime,
      duration: a.duration,
      status: a.status,
      assignedTo: a.assignedTo ? `${(a.assignedTo as any).firstName} ${(a.assignedTo as any).lastName}` : '',
      location: a.location,
      notes: a.notes,
      createdAt: a.createdAt
    }));

    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.json_to_sheet(data);
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Appointments');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

    await logUserAction(req, AuditAction.EXPORT, 'Appointment', 'bulk', { count: appointments.length });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=appointments-export.xlsx');
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Failed to export appointments',
      error: error.message
    });
  }
});

// @route   GET /api/export/grievance-report
// @desc    Export comprehensive Company Admin Grievance Report to Excel
// @access  Private/CompanyAdminOnly
router.get('/grievance-report', requirePermission(Permission.VIEW_ANALYTICS), async (req: Request, res: Response) => {
  try {
    const currentUser = req.user as any;
    const userLevel = resolveUserHierarchyLevel(currentUser);

    if (!currentUser || currentUser.isSuperAdmin || userLevel !== 1 || !currentUser.companyId) {
      res.status(403).json({
        success: false,
        message: 'Access denied. Grievance reports are available to Company Admin only.'
      });
      return;
    }

    const { period, startDate, endDate, departmentId, subDepartmentId, category } = req.query as {
      period?: string;
      startDate?: string;
      endDate?: string;
      departmentId?: string;
      subDepartmentId?: string;
      category?: string;
    };

    const report = await generateCompanyGrievanceReport({
      companyId: currentUser.companyId,
      period: period || 'all',
      startDate,
      endDate,
      departmentId,
      subDepartmentId,
      category
    });

    const workbook = XLSX.utils.book_new();

    const summaryRows = [
      { Metric: 'Company', Value: report.company.name },
      { Metric: 'Generated At', Value: new Date(report.generatedAt).toLocaleString() },
      { Metric: 'Report Period', Value: report.filters.period.toUpperCase() },
      { Metric: 'Total Grievances', Value: report.summary.total },
      { Metric: 'Resolved', Value: report.summary.resolved },
      { Metric: 'Rejected', Value: report.summary.rejected },
      { Metric: 'Pending (New / Unstarted)', Value: report.summary.pending },
      { Metric: 'Assigned', Value: report.summary.assigned },
      { Metric: 'In Progress', Value: report.summary.inProgress },
      { Metric: 'In Progress + Assigned (Combined)', Value: report.summary.inProgressCombined },
      { Metric: 'Reverted', Value: report.summary.reverted },
      { Metric: 'Total Active / Pending Workload', Value: report.summary.activePendingTotal },
      { Metric: 'Overdue (SLA Breached)', Value: report.summary.overdue },
      { Metric: 'Unassigned Active Grievances', Value: report.summary.unassignedCount },
      { Metric: 'Resolution Rate (%)', Value: report.summary.resolutionRate },
      { Metric: 'Rejection Rate (%)', Value: report.summary.rejectionRate },
      { Metric: 'Pending Rate (%)', Value: report.summary.pendingRate },
      {
        Metric: 'Avg Resolution Time (Hours)',
        Value: report.summary.avgResolutionHours !== null ? report.summary.avgResolutionHours : 'N/A'
      },
      { Metric: 'Resolved Within SLA', Value: report.slaHealth.resolvedWithinSla },
      { Metric: 'Resolved After SLA', Value: report.slaHealth.resolvedAfterSla }
    ];
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(summaryRows), 'Executive Summary');

    const deptRows = report.departmentBreakdown.map((d, idx) => ({
      'Sr No': idx + 1,
      'Department': d.departmentName,
      'Code': d.departmentCode,
      'Total Grievances': d.total,
      'Resolved': d.resolved,
      'Rejected': d.rejected,
      'Pending (New)': d.pending,
      'Assigned': d.assigned,
      'In Progress': d.inProgress,
      'Reverted': d.reverted,
      'Total Active Pending': d.activePending,
      'Overdue (SLA)': d.overdue,
      'Resolution Rate (%)': d.resolutionRate,
      'Share of Total (%)': d.shareOfTotalPct,
      'Avg Resolution (Hrs)': d.avgResolutionHours !== null ? d.avgResolutionHours : 'N/A'
    }));
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(deptRows), 'Department Breakdown');

    const pendingDeptRows = report.pendingByDepartment.map((d) => ({
      'Rank': d.rank || '-',
      'Department': d.departmentName,
      'Total Active Pending': d.activePending,
      'Pending (New)': d.pending,
      'Assigned': d.assigned,
      'In Progress': d.inProgress,
      'Reverted': d.reverted,
      'Overdue (SLA)': d.overdue,
      'Share of Pending (%)': d.shareOfPendingPct
    }));
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(pendingDeptRows.length > 0 ? pendingDeptRows : [{ Message: 'No pending grievances' }]),
      'Pending by Department'
    );

    const topDeptRows = report.topDepartments.map((d) => ({
      'Rank': d.rank || '-',
      'Department': d.departmentName,
      'Total Grievances': d.total,
      'Share of Total (%)': d.shareOfTotalPct,
      'Resolved': d.resolved,
      'Rejected': d.rejected,
      'Active Pending': d.activePending,
      'Overdue (SLA)': d.overdue,
      'Resolution Rate (%)': d.resolutionRate
    }));
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(topDeptRows.length > 0 ? topDeptRows : [{ Message: 'No grievance records' }]),
      'Top Departments'
    );

    const categoryRows = report.topCategories.map((c, idx) => ({
      'Sr No': idx + 1,
      'Category': c.category,
      'Total': c.total,
      'Active Pending': c.activePending,
      'Resolved': c.resolved,
      'Rejected': c.rejected,
      'Overdue': c.overdue,
      'Resolution Rate (%)': c.resolutionRate
    }));
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(categoryRows.length > 0 ? categoryRows : [{ Message: 'No category records' }]),
      'Category Breakdown'
    );

    const trendRows = report.monthlyTrend.map((m) => ({
      'Month': m.month,
      'Total': m.total,
      'Resolved': m.resolved,
      'Rejected': m.rejected,
      'Active Pending': m.activePending
    }));
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(trendRows.length > 0 ? trendRows : [{ Message: 'No monthly trend data' }]),
      'Monthly Trend'
    );

    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

    await logUserAction(req, AuditAction.EXPORT, 'GrievanceReport', 'company-admin', {
      period: report.filters.period,
      total: report.summary.total
    });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=grievance-report-${new Date().toISOString().split('T')[0]}.xlsx`
    );
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Failed to export grievance report',
      error: error.message
    });
  }
});

export default router;
