// Permission checking utility for frontend
// This mirrors the backend Permission enum and ROLE_PERMISSIONS mapping

export enum Permission {
  // Company Management
  CREATE_COMPANY = 'CREATE_COMPANY',
  READ_COMPANY = 'READ_COMPANY',
  UPDATE_COMPANY = 'UPDATE_COMPANY',
  DELETE_COMPANY = 'DELETE_COMPANY',
  
  // Department Management
  CREATE_DEPARTMENT = 'CREATE_DEPARTMENT',
  READ_DEPARTMENT = 'READ_DEPARTMENT',
  UPDATE_DEPARTMENT = 'UPDATE_DEPARTMENT',
  DELETE_DEPARTMENT = 'DELETE_DEPARTMENT',
  
  // User Management
  CREATE_USER = 'CREATE_USER',
  READ_USER = 'READ_USER',
  UPDATE_USER = 'UPDATE_USER',
  DELETE_USER = 'DELETE_USER',
  
  // Grievance Management
  CREATE_GRIEVANCE = 'CREATE_GRIEVANCE',
  READ_GRIEVANCE = 'READ_GRIEVANCE',
  UPDATE_GRIEVANCE = 'UPDATE_GRIEVANCE',
  DELETE_GRIEVANCE = 'DELETE_GRIEVANCE',
  ASSIGN_GRIEVANCE = 'ASSIGN_GRIEVANCE',
  STATUS_CHANGE_GRIEVANCE = 'STATUS_CHANGE_GRIEVANCE',
  
  // Appointment Management
  CREATE_APPOINTMENT = 'CREATE_APPOINTMENT',
  READ_APPOINTMENT = 'READ_APPOINTMENT',
  UPDATE_APPOINTMENT = 'UPDATE_APPOINTMENT',
  DELETE_APPOINTMENT = 'DELETE_APPOINTMENT',
  STATUS_CHANGE_APPOINTMENT = 'STATUS_CHANGE_APPOINTMENT',
  
  // Analytics
  VIEW_ANALYTICS = 'VIEW_ANALYTICS',
  EXPORT_DATA = 'EXPORT_DATA',
  
  // Import/Export
  IMPORT_DATA = 'IMPORT_DATA',
  EXPORT_ALL_DATA = 'EXPORT_ALL_DATA',
  
  // Audit Logs
  VIEW_AUDIT_LOGS = 'VIEW_AUDIT_LOGS',
  
  // Chatbot Configuration
  CONFIGURE_CHATBOT = 'CONFIGURE_CHATBOT',
  
  // System Settings
  MANAGE_SETTINGS = 'MANAGE_SETTINGS',
  
  // Recovery
  RECOVER_DELETED = 'RECOVER_DELETED',
  
  // New Permissions
  REVERT_GRIEVANCE = 'REVERT_GRIEVANCE'
}

export const UserRole = {
  SUPER_ADMIN: 'SUPER_ADMIN'
};

export type UserRoleType = typeof UserRole[keyof typeof UserRole] | string;

export enum Module {
  // Core Service Modules
  GRIEVANCE = 'GRIEVANCE',                                    // Government grievance management (consolidated)
  APPOINTMENT = 'APPOINTMENT',                                // CEO/Official appointment booking (consolidated)
  DOCUMENT_UPLOAD = 'DOCUMENT_UPLOAD',                        // Document upload support
  GEO_LOCATION = 'GEO_LOCATION',                             // Geolocation tracking
  
  // Notification & Communication Modules
  AUTO_NOTIFICATION = 'AUTO_NOTIFICATION',                    // Auto-notify department heads on creation
  EMAIL_NOTIFICATION = 'EMAIL_NOTIFICATION',                  // Email notifications for status/assignment updates
  VOICE_CALL = 'VOICE_CALL',                                  // Outbound AI Voice Calls & IVR per company
  
