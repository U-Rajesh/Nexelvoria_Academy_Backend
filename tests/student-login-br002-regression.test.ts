import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { Router, type RequestHandler } from "express";

import { createApp } from "../src/app";
import { createAuthenticate } from "../src/middleware/authenticate.middleware";
import { createRateLimiter } from "../src/middleware/rate-limit.middleware";
import { createLoginService } from "../src/modules/auth/login.service";
import { createOtpService } from "../src/modules/auth/otp.service";
import type { OtpDeliveryPort, OtpDeliveryRequest, OtpDeliveryResult } from "../src/modules/auth/otp.delivery";
import { hashPassword } from "../src/modules/auth/password.service";
import { createRefreshService } from "../src/modules/auth/refresh.service";
import { generateRefreshToken, hashRefreshToken, issueAccessToken } from "../src/modules/auth/token.service";
import { createVerificationService } from "../src/modules/auth/verification.service";
import { createStudentAccessResolver } from "../src/modules/students/student-access";
import { createDevAuthRoutes } from "../dev/auth.dev.routes";
import { createTestHarness, type TestHarness } from "./fakes";
import { json, startServer, type TestServer } from "./helpers/server";

class RecordingDelivery implements OtpDeliveryPort {
  readonly channel = "email" as const;
  readonly sent: OtpDeliveryRequest[] = [];

  async send(request: OtpDeliveryRequest): Promise<OtpDeliveryResult> {
    this.sent.push(request);
    return { delivered: true };
  }

  get lastCode(): string {
    const last = this.sent[this.sent.length - 1];
    assert.ok(last !== undefined, "no OTP was delivered");
    return last.code;
  }
}

const PASSWORD = "Password@123";

const PROFILE = {
  collegeName: "JNTU Hyderabad",
  degreeBranch: "B.Tech CSE",
  passingYear: "2025",
  courseInterestedIn: "Full Stack Development",
  dateOfBirth: "2003-04-12",
  gender: "male" as const,
  fullAddress: "12-3-45 Ameerpet, Hyderabad, Telangana 500016",
};

const permissive = (): RequestHandler =>
  createRateLimiter({ windowMs: 60_000, limit: 500, message: "test limiter" });

