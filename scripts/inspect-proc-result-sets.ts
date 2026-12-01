import { getSqlServerPool, closeSqlServerPool } from "../src/db/sqlserver.pool";

const PROCS = [
  "USP_NXA_Register_Student",
  "USP_NXA_Get_Pending_Students",
  "USP_NXA_Admin_Approve_Student",
  "USP_NXA_Update_Student_Status",
  "USP_NXA_Refresh_Session",
  "USP_NXA_Create_Teacher",
  "USP_NXA_Create_Course",
  "USP_NXA_Create_Batch",
  "USP_NXA_Assign_Teacher",
];

async function describeResults() {
  const pool = await getSqlServerPool();
  try {
    for (const proc of PROCS) {
      const q = await pool.request().query(`
        SELECT
          column_ordinal, name, system_type_name, max_length, precision, scale, is_nullable
        FROM sys.dm_exec_describe_first_result_set_for_object(OBJECT_ID('dbo.${proc}'), 0)
        ORDER BY column_ordinal;
      `);
      console.log(`=== ${proc} first result set (${q.recordset.length} cols) ===`);
      if (q.recordset.length > 0) {
        console.table(q.recordset);
      } else {
        console.log("No result set returned (or dynamic SQL/mutation only).");
      }
    }
  } finally {
    await closeSqlServerPool();
  }
}

describeResults().catch(console.error);
