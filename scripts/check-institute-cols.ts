import { getSqlServerPool, closeSqlServerPool } from "../src/db/sqlserver.pool";

async function run() {
  const pool = await getSqlServerPool();
  try {
    const res = await pool.request().query(`
      SELECT c.TABLE_NAME, c.COLUMN_NAME, c.DATA_TYPE, c.IS_NULLABLE
      FROM INFORMATION_SCHEMA.COLUMNS c
      WHERE c.COLUMN_NAME LIKE '%Institute%'
      ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION
    `);
    console.log(JSON.stringify(res.recordset, null, 2));
  } finally {
    await closeSqlServerPool();
  }
}

run().catch(console.error);
