import { Router, type RequestHandler } from "express";

import { ApiError } from "../../utils/api-error";
import { requireAdmin, requirePermission, requireSuperAdmin } from "../../middleware/authorize.middleware";
import { PERMISSIONS } from "../auth/permissions";
import { validate } from "../../middleware/validate.middleware";
import { createAdminController } from "./admin.controller";
import { createAdminService, type AdminServiceDeps } from "./admin.service";
import {
  adminStatusBodySchema,
  allocateTeacherBodySchema,
  batchStatusBodySchema,
  enrollmentStatusBodySchema,
  createAdminBodySchema,
  createBatchBodySchema,
  createEnrollmentAdminBodySchema,
  createRoleBodySchema,
  createStudentAdminBodySchema,
  createTeacherAdminBodySchema,
  updateTeacherAdminBodySchema,
  teacherStatusBodySchema,
  financialOverrideDecisionBodySchema,
  instituteSettingsBodySchema,
  maintenanceBodySchema,
  refundDecisionBodySchema,
  testEmailBodySchema,
  updateAdminBodySchema,
  updateBatchBodySchema,
  updateRolePermissionsBodySchema,
  placementRateQuerySchema,
  createInstituteSchema,
  updateInstituteSchema,
  setInstituteStatusSchema,
  updateSuperAdminProfileSchema,
  changeSuperAdminPasswordSchema,
  requestEmailChangeSchema,
  verifyEmailChangeSchema,
  initiateSuperAdminTransferSchema,
  completeSuperAdminTransferSchema,
} from "./admin.validation";

export interface AdminRoutesOptions extends AdminServiceDeps {
  authenticate?: RequestHandler;
}

