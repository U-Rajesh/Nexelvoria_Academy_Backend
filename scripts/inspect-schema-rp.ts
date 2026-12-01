import { getSqlServerPool, closeSqlServerPool } from "../src/db/sqlserver.pool";

async function inspectTables() {
  const pool = await getSqlServerPool();
  try {
    const res = await pool.request().query(`
      SELECT
        TABLE_NAME, COLUMN_NAME, DATA_TYPE, IS_NULLABLE
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_NAME IN ('NXA_Permissions', 'NXA_RolePermissions', 'NXA_Roles', 'NXA_UserRoles')
      ORDER BY TABLE_NAME, ORDINAL_POSITION;
    `);
    console.log(JSON.stringify(res.recordset, null, 2));
  } finally {
    await closeSqlServerPool();
  }
}

inspectTables().catch(console.error);
