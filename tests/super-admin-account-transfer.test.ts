import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

import { createApp } from "../src/app";
import { issueAccessToken } from "../src/modules/auth/token.service";
import { createAuthenticate } from "../src/middleware/authenticate.middleware";
import { getSessionStatus } from "../src/modules/auth/session.types";
import { hashPassword } from "../src/modules/auth/password.service";
import { hashOtpCode } from "../src/modules/auth/otp.service";
import { createTestHarness, type TestHarness } from "./fakes";
import { startServer, type TestServer } from "./helpers/server";

const json = async (res: Response): Promise<any> => (await res.json()) as any;

describe("SEC: Super Admin Account Update & Ownership Transfer Endpoints", () => {
  let harness: TestHarness;
  let server: TestServer;
  let superAdminUserId: string;
  let adminUserId: string;
  let studentUserId: string;
  let originalPassword = "SuperPassword@123";
  let superAdminSessionId: string;

  before(async () => {
    harness = createTestHarness();

    // 1. Create Super Admin User
    const superAdminUser = await harness.users.create({
      name: "Original SuperAdmin",
      email: "original.super@nexelvoria.com",
      mobile: "9876543201",
      role: "super_admin",
      status: "active",
    });
    superAdminUserId = superAdminUser.id;

    // Create password credential for Super Admin
    const superAdminHash = await hashPassword(originalPassword);
    await harness.credentials.create({
      userId: superAdminUserId,
      passwordHash: superAdminHash,
    });

    // Populate fake admin profile in fake repo
    harness.admin.superAdminProfile = {
      id: superAdminUserId,
      publicUserId: `usr-super-${superAdminUserId}`,
      name: superAdminUser.name,
      email: superAdminUser.email,
      mobile: superAdminUser.mobile,
      employeeCode: "SUPER-ROOT-01",
      role: "super_admin",
      adminLevel: "super_admin",
      createdAt: superAdminUser.createdAt,
      updatedAt: superAdminUser.createdAt,
    };

    // 2. Create Normal Admin User
    const adminUser = await harness.users.create({
      name: "Normal Admin",
      email: "normal.admin@nexelvoria.com",
      mobile: "9876543202",
      role: "admin",
      status: "active",
    });
    adminUserId = adminUser.id;

    // 3. Create Student User
    const studentUser = await harness.users.create({
      name: "Regular Student",
      email: "regular.student@nexelvoria.com",
      mobile: "9876543203",
      role: "student",
      status: "active",
    });
    studentUserId = studentUser.id;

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

  after(async () => {
    await server.close();
  });

  const getSuperAdminToken = async () => {
    const session = await harness.sessions.create({
      userId: superAdminUserId,
      refreshTokenHash: Buffer.alloc(64, 1).toString("hex"),
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    });
    superAdminSessionId = session.sessionId;

    const { token } = issueAccessToken({
      userId: superAdminUserId,
      role: "super_admin",
      sessionId: session.sessionId,
    });
    return token;
  };

  const getAdminToken = async () => {
    const session = await harness.sessions.create({
      userId: adminUserId,
      refreshTokenHash: Buffer.alloc(64, 2).toString("hex"),
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    });
    const { token } = issueAccessToken({
      userId: adminUserId,
      role: "admin",
      sessionId: session.sessionId,
    });
    return token;
  };

  const getStudentToken = async () => {
    const session = await harness.sessions.create({
      userId: studentUserId,
      refreshTokenHash: Buffer.alloc(64, 3).toString("hex"),
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    });
    const { token } = issueAccessToken({
      userId: studentUserId,
      role: "student",
      sessionId: session.sessionId,
    });
    return token;
  };

  describe("1. Fetch Super Admin Account (GET /super-admin/account)", () => {
    it("returns 401 for unauthenticated request", async () => {
      const res = await server.get("/api/v1/super-admin/account");
      assert.equal(res.status, 401);
    });

    it("returns 403 when called by normal admin", async () => {
      const token = await getAdminToken();
      const res = await server.get("/api/v1/super-admin/account", {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 403);
    });

    it("returns 403 when called by student", async () => {
      const token = await getStudentToken();
      const res = await server.get("/api/v1/super-admin/account", {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 403);
    });

    it("returns 200 with singleton Super Admin account details", async () => {
      const token = await getSuperAdminToken();
      const res = await server.get("/api/v1/super-admin/account", {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
      const body = await json(res);
      assert.equal(body.data.id, superAdminUserId);
      assert.equal(body.data.email, "original.super@nexelvoria.com");
      assert.equal(body.data.role, "super_admin");
      assert.equal(body.data.adminLevel, "super_admin");
    });
  });

  describe("2. Profile Updates & Password Re-Auth (PUT /super-admin/account/profile)", () => {
    it("rejects profile update when current password is wrong (401)", async () => {
      const token = await getSuperAdminToken();
      const res = await server.put(
        "/api/v1/super-admin/account/profile",
        {
          name: "Updated Name",
          mobile: "9876543209",
          currentPassword: "WrongPassword@999",
        },
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      assert.equal(res.status, 401);
      const body = await json(res);
      assert.equal(body.error, "INVALID_CREDENTIALS");
    });

    it("rejects profile update when mobile number is duplicate (409)", async () => {
      const token = await getSuperAdminToken();
      const res = await server.put(
        "/api/v1/super-admin/account/profile",
        {
          name: "Updated Name",
          mobile: "9876543202", // Already belongs to normal.admin
          currentPassword: originalPassword,
        },
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      assert.equal(res.status, 409);
      const body = await json(res);
      assert.equal(body.error, "DUPLICATE_MOBILE");
    });

    it("updates profile with valid password and preserves account identity", async () => {
      const token = await getSuperAdminToken();
      const res = await server.put(
        "/api/v1/super-admin/account/profile",
        {
          name: "Dr. Rajeshwar SuperAdmin",
          mobile: "9876543299",
          employeeCode: "SUPER-EXEC-01",
          currentPassword: originalPassword,
        },
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      assert.equal(res.status, 200);
      const body = await json(res);
      assert.equal(body.data.name, "Dr. Rajeshwar SuperAdmin");
      assert.equal(body.data.mobile, "9876543299");
      assert.equal(body.data.employeeCode, "SUPER-EXEC-01");
      assert.equal(body.data.id, superAdminUserId); // Persistent identity preserved!
    });
  });

  describe("3. Change Password (POST /super-admin/account/change-password)", () => {
    it("rejects wrong current password with 401", async () => {
      const token = await getSuperAdminToken();
      const res = await server.post(
        "/api/v1/super-admin/account/change-password",
        {
          currentPassword: "BadPassword@000",
          newPassword: "NewSecretPassword@2026",
          confirmPassword: "NewSecretPassword@2026",
        },
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      assert.equal(res.status, 401);
    });

    it("rejects confirmation mismatch with 422", async () => {
      const token = await getSuperAdminToken();
      const res = await server.post(
        "/api/v1/super-admin/account/change-password",
        {
          currentPassword: originalPassword,
          newPassword: "NewSecretPassword@2026",
          confirmPassword: "DifferentPassword@2026",
        },
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      assert.equal(res.status, 422);
    });

    it("rejects weak password that violates policy with 422", async () => {
      const token = await getSuperAdminToken();
      const res = await server.post(
        "/api/v1/super-admin/account/change-password",
        {
          currentPassword: originalPassword,
          newPassword: "weakpassword", // No uppercase, no special, no digit
          confirmPassword: "weakpassword",
        },
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      assert.equal(res.status, 422);
    });

    it("successfully changes password with valid current password and policy-compliant new password", async () => {
      const token = await getSuperAdminToken();
      const newSecret = "UpdatedSuperPass#2026";
      const res = await server.post(
        "/api/v1/super-admin/account/change-password",
        {
          currentPassword: originalPassword,
          newPassword: newSecret,
          confirmPassword: newSecret,
        },
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      assert.equal(res.status, 200);
      const body = await json(res);
      assert.equal(body.data.success, true);

      // Verify that the new password is now the active one
      originalPassword = newSecret;
    });
  });

  describe("4. 2-Step Email Change (Request OTP & Verify)", () => {
    const targetNewEmail = "fresh.super.email@nexelvoria.com";

    it("rejects email change request with wrong password (401)", async () => {
      const token = await getSuperAdminToken();
      const res = await server.post(
        "/api/v1/super-admin/account/request-email-change",
        {
          newEmail: targetNewEmail,
          currentPassword: "WrongPassword@999",
        },
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      assert.equal(res.status, 401);
    });

    it("rejects email change request when target email is duplicate (409)", async () => {
      const token = await getSuperAdminToken();
      const res = await server.post(
        "/api/v1/super-admin/account/request-email-change",
        {
          newEmail: "normal.admin@nexelvoria.com", // Already in use
          currentPassword: originalPassword,
        },
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      assert.equal(res.status, 409);
      const body = await json(res);
      assert.equal(body.error, "DUPLICATE_EMAIL");
    });

    it("issues OTP challenge for new email when current password is verified", async () => {
      const token = await getSuperAdminToken();
      const res = await server.post(
        "/api/v1/super-admin/account/request-email-change",
        {
          newEmail: targetNewEmail,
          currentPassword: originalPassword,
        },
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      assert.equal(res.status, 200);
      const body = await json(res);
      assert.equal(body.data.accepted, true);

      // Inspect fake OTP store to retrieve challenge
      const latestChallenge = await harness.otpChallenges.findLatestByUser(superAdminUserId, "email_change");
      assert.ok(latestChallenge, "challenge exists in store");
      assert.equal(latestChallenge.purpose, "email_change");
    });

    it("rejects verify email change with invalid OTP (400)", async () => {
      const token = await getSuperAdminToken();
      const res = await server.post(
        "/api/v1/super-admin/account/verify-email-change",
        {
          newEmail: targetNewEmail,
          code: "999999", // Wrong code
          currentPassword: originalPassword,
        },
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      assert.equal(res.status, 400);
    });

    it("verifies OTP and completes email switch", async () => {
      const token = await getSuperAdminToken();
      const challenge = await harness.otpChallenges.findActiveByUser(superAdminUserId, "email_change");
      assert.ok(challenge);
      harness.otpChallenges.seed({ ...challenge, codeHash: hashOtpCode("123456") });

      const res = await server.post(
        "/api/v1/super-admin/account/verify-email-change",
        {
          newEmail: targetNewEmail,
          code: "123456",
          currentPassword: originalPassword,
        },
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      assert.equal(res.status, 200);
      const body = await json(res);
      assert.equal(body.data.email, targetNewEmail);
      assert.equal(body.data.id, superAdminUserId); // Identity preserved
    });
  });

  describe("5. Complete Ownership Transfer Workflow", () => {
    const successorName = "Dr. Vikram Sarabhai";
    const successorEmail = "vikram.sarabhai@nexelvoria.com";
    const successorMobile = "9876599887";
    const successorEmpCode = "SUPER-002";
    const successorPassword = "SuccessorRootPassword#2026";
    let transferOtp: string;

    it("rejects transfer initiation with incorrect current password (401)", async () => {
      const token = await getSuperAdminToken();
      const res = await server.post(
        "/api/v1/super-admin/account/transfer/initiate",
        {
          newOwnerName: successorName,
          newOwnerEmail: successorEmail,
          newOwnerMobile: successorMobile,
          newOwnerEmployeeCode: successorEmpCode,
          currentPassword: "BadCurrentPassword!123",
        },
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      assert.equal(res.status, 401);
    });

    it("rejects transfer initiation when target email is duplicate (409)", async () => {
      const token = await getSuperAdminToken();
      const res = await server.post(
        "/api/v1/super-admin/account/transfer/initiate",
        {
          newOwnerName: successorName,
          newOwnerEmail: "normal.admin@nexelvoria.com", // Duplicate
          newOwnerMobile: successorMobile,
          currentPassword: originalPassword,
        },
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      assert.equal(res.status, 409);
      const body = await json(res);
      assert.equal(body.error, "DUPLICATE_EMAIL");
    });

    it("initiates ownership transfer and issues security OTP to new owner", async () => {
      const token = await getSuperAdminToken();
      const res = await server.post(
        "/api/v1/super-admin/account/transfer/initiate",
        {
          newOwnerName: successorName,
          newOwnerEmail: successorEmail,
          newOwnerMobile: successorMobile,
          newOwnerEmployeeCode: successorEmpCode,
          currentPassword: originalPassword,
        },
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      assert.equal(res.status, 200);
      const body = await json(res);
      assert.equal(body.data.accepted, true);
      assert.equal(body.data.newOwnerEmail, successorEmail);

      const challenge = await harness.otpChallenges.findActiveByUser(superAdminUserId, "ownership_transfer");
      assert.ok(challenge, "ownership_transfer challenge issued");
      harness.otpChallenges.seed({ ...challenge, codeHash: hashOtpCode("654321") });
      transferOtp = "654321";
    });

    it("rejects complete transfer with invalid OTP (400)", async () => {
      const res = await server.post("/api/v1/super-admin/account/transfer/complete", {
        newOwnerEmail: successorEmail,
        code: "000000", // Wrong code
        newOwnerName: successorName,
        newOwnerMobile: successorMobile,
        newOwnerEmployeeCode: successorEmpCode,
        newPassword: successorPassword,
      });
      assert.equal(res.status, 400);
    });

    it("completes ownership transfer, sets new owner password, revokes sessions and preserves singleton", async () => {
      // 1. Verify old session is currently active before transfer
      const oldSession = await harness.sessions.findBySessionId(superAdminSessionId);
      assert.ok(oldSession);
      assert.equal(getSessionStatus(oldSession), "active");

      // 2. Complete transfer
      const res = await server.post("/api/v1/super-admin/account/transfer/complete", {
        newOwnerEmail: successorEmail,
        code: transferOtp,
        newOwnerName: successorName,
        newOwnerMobile: successorMobile,
        newOwnerEmployeeCode: successorEmpCode,
        newPassword: successorPassword,
      });
      assert.equal(res.status, 200);
      const body = await json(res);
      assert.equal(body.data.success, true);

      // 3. Verify ALL previous sessions are revoked immediately!
      const revokedSession = await harness.sessions.findBySessionId(superAdminSessionId);
      assert.ok(revokedSession);
      assert.equal(getSessionStatus(revokedSession), "revoked");

      // 4. Verify Super Admin profile now reflects new owner in-place
      const updatedProfile = await harness.admin.getSuperAdminProfile(superAdminUserId);
      assert.ok(updatedProfile);
      assert.equal(updatedProfile.id, superAdminUserId); // Preserves exact same UserId!
      assert.equal(updatedProfile.name, successorName);
      assert.equal(updatedProfile.email, successorEmail);
      assert.equal(updatedProfile.mobile, successorMobile);
      assert.equal(updatedProfile.role, "super_admin");
      assert.equal(updatedProfile.adminLevel, "super_admin");

      // 5. Old token should now be rejected as unauthenticated
      const oldToken = issueAccessToken({
        userId: superAdminUserId,
        role: "super_admin",
        sessionId: superAdminSessionId,
      }).token;
      const rejectedRes = await server.get("/api/v1/super-admin/account", {
        headers: { Authorization: `Bearer ${oldToken}` },
      });
      assert.equal(rejectedRes.status, 401, "revoked session token fails authentication");

      // 6. New owner can now log in via /auth/login with new password
      const loginRes = await server.post("/api/v1/auth/login", {
        identifier: successorEmail,
        password: successorPassword,
      });
      assert.equal(loginRes.status, 200, "new owner logs in successfully");
      const loginBody = await json(loginRes);
      assert.equal(loginBody.data.user.role, "super_admin");
      assert.equal(loginBody.data.user.email, successorEmail);

      // 7. Old owner password is dead and fails authentication
      const oldLoginRes = await server.post("/api/v1/auth/login", {
        identifier: successorEmail,
        password: originalPassword,
      });
      assert.equal(oldLoginRes.status, 401, "old password cannot authenticate");
    });
  });
});
