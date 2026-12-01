import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import { createTestHarness, type TestHarness } from "./fakes";
import { createApp } from "../src/app";
import { createAuthenticate } from "../src/middleware/authenticate.middleware";
import { json, startServer, type TestServer } from "./helpers/server";
import { issueAccessToken } from "../src/modules/auth/token.service";
import { HttpStatus } from "../src/utils/http-status";

describe("Institute Multi-Tenancy & Normal Admin Isolation", () => {
  let harness: TestHarness;
  let server: TestServer;

  beforeEach(async () => {
    harness = createTestHarness();
    harness.admin.supportsInstituteTenancy = true;

    // Seed test institutes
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
        name: "Nexelvoria North Satellite",
        isActive: false, // inactive institute
        createdAt: new Date().toISOString(),
      },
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
    },
  });

  const getToken = async (userId: string, role: string, instituteId?: string) => {
    const session = await harness.sessions.create({
      userId,
      refreshTokenHash: Buffer.alloc(64, 1).toString("hex"),
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
    });
    return issueAccessToken({
      userId,
      role: role as any,
      sessionId: session.sessionId,
      instituteId,
    }).token;
  };

  it("Super Admin can view institutes and create a new institute", async () => {
    const superAdminToken = await getToken("1", "super_admin");

    // List institutes
    const listRes = await server.get("/api/v1/super-admin/institutes", bearer(superAdminToken));
    assert.equal(listRes.status, HttpStatus.OK);
    const listBody = (await json(listRes)) as { data: any[] };
    assert.equal(listBody.data.length, 2);

    // Create institute
    const createRes = await server.post(
      "/api/v1/super-admin/institutes",
      {
        code: "NXA003",
        name: "Nexelvoria South Branch",
      },
      bearer(superAdminToken),
    );
    assert.equal(createRes.status, HttpStatus.CREATED);
    const createBody = (await json(createRes)) as { data: { code: string; name: string } };
    assert.equal(createBody.data.code, "NXA003");
  });

  it("Normal Admin creation without mandatory instituteId fails with 422 INSTITUTE_REQUIRED", async () => {
    const superAdminToken = await getToken("1", "super_admin");

    const res = await server.post(
      "/api/v1/super-admin/admins",
      {
        name: "Ramesh Kumar",
        email: "ramesh@example.com",
        mobile: "9876543210",
        department: "Academics",
        // instituteId omitted
      },
      bearer(superAdminToken),
    );

    assert.equal(res.status, HttpStatus.UNPROCESSABLE_ENTITY);
    const body = (await json(res)) as { error: string; message: string };
    assert.equal(body.error, "INSTITUTE_REQUIRED");
  });

  it("Normal Admin creation with non-existent instituteId fails with 404 INSTITUTE_NOT_FOUND", async () => {
    const superAdminToken = await getToken("1", "super_admin");

    const res = await server.post(
      "/api/v1/super-admin/admins",
      {
        name: "Ramesh Kumar",
        email: "ramesh@example.com",
        mobile: "9876543210",
        department: "Academics",
        instituteId: "9999",
      },
      bearer(superAdminToken),
    );

    assert.equal(res.status, HttpStatus.NOT_FOUND);
    const body = (await json(res)) as { error: string };
    assert.equal(body.error, "INSTITUTE_NOT_FOUND");
  });

  it("Normal Admin creation with inactive instituteId fails with 403 INSTITUTE_INACTIVE", async () => {
    const superAdminToken = await getToken("1", "super_admin");

    const res = await server.post(
      "/api/v1/super-admin/admins",
      {
        name: "Ramesh Kumar",
        email: "ramesh@example.com",
        mobile: "9876543210",
        department: "Academics",
        instituteId: "2", // inactive institute
      },
      bearer(superAdminToken),
    );

    assert.equal(res.status, HttpStatus.FORBIDDEN);
    const body = (await json(res)) as { error: string };
    assert.equal(body.error, "INSTITUTE_INACTIVE");
  });

  it("Normal Admin creation with valid active instituteId succeeds", async () => {
    const superAdminToken = await getToken("1", "super_admin");

    const res = await server.post(
      "/api/v1/super-admin/admins",
      {
        name: "Priya Sharma",
        email: "priya@example.com",
        mobile: "9876543211",
        department: "Academics",
        instituteId: "1",
      },
      bearer(superAdminToken),
    );

    assert.equal(res.status, HttpStatus.CREATED);
    const body = (await json(res)) as { data: { id: string; name: string; instituteId?: string } };
    assert.equal(body.data.name, "Priya Sharma");
    assert.equal(body.data.instituteId, "1");
  });

  it("Normal Admin attempting cross-institute access is blocked with 403 CROSS_INSTITUTE_FORBIDDEN", async () => {
    // Normal admin assigned to institute "1"
    const normalAdminToken = await getToken("10", "admin", "1");

    // Attempt to query batches for institute "2"
    const res = await server.get("/api/v1/admin/batches?instituteId=2", bearer(normalAdminToken));

    assert.equal(res.status, HttpStatus.FORBIDDEN);
    const body = (await json(res)) as { error: string };
    assert.equal(body.error, "CROSS_INSTITUTE_FORBIDDEN");
  });

  it("Normal Admin within their own institute operates normally", async () => {
    const normalAdminToken = await getToken("10", "admin", "1");

    const res = await server.get("/api/v1/admin/batches", bearer(normalAdminToken));

    assert.equal(res.status, HttpStatus.OK);
    const body = (await json(res)) as { data: any[] };
    assert.ok(Array.isArray(body.data));
  });

  it("Super Admin bypasses institute restrictions unconditionally", async () => {
    const superAdminToken = await getToken("1", "super_admin");

    // Super Admin can query any institute's batches without restriction
    const res = await server.get("/api/v1/admin/batches?instituteId=2", bearer(superAdminToken));

    assert.equal(res.status, HttpStatus.OK);
  });
});