export const createAdminRoutes = (options: AdminRoutesOptions): Router => {
  const service = createAdminService(options);
  const controller = createAdminController(service);
  const router = Router();

  const instituteTenancyGuard: RequestHandler = (req, _res, next) => {
    // Super Admin operations are system-wide and remain 100% unaffected.
    if (req.principal?.role === "super_admin") {
      next();
      return;
    }
    const tenancySupported = options.supportsInstituteTenancy ?? options.admin.supportsInstituteTenancy ?? false;
    if (req.principal?.role === "admin") {
      if (!tenancySupported) {
        next(
          ApiError.forbidden(
            "Normal Admin access is restricted: mandatory institute assignment and tenancy isolation are not provisioned in the database schema.",
            "INSTITUTE_ACCESS_RESTRICTED",
          ),
        );
        return;
      }
      const instituteId = req.principal.instituteId;
      const targetInstituteId =
        (req.query?.instituteId as string | undefined) ??
        (req.body && typeof req.body === "object" ? (req.body as { instituteId?: string }).instituteId : undefined);
      if (instituteId && targetInstituteId && targetInstituteId !== instituteId) {
        next(
          ApiError.forbidden(
            "Cross-institute operations are forbidden for institute-scoped administrators.",
            "CROSS_INSTITUTE_FORBIDDEN",
          ),
        );
        return;
      }
      if (instituteId && req.query) {
        req.query.instituteId = instituteId;
      }
    }
    next();
  };

  const guards: RequestHandler[] = [
    ...(options.authenticate === undefined ? [] : [options.authenticate]),
    requireAdmin,
    instituteTenancyGuard,
  ];

  // Dashboard stats
  router.get("/dashboard/stats", ...guards, controller.getDashboardStats);
  router.get("/stats", ...guards, controller.getDashboardStats);
  router.get("/dashboard/placement-rate", ...guards, requirePermission(PERMISSIONS.PLACEMENT_VIEW), validate({ query: placementRateQuerySchema }), controller.getPlacementRate);

  // Institutes (read-only)
  router.get("/institutes", ...guards, requirePermission(PERMISSIONS.INSTITUTE_VIEW), controller.getInstitutes);
  router.get("/institutes/:instituteId", ...guards, requirePermission(PERMISSIONS.INSTITUTE_VIEW), controller.getInstituteById);

  // Batches
  router.get("/batches", ...guards, requirePermission(PERMISSIONS.BATCH_VIEW), controller.getBatches);
  router.get("/batches/:batchId", ...guards, requirePermission(PERMISSIONS.BATCH_VIEW), controller.getBatchById);
  router.post(
    "/batches",
    ...guards,
    requirePermission(PERMISSIONS.BATCH_CREATE),
    validate({ body: createBatchBodySchema }),
    controller.createBatch,
  );
  router.put(
    "/batches/:batchId",
    ...guards,
    requirePermission(PERMISSIONS.BATCH_UPDATE),
    validate({ body: updateBatchBodySchema }),
    controller.updateBatch,
  );
  router.patch(
    "/batches/:batchId/status",
    ...guards,
    requirePermission(PERMISSIONS.BATCH_STATUS_UPDATE),
    validate({ body: batchStatusBodySchema }),
    controller.setBatchStatus,
  );
  router.post(
    "/batches/:batchId/allocate",
    ...guards,
    requirePermission(PERMISSIONS.TEACHER_ALLOCATE),
    validate({ body: allocateTeacherBodySchema }),
    controller.allocateTeacher,
  );
  router.post(
    "/batches/:batchId/allocations",
    ...guards,
    requirePermission(PERMISSIONS.TEACHER_ALLOCATE),
    validate({ body: allocateTeacherBodySchema }),
    controller.allocateTeacher,
  );
  router.delete(
    "/batches/:batchId/allocate/:teacherId",
    ...guards,
    requirePermission(PERMISSIONS.TEACHER_ALLOCATE),
    controller.unallocateTeacher,
  );
  router.delete(
    "/batches/:batchId/allocations/:teacherId",
    ...guards,
    requirePermission(PERMISSIONS.TEACHER_ALLOCATE),
    controller.unallocateTeacher,
  );
  router.get("/batches/:batchId/students", ...guards, requirePermission(PERMISSIONS.BATCH_VIEW), controller.getBatchStudents);

  // Enrollments
  router.get("/enrollments", ...guards, requirePermission(PERMISSIONS.ENROLLMENT_VIEW), controller.getEnrollments);
  router.post(
    "/enrollments",
    ...guards,
    requirePermission(PERMISSIONS.ENROLLMENT_CREATE),
    validate({ body: createEnrollmentAdminBodySchema }),
    controller.createEnrollment,
  );
  router.patch(
    "/enrollments/:enrollmentId/status",
    ...guards,
    requirePermission(PERMISSIONS.ENROLLMENT_UPDATE),
    validate({ body: enrollmentStatusBodySchema }),
    controller.setEnrollmentStatus,
  );

  // Teachers management
  router.get("/teachers", ...guards, requirePermission(PERMISSIONS.TEACHER_VIEW), controller.getTeachers);
  router.post(
    "/teachers",
    ...guards,
    requirePermission(PERMISSIONS.TEACHER_CREATE),
    validate({ body: createTeacherAdminBodySchema }),
    controller.createTeacher,
  );
  router.put(
    "/teachers/:teacherId",
    ...guards,
    requirePermission(PERMISSIONS.TEACHER_UPDATE),
    validate({ body: updateTeacherAdminBodySchema }),
    controller.updateTeacher,
  );
  router.patch(
    "/teachers/:teacherId/status",
    ...guards,
    requirePermission(PERMISSIONS.TEACHER_STATUS_UPDATE),
    validate({ body: teacherStatusBodySchema }),
    controller.setTeacherStatus,
  );

  // Student accounts (ADM-003). Listing, approval and status stay on /students.
  router.post(
    "/students",
    ...guards,
    requirePermission(PERMISSIONS.STUDENT_CREATE),
    validate({ body: createStudentAdminBodySchema }),
    controller.createStudent,
  );

  // Settings & Activity Logs
  router.get("/settings", ...guards, requirePermission(PERMISSIONS.SETTINGS_VIEW), controller.getInstituteSettings);
  router.get("/settings/catalog", ...guards, requirePermission(PERMISSIONS.SETTINGS_VIEW), controller.getSettingsCatalog);
  router.put(
    "/settings",
    ...guards,
    validate({ body: instituteSettingsBodySchema }),
    controller.saveInstituteSettings,
  );
  router.get("/activity-logs", ...guards, controller.getAuditLogs);

  // Account unlock
  router.post("/users/:userId/unlock", ...guards, requirePermission(PERMISSIONS.STUDENT_UPDATE), controller.unlockAccount);
  router.post("/students/:userId/unlock", ...guards, requirePermission(PERMISSIONS.STUDENT_UPDATE), controller.unlockAccount);

  return router;
};

