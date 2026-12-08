import mongoose from 'mongoose';
import Department, { IDepartment } from '../models/Department';
import Role, { IRole } from '../models/Role';
import User, { IUser } from '../models/User';

export const ADMIN_ROLE_NAME_REGEX = /admin|head|manager|supervisor|administrator|coordinator/i;

export const ADMIN_ROLE_STRINGS = [
  'DEPARTMENT_ADMIN',
  'SUB_DEPARTMENT_ADMIN',
  'DEPARTMENT ADMIN',
  'SUB DEPARTMENT ADMIN',
  'DEPARTMENT ADMINISTRATOR',
  'SUB DEPARTMENT ADMINISTRATOR',
  'Department Administrator',
  'Sub Department Administrator',
  'ADMINISTRATOR',
  'Administrator',
  'Company Administrator',
  'COMPANY ADMINISTRATOR',
  'Company Admin',
  'COMPANY ADMIN',
  'MANAGER',
  'Manager',
];

const DEPT_MGMT_ACTIONS = new Set(['update', 'all', 'manage', 'assign', '*']);

const CLEAR_DEPARTMENT_CONTACT_UPDATE = {
  $set: { contactUserId: null },
  $unset: { contactPerson: 1, contactEmail: 1, contactPhone: 1 },
};

/**
 * Normalize an array of ObjectIds / populated objects / strings into deduplicated string IDs.
 */
export function normalizeIdList(
  ids?: Array<string | mongoose.Types.ObjectId | { _id?: any } | null | undefined>
): string[] {
  if (!Array.isArray(ids)) return [];
  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of ids) {
    if (!item) continue;
    const raw = typeof item === 'object' && '_id' in item && item._id ? item._id : item;
    const str = String(raw).trim();
    if (!str || str === 'null' || str === 'undefined' || seen.has(str)) continue;
    seen.add(str);
    result.push(str);
  }

  return result;
}

/**
 * Extract all normalized department IDs mapped to a user (supporting both departmentIds and virtual departmentId).
 */
export function getUserDepartmentIds(user: any): string[] {
  if (!user) return [];
  const list: any[] = [];
  if (Array.isArray(user.departmentIds)) {
    list.push(...user.departmentIds);
  }
  if (user.departmentId) {
    list.push(user.departmentId);
  }
  return normalizeIdList(list);
}

/**
 * Return true if the user is mapped to the given department ID.
 */
export function userHasDepartment(
  user: any,
  departmentId: string | mongoose.Types.ObjectId
): boolean {
  const target = departmentId.toString();
  return getUserDepartmentIds(user).includes(target);
}

export interface ManagementRoleShape {
  level?: number;
  name?: string;
  key?: string;
  permissions?: Array<{ module?: string; actions?: string[] }>;
}

/**
 * Determine whether a Role document grants department management/head status.
 */
export function isManagementRoleDoc(roleDoc?: ManagementRoleShape | null): boolean {
  if (!roleDoc) return false;
  if (typeof roleDoc.level === 'number' && roleDoc.level <= 3) return true;
  if (roleDoc.name && ADMIN_ROLE_NAME_REGEX.test(roleDoc.name)) return true;
  if (roleDoc.key && ADMIN_ROLE_NAME_REGEX.test(roleDoc.key)) return true;

  if (Array.isArray(roleDoc.permissions)) {
    return roleDoc.permissions.some((p) => {
      const mod = (p?.module || '').toUpperCase();
      if (mod !== 'DEPARTMENTS' && mod !== '*') return false;
      return (
        Array.isArray(p.actions) &&
        p.actions.some((a) => DEPT_MGMT_ACTIONS.has(String(a).toLowerCase()))
      );
    });
  }

  return false;
}

/**
 * Determine whether a User record represents a management/head role.
 */
export async function isManagementUser(user: any): Promise<boolean> {
  if (!user) return false;
  if (user.isSuperAdmin) return true;
  if (typeof user.level === 'number' && user.level <= 3) return true;

  if (
    user.role &&
    (ADMIN_ROLE_STRINGS.includes(String(user.role)) ||
      ADMIN_ROLE_NAME_REGEX.test(String(user.role)))
  ) {
    return true;
  }

  if (
    Array.isArray(user.designations) &&
    user.designations.some((d: unknown) => ADMIN_ROLE_NAME_REGEX.test(String(d)))
  ) {
    return true;
  }

  if (user.designation && ADMIN_ROLE_NAME_REGEX.test(String(user.designation))) {
    return true;
  }

  if (user.customRoleId) {
    if (
      typeof user.customRoleId === 'object' &&
      ('permissions' in user.customRoleId ||
        'level' in user.customRoleId ||
        'name' in user.customRoleId)
    ) {
      if (isManagementRoleDoc(user.customRoleId)) return true;
    }

    const roleId =
      typeof user.customRoleId === 'object' && user.customRoleId._id
        ? user.customRoleId._id
        : user.customRoleId;
    const roleDoc = await Role.findById(roleId)
      .select('name key level permissions')
      .lean();
    if (isManagementRoleDoc(roleDoc)) return true;
  }

  return false;
}

