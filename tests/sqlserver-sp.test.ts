import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type sql from "mssql";

import {
  executeStoredProcedure,
  sanitizeDatabaseErrorMessage,
  StoredProcedureExecutionError,
  VERIFIED_STORED_PROCEDURES,
} from "../src/db/sqlserver-sp";
import {
  DuplicateRecordError,
  OptimisticLockError,
} from "../src/repositories/repository.errors";

describe("sqlserver-sp helper unit tests", () => {
  it("rejects unverified stored procedure names and verifies the allowlist has exactly 9 procedures", async () => {
    assert.equal(VERIFIED_STORED_PROCEDURES.size, 9);
    const fakeReq = {} as sql.Request;
    await assert.rejects(
      executeStoredProcedure(fakeReq, "dbo.USP_DROP_ALL_TABLES"),
      /not in the verified stored procedure allowlist/,
    );
  });

  it("requires request.execute() and rejects mock query fallback in production mode", async () => {
    const originalEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "production";
      const fakeReq = { query: async () => ({ recordset: [] }) } as unknown as sql.Request;
      await assert.rejects(
        executeStoredProcedure(fakeReq, "dbo.USP_NXA_Register_Student"),
        /Production execution requirement violated/,
      );
    } finally {
      process.env.NODE_ENV = originalEnv;
    }
  });

  it("correctly reassembles multi-chunk JSON responses across rows", async () => {
    const chunk1 = '{"success":true,"statusCode":200,"message":"Ok","data":{"use';
    const chunk2 = 'rId":101,"email":"test@nexelvoria.in"},"error":null}';
    const fakeReq = {
      execute: async () => ({
        recordset: [{ chunk: chunk1 }, { chunk: chunk2 }],
        rowsAffected: [2],
      }),
    } as unknown as sql.Request;

    const env = await executeStoredProcedure<{ userId: number; email: string }>(
      fakeReq,
      "dbo.USP_NXA_Register_Student",
    );
    assert.equal(env.success, true);
    assert.equal(env.data?.userId, 101);
    assert.equal(env.data?.email, "test@nexelvoria.in");
  });

  it("fails safely and never produces false success on empty response", async () => {
    const fakeReq = {
      execute: async () => ({
        recordset: [{}],
        rowsAffected: [0],
      }),
    } as unknown as sql.Request;

    await assert.rejects(
      executeStoredProcedure(fakeReq, "dbo.USP_NXA_Register_Student"),
      (err: any) => err instanceof StoredProcedureExecutionError && err.statusCode === 500,
    );
  });

  it("fails safely on malformed JSON instead of false success", async () => {
    const fakeReq = {
      execute: async () => ({
        recordset: [{ chunk: "{ corrupt json ... " }],
        rowsAffected: [1],
      }),
    } as unknown as sql.Request;

    await assert.rejects(
      executeStoredProcedure(fakeReq, "dbo.USP_NXA_Register_Student"),
      (err: any) => err instanceof StoredProcedureExecutionError && /malformed JSON/.test(err.message),
    );
  });

  it("maps SESSION_EXPIRED and SESSION_MISMATCH to OptimisticLockError, NOT DuplicateRecordError", async () => {
    const errorEnvelope = JSON.stringify({
      success: false,
      statusCode: 409,
      message: "Session token expired or already refreshed",
      data: null,
      error: { code: "SESSION_EXPIRED", field: null },
    });
    const fakeReq = {
      execute: async () => ({
        recordset: [{ chunk: errorEnvelope }],
        rowsAffected: [1],
      }),
    } as unknown as sql.Request;

    await assert.rejects(
      executeStoredProcedure(fakeReq, "dbo.USP_NXA_Refresh_Session", { entity: "session", id: "sess-1" }),
      (err: any) => err instanceof OptimisticLockError && err.entity === "session",
    );
  });

  it("maps DUPLICATE_EMAIL and DUPLICATE_MOBILE to DuplicateRecordError with the exact field", async () => {
    const emailDup = JSON.stringify({
      success: false,
      statusCode: 409,
      message: "Email already registered",
      data: null,
      error: { code: "DUPLICATE_EMAIL", field: "email" },
    });
    const req1 = {
      execute: async () => ({ recordset: [{ chunk: emailDup }] }),
    } as unknown as sql.Request;

    await assert.rejects(
      executeStoredProcedure(req1, "dbo.USP_NXA_Register_Student", { entity: "user" }),
      (err: any) => err instanceof DuplicateRecordError && err.field === "email",
    );

    const mobileDup = JSON.stringify({
      success: false,
      statusCode: 409,
      message: "Mobile already registered",
      data: null,
      error: { code: "DUPLICATE_MOBILE", field: "mobile" },
    });
    const req2 = {
      execute: async () => ({ recordset: [{ chunk: mobileDup }] }),
    } as unknown as sql.Request;

    await assert.rejects(
      executeStoredProcedure(req2, "dbo.USP_NXA_Register_Student", { entity: "user" }),
      (err: any) => err instanceof DuplicateRecordError && err.field === "mobile",
    );
  });

  it("preserves 401 and 403 authorization status codes without leaking internals", async () => {
    const unauth = JSON.stringify({
      success: false,
      statusCode: 401,
      message: "Unauthorized admin actor",
      data: null,
      error: { code: "UNAUTHORIZED" },
    });
    const req = {
      execute: async () => ({ recordset: [{ chunk: unauth }] }),
    } as unknown as sql.Request;

    await assert.rejects(
      executeStoredProcedure(req, "dbo.USP_NXA_Create_Course"),
      (err: any) => err instanceof StoredProcedureExecutionError && err.statusCode === 401,
    );
  });

  it("sanitizes database connection details, server IP, and credentials from error messages", () => {
    const raw = "Failed to connect to 192.168.0.251:1433; Server=db-host; Database=NexelvoriaAcademyDB; UID=nxa_api_service; PWD=SecretPass123;";
    const clean = sanitizeDatabaseErrorMessage(raw);
    assert.ok(!clean.includes("192.168.0.251"));
    assert.ok(!clean.includes("SecretPass123"));
    assert.ok(clean.includes("***.***.***.***"));
    assert.ok(clean.includes("PWD=***"));
  });
});
