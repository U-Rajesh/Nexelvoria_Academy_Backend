import sql from "mssql";
import { randomUUID } from "node:crypto";

import {
  RegistrationRejectedError,
  type StudentRegistrationInput,
  type StudentRegistrationRecord,
  type StudentRegistrationRepository,
} from "./registration.repository";
import {
  DuplicateRecordError,
  RepositoryError,
} from "../../repositories/repository.errors";
import { getSqlServerPool } from "../../db/sqlserver.pool";
import { executeStoredProcedure } from "../../db/sqlserver-sp";
import { logger } from "../../utils/logger";

const LOOSE_EMAIL = /^.+@.+\..+$/;
const DIGITS_ONLY = /^[0-9]+$/;
const MOBILE_MIN_LENGTH = 6;
const MOBILE_MAX_LENGTH = 15;

export class SqlRepositoryError extends RepositoryError {
  override readonly cause: unknown;

  constructor(
    readonly entity: string,
    readonly operation: string,
    cause: unknown,
  ) {
    super(`SQL Server operation failed: ${operation} on ${entity}`);
    this.cause = cause;
  }
}

export interface SqlServerRegistrationOptions {
  countryCode?: string | undefined;
  transactionFactory?: ((pool: sql.ConnectionPool) => sql.Transaction) | undefined;
}

/**
 * Microsoft SQL Server 2025 adapter for `StudentRegistrationRepository`.
 *
 * Implements the atomic student self-registration write:
 * 1. Validates mandatory caller fields and business rules.
 * 2. Begins an atomic SQL Server transaction (`sql.Transaction`).
 * 3. Checks for duplicate email/mobile using UPDLOCK/HOLDLOCK on `dbo.NXA_Users`.
 * 4. Inserts the user record into `dbo.NXA_Users` with Argon2id password hash.
 * 5. Inserts the admissions profile into `dbo.NXA_StudentProfiles`.
 * 6. Maps the student role in `dbo.NXA_UserRoles` if the role exists in `dbo.NXA_Roles`.
 * 7. Commits the transaction or rolls back on any error.
 * 8. Maps SQL unique constraint violations (2601 / 2627) to `DuplicateRecordError`.
 */
