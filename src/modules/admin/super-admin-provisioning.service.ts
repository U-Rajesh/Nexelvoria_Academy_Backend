import sql from "mssql";
import { z } from "zod";

import { getSqlServerPool } from "../../db/sqlserver.pool";
import { hashPassword, validatePasswordPolicy } from "../auth/password.service";
import { MOBILE_PATTERN } from "../auth/auth.validation";
import { writeAuditLog } from "./sqlserver-admin.repository";
import { DuplicateRecordError } from "../../repositories/repository.errors";

export const DEFAULT_COUNTRY_CODE = "+91";

export class SuperAdminAlreadyExistsError extends Error {
  constructor(
    message = "A Super Admin account already exists. Only one Super Admin is permitted across the platform.",
  ) {
    super(message);
    this.name = "SuperAdminAlreadyExistsError";
  }
}

export class RoleNotSeededError extends Error {
  constructor(roleCode: string) {
    super(
      `Role '${roleCode}' is not seeded in dbo.NXA_Roles. Contact the database team to seed the role before provisioning.`,
    );
    this.name = "RoleNotSeededError";
  }
}

export class RoleInactiveError extends Error {
  constructor(roleCode: string) {
    super(
      `Role '${roleCode}' is marked inactive in dbo.NXA_Roles. Contact the database team to activate the role before provisioning.`,
    );
    this.name = "RoleInactiveError";
  }
}

export class InvalidSuperAdminInputError extends Error {
  constructor(
    message: string,
    readonly issues?: Array<{ field: string; message: string }>,
  ) {
    super(message);
    this.name = "InvalidSuperAdminInputError";
  }
}

export const superAdminInputSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(150, "Name must be at most 150 characters"),
  email: z.string().trim().toLowerCase().email("A valid email address is required").max(254),
  mobile: z
    .string()
    .trim()
    .regex(MOBILE_PATTERN, "Mobile number must be a valid 10 to 20 digit number"),
  password: z.string().min(1, "Password is required"),
  employeeCode: z.string().trim().max(40).optional(),
});

export type ProvisionSuperAdminInput = z.infer<typeof superAdminInputSchema>;

export interface ProvisionSuperAdminResult {
  userId: string;
  publicUserId: string;
  email: string;
  role: "super_admin";
  employeeCode: string;
  auditLogId: string;
}

/**
 * Storage contract for Super Admin provisioning.
 * Abstracts SQL operations so testing can be completely isolated without live DB calls.
 */
export interface SuperAdminProvisioningDb {
  checkExistingSuperAdmin(): Promise<boolean>;
  getSuperAdminRole(): Promise<{ roleId: number; isActive: boolean } | null>;
  checkDuplicateUser(
    email: string,
    mobile: string,
  ): Promise<{ duplicateEmail?: boolean; duplicateMobile?: boolean } | null>;
  createSuperAdminTransaction(data: {
    fullName: string;
    email: string;
    normalizedEmail: string;
    countryCode: string;
    mobile: string;
    normalizedMobile: string;
    passwordHash: string;
    employeeCode: string;
    roleId: number;
  }): Promise<{ userId: string; publicUserId: string; employeeCode: string; auditLogId: string }>;
}

/**
 * Real Microsoft SQL Server 2025 implementation of SuperAdminProvisioningDb.
 * Enforces serializable/pessimistic locking via (UPDLOCK, HOLDLOCK) inside an atomic transaction.
 */
export class SqlServerSuperAdminProvisioningDb implements SuperAdminProvisioningDb {
  constructor(
    private readonly poolOrFactory:
      | sql.ConnectionPool
      | (() => Promise<sql.ConnectionPool>) = getSqlServerPool,
  ) {}

  private async getPool(): Promise<sql.ConnectionPool> {
    return typeof this.poolOrFactory === "function"
      ? await this.poolOrFactory()
      : this.poolOrFactory;
  }

