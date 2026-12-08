"use client";

import React, { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { userAPI, User } from "@/lib/api/user";
import { departmentAPI, Department } from "@/lib/api/department";
import { roleAPI, Role } from "@/lib/api/role";
import { useAuth } from "@/contexts/AuthContext";
import { isSuperAdmin, isCompanyAdminOrHigher, isDepartmentAdminOrHigher, hasPermission, Permission } from "@/lib/permissions";
import toast from "react-hot-toast";
import { User as UserIcon, Mail, MessageSquare, X, Building, Users, Check } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { SearchableSelect } from "@/components/ui/SearchableSelect";
import { denormalizePhoneNumber } from "@/lib/utils/phoneUtils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface EditUserDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onUserUpdated: () => void;
  user: User | null;
}

const normalizeDeptIds = (ids: unknown): string[] => {
  if (!Array.isArray(ids)) return [];
  const seen = new Set<string>();
  for (const item of ids) {
    const raw = item && typeof item === "object" ? (item as any)._id : item;
    if (raw !== null && raw !== undefined && String(raw).trim() !== "") {
      seen.add(String(raw));
    }
  }
  return Array.from(seen);
};

const getUserDepartmentIds = (u: any): string[] => {
  if (!u) return [];
  const ids = new Set<string>();
  if (u.departmentId) {
    const single = typeof u.departmentId === "object" ? u.departmentId?._id : u.departmentId;
    if (single !== null && single !== undefined && String(single).trim() !== "") {
      ids.add(String(single));
    }
  }
  for (const id of normalizeDeptIds(u.departmentIds)) {
    ids.add(id);
  }
  return Array.from(ids);
};

const getParentDeptId = (dept: Department): string => {
  if (!dept.parentDepartmentId) return "";
  if (typeof dept.parentDepartmentId === "object") {
    const id = (dept.parentDepartmentId as any)?._id;
    return id !== null && id !== undefined ? String(id) : "";
  }
  return String(dept.parentDepartmentId);
};

const getParentDeptName = (dept: Department, allDepts: Department[]): string => {
  if (!dept.parentDepartmentId) return "";
  if (typeof dept.parentDepartmentId === "object" && (dept.parentDepartmentId as any)?.name) {
    return (dept.parentDepartmentId as any).name;
  }
  const pid = getParentDeptId(dept);
  if (!pid) return "";
  const parent = allDepts.find((d) => String(d._id) === pid);
  return parent?.name || "";
};

const filterDepartmentsByHierarchy = (allDepts: Department[], rootDeptIds: string[]): Department[] => {
  const allowedIds = new Set<string>(rootDeptIds.map(String));
  let added = true;
  while (added) {
    added = false;
    for (const dept of allDepts) {
      const deptId = String(dept._id);
      const pid = getParentDeptId(dept);
      if (pid && allowedIds.has(pid) && !allowedIds.has(deptId)) {
        allowedIds.add(deptId);
        added = true;
      }
    }
  }
  return allDepts.filter((dept) => allowedIds.has(String(dept._id)));
};