/**
 * Load all management/admin roles applicable to a company (plus system/global roles).
 */
export async function getAdminRolesForCompany(
  companyId?: string | mongoose.Types.ObjectId | null
) {
  const companyFilter = companyId
    ? [{ companyId }, { companyId: null }, { isSystem: true }]
    : [{ companyId: null }, { isSystem: true }];

  const adminRoles = await Role.find({
    $and: [
      { $or: companyFilter },
      {
        $or: [
          {
            'permissions.module': { $in: ['DEPARTMENTS', '*'] },
            'permissions.actions': { $in: ['update', 'all', 'manage', 'assign', '*'] },
          },
          { level: { $lte: 3 } },
          { name: { $regex: ADMIN_ROLE_NAME_REGEX } },
          { key: { $regex: ADMIN_ROLE_NAME_REGEX } },
        ],
      },
    ],
  })
    .select('_id name level')
    .lean();

  const adminRoleIds = adminRoles.map((r) => r._id.toString());
  const adminRoleIdSet = new Set(adminRoleIds);
  const adminRoleNames = adminRoles.map((r) => r.name);
  const adminRoleStrings = [...new Set([...adminRoleNames, ...ADMIN_ROLE_STRINGS])];
  const roleLevelMap = new Map<string, number>();
  for (const r of adminRoles) {
    if (typeof r.level === 'number') {
      roleLevelMap.set(r._id.toString(), r.level);
    }
  }

  return {
    adminRoles,
    adminRoleIds,
    adminRoleIdSet,
    adminRoleStrings,
    roleLevelMap,
  };
}

/**
 * Synchronous check for whether a candidate user matches preloaded management roles or designation.
 */
export function isCandidateAdminUser(
  user: any,
  adminRoleIdSet: Set<string>,
  adminRoleStrings: string[]
): boolean {
  if (!user) return false;
  if (user.isSuperAdmin) return true;
  if (typeof user.level === 'number' && user.level <= 3) return true;

  if (user.customRoleId) {
    const roleId =
      typeof user.customRoleId === 'object' && user.customRoleId._id
        ? user.customRoleId._id.toString()
        : user.customRoleId.toString();
    if (adminRoleIdSet.has(roleId)) return true;
  }

  if (
    user.role &&
    (adminRoleStrings.includes(String(user.role)) ||
      ADMIN_ROLE_NAME_REGEX.test(String(user.role)))
  ) {
    return true;
  }

  if (
    Array.isArray(user.designations) &&
    user.designations.some((d: unknown) => ADMIN_ROLE_NAME_REGEX.test(String(d)))
  ) {
    return true;
  }

  return false;
}

function getCandidatePriorityLevel(
  user: any,
  roleLevelMap?: Map<string, number>
): number {
  if (typeof user?.level === 'number') return user.level;
  if (user?.customRoleId && roleLevelMap) {
    const roleId =
      typeof user.customRoleId === 'object' && user.customRoleId._id
        ? user.customRoleId._id.toString()
        : user.customRoleId.toString();
    const mapped = roleLevelMap.get(roleId);
    if (typeof mapped === 'number') return mapped;
  }
  return 4;
}

/**
 * Resolve department head/contact info in priority order:
 * (a) populated contactUserId if active AND mapped to that department
 * (b) active admin from filteredAdmins mapped to that department
 * (c) clear stale stored strings if neither exists
 */