  async checkExistingSuperAdmin(): Promise<boolean> {
    const pool = await this.getPool();
    const res = await pool.request().query<{ cnt: number }>(`
      SELECT COUNT(1) AS cnt
      FROM dbo.NXA_Users u
      INNER JOIN dbo.NXA_UserRoles ur ON u.UserId = ur.UserId
      INNER JOIN dbo.NXA_Roles r ON ur.RoleId = r.RoleId
      WHERE LOWER(r.RoleCode) = 'super_admin'
    `);
    return (res.recordset[0]?.cnt ?? 0) > 0;
  }

  async getSuperAdminRole(): Promise<{ roleId: number; isActive: boolean } | null> {
    const pool = await this.getPool();
    const res = await pool.request().query<{ RoleId: number; IsActive: boolean }>(`
      SELECT TOP 1 RoleId, IsActive
      FROM dbo.NXA_Roles
      WHERE LOWER(RoleCode) = 'super_admin'
    `);
    const row = res.recordset[0];
    if (!row) return null;
    return { roleId: row.RoleId, isActive: Boolean(row.IsActive) };
  }

  async checkDuplicateUser(
    email: string,
    mobile: string,
  ): Promise<{ duplicateEmail?: boolean; duplicateMobile?: boolean } | null> {
    const pool = await this.getPool();
    const normalizedEmail = email.trim().toLowerCase();
    const digits = mobile.replace(/[^0-9]/g, "");
    const normalizedMobile = `${DEFAULT_COUNTRY_CODE}${digits}`;

    const req = pool.request();
    req.input("normEmail", sql.NVarChar(254), normalizedEmail);
    req.input("normMobile", sql.VarChar(25), normalizedMobile);

    const res = await req.query<{ NormalizedEmail: string | null; NormalizedMobile: string | null }>(`
      SELECT TOP 1 NormalizedEmail, NormalizedMobile
      FROM dbo.NXA_Users
      WHERE NormalizedEmail = @normEmail OR NormalizedMobile = @normMobile
    `);
    const found = res.recordset[0];
    if (!found) return null;
    return {
      duplicateEmail: (found.NormalizedEmail ?? "").toLowerCase() === normalizedEmail,
      duplicateMobile: (found.NormalizedMobile ?? "") === normalizedMobile,
    };
  }