describe("BR-002 Student Authentication Policy & Staff Regression Suite", () => {
  let h: TestHarness;
  let delivery: RecordingDelivery;
  let server: TestServer;
  let loginService: ReturnType<typeof createLoginService>;
  let refreshService: ReturnType<typeof createRefreshService>;

  const buildApp = () => {
    const otp = createOtpService({
      challenges: h.container.repositories.otpChallenges,
      delivery,
    });

    const verification = createVerificationService({
      otp,
      users: h.container.repositories.users,
      students: h.container.repositories.students,
    });

    loginService = createLoginService({
      get users() {
        return h.container.repositories.users;
      },
      get credentials() {
        return h.container.repositories.credentials;
      },
      get sessions() {
        return h.container.repositories.sessions;
      },
      get students() {
        return h.container.repositories.students;
      },
      maxFailedLoginAttempts: 5,
    });

    refreshService = createRefreshService({
      get users() {
        return h.container.repositories.users;
      },
      get sessions() {
        return h.container.repositories.sessions;
      },
      get students() {
        return h.container.repositories.students;
      },
    });

    const extraV1Routes = Router();
    extraV1Routes.use(
      "/auth",
      createDevAuthRoutes({
        deps: {
          get users() {
            return h.container.repositories.users;
          },
          get credentials() {
            return h.container.repositories.credentials;
          },
          get students() {
            return h.container.repositories.students;
          },
        },
        verification,
        login: loginService,
        rateLimiter: permissive(),
        otpRateLimiter: permissive(),
        loginRateLimiter: permissive(),
      }),
    );

    return createApp({
      container: h.container,
      extraV1Routes,
      authenticate: createAuthenticate({
        sessions: () => h.sessions,
        studentAccess: createStudentAccessResolver(() => h.students),
      }),
    });
  };

  const seedAccount = async (opts: {
    email: string;
    mobile: string;
    role: "student" | "admin" | "super_admin" | "teacher";
    status?: "pending" | "active" | "suspended" | "deactivated";
    verified?: boolean;
    approval?: "pending" | "approved" | "rejected";
  }) => {
    const user = await h.users.create({
      name: `User ${opts.role}`,
      email: opts.email,
      mobile: opts.mobile,
      role: opts.role,
      status: opts.status ?? (opts.role === "student" ? "pending" : "active"),
    });

    await h.credentials.create({
      userId: user.id,
      passwordHash: await hashPassword(PASSWORD),
    });

    if (opts.role === "student") {
      await h.students.createForUser(user.id, PROFILE);
      if (opts.verified) {
        await h.students.markVerified(user.id, "email");
      }
      if (opts.approval && opts.approval !== "pending") {
        await h.students.recordApprovalDecision(user.id, {
          status: opts.approval,
          decidedByUserId: "admin-system",
          decidedAt: new Date().toISOString(),
        });
      }
    }

    return user;
  };

  const loginApi = (identifier: string, password = PASSWORD) =>
    server.post("/api/v1/auth/login", { identifier, password });

  before(async () => {
    h = createTestHarness();
    delivery = new RecordingDelivery();
    server = await startServer(buildApp());
  });

  after(async () => {
    await server.close();
  });

  beforeEach(() => {
    h.reset();
    delivery.sent.length = 0;
  });

  // 1 & 2. Email-verified pending student receives HTTP 403, correct error code and message
  it("1 & 2: Email-verified pending student receives HTTP 403, ACCOUNT_PENDING_APPROVAL, and exact BR-002 message", async () => {
    await seedAccount({
      email: "pending.student@test.local",
      mobile: "9876500001",
      role: "student",
      verified: true,
      approval: "pending",
    });

    const res = await loginApi("pending.student@test.local");
    assert.equal(res.status, 403, "Status must be HTTP 403 Forbidden");

    const body = await json(res);
    assert.equal(body["error"], "ACCOUNT_PENDING_APPROVAL", "Error code must be ACCOUNT_PENDING_APPROVAL");
    assert.equal(
      body["message"],
      "Your email is verified and your registration is awaiting administrator approval.",
      "Message must match approved requirement verbatim",
    );
  });

  // 3 & 4. No access token and no refresh token issued
  it("3 & 4: Pending student login response contains NO access token and NO refresh token", async () => {
    await seedAccount({
      email: "notoken.student@test.local",
      mobile: "9876500002",
      role: "student",
      verified: true,
      approval: "pending",
    });

    const res = await loginApi("notoken.student@test.local");
    const body = await json(res);

    assert.equal(body["data"], undefined, "Data field must be undefined on refusal");
    assert.equal(body["token"], undefined, "No access token in response");
    assert.equal(body["refreshToken"], undefined, "No refresh token in response");
  });

  // 5. No authenticated session creation in session repository
  it("5: No authenticated session is created in the database when pending student login is refused", async () => {
    const student = await seedAccount({
      email: "nosession.student@test.local",
      mobile: "9876500003",
      role: "student",
      verified: true,
      approval: "pending",
    });

    await loginApi("nosession.student@test.local");

    const sessions = await h.sessions.listSessionsForUser(student.id);
    assert.equal(sessions.length, 0, "Zero sessions must be created for refused pending login");
  });

  // 6. Pending student cannot access protected APIs (even if holding an old access token)
  it("6: Pending student cannot access protected APIs (receives 403 STUDENT_APPROVAL_PENDING)", async () => {
    const student = await seedAccount({
      email: "api.blocked@test.local",
      mobile: "9876500004",
      role: "student",
      verified: true,
      approval: "pending",
    });

    const session = await h.sessions.create({
      userId: student.id,
      refreshTokenHash: Buffer.alloc(64, 1).toString("hex"),
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    });
    const fakeToken = issueAccessToken({
      userId: student.id,
      role: "student",
      sessionId: session.sessionId,
    }).token;

    const res = await fetch(`${server.url}/api/v1/students/me`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${fakeToken}`,
        "Content-Type": "application/json",
      },
    });

    assert.equal(res.status, 403, "Protected endpoint must refuse pending student with 403");
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body["error"], "STUDENT_APPROVAL_PENDING");
  });

  // 7. Pending student cannot refresh an existing limited-access token
  it("7: Pending student cannot refresh an existing token (refresh service returns user_not_authorized)", async () => {
    const student = await seedAccount({
      email: "refresh.blocked@test.local",
      mobile: "9876500005",
      role: "student",
      verified: true,
      approval: "pending",
    });

    const { token: rawRefreshToken, expiresAt } = generateRefreshToken();
    const tokenHash = hashRefreshToken(rawRefreshToken);

    await h.sessions.create({
      userId: student.id,
      refreshTokenHash: tokenHash,
      expiresAt,
    });

    const result = await refreshService.refresh(rawRefreshToken);
    assert.equal(result.outcome, "failure", "Refresh must fail for pending student");
    if (result.outcome === "failure") {
      assert.equal(result.reason, "user_not_authorized", "Reason must be user_not_authorized");
    }
  });

  // 8. Approved student authentication remains functional
  it("8: Approved student authentication succeeds with HTTP 200 and access token", async () => {
    await seedAccount({
      email: "approved.student@test.local",
      mobile: "9876500006",
      role: "student",
      verified: true,
      approval: "approved",
    });

    const res = await loginApi("approved.student@test.local");
    assert.equal(res.status, 200, "Approved student login must succeed with HTTP 200");

    const body = await json(res);
    assert.equal(body["success"], true);
    const data = body["data"] as Record<string, unknown>;
    assert.ok(typeof data["token"] === "string" && data["token"].length > 0, "Must return valid access token");
    const user = data["user"] as Record<string, unknown>;
    assert.equal(user["role"], "student", "User role must be student");
  });

  // 9. Admin authentication remains functional
  it("9: Admin authentication succeeds with HTTP 200 and admin JWT", async () => {
    await seedAccount({
      email: "staff.admin@test.local",
      mobile: "9876500007",
      role: "admin",
      status: "active",
    });

    const res = await loginApi("staff.admin@test.local");
    assert.equal(res.status, 200, "Admin login must succeed with HTTP 200");

    const body = await json(res);
    assert.equal(body["success"], true);
    const data = body["data"] as Record<string, unknown>;
    assert.ok(typeof data["token"] === "string", "Must return valid access token");
    const user = data["user"] as Record<string, unknown>;
    assert.equal(user["role"], "admin", "User role must be admin");
  });

  // 10. Super Admin authentication remains functional
  it("10: Super Admin authentication succeeds with HTTP 200 and super_admin JWT", async () => {
    await seedAccount({
      email: "staff.superadmin@test.local",
      mobile: "9876500008",
      role: "super_admin",
      status: "active",
    });

    const res = await loginApi("staff.superadmin@test.local");
    assert.equal(res.status, 200, "Super Admin login must succeed with HTTP 200");

    const body = await json(res);
    assert.equal(body["success"], true);
    const data = body["data"] as Record<string, unknown>;
    assert.ok(typeof data["token"] === "string", "Must return valid access token");
    const user = data["user"] as Record<string, unknown>;
    assert.equal(user["role"], "super_admin", "User role must be super_admin");
  });

  // 11. Teacher authentication remains functional
  it("11: Teacher authentication succeeds with HTTP 200 and teacher JWT", async () => {
    await seedAccount({
      email: "faculty.teacher@test.local",
      mobile: "9876500009",
      role: "teacher",
      status: "active",
    });

    const res = await loginApi("faculty.teacher@test.local");
    assert.equal(res.status, 200, "Teacher login must succeed with HTTP 200");

    const body = await json(res);
    assert.equal(body["success"], true);
    const data = body["data"] as Record<string, unknown>;
    assert.ok(typeof data["token"] === "string", "Must return valid access token");
    const user = data["user"] as Record<string, unknown>;
    assert.equal(user["role"], "teacher", "User role must be teacher");
  });

  // 12. Student Registration and Email OTP remain unaffected
  it("12: Student Registration (201) and Email OTP verification (200) remain completely unaffected", async () => {
    // 12a. Register a new student
    const regRes = await server.post("/api/v1/auth/register", {
      name: "New Registrant",
      email: "new.student@test.local",
      mobile: "9876500010",
      password: PASSWORD,
      confirmPassword: PASSWORD,
      termsAccepted: true,
      collegeName: "IIT Hyderabad",
      degreeBranch: "B.Tech CSE",
      passingYear: "2026",
      courseInterestedIn: "Full Stack Development",
      dateOfBirth: "2004-01-01",
      gender: "female",
      fullAddress: "Gachibowli, Hyderabad, Telangana",
      guardianContact: "9876500099",
    });

    assert.equal(regRes.status, 201, "Registration must return HTTP 201 Created");
    const regBody = await json(regRes);
    assert.equal(regBody["success"], true);
    const regData = regBody["data"] as Record<string, unknown>;
    const ticket = regData["verificationTicket"] as string;
    assert.ok(typeof ticket === "string" && ticket.length > 0, "Must return verificationTicket");

    // 12b. Verify OTP delivered to email
    assert.ok(delivery.sent.length > 0, "OTP challenge must be delivered");
    const otpCode = delivery.lastCode;

    const verifyRes = await server.post("/api/v1/auth/otp/email/verify", {
      ticket,
      otp: otpCode,
    });

    assert.equal(verifyRes.status, 200, "OTP verification must return HTTP 200");
    const verifyBody = await json(verifyRes);
    assert.equal(verifyBody["success"], true);
    const verifyData = verifyBody["data"] as Record<string, unknown>;
    assert.equal(verifyData["isEmailVerified"], true, "isEmailVerified must be true");
    assert.equal(verifyData["awaitingAdminApproval"], true, "awaitingAdminApproval must be true");

    // 12c. Attempting login immediately after OTP verification returns 403 ACCOUNT_PENDING_APPROVAL
    const loginAfterVerify = await loginApi("new.student@test.local");
    assert.equal(loginAfterVerify.status, 403, "Login before admin approval must return 403");
    const loginBody = await json(loginAfterVerify);
    assert.equal(loginBody["error"], "ACCOUNT_PENDING_APPROVAL");
  });
});