export function applyResolvedHeadToDepartmentObj(
  deptObj: any,
  deptDoc: any,
  filteredAdmins: any[],
  roleLevelMap?: Map<string, number>
): any {
  const deptIdStr = deptDoc._id.toString();
  const contactUser: any = deptDoc.contactUserId;

  const isPopulatedActiveMappedContact =
    contactUser &&
    typeof contactUser === 'object' &&
    '_id' in contactUser &&
    contactUser.isActive === true &&
    userHasDepartment(contactUser, deptIdStr);

  if (isPopulatedActiveMappedContact) {
    const fullName = `${contactUser.firstName || ''} ${contactUser.lastName || ''}`.trim();
    deptObj.head = fullName;
    deptObj.headName = fullName;
    deptObj.headEmail = contactUser.email;
    deptObj.headPhone = contactUser.phone;
    deptObj.contactPerson = fullName;
    deptObj.contactEmail = contactUser.email;
    deptObj.contactPhone = contactUser.phone;
    return deptObj;
  }

  const mappedAdmins = filteredAdmins.filter((a) => userHasDepartment(a, deptIdStr));
  if (mappedAdmins.length > 1 && roleLevelMap) {
    mappedAdmins.sort(
      (a, b) =>
        getCandidatePriorityLevel(a, roleLevelMap) -
        getCandidatePriorityLevel(b, roleLevelMap)
    );
  }
  const admin = mappedAdmins[0];

  if (admin) {
    const fullName = `${admin.firstName || ''} ${admin.lastName || ''}`.trim();
    deptObj.head = fullName;
    deptObj.headName = fullName;
    deptObj.headEmail = admin.email;
    deptObj.headPhone = admin.phone;
    deptObj.contactPerson = fullName;
    deptObj.contactEmail = admin.email;
    deptObj.contactPhone = admin.phone;
    if (deptObj.contactUserId) {
      deptObj.contactUserId = null;
    }
    return deptObj;
  }

  deptObj.contactUserId = null;
  deptObj.head = undefined;
  deptObj.headName = undefined;
  deptObj.headEmail = undefined;
  deptObj.headPhone = undefined;
  deptObj.contactPerson = undefined;
  deptObj.contactEmail = undefined;
  deptObj.contactPhone = undefined;
  return deptObj;
}

/**
 * Build a MongoDB $set/$unset update payload for Department contact fields from a User record.
 */
function buildDepartmentContactUpdateFromUser(user: any) {
  const fullName = `${user.firstName || ''} ${user.lastName || ''}`.trim();
  const normalizedEmail = user.email ? String(user.email).toLowerCase().trim() : '';
  const phone = user.phone ? String(user.phone).trim() : '';

  const $set: Record<string, any> = {
    contactUserId: user._id,
  };
  const $unset: Record<string, 1> = {};

  if (fullName) {
    $set.contactPerson = fullName;
  } else {
    $unset.contactPerson = 1;
  }

  if (normalizedEmail) {
    $set.contactEmail = normalizedEmail;
  } else {
    $unset.contactEmail = 1;
  }

  if (phone) {
    $set.contactPhone = phone;
  } else {
    $unset.contactPhone = 1;
  }

  return Object.keys($unset).length > 0 ? { $set, $unset } : { $set };
}

/**
 * Find an active management/head user currently mapped to the given department.
 */
export async function findActiveDepartmentHead(
  departmentId: string | mongoose.Types.ObjectId,
  companyId?: string | mongoose.Types.ObjectId | null,
  excludeUserId?: string | mongoose.Types.ObjectId | null
): Promise<IUser | null> {
  const deptObjId = new mongoose.Types.ObjectId(departmentId.toString());
  const query: any = {
    isActive: true,
    $or: [{ departmentIds: deptObjId }, { departmentId: deptObjId }],
  };
  if (companyId) {
    query.companyId = companyId;
  }
  if (excludeUserId) {
    query._id = { $ne: excludeUserId };
  }

  const [candidates, { adminRoleIdSet, adminRoleStrings, roleLevelMap }] = await Promise.all([
    User.find(query)
      .select('firstName lastName email phone departmentId departmentIds customRoleId role level designations isSuperAdmin createdAt')
      .sort({ createdAt: 1 })
      .lean(),
    getAdminRolesForCompany(companyId),
  ]);

  const matchingAdmins = candidates.filter((c) =>
    isCandidateAdminUser(c, adminRoleIdSet, adminRoleStrings)
  );

  if (matchingAdmins.length === 0) return null;

  matchingAdmins.sort(
    (a, b) =>
      getCandidatePriorityLevel(a, roleLevelMap) -
      getCandidatePriorityLevel(b, roleLevelMap)
  );

  return matchingAdmins[0] as unknown as IUser;
}

async function isDepartmentContactStale(dept: any, deptIdStr: string): Promise<boolean> {
  if (!dept.contactUserId) return true;
  const currentContact = await User.findById(dept.contactUserId)
    .select('isActive departmentIds departmentId')
    .lean();
  if (!currentContact || !currentContact.isActive) return true;
  return !userHasDepartment(currentContact, deptIdStr);
}

async function didUserMatchDepartmentContact(
  dept: any,
  deptIdStr: string,
  user: any
): Promise<boolean> {
  const userIdStr = user._id.toString();
  if (dept.contactUserId && dept.contactUserId.toString() === userIdStr) {
    return true;
  }

  const stale = await isDepartmentContactStale(dept, deptIdStr);
  if (!stale) return false;

  const userEmail = (user.email || '').trim().toLowerCase();
  const userFullName = `${user.firstName || ''} ${user.lastName || ''}`
    .trim()
    .toLowerCase();

  const deptEmail = (dept.contactEmail || '').trim().toLowerCase();
  const deptPerson = (dept.contactPerson || '').trim().toLowerCase();

  return (
    (Boolean(userEmail) && deptEmail === userEmail) ||
    (Boolean(userFullName) && deptPerson === userFullName)
  );
}

