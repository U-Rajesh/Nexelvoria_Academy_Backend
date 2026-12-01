import { getSqlServerPool, closeSqlServerPool } from "../src/db/sqlserver.pool";

async function testUserPerms() {
  const pool = await getSqlServerPool();
  try {
    const req = pool.request();
    req.input("userIdParam", "5");
    const query = `
      SELECT DISTINCT p.PermissionCode
      FROM dbo.NXA_UserRoles ur
      JOIN dbo.NXA_Roles r ON ur.RoleId = r.RoleId AND r.IsActive = 1
      JOIN dbo.NXA_RolePermissions rp ON r.RoleId = rp.RoleId
      JOIN dbo.NXA_Permissions p ON rp.PermissionId = p.PermissionId
      JOIN dbo.NXA_Users u ON ur.UserId = u.UserId
      WHERE u.UserId = CAST(@userIdParam AS BIGINT)
        AND (ur.ExpiresAt IS NULL OR ur.ExpiresAt > SYSUTCDATETIME())
      ORDER BY p.PermissionCode;
    `;
    const res = await req.query(query);
    console.log("Super Admin (UserId: 5) loaded permissions count:", res.recordset.length);
    console.log("Sample permissions:", res.recordset.slice(0, 5));
  } finally {
    await closeSqlServerPool();
  }
}

testUserPerms().catch(console.error);
