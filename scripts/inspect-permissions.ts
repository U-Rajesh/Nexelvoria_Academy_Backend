import { getSqlServerPool, closeSqlServerPool } from "../src/db/sqlserver.pool";

async function inspectPermissions() {
  const pool = await getSqlServerPool();
  try {
    const res = await pool.request().query(`
      SELECT ModuleCode, COUNT(*) as cnt
      FROM dbo.NXA_Permissions
      GROUP BY ModuleCode
      ORDER BY ModuleCode;

      SELECT PermissionId, PermissionCode, ModuleCode, PermissionName
      FROM dbo.NXA_Permissions
      ORDER BY ModuleCode, PermissionCode;
    `);
    const recordsets = res.recordsets as any[];
    console.log("=== PERMISSIONS BY MODULE ===");
    console.log(JSON.stringify(recordsets[0], null, 2));
    console.log("\nTotal permissions:", recordsets[1]?.length);
    console.log("=== SAMPLE PERMISSIONS ===");
    console.log(JSON.stringify(recordsets[1]?.slice(0, 15), null, 2));
  } finally {
    await closeSqlServerPool();
  }
}

inspectPermissions().catch(console.error);
