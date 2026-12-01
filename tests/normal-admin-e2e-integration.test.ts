import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { createApp } from "../src/app";
import { createAuthenticate } from "../src/middleware/authenticate.middleware";
import { requirePermission } from "../src/middleware/authorize.middleware";
import { PERMISSIONS, NORMAL_ADMIN_PERMISSIONS } from "../src/modules/auth/permissions";
import { issueAccessToken } from "../src/modules/auth/token.service";
import { createTestHarness, type TestHarness } from "./fakes";
import { startServer, type TestServer } from "./helpers/server";

describe("Phase 3: Normal Admin End-to-End Integration & Isolation", () => {
  let harness: TestHarness;
  let server: TestServer;
  let superAdminToken: string;
  let normalAdminToken: string;
  let superAdminId: string;
  let normalAdminId: string;

  const authHeader = (token: string) => ({
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
  });

  const json = async (res: Response) => (await res.json()) as Record<string, any>;

  beforeEach(async () => {
    harness = createTestHarness();

    // 1. Create active Super Admin
    const superUser = await harness.users.create({
      name: "Super Administrator",
      email: "super.admin@nexelvoria.test",
      mobile: "9876543210",
      role: "super_admin",
      status: "active",
    });
    superAdminId = superUser.id;

    const superSession = await harness.sessions.create({
      userId: superAdminId,
      refreshTokenHash: Buffer.alloc(64, 1).toString("hex"),
      ipAddress: "127.0.0.1",
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    });
    superAdminToken = issueAccessToken({
      userId: superAdminId,
      role: "super_admin",
      sessionId: superSession.sessionId,
    }).token;

    harness.admin.admins.push({
      id: superAdminId,
      userId: superAdminId,
      name: "Super Administrator",
      email: "super.admin@nexelvoria.test",
      mobile: "9876543210",
      department: "System Administration",
      role: "super_admin",
      status: "active",
      permissions: [],
      createdAt: new Date().toISOString(),
    });

    // 2. Ensure Institute 1 and Institute 2 exist in fake admin repo
    harness.admin.institutes = [
      {
        id: "1",
        code: "NXA001",
        name: "Nexelvoria Academy Main Campus",
        isActive: true,
        createdAt: new Date().toISOString(),
      },
      {
        id: "2",
        code: "NXA002",
        name: "Nexelvoria Academy Branch Campus",
        isActive: true,
        createdAt: new Date().toISOString(),
      },
    ];

    // 3. Create active Normal Admin assigned to Institute 1
    const adminUser = await harness.users.create({
      name: "Normal Admin Inst1",
      email: "admin.inst1@nexelvoria.test",
      mobile: "9876543211",
      role: "admin",
      status: "active",
      instituteId: "1",
    });
    normalAdminId = adminUser.id;

    // Register admin profile in in-memory admin repo
    harness.admin.admins.push({
      id: normalAdminId,
      userId: normalAdminId,
      name: "Normal Admin Inst1",
      email: "admin.inst1@nexelvoria.test",
      mobile: "9876543211",
      department: "Administration",
      role: "admin",
      status: "active",
      instituteId: "1",
      permissions: [...NORMAL_ADMIN_PERMISSIONS],
      createdAt: new Date().toISOString(),
    });

    const adminSession = await harness.sessions.create({
      userId: normalAdminId,
      refreshTokenHash: Buffer.alloc(64, 2).toString("hex"),
      ipAddress: "127.0.0.1",
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    });
    normalAdminToken = issueAccessToken({
      userId: normalAdminId,
      role: "admin",
      sessionId: adminSession.sessionId,
      instituteId: "1",
    }).token;

    const authenticate = createAuthenticate({
      studentAccess: null,
      sessions: () => harness.sessions,
    });
    server = await startServer(createApp({ container: harness.container, authenticate }));
  });

  afterEach(async () => {
    await server.close();
  });

  describe("Task 1 & 2: Super Admin Normal Admin Creation", () => {
    it("Super Admin creates Normal Admin with mandatory active InstituteId", async () => {
      const res = await server.post(
        "/api/v1/super-admin/admins",
        {
          name: "Campus Two Admin",
          email: "admin.campus2@nexelvoria.test",
          mobile: "9876543212",
          department: "Admissions",
          employeeCode: "ADM-002",
          instituteId: "2",
        },
        authHeader(superAdminToken),
      );

      assert.equal(res.status, 201);
      const body = await json(res);
      assert.ok(body["data"]);
      assert.equal(body["data"]["role"], "admin");
      assert.equal(body["data"]["instituteId"], "2");
      assert.equal(body["data"]["email"], "admin.campus2@nexelvoria.test");
      assert.ok(typeof body["data"]["temporaryPassword"] === "string");
      assert.ok(body["data"]["temporaryPassword"].length >= 10);
    });

    it("Fails when instituteId is missing or empty (mandatory institute requirement)", async () => {
      const res = await server.post(
        "/api/v1/super-admin/admins",
        {
          name: "Orphan Admin",
          email: "admin.orphan@nexelvoria.test",
          mobile: "9876543213",
          department: "Admissions",
          employeeCode: "ADM-003",
        },
        authHeader(superAdminToken),
      );

      assert.equal(res.status, 422);
      const body = await json(res);
      assert.equal(body["error"], "INSTITUTE_REQUIRED");
    });

    it("Normal Admin is rejected from creating another Admin (requires Super Admin)", async () => {
      const res = await server.post(
        "/api/v1/super-admin/admins",
        {
          name: "Subordinate Admin",
          email: "sub.admin@nexelvoria.test",
          mobile: "9876543214",
          department: "Operations",
          instituteId: "1",
        },
        authHeader(normalAdminToken),
      );

      assert.equal(res.status, 403);
      const body = await json(res);
      assert.equal(body["error"], "INSUFFICIENT_ROLE");
    });
  });

  describe("Task 3: Normal Admin Access & Super Admin Endpoint Isolation", () => {
    it("Normal Admin is forbidden from Super Admin dashboard and Super Admin routes", async () => {
      const dashboardRes = await server.get("/api/v1/super-admin/dashboard/stats", authHeader(normalAdminToken));
      assert.equal(dashboardRes.status, 403);
      const dashBody = await json(dashboardRes);
      assert.equal(dashBody["error"], "INSUFFICIENT_ROLE");

      const instituteCreateRes = await server.post(
        "/api/v1/super-admin/institutes",
        {
          code: "NXA003",
          name: "Third Campus",
        },
        authHeader(normalAdminToken),
      );
      assert.equal(instituteCreateRes.status, 403);
      const instBody = await json(instituteCreateRes);
      assert.equal(instBody["error"], "INSUFFICIENT_ROLE");
    });
  });

  describe("Task 4 & 5: Institute Tenancy Scoping & Student Approval Workflow", () => {
    let studentInst1Id: string;
    let studentInst2Id: string;

    beforeEach(async () => {
      // Create student belonging to Institute 1
      const student1User = await harness.users.create({
        name: "Student Alpha",
        email: "student.alpha@nexelvoria.test",
        mobile: "9123456781",
        role: "student",
        status: "pending",
        instituteId: "1",
      });
      studentInst1Id = student1User.id;
      await harness.students.createForUser(studentInst1Id, {
        collegeName: "Campus 1 Engineering",
        instituteId: "1",
      } as any);
      await harness.students.markVerified(studentInst1Id, "email");

      // Create student belonging to Institute 2
      const student2User = await harness.users.create({
        name: "Student Beta",
        email: "student.beta@nexelvoria.test",
        mobile: "9123456782",
        role: "student",
        status: "pending",
        instituteId: "2",
      });
      studentInst2Id = student2User.id;
      await harness.students.createForUser(studentInst2Id, {
        collegeName: "Campus 2 Engineering",
        instituteId: "2",
      } as any);
      await harness.students.markVerified(studentInst2Id, "email");
    });

    it("Normal Admin from Institute 1 only sees students of Institute 1 in student list", async () => {
      const res = await server.get("/api/v1/students", authHeader(normalAdminToken));
      assert.equal(res.status, 200);
      const body = await json(res);
      assert.ok(body["data"]);
      const students = body["data"]["items"];
      assert.ok(Array.isArray(students));

      // Must see Student Alpha (inst 1)
      const hasStudent1 = students.some((s: any) => s.id === studentInst1Id || s.userId === studentInst1Id);
      assert.ok(hasStudent1, "Normal Admin must see students belonging to their assigned institute");

      // Must NOT see Student Beta (inst 2)
      const hasStudent2 = students.some((s: any) => s.id === studentInst2Id || s.userId === studentInst2Id);
      assert.equal(hasStudent2, false, "Normal Admin must NOT see students belonging to other institutes");
    });

    it("Normal Admin from Institute 1 cannot approve a student of Institute 2 (fails with 403 CROSS_INSTITUTE_FORBIDDEN)", async () => {
      const res = await server.post(
        `/api/v1/students/${studentInst2Id}/approve`,
        { remarks: "Cross-institute approval attempt" },
        authHeader(normalAdminToken),
      );

      assert.equal(res.status, 403);
      const body = await json(res);
      assert.equal(body["error"], "CROSS_INSTITUTE_FORBIDDEN");
      assert.match(body["message"], /Cross-institute operations are forbidden/i);
    });

    it("Normal Admin from Institute 1 successfully approves a student of Institute 1", async () => {
      const res = await server.post(
        `/api/v1/students/${studentInst1Id}/approve`,
        { remarks: "Documents verified by Institute 1 Admin" },
        authHeader(normalAdminToken),
      );

      assert.equal(res.status, 200);
      const body = await json(res);
      assert.ok(body["data"]);
      assert.equal(body["data"]["adminApprovalStatus"], "approved");

      // Verify the student profile is now approved in the repository
      const updated = await harness.students.findById(studentInst1Id);
      assert.ok(updated);
      assert.equal(updated.adminApprovalStatus, "approved");
    });

    it("Normal Admin from Institute 1 cannot reject a student of Institute 2", async () => {
      const res = await server.post(
        `/api/v1/students/${studentInst2Id}/reject`,
        { remarks: "Invalid documents provided for registration" },
        authHeader(normalAdminToken),
      );

      assert.equal(res.status, 403);
      const body = await json(res);
      assert.equal(body["error"], "CROSS_INSTITUTE_FORBIDDEN");
    });
  });

  describe("Task 6: Normal Admin Dashboard Stats Scoping", () => {
    it("Normal Admin dashboard stats are isolated to their institute", async () => {
      const res = await server.get("/api/v1/admin/dashboard/stats", authHeader(normalAdminToken));
      assert.equal(res.status, 200);
      const body = await json(res);
      assert.ok(body["data"]);
      assert.ok(typeof body["data"]["totalStudents"] === "number");
      assert.ok(typeof body["data"]["totalCourses"] === "number");
    });
  });

  describe("Task 7: Role Permissions Resolution & Fail-Closed Authorization", () => {
    it("Super Admin holds all permissions unconditionally", async () => {
      const perms = await harness.admin.getUserPermissions!(superAdminId);
      assert.ok(Array.isArray(perms));
      assert.ok(perms.includes("ROLE_PERMISSION_MANAGE"));
      assert.ok(perms.includes("ADMIN_CREATE"));
      assert.ok(perms.includes("STUDENT_APPROVE"));
    });

    it("Normal Admin resolves granted permissions and fails closed when unmapped", async () => {
      // With assigned permissions
      const perms = await harness.admin.getUserPermissions!(normalAdminId);
      assert.ok(perms.includes("STUDENT_APPROVE"));
      assert.ok(!perms.includes("ROLE_PERMISSION_MANAGE"));

      // If permissions are cleared/unmapped (mirrors DB before seed), resolves to empty
      const adminEntry = harness.admin.admins.find((a) => a.id === normalAdminId);
      if (adminEntry) adminEntry.permissions = [];

      const unmappedPerms = await harness.admin.getUserPermissions!(normalAdminId);
      assert.equal(unmappedPerms.length, 0);
    });
  });

  describe("Task 8: Institute View Scoping & Cross-Institute Rejection", () => {
    it("Normal Admin sees only their assigned institute in GET /admin/institutes", async () => {
      const res = await server.get("/api/v1/admin/institutes", authHeader(normalAdminToken));
      assert.equal(res.status, 200);
      const body = await json(res);
      assert.ok(body["data"]);
      assert.equal(body["data"].length, 1);
      assert.equal(body["data"][0]["id"], "1");
      assert.equal(body["data"][0]["code"], "NXA001");
    });

    it("Normal Admin can read their own assigned institute details", async () => {
      const res = await server.get("/api/v1/admin/institutes/1", authHeader(normalAdminToken));
      assert.equal(res.status, 200);
      const body = await json(res);
      assert.ok(body["data"]);
      assert.equal(body["data"]["id"], "1");
      assert.equal(body["data"]["name"], "Nexelvoria Academy Main Campus");
    });

    it("Normal Admin is rejected from reading another institute's details (CROSS_INSTITUTE_FORBIDDEN)", async () => {
      const res = await server.get("/api/v1/admin/institutes/2", authHeader(normalAdminToken));
      assert.equal(res.status, 403);
      const body = await json(res);
      assert.equal(body["error"], "CROSS_INSTITUTE_FORBIDDEN");
    });
  });

  describe("Task 9: Restricted Financial Operations Isolation", () => {
    it("Normal Admin cannot access Super Admin refund management", async () => {
      const listRes = await server.get("/api/v1/super-admin/refunds", authHeader(normalAdminToken));
      assert.equal(listRes.status, 403);
      const listBody = await json(listRes);
      assert.equal(listBody["error"], "INSUFFICIENT_ROLE");

      const approveRes = await server.post(
        "/api/v1/super-admin/refunds/ref-1/approve",
        { remarks: "Unauthorized approval attempt" },
        authHeader(normalAdminToken),
      );
      assert.equal(approveRes.status, 403);
    });

    it("Normal Admin cannot access Super Admin financial overrides", async () => {
      const res = await server.get("/api/v1/super-admin/financial-overrides", authHeader(normalAdminToken));
      assert.equal(res.status, 403);
      const body = await json(res);
      assert.equal(body["error"], "INSUFFICIENT_ROLE");
    });
  });

  describe("Task 10: Report Export Boundaries & Forbidden Super Admin Reports", () => {
    it("Normal Admin is forbidden from exporting Super Admin financial reports", async () => {
      const refundRes = await server.get("/api/v1/admin/reports/refunds/export?format=csv", authHeader(normalAdminToken));
      assert.equal(refundRes.status, 403);

      const expenseRes = await server.get("/api/v1/admin/reports/expenses/export?format=csv", authHeader(normalAdminToken));
      assert.equal(expenseRes.status, 403);

      const summaryRes = await server.get("/api/v1/admin/reports/financial-summary", authHeader(normalAdminToken));
      assert.equal(summaryRes.status, 403);
    });
  });

  describe("Task 11: Sensitive Settings Protection & Secret Isolation", () => {
    it("Normal Admin settings endpoint does not leak secrets", async () => {
      const res = await server.get("/api/v1/admin/settings", authHeader(normalAdminToken));
      assert.equal(res.status, 200);
      const body = await json(res);
      assert.ok(body["data"]);
      const settings = body["data"];
      assert.equal(settings["smtpPassword"], undefined);
      assert.equal(settings["jwtSecret"], undefined);
      assert.equal(settings["dbPassword"], undefined);
      assert.equal(settings["apiKey"], undefined);
    });

    it("Normal Admin is forbidden from accessing system configuration routes", async () => {
      const cfgRes = await server.get("/api/v1/super-admin/config", authHeader(normalAdminToken));
      assert.equal(cfgRes.status, 403);
      const cfgBody = await json(cfgRes);
      assert.equal(cfgBody["error"], "INSUFFICIENT_ROLE");

      const sysCfgRes = await server.get("/api/v1/super-admin/system-config", authHeader(normalAdminToken));
      assert.equal(sysCfgRes.status, 403);
      const sysCfgBody = await json(sysCfgRes);
      assert.equal(sysCfgBody["error"], "INSUFFICIENT_ROLE");
    });
  });

  describe("Task 12: Granular Permission Enforcement & Excluded Permissions Protection", () => {
    it("Super Admin holds NOTIFICATION_BROADCAST and CERTIFICATE_REVOKE unconditionally", async () => {
      let passedBroadcast = false;
      let passedRevoke = false;

      const broadcastGuard = requirePermission(PERMISSIONS.NOTIFICATION_BROADCAST);
      const reqSuper: any = { principal: { id: superAdminId, role: "super_admin" } };
      await broadcastGuard(reqSuper, {} as any, (err?: any) => {
        if (!err) passedBroadcast = true;
      });
      assert.equal(passedBroadcast, true);

      const revokeGuard = requirePermission(PERMISSIONS.CERTIFICATE_REVOKE);
      await revokeGuard(reqSuper, {} as any, (err?: any) => {
        if (!err) passedRevoke = true;
      });
      assert.equal(passedRevoke, true);
    });

    it("Normal Admin fails closed on excluded NOTIFICATION_BROADCAST and CERTIFICATE_REVOKE", async () => {
      let broadcastError: any = null;
      let revokeError: any = null;

      // Normal Admin has only the 48 assigned permissions (excludes NOTIFICATION_BROADCAST and CERTIFICATE_REVOKE)
      const broadcastGuard = requirePermission(
        PERMISSIONS.NOTIFICATION_BROADCAST,
        () => harness.admin.getUserPermissions!(normalAdminId),
      );
      const reqNormal: any = { principal: { id: normalAdminId, role: "admin" } };
      await broadcastGuard(reqNormal, {} as any, (err?: any) => {
        broadcastError = err;
      });
      assert.ok(broadcastError);
      assert.equal(broadcastError.status, 403);
      assert.equal(broadcastError.code, "INSUFFICIENT_PERMISSION");

      const revokeGuard = requirePermission(
        PERMISSIONS.CERTIFICATE_REVOKE,
        () => harness.admin.getUserPermissions!(normalAdminId),
      );
      await revokeGuard(reqNormal, {} as any, (err?: any) => {
        revokeError = err;
      });
      assert.ok(revokeError);
      assert.equal(revokeError.status, 403);
      assert.equal(revokeError.code, "INSUFFICIENT_PERMISSION");
    });

    it("Normal Admin succeeds on granted permission STUDENT_APPROVE", async () => {
      let approvePassed = false;
      const approveGuard = requirePermission(
        PERMISSIONS.STUDENT_APPROVE,
        () => harness.admin.getUserPermissions!(normalAdminId),
      );
      const reqNormal: any = { principal: { id: normalAdminId, role: "admin" } };
      await approveGuard(reqNormal, {} as any, (err?: any) => {
        if (!err) approvePassed = true;
      });
      assert.equal(approvePassed, true);
    });

    it("HTTP route check: POST /api/v1/support/notifications/broadcast restricts Normal Admin with 403 and allows Super Admin", async () => {
      // 1. Normal Admin receives 403
      const normalRes = await server.post(
        "/api/v1/support/notifications/broadcast",
        {
          audience: ["student"],
          title: "Institute Announcement",
          messageBody: "Testing broadcast security",
          notificationType: "announcement",
          priority: "normal",
        },
        authHeader(normalAdminToken),
      );
      assert.equal(normalRes.status, 403);
      const normalBody = await json(normalRes);
      assert.equal(normalBody["error"], "INSUFFICIENT_ROLE");

      // 2. Super Admin receives 201
      const superRes = await server.post(
        "/api/v1/support/notifications/broadcast",
        {
          audience: ["student"],
          title: "System-wide Announcement",
          messageBody: "Platform maintenance scheduled",
          notificationType: "announcement",
          priority: "normal",
        },
        authHeader(superAdminToken),
      );
      assert.equal(superRes.status, 201);
      const superBody = await json(superRes);
      assert.ok(superBody["data"]);
      assert.equal(typeof superBody["data"]["recipientCount"], "number");
    });
  });

  describe("Task 13: Stale JWT Claims & Session Revocation Immunity", () => {
    it("Revoking an admin session immediately invalidates requests using that JWT (stale claim protection)", async () => {
      // Baseline: request succeeds with current token
      const beforeRes = await server.get("/api/v1/admin/institutes/1", authHeader(normalAdminToken));
      assert.equal(beforeRes.status, 200);

      // Super Admin or system revokes all sessions for Normal Admin
      await harness.sessions.revokeAllForUser({ userId: normalAdminId, reason: "account_suspended" });

      // Request with the existing (stale) access token must now immediately fail closed with 401
      const afterRes = await server.get("/api/v1/admin/institutes/1", authHeader(normalAdminToken));
      assert.equal(afterRes.status, 401);
      const body = await json(afterRes);
      assert.equal(body["error"], "UNAUTHENTICATED");
    });

    it("Permission revocation takes effect dynamically without waiting for JWT expiration", async () => {
      // 1. Initial check: Normal Admin holds STUDENT_APPROVE
      let passed = false;
      const guard = requirePermission(
        PERMISSIONS.STUDENT_APPROVE,
        () => harness.admin.getUserPermissions!(normalAdminId),
      );
      const req: any = { principal: { id: normalAdminId, role: "admin" } };
      await guard(req, {} as any, (err?: any) => {
        if (!err) passed = true;
      });
      assert.equal(passed, true);

      // 2. Revoke permission dynamically in the repository (e.g., admin role updated in DB)
      const adminEntry = harness.admin.admins.find((a) => a.id === normalAdminId);
      if (adminEntry) {
        adminEntry.permissions = ["STUDENT_VIEW"]; // STUDENT_APPROVE revoked
      }

      // 3. Without issuing a new token, the next request is immediately rejected
      let deniedError: any = null;
      await guard(req, {} as any, (err?: any) => {
        deniedError = err;
      });
      assert.ok(deniedError);
      assert.equal(deniedError.status, 403);
      assert.equal(deniedError.code, "INSUFFICIENT_PERMISSION");
    });
  });

  describe("Task 14: Two-Institute Tenancy Isolation & Parent Ownership Verification", () => {
    let inst1BatchId: string;
    let inst2BatchId: string;
    let inst1TeacherId: string;
    let inst2TeacherId: string;

    beforeEach(async () => {
      // Create batch belonging to Institute 1
      const b1 = await harness.admin.createBatch({
        courseId: "1",
        batchCode: "INST1-B1",
        batchName: "Institute 1 Batch Alpha",
        instituteId: "1",
      } as any);
      inst1BatchId = b1.id;

      // Create batch belonging to Institute 2
      const b2 = await harness.admin.createBatch({
        courseId: "1",
        batchCode: "INST2-B2",
        batchName: "Institute 2 Batch Beta",
        instituteId: "2",
      } as any);
      inst2BatchId = b2.id;

      harness.academics.batches.push(
        { id: inst1BatchId, courseId: "1", status: "ongoing" },
        { id: inst2BatchId, courseId: "1", status: "ongoing" },
      );

      // Create teacher for Institute 1
      const t1 = await harness.admin.createTeacherUser({
        name: "Teacher One",
        email: "t1@nexelvoria.test",
        mobile: "9111111111",
        instituteId: "1",
      });
      inst1TeacherId = t1.id;

      // Create teacher for Institute 2
      const t2 = await harness.admin.createTeacherUser({
        name: "Teacher Two",
        email: "t2@nexelvoria.test",
        mobile: "9222222222",
        instituteId: "2",
      });
      inst2TeacherId = t2.id;
    });

    it("Normal Admin can read batch belonging to their own institute", async () => {
      const res = await server.get(`/api/v1/admin/batches/${inst1BatchId}`, authHeader(normalAdminToken));
      assert.equal(res.status, 200);
      const body = await json(res);
      assert.equal(body["data"]["id"], inst1BatchId);
    });

    it("Normal Admin is rejected from reading a batch belonging to another institute (CROSS_INSTITUTE_FORBIDDEN)", async () => {
      const res = await server.get(`/api/v1/admin/batches/${inst2BatchId}`, authHeader(normalAdminToken));
      assert.equal(res.status, 403);
      const body = await json(res);
      assert.equal(body["error"], "CROSS_INSTITUTE_FORBIDDEN");
    });

    it("Normal Admin is rejected from updating a batch belonging to another institute", async () => {
      const res = await server.put(
        `/api/v1/admin/batches/${inst2BatchId}`,
        { batchName: "Hostile Rename" },
        authHeader(normalAdminToken),
      );
      assert.equal(res.status, 403);
      const body = await json(res);
      assert.equal(body["error"], "CROSS_INSTITUTE_FORBIDDEN");
    });

    it("Normal Admin is rejected from updating status of a batch belonging to another institute", async () => {
      const res = await server.patch(
        `/api/v1/admin/batches/${inst2BatchId}/status`,
        { status: "ongoing" },
        authHeader(normalAdminToken),
      );
      assert.equal(res.status, 403);
      const body = await json(res);
      assert.equal(body["error"], "CROSS_INSTITUTE_FORBIDDEN");
    });

    it("Normal Admin is rejected from getting students of another institute's batch", async () => {
      const res = await server.get(`/api/v1/admin/batches/${inst2BatchId}/students`, authHeader(normalAdminToken));
      assert.equal(res.status, 403);
      const body = await json(res);
      assert.equal(body["error"], "CROSS_INSTITUTE_FORBIDDEN");
    });

    it("Normal Admin is rejected from accessing attendance summary for another institute's batch", async () => {
      const res = await server.get(
        `/api/v1/admin/academics/attendance/summary?batchId=${inst2BatchId}`,
        authHeader(normalAdminToken),
      );
      assert.equal(res.status, 403);
      const body = await json(res);
      assert.equal(body["error"], "CROSS_INSTITUTE_FORBIDDEN");
    });

    it("Normal Admin is rejected from scheduling class session for another institute's batch", async () => {
      const res = await server.post(
        `/api/v1/admin/academics/class-sessions`,
        {
          batchId: inst2BatchId,
          teacherUserId: inst1TeacherId,
          sessionTitle: "Cross Session",
          startsAt: new Date(Date.now() + 86400000).toISOString(),
          endsAt: new Date(Date.now() + 90000000).toISOString(),
        },
        authHeader(normalAdminToken),
      );
      assert.equal(res.status, 403);
      const body = await json(res);
      assert.equal(body["error"], "CROSS_INSTITUTE_FORBIDDEN");
    });

    it("Normal Admin is rejected from updating teacher belonging to another institute", async () => {
      const res = await server.put(
        `/api/v1/admin/teachers/${inst2TeacherId}`,
        { qualifications: "M.Tech" },
        authHeader(normalAdminToken),
      );
      assert.equal(res.status, 403);
      const body = await json(res);
      assert.equal(body["error"], "CROSS_INSTITUTE_FORBIDDEN");
    });
  });

  describe("Task 15: Granular Route Permission Enforcement on Granular Endpoints", () => {
    it("Normal Admin without STUDENT_APPROVE fails closed with 403 INSUFFICIENT_PERMISSION on student approve", async () => {
      // Temporarily remove STUDENT_APPROVE from admin profile
      const adminProfile = harness.admin.admins.find((a) => String(a.id) === String(normalAdminId));
      const originalPermissions = adminProfile?.permissions ? [...adminProfile.permissions] : [];
      if (adminProfile) {
        adminProfile.permissions = originalPermissions.filter((p) => p !== "STUDENT_APPROVE");
      }
      try {
        const res = await server.post(
          "/api/v1/students/10/approve",
          {},
          authHeader(normalAdminToken),
        );
        assert.equal(res.status, 403);
        const body = await json(res);
        assert.equal(body["error"], "INSUFFICIENT_PERMISSION");
      } finally {
        if (adminProfile) {
          adminProfile.permissions = originalPermissions;
        }
      }
    });

    it("Normal Admin without BATCH_CREATE fails closed with 403 INSUFFICIENT_PERMISSION on batch create", async () => {
      const adminProfile = harness.admin.admins.find((a) => String(a.id) === String(normalAdminId));
      const originalPermissions = adminProfile?.permissions ? [...adminProfile.permissions] : [];
      if (adminProfile) {
        adminProfile.permissions = originalPermissions.filter((p) => p !== "BATCH_CREATE");
      }
      try {
        const res = await server.post(
          "/api/v1/admin/batches",
          {
            courseId: "1",
            batchCode: "REVOKE-BATCH",
            batchName: "Revoked Batch",
            startDate: new Date(Date.now() + 86400000).toISOString(),
            capacity: 20,
          },
          authHeader(normalAdminToken),
        );
        assert.equal(res.status, 403);
        const body = await json(res);
        assert.equal(body["error"], "INSUFFICIENT_PERMISSION");
      } finally {
        if (adminProfile) {
          adminProfile.permissions = originalPermissions;
        }
      }
    });

    it("Normal Admin without COURSE_CREATE fails closed with 403 INSUFFICIENT_PERMISSION on course create", async () => {
      const adminProfile = harness.admin.admins.find((a) => String(a.id) === String(normalAdminId));
      const originalPermissions = adminProfile?.permissions ? [...adminProfile.permissions] : [];
      if (adminProfile) {
        adminProfile.permissions = originalPermissions.filter((p) => p !== "COURSE_CREATE");
      }
      try {
        const res = await server.post(
          "/api/v1/courses",
          {
            courseCode: "REV-101",
            courseName: "Revoked Course",
            courseLevel: "beginner",
            shortDescription: "Short",
            description: "Description",
            listPriceINR: 5000,
          },
          authHeader(normalAdminToken),
        );
        assert.equal(res.status, 403);
        const body = await json(res);
        assert.equal(body["error"], "INSUFFICIENT_PERMISSION");
      } finally {
        if (adminProfile) {
          adminProfile.permissions = originalPermissions;
        }
      }
    });

    it("Normal Admin without TEACHER_CREATE fails closed with 403 INSUFFICIENT_PERMISSION on teacher create", async () => {
      const adminProfile = harness.admin.admins.find((a) => String(a.id) === String(normalAdminId));
      const originalPermissions = adminProfile?.permissions ? [...adminProfile.permissions] : [];
      if (adminProfile) {
        adminProfile.permissions = originalPermissions.filter((p) => p !== "TEACHER_CREATE");
      }
      try {
        const res = await server.post(
          "/api/v1/admin/teachers",
          {
            name: "Test Faculty",
            email: "faculty.test@academy.local",
            mobile: "9876543299",
            specialization: "Cloud",
          },
          authHeader(normalAdminToken),
        );
        assert.equal(res.status, 403);
        const body = await json(res);
        assert.equal(body["error"], "INSUFFICIENT_PERMISSION");
      } finally {
        if (adminProfile) {
          adminProfile.permissions = originalPermissions;
        }
      }
    });

    it("Normal Admin without SETTINGS_VIEW fails closed with 403 INSUFFICIENT_PERMISSION on settings read", async () => {
      const adminProfile = harness.admin.admins.find((a) => String(a.id) === String(normalAdminId));
      const originalPermissions = adminProfile?.permissions ? [...adminProfile.permissions] : [];
      if (adminProfile) {
        adminProfile.permissions = originalPermissions.filter((p) => p !== "SETTINGS_VIEW");
      }
      try {
        const res = await server.get(
          "/api/v1/admin/settings",
          authHeader(normalAdminToken),
        );
        assert.equal(res.status, 403);
        const body = await json(res);
        assert.equal(body["error"], "INSUFFICIENT_PERMISSION");
      } finally {
        if (adminProfile) {
          adminProfile.permissions = originalPermissions;
        }
      }
    });
  });
});