async function clearOrPromoteDepartmentHead(
  dept: any,
  deptIdStr: string,
  excludeUserId: mongoose.Types.ObjectId | string
): Promise<void> {
  const replacement = await findActiveDepartmentHead(
    deptIdStr,
    dept.companyId,
    excludeUserId
  );

  if (replacement) {
    await Department.findByIdAndUpdate(
      deptIdStr,
      buildDepartmentContactUpdateFromUser(replacement)
    );
  } else {
    await Department.findByIdAndUpdate(deptIdStr, CLEAR_DEPARTMENT_CONTACT_UPDATE);
  }
}

export interface SyncDepartmentsOnUserChangeParams {
  user: any;
  previousDeptIds: Array<string | mongoose.Types.ObjectId>;
  nextDeptIds: Array<string | mongoose.Types.ObjectId>;
}

/**
 * Keep Department lead/contact fields synchronized whenever a User's departmentIds,
 * active status, role, or contact details change.
 */
export async function syncDepartmentsOnUserChange({
  user,
  previousDeptIds,
  nextDeptIds,
}: SyncDepartmentsOnUserChangeParams): Promise<void> {
  if (!user || !user._id) return;

  const prevList = normalizeIdList(previousDeptIds);
  const nextList = normalizeIdList(nextDeptIds);
  const nextSet = new Set(nextList);
  const removedDeptIds = prevList.filter((id) => !nextSet.has(id));

  // 1. Handle departments removed from this user
  for (const deptId of removedDeptIds) {
    const dept = await Department.findById(deptId)
      .select('_id companyId contactUserId contactPerson contactEmail contactPhone')
      .lean();
    if (!dept) continue;

    if (await didUserMatchDepartmentContact(dept, deptId, user)) {
      await clearOrPromoteDepartmentHead(dept, deptId, user._id);
    }
  }

  // 2. Handle all departments currently mapped to this user
  const isActive = user.isActive === true;
  const isMgmt = isActive ? await isManagementUser(user) : false;

  for (const deptId of nextList) {
    const dept = await Department.findById(deptId)
      .select('_id companyId contactUserId contactPerson contactEmail contactPhone')
      .lean();
    if (!dept) continue;

    if (isActive && isMgmt) {
      const userIdStr = user._id.toString();
      const shouldSync =
        !dept.contactUserId ||
        dept.contactUserId.toString() === userIdStr ||
        (await isDepartmentContactStale(dept, deptId));

      if (shouldSync) {
        await Department.findByIdAndUpdate(
          deptId,
          buildDepartmentContactUpdateFromUser(user)
        );
      }
    } else {
      // Inactive user or non-management role: remove them as department head if currently set
      if (await didUserMatchDepartmentContact(dept, deptId, user)) {
        await clearOrPromoteDepartmentHead(dept, deptId, user._id);
      }
    }
  }
}

export interface SyncUserOnDepartmentLeadChangeParams {
  departmentId: string | mongoose.Types.ObjectId;
  previousContactUserId?: string | mongoose.Types.ObjectId | null;
  nextContactUserId?: string | mongoose.Types.ObjectId | null;
}

/**
 * Synchronize Department contact fields from the selected contactUserId User record
 * and ensure departmentId is present in that User's departmentIds.
 * When nextContactUserId is explicitly null or "", clears Department contact fields.
 */
export async function syncUserOnDepartmentLeadChange({
  departmentId,
  nextContactUserId,
}: SyncUserOnDepartmentLeadChangeParams): Promise<IDepartment | null> {
  const deptIdStr = departmentId.toString();

  if (nextContactUserId === undefined) {
    return Department.findById(deptIdStr);
  }

  if (nextContactUserId === null || String(nextContactUserId).trim() === '') {
    return Department.findByIdAndUpdate(deptIdStr, CLEAR_DEPARTMENT_CONTACT_UPDATE, {
      new: true,
    });
  }

  const userDoc = await User.findById(nextContactUserId);
  if (!userDoc) {
    return Department.findByIdAndUpdate(deptIdStr, CLEAR_DEPARTMENT_CONTACT_UPDATE, {
      new: true,
    });
  }

  const existingIds = (userDoc.departmentIds || []).map((id) => id.toString());
  if (!existingIds.includes(deptIdStr)) {
    userDoc.departmentIds = [
      ...(userDoc.departmentIds || []),
      new mongoose.Types.ObjectId(deptIdStr),
    ];
    await userDoc.save();
  }

  return Department.findByIdAndUpdate(
    deptIdStr,
    buildDepartmentContactUpdateFromUser(userDoc),
    { new: true }
  );
}
