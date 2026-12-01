import { describe, it } from "node:test";
import assert from "node:assert/strict";
import express, { type Request, type Response } from "express";

import { PERMISSIONS, ALL_PERMISSIONS, isValidPermission } from "../src/modules/auth/permissions";
import { requirePermission } from "../src/middleware/authorize.middleware";
import { startServer, json } from "./helpers/server";
import { HttpStatus } from "../src/utils/http-status";

describe("89-Permission Master Catalog & Fail-Closed Authorization", () => {
  it("exports exactly 89 distinct master database permissions", () => {
    assert.equal(ALL_PERMISSIONS.length, 89);
    const unique = new Set(ALL_PERMISSIONS);
    assert.equal(unique.size, 89);
  });

  it("validates permission codes correctly via isValidPermission", () => {
    assert.ok(isValidPermission("ADMIN_CREATE"));
    assert.ok(isValidPermission("BATCH_CREATE"));
    assert.ok(isValidPermission("INSTITUTE_CREATE"));
    assert.ok(isValidPermission("STUDENT_APPROVE"));
    assert.ok(!isValidPermission("NON_EXISTENT_PERMISSION"));
  });

  it("requirePermission rejects unauthenticated requests with 401 UNAUTHENTICATED", async () => {
    const app = express();
    app.get("/test", requirePermission(PERMISSIONS.ADMIN_CREATE), (_req: Request, res: Response) => {
      res.json({ ok: true });
    });
    // Global error handler
    app.use((err: any, _req: any, res: any, _next: any) => {
      res.status(err.status ?? 500).json({ error: { code: err.code ?? "ERROR", message: err.message } });
    });

    const server = await startServer(app);
    try {
      const res = await server.get("/test");
      assert.equal(res.status, HttpStatus.UNAUTHORIZED);
      const body = (await json(res)) as { error: { code: string } };
      assert.equal(body.error.code, "UNAUTHENTICATED");
    } finally {
      await server.close();
    }
  });

  it("requirePermission allows Super Admin unconditionally for all permissions", async () => {
    const app = express();
    // Simulate authentication middleware setting principal
    app.use((req: any, _res: any, next: any) => {
      req.principal = { id: "1", role: "super_admin" };
      next();
    });
    app.get("/test", requirePermission(PERMISSIONS.ADMIN_CREATE), (_req: Request, res: Response) => {
      res.json({ ok: true });
    });

    const server = await startServer(app);
    try {
      const res = await server.get("/test");
      assert.equal(res.status, HttpStatus.OK);
      const body = (await json(res)) as { ok: boolean };
      assert.equal(body.ok, true);
    } finally {
      await server.close();
    }
  });

  it("requirePermission rejects Normal Admin when permission is missing (fail-closed)", async () => {
    const app = express();
    app.use((req: any, _res: any, next: any) => {
      req.principal = { id: "10", role: "admin" };
      next();
    });
    // Resolver returns no permissions
    app.get(
      "/test",
      requirePermission(PERMISSIONS.BATCH_CREATE, async () => []),
      (_req: Request, res: Response) => {
        res.json({ ok: true });
      },
    );
    app.use((err: any, _req: any, res: any, _next: any) => {
      res.status(err.status ?? 500).json({ error: { code: err.code ?? "ERROR", message: err.message } });
    });

    const server = await startServer(app);
    try {
      const res = await server.get("/test");
      assert.equal(res.status, HttpStatus.FORBIDDEN);
      const body = (await json(res)) as { error: { code: string } };
      assert.equal(body.error.code, "INSUFFICIENT_PERMISSION");
    } finally {
      await server.close();
    }
  });

  it("requirePermission allows user when required permission is granted by resolver", async () => {
    const app = express();
    app.use((req: any, _res: any, next: any) => {
      req.principal = { id: "10", role: "admin" };
      next();
    });
    // Resolver grants BATCH_CREATE
    app.get(
      "/test",
      requirePermission(PERMISSIONS.BATCH_CREATE, async () => [PERMISSIONS.BATCH_CREATE]),
      (_req: Request, res: Response) => {
        res.json({ ok: true });
      },
    );

    const server = await startServer(app);
    try {
      const res = await server.get("/test");
      assert.equal(res.status, HttpStatus.OK);
      const body = (await json(res)) as { ok: boolean };
      assert.equal(body.ok, true);
    } finally {
      await server.close();
    }
  });
});