  // Advanced Features
  REPORT_DOWNLOAD = 'REPORT_DOWNLOAD',                        // Download reports from external PHP APIs
  CUSTOMER_SUPPORT = 'CUSTOMER_SUPPORT',                      // Customer support module
  ASSIGNMENT_WHATSAPP = 'ASSIGNMENT_WHATSAPP',               // WhatsApp-based assignment management
  STATUS_UPDATE_WHATSAPP = 'STATUS_UPDATE_WHATSAPP',         // Status update with remarks & documents via WhatsApp
  COMPANY_INFO = 'COMPANY_INFO',                             // Company information and FAQs
  
  // Utility Modules
  STATUS_TRACKING = 'STATUS_TRACKING',                        // Status tracking by reference number
  LEAD_CAPTURE = 'LEAD_CAPTURE',                             // Lead capture for enterprises
  HIERARCHICAL_DEPARTMENTS = 'HIERARCHICAL_DEPARTMENTS',
  
  // Platform Modules
  ANALYTICS = 'ANALYTICS',
  DASHBOARD = 'DASHBOARD',
  USER_MANAGEMENT = 'USER_MANAGEMENT',
  DEPARTMENTS = 'DEPARTMENTS',
  SETTINGS = 'SETTINGS',
  
  // Note: MULTI_LANGUAGE is always enabled by default and not a selectable module
}

// Role permissions mapping - must match backend
export const ROLE_PERMISSIONS: Record<string, Permission[]> = {
  [UserRole.SUPER_ADMIN]: Object.values(Permission)
};

// Mapping of legacy Permission identifiers to new Module/Action structure.
// This allows the frontend to check permissions against both old static roles
// and new dynamic roles defined in the database.
export const LEGACY_TO_DYNAMIC: Record<string, { module: string; action: string }> = {
  'READ_GRIEVANCE': { module: 'GRIEVANCE', action: 'view' },
  'CREATE_GRIEVANCE': { module: 'GRIEVANCE', action: 'create' },
  'UPDATE_GRIEVANCE': { module: 'GRIEVANCE', action: 'update' },
  'DELETE_GRIEVANCE': { module: 'GRIEVANCE', action: 'delete' },
  'ASSIGN_GRIEVANCE': { module: 'GRIEVANCE', action: 'assign' },
  'STATUS_CHANGE_GRIEVANCE': { module: 'GRIEVANCE', action: 'status_change' },
  'REVERT_GRIEVANCE': { module: 'GRIEVANCE', action: 'revert' },
  
  'READ_APPOINTMENT': { module: 'APPOINTMENT', action: 'view' },
  'CREATE_APPOINTMENT': { module: 'APPOINTMENT', action: 'create' },
  'UPDATE_APPOINTMENT': { module: 'APPOINTMENT', action: 'update' },
  'DELETE_APPOINTMENT': { module: 'APPOINTMENT', action: 'delete' },
  'STATUS_CHANGE_APPOINTMENT': { module: 'APPOINTMENT', action: 'status_change' },
  
  'CREATE_USER': { module: 'USER_MANAGEMENT', action: 'create' },
  'READ_USER': { module: 'USER_MANAGEMENT', action: 'view' },
  'UPDATE_USER': { module: 'USER_MANAGEMENT', action: 'update' },
  'DELETE_USER': { module: 'USER_MANAGEMENT', action: 'delete' },
  
  'CREATE_DEPARTMENT': { module: 'DEPARTMENTS', action: 'create' },
  'READ_DEPARTMENT': { module: 'DEPARTMENTS', action: 'view' },
  'UPDATE_DEPARTMENT': { module: 'DEPARTMENTS', action: 'update' },
  'DELETE_DEPARTMENT': { module: 'DEPARTMENTS', action: 'delete' },
  
  'VIEW_ANALYTICS': { module: 'ANALYTICS', action: 'view' },
  'EXPORT_DATA': { module: 'ANALYTICS', action: 'export' },
  
  'CONFIGURE_CHATBOT': { module: 'FLOW_BUILDER', action: 'view' },
  'MANAGE_SETTINGS': { module: 'SETTINGS', action: 'update' },
  'VIEW_AUDIT_LOGS': { module: 'SETTINGS', action: 'view_audit' },
  'EXPORT_ALL_DATA': { module: 'ANALYTICS', action: 'export' },
  'IMPORT_DATA': { module: 'SETTINGS', action: 'update' }
};