const EditUserDialog: React.FC<EditUserDialogProps> = ({
  isOpen,
  onClose,
  onUserUpdated,
  user,
}) => {
  const { user: currentUser } = useAuth();
  const [loading, setLoading] = useState(false);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [formData, setFormData] = useState({
    firstName: "",
    lastName: "",
    email: "",
    phone: "",
    designation: "",
    designations: [] as string[], // 🏢 Added for multiple designations
    role: "OPERATOR",
    departmentIds: [] as string[], // 🏢 Added for multiple department mapping
    notificationSettings: {
      email: true,
      whatsapp: true,
      hasOverride: false
    },
    password: ""
  });


  const [isMultiDept, setIsMultiDept] = useState(false); // 🏢 Toggle for multiple departments
  const [selectedMainDeptId, setSelectedMainDeptId] = useState<string>("");
  const [selectedSubDeptId, setSelectedSubDeptId] = useState<string>("");
  const [multiFilterMainDeptId, setMultiFilterMainDeptId] = useState<string>("");
  const [multiFilterSubDeptId, setMultiFilterSubDeptId] = useState<string>("");
  const [customRoles, setCustomRoles] = useState<Role[]>([]);

  const canAssignDepartments =
    isCompanyAdminOrHigher(currentUser) ||
    isDepartmentAdminOrHigher(currentUser) ||
    ((hasPermission(currentUser, Permission.CREATE_USER) || hasPermission(currentUser, Permission.UPDATE_USER)) &&
      (currentUser?.scope === "department" || currentUser?.scope === "company" || currentUser?.scope === "platform"));

  const fetchDepartments = useCallback(async (companyId: string) => {
    if (!companyId) return;
    try {
      const response = await departmentAPI.getAll({ companyId, listAll: true });
      let fetchedDepartments: Department[] = response.data.departments || [];
      if (
        !isCompanyAdminOrHigher(currentUser) &&
        currentUser?.scope !== "company" &&
        currentUser?.scope !== "platform"
      ) {
        const currentDeptIds = getUserDepartmentIds(currentUser);
        fetchedDepartments = currentDeptIds.length > 0
          ? filterDepartmentsByHierarchy(fetchedDepartments, currentDeptIds)
          : [];
      }
      setDepartments(fetchedDepartments);
    } catch (error: any) {
      console.error("Failed to fetch departments:", error);
    }
  }, [currentUser]);

  const fetchCustomRoles = useCallback(async (companyId: string) => {
    if (!companyId) return;
    try {
      // First try fetching ONLY company-specific roles
      let response = await roleAPI.getRoles(companyId, true);
      let roles = response.data.roles || [];

      // If no company roles exist (new company), fallback to all roles including system ones
      if (roles.length === 0) {
        response = await roleAPI.getRoles(companyId, false);
        roles = response.data.roles || [];
      }

      if (response.success) {
        // Filter out level 0 roles (Platform Superadmin) for company personnel
        const filteredRoles = roles.filter((r: any) => r.level > 0);
        setCustomRoles(filteredRoles);
      }
    } catch (error) {
      console.error("Failed to fetch custom roles:", error);
    }
  }, []);

  useEffect(() => {
    if (isOpen && user) {
      const normalizedDeptIds = normalizeDeptIds(user.departmentIds);
      const rawSingleDeptId = user.departmentId
        ? typeof user.departmentId === "object"
          ? (user.departmentId as any)._id
          : user.departmentId
        : "";
      const normalizedSingleDeptId = rawSingleDeptId ? String(rawSingleDeptId) : "";
      const initialDeptIds = normalizedDeptIds.length > 0
        ? normalizedDeptIds
        : (normalizedSingleDeptId ? [normalizedSingleDeptId] : []);

      setFormData({
        firstName: user.firstName || "",
        lastName: user.lastName || "",
        email: user.email || "",
        phone: user.phone ? denormalizePhoneNumber(user.phone) : "",
        designation: user.designation || "",
        designations: (user as any).designations || [], // 🏢 Added for multiple designations
        role: user.customRoleId
          ? `CUSTOM:${typeof user.customRoleId === "object" ? (user.customRoleId as any)._id : user.customRoleId}`
          : user.role || "OPERATOR",
        departmentIds: initialDeptIds,
        notificationSettings: {
          email: user.notificationSettings?.email ?? true,
          whatsapp: user.notificationSettings?.whatsapp ?? true,
          hasOverride: (user.notificationSettings as any)?.hasOverride ?? false
        },
        password: ""
      });


      // 🏢 Per user request: Multiple assignment button should be disabled by default
      setIsMultiDept(initialDeptIds.length > 1);
      setSelectedMainDeptId("");
      setSelectedSubDeptId("");
      setMultiFilterMainDeptId("");
      setMultiFilterSubDeptId("");

      const companyId = user?.companyId
        ? typeof user.companyId === "object"
          ? (user.companyId as any)._id
          : user.companyId
        : currentUser?.companyId
          ? typeof currentUser.companyId === "object"
            ? (currentUser.companyId as any)._id
            : currentUser.companyId
          : "";

      if (companyId) {
        fetchCustomRoles(String(companyId));
        fetchDepartments(String(companyId));
      }
    }
  }, [isOpen, user, currentUser, fetchCustomRoles, fetchDepartments]);

  useEffect(() => {
    if (isOpen && user && departments.length > 0) {
      const rawSingleDeptId = user.departmentId
        ? typeof user.departmentId === "object"
          ? (user.departmentId as any)._id
          : user.departmentId
        : "";
      const normalizedDeptIds = normalizeDeptIds(user.departmentIds);
      const effectiveDeptId = rawSingleDeptId
        ? String(rawSingleDeptId)
        : (normalizedDeptIds[0] || "");

      if (effectiveDeptId) {
        const dept = departments.find((d) => String(d._id) === effectiveDeptId);
        if (dept) {
          const parentId = getParentDeptId(dept);
          if (parentId) {
            setSelectedMainDeptId(parentId);
            setSelectedSubDeptId(effectiveDeptId);
          } else {
            setSelectedMainDeptId(effectiveDeptId);
            setSelectedSubDeptId("");
          }
        } else {
          setSelectedMainDeptId("");
          setSelectedSubDeptId("");
        }
      } else {
        setSelectedMainDeptId("");
        setSelectedSubDeptId("");
      }
    }
  }, [isOpen, user, departments]);

  const isCompanyAdmin = () => {
    const roleName = customRoles.find(r => `CUSTOM:${r._id}` === formData.role)?.name || formData.role;
    return roleName.toLowerCase().includes("company administrator") || roleName.toLowerCase().includes("company admin");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!user) return;

    setLoading(true);
    try {
      let submissionRole = formData.role;
      let submissionCustomRoleId = "";

      if (formData.role.startsWith("CUSTOM:")) {
        submissionRole = "OPERATOR"; // Default base role for custom roles
        submissionCustomRoleId = formData.role.split(":")[1];
      }

      const rawFinalDeptIds = !canAssignDepartments
        ? formData.departmentIds
        : isMultiDept
          ? formData.departmentIds
          : (selectedSubDeptId
              ? [selectedSubDeptId]
              : (selectedMainDeptId && selectedMainDeptId !== "NONE" ? [selectedMainDeptId] : []));
      const finalDeptIds = normalizeDeptIds(rawFinalDeptIds);

      const submissionData: any = {
        ...formData,
        role: submissionRole,
        customRoleId: submissionCustomRoleId || undefined,
        departmentIds: finalDeptIds,
        departmentId: finalDeptIds.length > 0 ? finalDeptIds[0] : undefined,
        ...(formData.password ? { password: formData.password } : {}),
      };

      await userAPI.update(user._id, submissionData);

      toast.success("User updated successfully");
      
      // Dispatch global refresh event for synchronization
      window.dispatchEvent(new CustomEvent('REFRESH_PORTAL_DATA', {
        detail: { scope: ['USERS', 'DEPARTMENTS', 'DASHBOARD'] }
      }));

      onUserUpdated();
      onClose();
    } catch (error: any) {
      toast.error(error.response?.data?.message || "Failed to update user");
    } finally {
      setLoading(false);
    }
  };

  const getAllPossibleRoles = () => {
    if (!currentUser) return [];

    let filteredCustomRoles = [...customRoles];

    // Hierarchical Filtering Logic
    if (!isSuperAdmin(currentUser)) {
      const userLevel = (currentUser as any).level || 4;

      if (userLevel >= 4) {
        // Operators cannot edit anyone's role to something higher
        return [];
      } else if (userLevel === 3) {
        // 🔒 Sub-Dept Admin (Level 3) -> Operator (Level 4) ONLY
        filteredCustomRoles = customRoles.filter(r => {
          const name = r.name.toLowerCase();
          return name.includes("operator");
        });
      } else if (userLevel === 2) {
        // 🛡️ Dept Admin (Level 2) -> Sub-Dept Admin (Level 3) or Operator (Level 4)
        filteredCustomRoles = customRoles.filter(r => {
          const name = r.name.toLowerCase();
          return (
            name.includes("sub-department admin") || 
            name.includes("sub department admin") || 
            name.includes("operator")
          );
        });
      }
      // Company Admin (Level 1) can edit everything
    }

    const options: { value: string; label: string }[] = [];

    // Add ONLY filtered custom roles
    const customRoleOptions = filteredCustomRoles.map((r) => ({
      value: `CUSTOM:${r._id}`,
      label: r.name,
    }));

    options.push(...customRoleOptions);

    // Keep system-level Super Admin role available for Super Admins
    if (isSuperAdmin(currentUser)) {
      options.push({ value: "SUPER_ADMIN", label: "Super Admin" });
    }

    return options;
  };

  if (!user) return null;

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent hideClose className="sm:max-w-[650px] max-h-[90vh] overflow-hidden rounded-2xl shadow-2xl bg-white p-0 border-0 flex flex-col">
        <div className="bg-slate-900 px-5 py-3.5 relative overflow-hidden flex-shrink-0 border-b border-slate-800">
          <div
            className="absolute inset-0 opacity-[0.03] pointer-events-none"
            style={{
              backgroundImage: `url("data:image/svg+xml,%3Csvg width='60' height='60' viewBox='0 0 60 60' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' fill-rule='evenodd'%3E%3Cg fill='%23ffffff' fill-opacity='1'%3E%3Cpath d='M36 34v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zm0-30V0h-2v4h-4v2h4v4h2V6h4V4h-4zM6 34v-4H4v4H0v2h4v4h2v-4h4v-2H6zM6 4V0H4v4H0v2h4v4h2V6h4V4H6z'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E")`,
            }}
          ></div>
          <div className="relative flex items-center justify-between">
            <DialogHeader className="relative">
              <DialogTitle className="text-[15px] font-bold text-white flex items-center gap-2.5 uppercase tracking-tight">
                <div className="w-9 h-9 bg-indigo-500/30 rounded-xl flex items-center justify-center border border-indigo-500/50 shadow-inner backdrop-blur-sm">
                  <UserIcon className="w-4.5 h-4.5 text-indigo-50" />
                </div>
                Edit User
              </DialogTitle>
              <DialogDescription className="text-[14px] text-slate-400 font-bold uppercase tracking-widest mt-1">
                Update staff information and access settings
              </DialogDescription>
            </DialogHeader>
            <button
              onClick={onClose}
              className="w-9 h-9 rounded-xl bg-white/5 hover:bg-white/10 flex items-center justify-center transition-all duration-300 border border-white/10 group cursor-pointer"
            >
              <X className="w-4.5 h-4.5 text-slate-400 group-hover:text-white transition-colors" />
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          <div className="overflow-y-auto flex-1 px-5 py-4 space-y-4 custom-scrollbar">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label
                  htmlFor="firstName"
                  className="text-[14px] font-black text-slate-500 uppercase tracking-widest"
                >
                  First Name *
                </Label>
                <Input
                  id="firstName"
                  value={formData.firstName}
                  onChange={(e) =>
                    setFormData({ ...formData, firstName: e.target.value })
                  }
                  required
                  placeholder="e.g. Rahul"
                  className="h-10 border-slate-200 focus:border-indigo-500 focus:ring-indigo-500/20 rounded-lg text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <Label
                  htmlFor="lastName"
                  className="text-[14px] font-black text-slate-500 uppercase tracking-widest"
                >
                  Last Name *
                </Label>
                <Input
                  id="lastName"
                  value={formData.lastName}
                  onChange={(e) =>
                    setFormData({ ...formData, lastName: e.target.value })
                  }
                  required
                  placeholder="e.g. Sharma"
                  className="h-10 border-slate-200 focus:border-indigo-500 focus:ring-indigo-500/20 rounded-lg text-sm"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label
                htmlFor="email"
                className="text-[14px] font-black text-slate-500 uppercase tracking-widest"
              >
                Email
              </Label>
              <Input
                id="email"
                type="email"
                value={formData.email}
                onChange={(e) =>
                  setFormData({ ...formData, email: e.target.value })
                }
                placeholder="user@example.com (Optional)"
                className="h-10 border-slate-200 focus:border-indigo-500 focus:ring-indigo-500/20 rounded-lg text-sm"
              />
            </div>

              <div className="space-y-1.5">
                <Label
                  htmlFor="phone"
                  className="text-[14px] font-black text-slate-500 uppercase tracking-widest"
                >
                  Phone *
                </Label>
                <Input
                  id="phone"
                  type="tel"
                  value={formData.phone}
                  onChange={(e) => {
                    const val = e.target.value.replace(/\D/g, "").slice(0, 10);
                    setFormData({ ...formData, phone: val });
                  }}
                  required
                  placeholder="10 digit number"
                  className="h-10 border-slate-200 focus:border-indigo-500 focus:ring-indigo-500/20 rounded-lg text-sm"
                />
              </div>

              {isCompanyAdminOrHigher(currentUser) && (
                <div className="space-y-1.5 animate-in fade-in slide-in-from-top-1 duration-300">
                  <Label
                    htmlFor="password"
                    className="text-[14px] font-black text-indigo-500 uppercase tracking-widest"
                  >
                    Set Password
                  </Label>
                  <Input
                    id="password"
                    type="password"
                    value={formData.password}
                    onChange={(e) =>
                      setFormData({ ...formData, password: e.target.value })
                    }
                    minLength={5}
                    placeholder="Enter new password (min 5 characters)"
                    className="h-10 border-indigo-100 focus:border-indigo-500 focus:ring-indigo-500/20 rounded-lg text-sm bg-indigo-50/30"
                  />
                  <p className="text-[14px] text-slate-400 font-bold uppercase tracking-tighter">Leave blank to keep existing</p>
                </div>
              )}

            <div className="space-y-1.5">
              <Label
                htmlFor="designation"
                className="text-[14px] font-black text-slate-500 uppercase tracking-widest"
              >
                Primary Designation
              </Label>
              <Input
                id="designation"
                value={formData.designation}
                onChange={(e) =>
                  setFormData({ ...formData, designation: e.target.value })
                }
                placeholder="e.g. Collector & DM"
                className="h-10 border-slate-200 focus:border-indigo-500 focus:ring-indigo-500/20 rounded-lg text-sm"
              />
            </div>

            <div className="space-y-2 pb-2">
              <Label className="text-[14px] font-black uppercase text-indigo-500 tracking-widest leading-none">Additional Designations</Label>
              <div className="flex gap-2">
                <Input 
                  id="edit-new-designation" 
                  placeholder="Add another title..." 
                  className="h-9 text-xs"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const val = (e.target as HTMLInputElement).value.trim();
                      if (val && !formData.designations.includes(val)) {
                        setFormData(prev => ({ ...prev, designations: [...prev.designations, val] }));
                        (e.target as HTMLInputElement).value = '';
                      }
                    }
                  }}
                />
                <Button 
                  type="button" 
                  variant="outline"
                  size="sm"
                  className="h-9"
                  onClick={() => {
                    const input = document.getElementById('edit-new-designation') as HTMLInputElement;
                    const val = input.value.trim();
                    if (val && !formData.designations.includes(val)) {
                      setFormData(prev => ({ ...prev, designations: [...prev.designations, val] }));
                      input.value = '';
                    }
                  }}
                >Add</Button>
              </div>
              <div className="flex flex-wrap gap-1.5 mt-2">
                {formData.designations.map((d, index) => (
                  <span key={index} className="inline-flex items-center gap-1 px-2 py-1 bg-indigo-50 border border-indigo-100 text-indigo-600 text-[15px] font-black rounded-lg uppercase tracking-tight">
                    {d}
                    <button 
                      type="button" 
                      onClick={() => setFormData(prev => ({ ...prev, designations: prev.designations.filter((_, i) => i !== index) }))}
                      className="hover:text-red-500 transition-colors"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            </div>


            <div className="flex items-center gap-2 pt-1">
              <div className="flex-1 h-px bg-slate-100"></div>
              <span className="text-[15px] font-black text-slate-400 uppercase tracking-widest">
                Access & Assignment
              </span>
              <div className="flex-1 h-px bg-slate-100"></div>
            </div>

            <div className="grid grid-cols-1 gap-5">
              <div className="space-y-1.5">
                <Label
                  htmlFor="role"
                  className="text-[14px] font-black text-slate-500 uppercase tracking-widest"
                >
                  Role & Permissions *
                </Label>
                <SearchableSelect
                  options={getAllPossibleRoles()}
                  value={formData.role}
                  onValueChange={(value) => setFormData({ ...formData, role: value })}
                  placeholder="Select a role"
                  className="w-full"
                />
              </div>

            {canAssignDepartments && (
            <div className="space-y-4">
              <div className="flex items-center justify-between p-3 rounded-xl border border-slate-100 bg-slate-50/50 hover:bg-slate-50 transition-colors">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-lg bg-indigo-50 flex items-center justify-center">
                    <UserIcon className="w-4 h-4 text-indigo-500" />
                  </div>
                  <div className="flex flex-col">
                    <p className="text-[14px] font-black text-slate-700 uppercase tracking-tight">Assign Multiple Departments</p>
                    <p className="text-[15px] font-bold text-slate-400 uppercase tracking-widest">Map to multiple organizational units</p>
                  </div>
                </div>
                <Switch 
                  checked={isMultiDept} 
                  onCheckedChange={(checked) => {
                    setIsMultiDept(checked);
                    if (checked) {
                      if (formData.departmentIds.length === 0) {
                        const singleId = selectedSubDeptId || (selectedMainDeptId && selectedMainDeptId !== "NONE" ? selectedMainDeptId : "");
                        if (singleId) {
                          setFormData(prev => ({ ...prev, departmentIds: [String(singleId)] }));
                        }
                      }
                    } else {
                      if (formData.departmentIds.length === 0) {
                        setSelectedMainDeptId("");
                        setSelectedSubDeptId("");
                      } else if (formData.departmentIds.length === 1) {
                        const singleId = String(formData.departmentIds[0]);
                        const dept = departments.find(d => String(d._id) === singleId);
                        if (dept) {
                          const pid = getParentDeptId(dept);
                          if (pid) {
                            setSelectedMainDeptId(pid);
                            setSelectedSubDeptId(singleId);
                          } else {
                            setSelectedMainDeptId(singleId);
                            setSelectedSubDeptId("");
                          }
                        }
                      }
                    }
                  }} 
                  className="data-[state=checked]:bg-indigo-600"
                />
              </div>

              {!isMultiDept ? (
                <div className="space-y-5 animate-in fade-in slide-in-from-top-2 duration-300">
                  <div className="space-y-1.5">
                    <Label
                      htmlFor="mainDepartmentId"
                      className="text-[14px] font-black text-slate-500 uppercase tracking-widest"
                    >
                      Main Department
                    </Label>
                    <SearchableSelect
                      options={[
                        ...(isCompanyAdmin() ? [{ value: "NONE", label: "🏢 FULL COMPANY (NO DEPARTMENT)" }] : []),
                        ...departments.filter(d => !d.parentDepartmentId).map(d => ({ value: String(d._id), label: d.name }))
                      ]}
                      value={selectedMainDeptId}
                      onValueChange={(value) => {
                        setSelectedMainDeptId(value);
                        setSelectedSubDeptId("");
                      }}
                      placeholder="No Department"
                      className="w-full"
                    />
                  </div>

                  {selectedMainDeptId && selectedMainDeptId !== "NONE" && (
                    <div className="space-y-1.5 animate-in fade-in slide-in-from-top-2 duration-300">
                      <Label
                        htmlFor="subDepartmentId"
                        className="text-[14px] font-black text-slate-500 uppercase tracking-widest"
                      >
                        Sub Department (Optional)
                      </Label>
                      <SearchableSelect
                        options={[
                          { value: "", label: "None (Map to Main Department)" },
                          ...departments.filter(d => getParentDeptId(d) === String(selectedMainDeptId)).map(d => ({ value: String(d._id), label: d.name }))
                        ]}
                        value={selectedSubDeptId}
                        onValueChange={(value) => setSelectedSubDeptId(value)}
                        placeholder="None (Map to Main Department)"
                        className="w-full"
                      />
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-4 animate-in fade-in slide-in-from-top-2 duration-300">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-slate-50 p-4 rounded-xl border border-slate-100">
                    <div>
                        <Label className="text-[14px] font-black uppercase text-indigo-500 mb-1.5 flex items-center gap-1.5 leading-none">
                          <Building className="w-3 h-3" />
                          Category Filter
                        </Label>
                        <SearchableSelect
                            options={[
                              { value: "", label: "All Branches" },
                              ...departments.filter(d => !d.parentDepartmentId).map(d => ({ value: String(d._id), label: d.name }))
                            ]}
                            value={multiFilterMainDeptId}
                            onValueChange={(val) => {
                                setMultiFilterMainDeptId(val);
                                setMultiFilterSubDeptId("");
                            }}
                            placeholder="All Branches"
                            className="w-full bg-white"
                        />
                    </div>
                    <div>
                        <Label className="text-[14px] font-black uppercase text-indigo-500 mb-1.5 flex items-center gap-1.5 leading-none">
                          <Users className="w-3 h-3" />
                          Sub-Unit Filter
                        </Label>
                        <SearchableSelect
                            options={[
                              { value: "", label: "All Sub-Units" },
                              ...departments.filter(d => getParentDeptId(d) === String(multiFilterMainDeptId)).map(d => ({ value: String(d._id), label: d.name }))
                            ]}
                            value={multiFilterSubDeptId}
                            onValueChange={(val) => setMultiFilterSubDeptId(val)}
                            placeholder="All Sub-Units"
                            className="w-full bg-white"
                        />
                    </div>
                  </div>

                  <div className="flex items-center justify-between px-1">
                    <Label className="text-[14px] font-black uppercase tracking-widest text-slate-500">
                      Mapped Organizational Units ({formData.departmentIds.length})
                    </Label>
                    {formData.departmentIds.length > 0 && (
                      <button 
                        type="button" 
                        onClick={() => setFormData(p => ({ ...p, departmentIds: [] }))}
                        className="text-[15px] font-black uppercase text-red-500 hover:text-red-700 transition-colors"
                      >
                        [ Unmap All Units ]
                      </button>
                    )}
                  </div>

                  <div className="border rounded-xl px-2 py-2 bg-slate-50/50 max-h-[160px] overflow-y-auto custom-scrollbar space-y-1">
                    {departments.length === 0 && <p className="text-[14px] text-slate-400 text-center py-4">No departments found</p>}
                    {(() => {
                      const selectedSet = new Set(formData.departmentIds.map(String));
                      return departments
                        .filter(dept => {
                          const deptId = String(dept._id);
                          if (selectedSet.has(deptId)) return true;
                          if (!multiFilterMainDeptId && !multiFilterSubDeptId) return true;

                          const isMain = deptId === String(multiFilterMainDeptId);
                          const pid = getParentDeptId(dept);
                          const isChildOfSelectedMain = pid === String(multiFilterMainDeptId);
                          const isSelectedSub = deptId === String(multiFilterSubDeptId);

                          return isMain || isChildOfSelectedMain || isSelectedSub;
                        })
                        .sort((a, b) => {
                          const aSelected = selectedSet.has(String(a._id)) ? 0 : 1;
                          const bSelected = selectedSet.has(String(b._id)) ? 0 : 1;
                          return aSelected - bSelected;
                        })
                        .map((dept) => {
                          const deptId = String(dept._id);
                          const isSub = !!dept.parentDepartmentId;
                          const parentName = isSub ? getParentDeptName(dept, departments) : "";
                          const isSelected = selectedSet.has(deptId);
                          return (
                            <div 
                              key={deptId} 
                              className={`flex items-center gap-3 p-2 rounded-lg transition-all cursor-pointer ${isSelected ? "bg-indigo-50 border border-indigo-100 shadow-sm" : "hover:bg-white border border-transparent"}`}
                              onClick={() => {
                                setFormData(prev => {
                                  const normalized = normalizeDeptIds(prev.departmentIds);
                                  const exists = normalized.includes(deptId);
                                  const newIds = exists
                                    ? normalized.filter(id => id !== deptId)
                                    : [...normalized, deptId];
                                  return { ...prev, departmentIds: newIds };
                                });
                              }}
                            >
                              <div className={`w-4 h-4 rounded border flex items-center justify-center transition-all ${isSelected ? "bg-indigo-600 border-indigo-600 shadow-sm" : "bg-white border-slate-300"}`}>
                                {isSelected && <Check className="w-2.5 h-2.5 text-white" />}
                              </div>
                              <div className="flex flex-col">
                                <span className={`text-[15px] font-bold ${isSelected ? "text-indigo-700" : "text-slate-700"}`}>
                                  {dept.name}
                                </span>
                                {isSub && (
                                  <span className="text-[14px] font-bold text-slate-400 uppercase tracking-widest">
                                    {parentName ? `Sub-Unit · ${parentName}` : "Sub-Unit mapping"}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        });
                    })()}
                  </div>
                </div>
              )}
            </div>
            )}

              {/* Notification Controls */}
              <div className="grid grid-cols-2 gap-4 pt-2">
                <div className="flex items-center justify-between p-3 rounded-xl border border-slate-100 bg-slate-50/50 hover:bg-slate-50 transition-colors">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-indigo-50 flex items-center justify-center">
                      <Mail className="w-4 h-4 text-indigo-500" />
                    </div>
                    <div>
                      <p className="text-[14px] font-black text-slate-700 uppercase tracking-tight">Email</p>
                      <p className="text-[15px] font-bold text-slate-400 uppercase tracking-widest">Alerts</p>
                    </div>
                  </div>
                  <Switch
                    checked={formData.notificationSettings.email}
                    onCheckedChange={(checked) => 
                      setFormData({
                        ...formData,
                        notificationSettings: { ...formData.notificationSettings, email: checked, hasOverride: true }
                      })
                    }
                  />
                </div>

                <div className="flex items-center justify-between p-3 rounded-xl border border-slate-100 bg-slate-50/50 hover:bg-slate-50 transition-colors">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-emerald-50 flex items-center justify-center">
                      <MessageSquare className="w-4 h-4 text-emerald-500" />
                    </div>
                    <div>
                      <p className="text-[14px] font-black text-slate-700 uppercase tracking-tight">WhatsApp</p>
                      <p className="text-[15px] font-bold text-slate-400 uppercase tracking-widest">Alerts</p>
                    </div>
                  </div>
                  <Switch
                    checked={formData.notificationSettings.whatsapp}
                    onCheckedChange={(checked) => 
                      setFormData({
                        ...formData,
                        notificationSettings: { ...formData.notificationSettings, whatsapp: checked, hasOverride: true }
                      })
                    }
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex-shrink-0 flex items-center justify-end gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClose}
              disabled={loading}
              className="h-9 px-5 rounded-lg border-slate-200 text-slate-600 hover:bg-slate-100 text-[15px] font-bold uppercase tracking-widest"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={loading}
              className="h-9 px-5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[15px] font-bold uppercase tracking-widest shadow-md shadow-indigo-900/20 transition-all"
            >
              {loading ? (
                <span className="flex items-center gap-2">
                  <svg
                    className="animate-spin h-3.5 w-3.5"
                    fill="none"
                    viewBox="0 0 24 24"
                  >
                    <circle
                      className="opacity-25"
                      cx="12"
                      cy="12"
                      r="10"
                      stroke="currentColor"
                      strokeWidth="4"
                    ></circle>
                    <path
                      className="opacity-75"
                      fill="currentColor"
                      d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                    ></path>
                  </svg>
                  Updating...
                </span>
              ) : (
                "Update User"
              )}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default EditUserDialog;