  async createSuperAdminTransaction(data: {
    fullName: string;
    email: string;
    normalizedEmail: string;
    countryCode: string;
    mobile: string;
    normalizedMobile: string;
    passwordHash: string;
    employeeCode: string;
    roleId: number;
  }): Promise<{ userId: string; publicUserId: string; employeeCode: string; auditLogId: string }> {
    const pool = await this.getPool();
    const tx = pool.transaction();
    await tx.begin();

    try {
      // 1. Physical role lock on super_admin row in dbo.NXA_Roles to serialize concurrent transactions
      const roleLockReq = tx.request();
      roleLockReq.input("roleId", sql.Int, data.roleId);
      await roleLockReq.query(`
        SELECT RoleId FROM dbo.NXA_Roles WITH (UPDLOCK, HOLDLOCK) WHERE RoleId = @roleId
      `);

      // 2. Strict concurrency check inside transaction with UPDLOCK, HOLDLOCK
      const lockReq = tx.request();
      const existingCheck = await lockReq.query<{ cnt: number }>(`
        SELECT COUNT(1) AS cnt
        FROM dbo.NXA_Users u WITH (UPDLOCK, HOLDLOCK)
        INNER JOIN dbo.NXA_UserRoles ur WITH (UPDLOCK, HOLDLOCK) ON u.UserId = ur.UserId
        INNER JOIN dbo.NXA_Roles r WITH (UPDLOCK, HOLDLOCK) ON ur.RoleId = r.RoleId
        WHERE LOWER(r.RoleCode) = 'super_admin'
      `);
      if ((existingCheck.recordset[0]?.cnt ?? 0) > 0) {
        throw new SuperAdminAlreadyExistsError();
      }

      // 3. Duplicate user lock check inside transaction
      const dupReq = tx.request();
      dupReq.input("normEmail", sql.NVarChar(254), data.normalizedEmail);
      dupReq.input("normMobile", sql.VarChar(25), data.normalizedMobile);
      const dupRes = await dupReq.query<{ NormalizedEmail: string | null; NormalizedMobile: string | null }>(`
        SELECT TOP 1 NormalizedEmail, NormalizedMobile
        FROM dbo.NXA_Users WITH (UPDLOCK, HOLDLOCK)
        WHERE NormalizedEmail = @normEmail OR NormalizedMobile = @normMobile
      `);
      const dupFound = dupRes.recordset[0];
      if (dupFound) {
        if ((dupFound.NormalizedEmail ?? "").toLowerCase() === data.normalizedEmail) {
          throw new DuplicateRecordError("user", "email", data.normalizedEmail);
        }
        throw new DuplicateRecordError("user", "mobile", data.mobile);
      }

      // 3. Insert User into dbo.NXA_Users
      const userReq = tx.request();
      userReq.input("fullName", sql.NVarChar(150), data.fullName);
      userReq.input("email", sql.NVarChar(254), data.email);
      userReq.input("normalizedEmail", sql.NVarChar(254), data.normalizedEmail);
      userReq.input("countryCode", sql.VarChar(8), data.countryCode);
      userReq.input("mobile", sql.VarChar(20), data.mobile);
      userReq.input("normalizedMobile", sql.VarChar(25), data.normalizedMobile);
      userReq.input("passwordHash", sql.NVarChar(500), data.passwordHash);

      const userRes = await userReq.query<{ UserId: number | bigint; PublicUserId: string }>(`
        INSERT INTO dbo.NXA_Users (
          FullName, Email, NormalizedEmail, CountryCode, MobileNumber, NormalizedMobile,
          PasswordHash, AccountStatus, EmailVerified, MobileVerified, TwoFactorEnabled,
          IsLocked, FailedLoginAttempts, CreatedAt
        )
        OUTPUT inserted.UserId, inserted.PublicUserId
        VALUES (
          @fullName, @email, @normalizedEmail, @countryCode, @mobile, @normalizedMobile,
          @passwordHash, 'active', 1, 0, 0, 0, 0, SYSUTCDATETIME()
        )
      `);
      const createdUser = userRes.recordset[0];
      if (!createdUser) {
        throw new Error("Failed to insert Super Admin into dbo.NXA_Users");
      }
      const userId = String(createdUser.UserId);
      const publicUserId = String(createdUser.PublicUserId);

      // 4. Insert Super Admin Role into dbo.NXA_UserRoles
      const roleReq = tx.request();
      roleReq.input("userId", sql.BigInt, userId);
      roleReq.input("roleId", sql.Int, data.roleId);
      roleReq.input("assignedBy", sql.BigInt, userId);
      await roleReq.query(`
        INSERT INTO dbo.NXA_UserRoles (UserId, RoleId, AssignedAt, AssignedByUserId)
        VALUES (@userId, @roleId, SYSUTCDATETIME(), @assignedBy)
      `);

      // 5. Insert Admin Profile into dbo.NXA_AdminProfiles
      const empCode = data.employeeCode || `SUPER-${userId}`;
      const apReq = tx.request();
      apReq.input("userId", sql.BigInt, userId);
      apReq.input("empCode", sql.VarChar(40), empCode);
      await apReq.query(`
        INSERT INTO dbo.NXA_AdminProfiles (UserId, EmployeeCode, AdminLevel, IsActive, CreatedAt)
        VALUES (@userId, @empCode, 'super_admin', 1, SYSUTCDATETIME())
      `);

      // 6. Write Audit Log into dbo.NXA_AuditLogs
      const auditLogId = await writeAuditLog(tx.request(), {
        actorUserId: userId,
        actionType: "SUPER_ADMIN_PROVISIONED",
        moduleCode: "SYSTEM_BOOTSTRAP",
        entityName: "SuperAdmin",
        entityId: userId,
        newValues: JSON.stringify({
          email: data.normalizedEmail,
          role: "super_admin",
          adminLevel: "super_admin",
          employeeCode: empCode,
        }),
        details: "Initial Super Admin provisioned via secure bootstrap CLI",
      });

      // 7. Commit transaction
      await tx.commit();

      return {
        userId,
        publicUserId,
        employeeCode: empCode,
        auditLogId,
      };
    } catch (err: any) {
      try {
        await tx.rollback();
      } catch {
        // Driver or engine might already have aborted the transaction
      }
      if (
        err instanceof SuperAdminAlreadyExistsError ||
        err?.number === 2601 ||
        err?.number === 2627 ||
        String(err?.message).includes("UX_NXA_UserRoles_SingleSuperAdmin")
      ) {
        throw new SuperAdminAlreadyExistsError();
      }
      throw err;
    }
  }
}

