const sql = require('mssql');
require('dotenv').config();

async function run() {
  const pool = await sql.connect(process.env.DATABASE_URL);
  const res = await pool.request().query(`
    SELECT c.TABLE_NAME, c.COLUMN_NAME, c.DATA_TYPE, c.IS_NULLABLE
    FROM INFORMATION_SCHEMA.COLUMNS c
    WHERE c.COLUMN_NAME LIKE '%Institute%'
    ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION
  `);
  console.log(JSON.stringify(res.recordset, null, 2));
  await pool.close();
}

run().catch(console.error);