/**
 * Check if user has a specific permission
 */
export function hasPermission(user: any, permission: Permission): boolean {
  if (!user) return false;
  if (user.isSuperAdmin) {
    return true;
  }

  // 1. Check Dynamic Permissions if available
  const effectivePermissions = Array.isArray(user.filteredPermissions) ? user.filteredPermissions : user.permissions;

  if (effectivePermissions && Array.isArray(effectivePermissions)) {
    const mapped = LEGACY_TO_DYNAMIC[permission];
    if (mapped) {
      const modPerm = effectivePermissions.find((p: any) => p.module === '*' || p.module === mapped.module);
      if (modPerm) {
        return modPerm.actions.includes('*') ||
               modPerm.actions.includes(mapped.action) || 
               modPerm.actions.includes('manage') || 
               modPerm.actions.includes('all');
      }
      // If module is present but action isn't, deny dynamic check
      return false;
    }
  }
  
  return false;
}

export function hasDynamicPermission(
  user: any,
  module: string,
  actions: string | string[],
): boolean {
  if (!user) return false;
  if (user.isSuperAdmin) {
    return true;
  }

  const requestedActions = Array.isArray(actions) ? actions : [actions];
  const effectivePermissions = Array.isArray(user.filteredPermissions)
    ? user.filteredPermissions
    : user.permissions;

  if (!Array.isArray(effectivePermissions)) {
    return false;
  }

  return effectivePermissions.some((permission: any) => {
    if (permission?.module !== "*" && permission?.module !== module) {
      return false;
    }

    const availableActions = Array.isArray(permission?.actions)
      ? permission.actions
      : [];

    return (
      availableActions.includes("*") ||
      availableActions.includes("manage") ||
      availableActions.includes("all") ||
      requestedActions.some((action) => availableActions.includes(action))
    );
  });
}

export function canChangeGrievanceStatus(user: any): boolean {
  return (
    hasPermission(user, Permission.UPDATE_GRIEVANCE) ||
    hasPermission(user, Permission.STATUS_CHANGE_GRIEVANCE) ||
    hasDynamicPermission(user, "GRIEVANCE", ["update", "status_change"])
  );
}

/**
 * Check if user has any of the specified permissions
 */
export function hasAnyPermission(user: any, permissions: Permission[]): boolean {
  if (!user) return false;
  return permissions.some(permission => hasPermission(user, permission));
}

/**
 * Check if user has all of the specified permissions
 */
export function hasAllPermissions(user: any, permissions: Permission[]): boolean {
  if (!user) return false;
  return permissions.every(permission => hasPermission(user, permission));
}

export function isSuperAdmin(user?: { isSuperAdmin?: boolean; level?: number } | null): boolean {
  if (!user) return false;
  return Boolean(user.isSuperAdmin) || user.level === 0;
}

/**
 * Check if user is CompanyAdmin or higher
 */
export function isCompanyAdminOrHigher(user?: { isSuperAdmin?: boolean; level?: number } | null): boolean {
  return Boolean(user?.isSuperAdmin) || (user?.level ?? Number.MAX_SAFE_INTEGER) <= 1;
}

/**
 * Check if user is DepartmentAdmin or higher
 */
export function isDepartmentAdminOrHigher(user?: { isSuperAdmin?: boolean; level?: number } | null): boolean {
  return Boolean(user?.isSuperAdmin) || (user?.level ?? Number.MAX_SAFE_INTEGER) <= 2;
}

/**
 * Check if user is SubDepartmentAdmin or higher
 */
export function isSubDepartmentAdminOrHigher(user?: { isSuperAdmin?: boolean; level?: number } | null): boolean {
  return Boolean(user?.isSuperAdmin) || (user?.level ?? Number.MAX_SAFE_INTEGER) <= 3;
}