export const createSuperAdminRoutes = (options: AdminRoutesOptions): Router => {
  const service = createAdminService(options);
  const controller = createAdminController(service);
  const router = Router();

  const guards: RequestHandler[] =
    options.authenticate === undefined
      ? [requireSuperAdmin]
      : [options.authenticate, requireSuperAdmin];

  // Super Admin Dashboard stats
  router.get("/dashboard/stats", ...guards, controller.getSuperAdminDashboardStats);
  router.get("/stats", ...guards, controller.getSuperAdminDashboardStats);

  // Super Admin Account Management & Ownership Transfer
  router.get("/account", ...guards, controller.getSuperAdminAccount);
  router.put(
    "/account/profile",
    ...guards,
    validate({ body: updateSuperAdminProfileSchema }),
    controller.updateSuperAdminProfile,
  );
  router.post(
    "/account/change-password",
    ...guards,
    validate({ body: changeSuperAdminPasswordSchema }),
    controller.changeSuperAdminPassword,
  );
  router.post(
    "/account/request-email-change",
    ...guards,
    validate({ body: requestEmailChangeSchema }),
    controller.requestSuperAdminEmailChange,
  );
  router.post(
    "/account/verify-email-change",
    ...guards,
    validate({ body: verifyEmailChangeSchema }),
    controller.verifySuperAdminEmailChange,
  );
  router.post(
    "/account/transfer/initiate",
    ...guards,
    validate({ body: initiateSuperAdminTransferSchema }),
    controller.initiateSuperAdminTransfer,
  );
  router.post(
    "/account/transfer/complete",
    validate({ body: completeSuperAdminTransferSchema }),
    controller.completeSuperAdminTransfer,
  );

  // Admin Account Management
  router.get("/admins", ...guards, controller.getAdmins);
  router.get("/admins/:adminId", ...guards, controller.getAdminById);
  router.post(
    "/admins",
    ...guards,
    validate({ body: createAdminBodySchema }),
    controller.createAdmin,
  );
  router.put(
    "/admins/:adminId",
    ...guards,
    validate({ body: updateAdminBodySchema }),
    controller.updateAdmin,
  );
  router.patch(
    "/admins/:adminId/status",
    ...guards,
    validate({ body: adminStatusBodySchema }),
    controller.setAdminStatus,
  );
  router.post("/admins/:adminId/reset-password", ...guards, controller.resetAdminPassword);

  // Institutes (Multi-Tenancy)
  router.get("/institutes", ...guards, controller.getInstitutes);
  router.get("/institutes/:instituteId", ...guards, controller.getInstituteById);
  router.post(
    "/institutes",
    ...guards,
    validate({ body: createInstituteSchema }),
    controller.createInstitute,
  );
  router.put(
    "/institutes/:instituteId",
    ...guards,
    validate({ body: updateInstituteSchema }),
    controller.updateInstitute,
  );
  router.patch(
    "/institutes/:instituteId/status",
    ...guards,
    validate({ body: setInstituteStatusSchema }),
    controller.setInstituteStatus,
  );

  // Roles & Permissions
  router.get("/roles", ...guards, controller.getRoles);
  router.post(
    "/roles",
    ...guards,
    validate({ body: createRoleBodySchema }),
    controller.createRole,
  );
  router.put(
    "/roles/:roleId/permissions",
    ...guards,
    validate({ body: updateRolePermissionsBodySchema }),
    controller.updateRolePermissions,
  );

  // System Configuration
  router.get("/config", ...guards, controller.getSystemConfig);
  router.get("/system-config", ...guards, controller.getSystemConfig);
  // CFG-20: maintenance mode (Super Admin only; enforced by the maintenance guard).
  router.get("/maintenance", ...guards, controller.getMaintenance);
  router.put("/maintenance", ...guards, validate({ body: maintenanceBodySchema }), controller.setMaintenance);
  router.put("/config", ...guards, controller.saveSystemConfig);
  router.put("/system-config", ...guards, controller.saveSystemConfig);
  router.post("/config/test-email", ...guards, validate({ body: testEmailBodySchema }), controller.testEmailConfiguration);
  router.post(
    "/system-config/test-email",
    ...guards,
    validate({ body: testEmailBodySchema }),
    controller.testEmailConfiguration,
  );

  // Audit Logs
  router.get("/audit-logs", ...guards, controller.getAuditLogs);

  // Refunds
  router.get("/refunds", ...guards, controller.getRefunds);
  router.post(
    "/refunds/:refundId/decide",
    ...guards,
    validate({ body: refundDecisionBodySchema }),
    controller.decideRefund,
  );
  router.post(
    "/refunds/:refundId/approve",
    ...guards,
    asDecision("approved"),
    validate({ body: refundDecisionBodySchema }),
    controller.decideRefund,
  );
  router.post(
    "/refunds/:refundId/reject",
    ...guards,
    asDecision("rejected"),
    validate({ body: refundDecisionBodySchema }),
    controller.decideRefund,
  );

  // Financial Overrides
  router.get("/financial-overrides", ...guards, controller.getFinancialOverrides);
  router.post(
    "/financial-overrides/:overrideId/decide",
    ...guards,
    validate({ body: financialOverrideDecisionBodySchema }),
    controller.decideFinancialOverride,
  );
  router.post(
    "/financial-overrides/:overrideId/approve",
    ...guards,
    asDecision("approved"),
    validate({ body: financialOverrideDecisionBodySchema }),
    controller.decideFinancialOverride,
  );
  router.post(
    "/financial-overrides/:overrideId/reject",
    ...guards,
    asDecision("rejected"),
    validate({ body: financialOverrideDecisionBodySchema }),
    controller.decideFinancialOverride,
  );

  return router;
};

/**
 * Normalises the approve/reject alias bodies into the `{status, remarks}`
 * decision shape so they go through the same validation as `/decide`
 * (including the mandatory rejection reason). The UI sends the rejection
 * reason as `mandatoryReason`.
 */
const asDecision =
  (status: "approved" | "rejected"): RequestHandler =>
  (req, _res, next) => {
    const body = (req.body ?? {}) as { remarks?: unknown; mandatoryReason?: unknown };
    const remarks = body.mandatoryReason ?? body.remarks;
    req.body = remarks === undefined ? { status } : { status, remarks };
    next();
  };