export class SqlServerStudentRegistrationRepository
  implements StudentRegistrationRepository
{
  private readonly countryCode: string;
  private readonly transactionFactory?: ((pool: sql.ConnectionPool) => sql.Transaction) | undefined;

  constructor(
    private readonly poolOrFactory:
      | sql.ConnectionPool
      | (() => Promise<sql.ConnectionPool>) = getSqlServerPool,
    options: SqlServerRegistrationOptions = {},
  ) {
    this.countryCode = options.countryCode ?? "+91";
    this.transactionFactory = options.transactionFactory;
  }

  private async getPool(): Promise<sql.ConnectionPool> {
    return typeof this.poolOrFactory === "function"
      ? await this.poolOrFactory()
      : this.poolOrFactory;
  }

  async register(
    input: StudentRegistrationInput,
  ): Promise<StudentRegistrationRecord> {
    const name = input.name.trim();
    const email = input.email.trim();
    const mobile = input.mobile.trim();
    const passwordHash = input.passwordHash.trim();

    // 1. Mandatory values check - caller defects throw plain Error, not RepositoryError
    if (name === "" || email === "" || mobile === "" || passwordHash === "") {
      throw new Error(
        "StudentRegistrationRepository.register: name, email, mobile and passwordHash are " +
          "all mandatory. An empty value here is a caller defect - registrationSchema has " +
          "already guaranteed every one of them is present.",
      );
    }

    // 2. Business validation in the datastore's own order
    if (!LOOSE_EMAIL.test(email)) {
      throw new RegistrationRejectedError(
        [{ field: "email", message: "Invalid email address." }],
        "INVALID_EMAIL",
        randomUUID(),
      );
    }

    if (
      !DIGITS_ONLY.test(mobile) ||
      mobile.length < MOBILE_MIN_LENGTH ||
      mobile.length > MOBILE_MAX_LENGTH
    ) {
      throw new RegistrationRejectedError(
        [{ field: "mobile", message: "Invalid mobile number." }],
        "INVALID_MOBILE",
        randomUUID(),
      );
    }

    const pool = await this.getPool();
    let tx: sql.Transaction | undefined;
    if (this.transactionFactory) {
      tx = this.transactionFactory(pool);
      await tx.begin();
    }

    const req = tx
      ? (typeof (tx as { request?: () => sql.Request }).request === "function"
          ? (tx as { request: () => sql.Request }).request()
          : new sql.Request(tx))
      : pool.request();

    try {
      const p = input.profile;
      const [degreePart, ...branchParts] = (p.degreeBranch || "").trim().split(" ");
      const degree = (degreePart || p.degreeBranch || "").slice(0, 100);
      const branch = (branchParts.length > 0 ? branchParts.join(" ") : p.degreeBranch || "").slice(0, 100);
      const passingYear = p.passingYear ? Number.parseInt(p.passingYear, 10) : null;
      const dob = p.dateOfBirth && !Number.isNaN(new Date(p.dateOfBirth).getTime())
        ? new Date(p.dateOfBirth)
        : null;

      req.input("FullName", sql.NVarChar(300), name);
      req.input("Email", sql.NVarChar(508), email);
      req.input("CountryCode", sql.VarChar(8), this.countryCode ?? "+91");
      req.input("MobileNumber", sql.VarChar(20), mobile);
      req.input("PasswordHash", sql.NVarChar(1000), passwordHash);
      req.input("CollegeName", sql.NVarChar(400), (p.collegeName || "").slice(0, 400) || null);
      req.input("Degree", sql.NVarChar(200), (degree || "").slice(0, 200) || null);
      req.input("Branch", sql.NVarChar(200), (branch || "").slice(0, 200) || null);
      req.input("PassingYear", sql.SmallInt, Number.isNaN(passingYear) ? null : passingYear);
      req.input("InterestedCourseId", sql.BigInt, p.courseInterestedIn && /^[0-9]+$/.test(p.courseInterestedIn) ? Number(p.courseInterestedIn) : null);
      req.input("DateOfBirth", sql.Date, dob);
      req.input("Gender", sql.VarChar(30), p.gender || null);
      req.input("AddressLine1", sql.NVarChar(500), (p.fullAddress || "").slice(0, 500) || null);
      req.input("AddressLine2", sql.NVarChar(500), null);
      req.input("City", sql.NVarChar(200), null);
      req.input("State", sql.NVarChar(200), null);
      req.input("Country", sql.NVarChar(200), null);
      req.input("PostalCode", sql.VarChar(20), null);
      req.input("ResumeObjectKey", sql.NVarChar(1000), p.resumeFileName ? p.resumeFileName.slice(0, 1000) : null);
      req.input("LinkedInUrl", sql.NVarChar(1000), p.linkedInUrl ? p.linkedInUrl.slice(0, 1000) : null);
      req.input("GitHubUrl", sql.NVarChar(1000), p.githubUrl ? p.githubUrl.slice(0, 1000) : null);
      req.input("GuardianName", sql.NVarChar(300), null);
      req.input("GuardianCountryCode", sql.VarChar(8), p.guardianContact ? (this.countryCode ?? "+91") : null);
      req.input("GuardianMobile", sql.VarChar(20), p.guardianContact ? p.guardianContact.slice(0, 20) : null);
      req.input("InstituteId", sql.BigInt, (input as any).instituteId ? Number((input as any).instituteId) : (p as any).instituteId ? Number((p as any).instituteId) : null);

      const envelope = await executeStoredProcedure<{
        userId?: number | bigint | string;
        UserId?: number | bigint | string;
        publicUserId?: string;
        PublicUserId?: string;
        studentProfileId?: number | bigint | string;
        StudentProfileId?: number | bigint | string;
      }>(req, "dbo.USP_NXA_Register_Student", {
        entity: "user",
        field: "email",
        value: email,
      });

      if (tx) {
        await tx.commit();
      }

      const d = envelope.data;
      const userId = d?.userId ?? d?.UserId;
      const publicUserId = d?.publicUserId ?? d?.PublicUserId ?? randomUUID();
      const studentProfileId = d?.studentProfileId ?? d?.StudentProfileId ?? `profile-${String(userId)}`;

      return {
        userId: String(userId),
        studentProfileId: String(studentProfileId),
        email,
        countryCode: this.countryCode,
        mobileNumber: mobile,
        status: "pending",
        adminApprovalStatus: "pending",
        isEmailVerified: false,
        isMobileVerified: false,
        referenceId: String(publicUserId),
      };
    } catch (err: unknown) {
      if (tx) {
        try {
          await tx.rollback();
        } catch (rollbackErr) {
          logger.warn("Transaction rollback skipped or already handled", {
            error: rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr),
          });
        }
      }

      if (
        err instanceof DuplicateRecordError ||
        err instanceof RegistrationRejectedError ||
        err instanceof SqlRepositoryError
      ) {
        throw err;
      }

      // Map SQL Server unique constraint violations (2601 / 2627)
      const sqlErr = err as { number?: number; message?: string };
      if (sqlErr.number === 2601 || sqlErr.number === 2627) {
        const msg = (sqlErr.message || "").toLowerCase();
        if (msg.includes("email") || msg.includes("ux_nxa_users_normalizedemail")) {
          throw new DuplicateRecordError("user", "email", email);
        }
        if (msg.includes("mobile") || msg.includes("ux_nxa_users_normalizedmobile")) {
          throw new DuplicateRecordError("user", "mobile", mobile);
        }
        throw new DuplicateRecordError("user", "record", email);
      }

      throw new SqlRepositoryError("studentRegistration", "register", err);
    }
  }
}