/**
 * Executes secure Super Admin provisioning with full validation and singleton enforcement.
 */
export const provisionSuperAdmin = async (
  db: SuperAdminProvisioningDb,
  input: ProvisionSuperAdminInput,
): Promise<ProvisionSuperAdminResult> => {
  // 1. Validate input structure
  const parseResult = superAdminInputSchema.safeParse(input);
  if (!parseResult.success) {
    throw new InvalidSuperAdminInputError(
      "Super Admin input failed validation",
      parseResult.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    );
  }

  // 2. Validate password policy explicitly
  const passwordResult = validatePasswordPolicy(input.password);
  if (!passwordResult.valid) {
    throw new InvalidSuperAdminInputError(
      "Password does not satisfy security policy requirements",
      passwordResult.issues,
    );
  }

  // 3. Pre-flight check: Super Admin singleton constraint
  const alreadyExists = await db.checkExistingSuperAdmin();
  if (alreadyExists) {
    throw new SuperAdminAlreadyExistsError();
  }

  // 4. Pre-flight check: super_admin role seeded & active
  const role = await db.getSuperAdminRole();
  if (!role) {
    throw new RoleNotSeededError("super_admin");
  }
  if (!role.isActive) {
    throw new RoleInactiveError("super_admin");
  }

  // 5. Pre-flight check: Duplicate email / mobile
  const duplicate = await db.checkDuplicateUser(input.email, input.mobile);
  if (duplicate) {
    if (duplicate.duplicateEmail) {
      throw new DuplicateRecordError("user", "email", input.email.trim().toLowerCase());
    }
    if (duplicate.duplicateMobile) {
      throw new DuplicateRecordError("user", "mobile", input.mobile.trim());
    }
  }

  // 6. Argon2id password hashing
  const passwordHash = await hashPassword(input.password);

  const cleanEmail = input.email.trim();
  const normalizedEmail = cleanEmail.toLowerCase();
  const rawMobile = input.mobile.trim();
  const digits = rawMobile.replace(/[^0-9]/g, "");
  const normalizedMobile = `${DEFAULT_COUNTRY_CODE}${digits}`;
  const empCode = input.employeeCode?.trim() || "SUPER-001";

  // 7. Atomic transaction execution
  const created = await db.createSuperAdminTransaction({
    fullName: input.name.trim(),
    email: cleanEmail,
    normalizedEmail,
    countryCode: DEFAULT_COUNTRY_CODE,
    mobile: rawMobile,
    normalizedMobile,
    passwordHash,
    employeeCode: empCode,
    roleId: role.roleId,
  });

  return {
    userId: created.userId,
    publicUserId: created.publicUserId,
    email: normalizedEmail,
    role: "super_admin",
    employeeCode: created.employeeCode,
    auditLogId: created.auditLogId,
  };
};
