import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import { createTestHarness, type TestHarness } from "./fakes";
import { createApp } from "../src/app";
import { createAuthenticate } from "../src/middleware/authenticate.middleware";
import { json, startServer, type TestServer } from "./helpers/server";
import { issueAccessToken } from "../src/modules/auth/token.service";
import { hashPassword } from "../src/modules/auth/password.service";
import { ApiError } from "../src/utils/api-error";
import { HttpStatus } from "../src/utils/http-status";
import { createAdminService } from "../src/modules/admin/admin.service";
import { SqlServerAdminRepository } from "../src/modules/admin/sqlserver-admin.repository";

describe("Normal Admin Fail-Closed Protection (Institute Tenancy Unavailable)", () => {
  let harness: TestHarness;
  let server: TestServer;
  const PASSWORD = "Password@123!";

  beforeEach(async () => {
    harness = createTestHarness();

    // Explicitly configure harness to represent an environment where the admin role exists
    // BUT multi-institute tenancy / mandatory institute assignment is NOT provisioned.
    harness.admin.supportsInstituteTenancy = false;

    // Seed the real roles including admin and super_admin
    harness.admin.roles = [
      { id: "1", roleCode: "student", roleName: "Student", description: "", isSystemRole: true, isActive: true, permissions: [], createdAt: new Date().toISOString() },
      { id: "2", roleCode: "super_admin", roleName: "Super Admin", description: "", isSystemRole: true, isActive: true, permissions: [], createdAt: new Date().toISOString() },
      { id: "3", roleCode: "admin", roleName: "Admin", description: "", isSystemRole: true, isActive: true, permissions: [], createdAt: new Date().toISOString() },
      { id: "4", roleCode: "teacher", roleName: "Teacher", description: "", isSystemRole: true, isActive: true, permissions: [], createdAt: new Date().toISOString() },
    ];

    const authenticate = createAuthenticate({
      studentAccess: null,
      sessions: () => harness.sessions,
    });

    const app = createApp({
      container: harness.container,
      authenticate,
    });

    server = await startServer(app);
  });

  afterEach(async () => {
    await server.close();
  });

  const bearer = (token: string) => ({
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
  });

  const getToken = async (userId: string, role: string) => {
    const session = await harness.sessions.create({
      userId,
      refreshTokenHash: Buffer.alloc(64, 1).toString("hex"),
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    });
    return issueAccessToken({
      userId,
      role: role as any,
      sessionId: session.sessionId,
    }).token;
  };

  it("1. Normal Admin creation is blocked when institute assignment is unsupported (HTTP 422)", async () => {
    const superAdminUser = await harness.users.create({
      name: "Super Administrator",
      email: "superadmin@nexelvoria.com",
      mobile: "9000000001",
      role: "super_admin",
      status: "active",
    });
    const superAdminToken = await getToken(superAdminUser.id, "super_admin");

    // Super Admin attempts to create a Normal Admin account
    const res = await server.post(
      "/api/v1/super-admin/admins",
      {
        name: "Branch Admin",
        email: "branch.admin@nexelvoria.com",
        mobile: "9876543210",
        department: "General",
      },
      bearer(superAdminToken),
    );

    assert.equal(res.status, 422);
    const body = await json(res);
    assert.equal(body["error"], "INSTITUTE_TENANCY_UNAVAILABLE");
    assert.ok(
      String(body["message"]).includes("mandatory institute assignment and isolation schema have not been provisioned"),
    );

    // Verify zero normal admin accounts were persisted
    assert.equal(harness.admin.admins.length, 0);
  });

  it("2. AdminService.createAdmin and SqlServerAdminRepository fail closed when institute tenancy is unsupported", async () => {
    // SqlServerAdminRepository advertises supportsInstituteTenancy = true when schema is provisioned
    const sqlRepo = new SqlServerAdminRepository({} as any);
    assert.equal(sqlRepo.supportsInstituteTenancy, true);

    // AdminService refuses to create admin accounts when repository or config has supportsInstituteTenancy = false
    const adminService = createAdminService({
      admin: harness.admin, // harness.admin has supportsInstituteTenancy = false
    });

    await assert.rejects(
      () =>
        adminService.createAdmin("1", {
          name: "Direct Service Admin",
          email: "direct.svc@nexelvoria.com",
          mobile: "9876543211",
          department: "General",
        }),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal((err as ApiError).status, 422);
        assert.equal((err as ApiError).code, "INSTITUTE_TENANCY_UNAVAILABLE");
        return true;
      },
    );
  });

  it("3. Normal Admin authentication fails closed when institute isolation is unavailable (HTTP 403)", async () => {
    // A pre-existing normal admin account
    const adminUser = await harness.users.create({
      name: "Existing Admin",
      email: "existing.admin@nexelvoria.com",
      mobile: "9000000002",
      role: "admin",
      status: "active",
    });
    await harness.credentials.create({
      userId: adminUser.id,
      passwordHash: await hashPassword(PASSWORD),
    });

    const loginRes = await server.post("/api/v1/auth/login", {
      identifier: "existing.admin@nexelvoria.com",
      password: PASSWORD,
    });

    assert.equal(loginRes.status, 403);
    const body = await json(loginRes);
    assert.equal(body["error"], "INSTITUTE_ACCESS_RESTRICTED");
    assert.ok(String(body["message"]).includes("Normal Admin sign-in is disabled"));
  });

  it("4. Existing Normal Admin cannot perform institute-dependent operations on /admin/* (HTTP 403)", async () => {
    // Even if an admin possessed an existing access token
    const adminUser = await harness.users.create({
      name: "Rogue Admin",
      email: "rogue.admin@nexelvoria.com",
      mobile: "9000000003",
      role: "admin",
      status: "active",
    });
    const adminToken = await getToken(adminUser.id, "admin");

    // Normal Admin attempts to call institute-dependent endpoints
    const statsRes = await server.get("/api/v1/admin/stats", bearer(adminToken));
    assert.equal(statsRes.status, 403);
    assert.equal((await json(statsRes))["error"], "INSTITUTE_ACCESS_RESTRICTED");

    const batchesRes = await server.get("/api/v1/admin/batches", bearer(adminToken));
    assert.equal(batchesRes.status, 403);
    assert.equal((await json(batchesRes))["error"], "INSTITUTE_ACCESS_RESTRICTED");

    const settingsRes = await server.get("/api/v1/admin/settings", bearer(adminToken));
    assert.equal(settingsRes.status, 403);
    assert.equal((await json(settingsRes))["error"], "INSTITUTE_ACCESS_RESTRICTED");
  });

  it("5. Super Admin system-wide operations remain 100% functional and unaffected", async () => {
    const superAdminUser = await harness.users.create({
      name: "Global Super Admin",
      email: "globalsuper@nexelvoria.com",
      mobile: "9000000004",
      role: "super_admin",
      status: "active",
    });
    const superAdminToken = await getToken(superAdminUser.id, "super_admin");

    // Super Admin accesses the same /admin/stats endpoint
    const statsRes = await server.get("/api/v1/admin/stats", bearer(superAdminToken));
    assert.equal(statsRes.status, 200);

    // Super Admin accesses /admin/batches endpoint
    const batchesRes = await server.get("/api/v1/admin/batches", bearer(superAdminToken));
    assert.equal(batchesRes.status, 200);

    // Super Admin accesses /admin/settings endpoint
    const settingsRes = await server.get("/api/v1/admin/settings", bearer(superAdminToken));
    assert.equal(settingsRes.status, 200);

    // Super Admin accesses /super-admin/admins endpoint
    const listAdminsRes = await server.get("/api/v1/super-admin/admins", bearer(superAdminToken));
    assert.equal(listAdminsRes.status, 200);
  });

  it("6. Missing institute schema cannot result in unrestricted Normal Admin access across institutes", async () => {
    const adminService = createAdminService({
      admin: harness.admin,
      supportsInstituteTenancy: false,
    });

    // Attempt direct service creation
    await assert.rejects(
      () =>
        adminService.createAdmin("super-1", {
          name: "Unassigned Admin",
          email: "unassigned@nexelvoria.com",
          mobile: "9876543299",
        }),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal((err as ApiError).status, HttpStatus.UNPROCESSABLE_ENTITY);
        assert.equal((err as ApiError).code, "INSTITUTE_TENANCY_UNAVAILABLE");
        return true;
      },
    );
  });
});
